// Automatic check of the site, to run before each commit:
//   node tests/verifier.mjs [data folder]
// It checks that the two version numbers match and that the data follow their format (tests/donnees.mjs), then opens both logbooks in a hidden Chrome, with a copy of the data
// (the real data folder is never written), goes through every tab, the rank panel, the album and the whole recap, follows an upcoming flight until it is taken,
// adds two songs to the recap and checks that they follow each other in the film and in the video, that each trip shows its maps before its photos,
// checks that the film goes on by itself and that the site can make the recap's MP4 video and PDF book, and fails on the smallest JavaScript error.
// Needs Node 22 or later and Google Chrome. No package to install.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifierDonnees } from './donnees.mjs';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DATA = resolve(process.argv[2] || join(SITE, '..', 'carnet-de-vol-data'));
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 8790 + Math.floor(Math.random() * 100), DEBUG = PORT + 200;
const problems = [];
const fail = m => { problems.push(m); console.log('  ✗ ' + m); };
const ok = m => console.log('  ✓ ' + m);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 1. Versions and syntax
console.log('Fichiers du site');
const meta = (readFileSync(join(SITE, 'index.html'), 'utf8').match(/name="app-version" content="([^"]+)"/) || [])[1];
const file = readFileSync(join(SITE, 'version.txt'), 'utf8').trim();
meta === file ? ok(`version ${meta} identique dans index.html et version.txt`) : fail(`version différente : index.html = ${meta}, version.txt = ${file}`);
for (const f of ['app.js', 'airports.js', 'world.js', 'coasts.js', 'sky.js', 'weather.js', 'plan.js']) {
  try { execFileSync(process.execPath, ['--check', join(SITE, f)], { stdio: 'pipe' }); ok(`${f} sans erreur de syntaxe`); }
  catch (e) { fail(`${f} : ${String(e.stderr).split('\n').slice(0, 4).join(' ')}`); }
}

// The installed app (Android): its description file and icons
try {
  const m = JSON.parse(readFileSync(join(SITE, 'manifest.webmanifest'), 'utf8'));
  const missing = (m.icons || []).map(i => i.src).filter(f => !existsSync(join(SITE, f)));
  const sizes = (m.icons || []).map(i => i.sizes);
  if (missing.length) fail(`manifest.webmanifest : icônes absentes (${missing.join(', ')})`);
  else if (!m.name || !m.start_url || m.display !== 'standalone' || !sizes.includes('192x192') || !sizes.includes('512x512')) fail('manifest.webmanifest incomplet (nom, start_url, display standalone, icônes 192 et 512)');
  else ok('application installable : manifest.webmanifest et icônes');
  execFileSync(process.execPath, ['--check', join(SITE, 'sw.js')], { stdio: 'pipe' });
  const shell = readFileSync(join(SITE, 'sw.js'), 'utf8').match(/const SHELL = \[([\s\S]*?)\];/)[1].match(/'([^']+)'/g).map(x => x.slice(1, -1)).filter(f => f !== './');
  const lost = shell.filter(f => !existsSync(join(SITE, f)));
  lost.length ? fail(`sw.js : fichiers gardés hors ligne introuvables (${lost.join(', ')})`) : ok(`sw.js sans erreur, ${shell.length} fichiers gardés pour le hors ligne`);
} catch (e) { fail(`application installable : ${String(e.stderr || e.message).split('\n')[0]}`); }

// The home page: every image it shows is in the site
{
  const html = readFileSync(join(SITE, 'index.html'), 'utf8');
  const imgs = [...new Set([...html.matchAll(/(?:src|data-src|poster)="(img\/[^"]+)"/g)].map(m => m[1]))];
  const lost = imgs.filter(f => !existsSync(join(SITE, f)));
  lost.length ? fail(`page d'accueil : images introuvables (${lost.join(', ')})`) : ok(`page d'accueil : ${imgs.length} images et vidéos présentes`);
}

// 1b. The format of the data (MAINTENANCE.md, section 5)
console.log('Format des données');
{
  const { errors, warnings, counts } = verifierDonnees(DATA);
  for (const w of warnings) console.log('  ? ' + w);
  for (const e of errors) fail(e);
  if (!errors.length) ok(`format correct (${Object.entries(counts).map(([k, v]) => `${k} : ${v}`).join(', ')})`);
}
{
  // The example logbooks of the demo mode (demo/), public: same format, and nothing private
  const { errors, counts } = verifierDonnees(join(SITE, 'demo'));
  for (const e of errors) fail('démo : ' + e);
  if (!errors.length) ok(`carnets de la démo au bon format (${Object.entries(counts).map(([k, v]) => `${k} : ${v}`).join(', ')})`);
}

// 2. A copy of the data, the test server and a hidden Chrome
const tmp = mkdtempSync(join(tmpdir(), 'carnet-test-'));
const copy = join(tmp, 'data');
// The travelers of the data folder (config.json), and their files
const TRAVELERS = existsSync(join(DATA, 'config.json')) ? JSON.parse(readFileSync(join(DATA, 'config.json'), 'utf8')).travelers || [] : [];
for (const f of ['config.json', 'album.json', 'a-venir.json', 'voyages.json', ...TRAVELERS.map(t => t.file)]) if (existsSync(join(DATA, f))) cpSync(join(DATA, f), join(copy, f));
// The list of the flights to complete with FlightAware, empty: the test adds one. Nothing is asked to FlightAware from here
writeFileSync(join(copy, 'recherches.json'), JSON.stringify({ schema: 1, flights: [] }, null, 2) + '\n');
const server = spawn('python3', ['-I', join(SITE, 'tests', 'fake_github.py'), SITE, copy, String(PORT)], { stdio: 'ignore' });
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${join(tmp, 'chrome')}`,
  '--no-first-run', '--no-default-browser-check',
  // SANS_CDN=1 : les serveurs publics de bibliothèques et de polices sont bloqués, pour prouver que le site n'en dépend pas
  ...(process.env.SANS_CDN ? ['--host-resolver-rules=MAP cdnjs.cloudflare.com 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP fonts.googleapis.com 127.0.0.1, MAP fonts.gstatic.com 127.0.0.1, MAP unpkg.com 127.0.0.1'] : []), '--window-size=1100,900', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
const stop = () => { try { chrome.kill(); } catch (e) {} try { server.kill(); } catch (e) {} try { rmSync(tmp, { recursive: true, force: true }); } catch (e) {} };

let ws, seq = 0;
const pending = new Map(), errors = [];
function send(method, params = {}) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
}
async function evaluate(expr, timeout = 120000) {
  const r = await Promise.race([send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }), sleep(timeout).then(() => ({ timeout: true }))]);
  if (r.timeout) throw new Error('délai dépassé');
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}

try {
  let target;
  for (let k = 0; k < 50 && !target; k++) {
    await sleep(200);
    try { target = (await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json()).find(t => t.type === 'page'); } catch (e) {}
  }
  if (!target) throw new Error('Chrome ne répond pas');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id).res(m.result || m); pending.delete(m.id); return; }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description?.split('\n').slice(0, 3).join(' ') || m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('console : ' + m.params.args.map(a => a.value ?? a.description ?? '').join(' '));
  };
  await send('Runtime.enable'); await send('Page.enable');
  // The test server must answer before the page opens: a page that fails to open is not tried again
  let up = false;
  for (let k = 0; k < 75 && !up; k++) { try { up = (await fetch(`http://127.0.0.1:${PORT}/version.txt`)).ok; } catch (e) {} if (!up) await sleep(200); }
  if (!up) throw new Error('le serveur de test ne répond pas');
  // Before the page: the test key, and the GitHub API sent to the test server
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('carnet_config', JSON.stringify({ branch: 'main', owner: 'test', repo: 'data', token: 'test-token' }));
    const _f = window.fetch; window.fetch = (u, o) => _f(typeof u === 'string' && u.startsWith('https://api.github.com') ? u.replace('https://api.github.com', '/__gh') : u, o);` });

  for (const book of TRAVELERS.map(t => t.id)) {
    console.log(`Carnet ${book}`);
    const before = errors.length;
    await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/#${book}/passport` });
    // Wait for the data
    let n = 0;
    for (let k = 0; k < 60 && !n; k++) { await sleep(500); try { n = await evaluate(`typeof flights !== 'undefined' && carnet === '${book}' ? flights.length : 0`); } catch (e) {} }
    n ? ok(`${n} vols chargés`) : fail('les vols ne se chargent pas');
    // The names go through the rules each time the logbook is read: a name of the list must come out unchanged
    const renamed = await evaluate(`Object.values(TYPE_NAMES).filter(t => aircraftName(t) !== t).map(t => t + ' → ' + aircraftName(t))`);
    renamed.length ? fail('types d\'avion renommés à la lecture : ' + renamed.join(', ')) : ok('types d\'avion : aucun nom changé à la lecture');
    try {
      const r = await evaluate(`(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const out = [];
        if (typeof pgcClose === 'function') pgcClose();
        for (const v of [...document.querySelectorAll('.nav-tab')].map(t => t.dataset.view)) {
          showView(v); await wait(700); if (typeof pgcClose === 'function') pgcClose();
          const el = document.getElementById('view-' + v) || document.querySelector('.view.active');
          out.push(v + ':' + (el ? el.innerText.trim().length : -1));
        }
        openRankPanel(); await wait(400); closeModal('stat-popup-modal');
        await openAlbum(); await wait(500); out.push('album:' + document.querySelectorAll('#stat-popup-body .al-trip').length);
        // « En grand dans le livre »: kept in the album, then taken off again
        const large = document.querySelector('[data-al-big]');
        if (large) {
          const saved = async on => { large.checked = on; await large.onchange(); return (await readDataFile('album.json')).doc.items.find(x => x.id === large.dataset.alBig)?.big === (on || undefined); }, was = large.checked;
          out.push('photo en grand:' + (await saved(!was) && await saved(was) ? 1 : 0));
        }
        // A large photo gets a second, larger copy for the book. « Originaux » gives one to a photo already there: it is recognized, its place and its
        // marks stay, and a photo from elsewhere is refused. Taking the photo off takes both files off
        const inAlbum = s => document.querySelector('#stat-popup-body ' + s), rest = JSON.stringify(album.items);
        if (inAlbum('[data-al-add]')) {
          const draw = async (name, seed) => {
            const c = document.createElement('canvas'), g = c.getContext('2d'); c.width = 3000; c.height = 2000;
            for (let k = 0; k < 60; k++) { g.fillStyle = 'hsl(' + (k * 47 * seed) % 360 + ' 60% ' + (20 + (k * 31 * seed) % 60) + '%)'; g.fillRect((k * 719 * seed) % 2800, (k * 433 * seed) % 1800, 500, 400); }
            return new File([await new Promise(r => c.toBlob(r, 'image/jpeg', 0.8))], name, { type: 'image/jpeg' });
          };
          const give = async (sel, ...list) => { const d = new DataTransfer(), i = inAlbum(sel); list.forEach(f => d.items.add(f)); i.files = d.files; await i.onchange(); };
          const pic = await draw('original.jpg', 1), there = p => ghFetch(ghUrl(p) + refQuery(), {}, true).then(r => r.arrayBuffer()).then(b => b.byteLength, () => 0);
          await give('[data-al-add]', pic);
          const x = album.items[album.items.length - 1], first = x.print; let good = x.w === 1600 && first?.w === 2600 && await there(first.path) > await there(x.path);
          delete x.print; x.big = true; const same = JSON.stringify(x); await saveAlbum('Essai');
          await give('.al-trip:has([data-al-id="' + x.id + '"]) [data-al-orig]', await draw('ailleurs.jpg', 7), pic);
          const saved = (await readDataFile('album.json')).doc.items.find(i => i.id === x.id), { print, ...others } = saved, said = document.getElementById('al-status').textContent;
          good = good && print?.w === 2600 && print.path !== first.path && await bookURL(saved) === mediaCache.get(print.path) && JSON.stringify(others) === same && said.includes('ailleurs.jpg') && !said.includes('original.jpg');
          const off = inAlbum('[data-al-del="' + x.id + '"]'); off.click(); await off.onclick(); await queue(() => 0);
          good = good && !await there(x.path) && !await there(print.path) && JSON.stringify(album.items) === rest;
          out.push('grande photo pour le livre:' + (good ? 1 : 0));
        }
        closeModal('stat-popup-modal');
        // Two short songs (one note each, 3 and 4 s) added together in the album: they follow each other in the recap and in its video
        const until = async t => { for (let k = 0; k < 100; k++) { if (t()) return true; await wait(100); } return false; };
        const note = (hz, sec) => {
          const n = 48000 * sec, d = new DataView(new ArrayBuffer(44 + n * 2)), txt = (o, s) => [...s].forEach((c, i) => d.setUint8(o + i, c.charCodeAt(0)));
          txt(0, 'RIFF'); d.setUint32(4, 36 + n * 2, true); txt(8, 'WAVEfmt '); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true);
          d.setUint32(24, 48000, true); d.setUint32(28, 96000, true); d.setUint16(32, 2, true); d.setUint16(34, 16, true); txt(36, 'data'); d.setUint32(40, n * 2, true);
          for (let i = 0; i < n; i++) d.setInt16(44 + i * 2, 12000 * Math.sin(2 * Math.PI * hz * i / 48000), true);
          return new File([d.buffer], hz + '.wav', { type: 'audio/wav' });
        };
        const mine = () => songsOf().filter(m => /^(440|880)[.]wav$/.test(m.name)).map(m => parseInt(m.name)).join('-');
        const click = async (sel, t) => { await until(() => !songsBusy); document.querySelector(sel).click(); if (sel.includes('del')) document.querySelector(sel).click(); return await until(() => !songsBusy && t()); };
        const before = songsOf().length, files = new DataTransfer();
        await openAlbum(); files.items.add(note(880, 4)); files.items.add(note(440, 3));
        const inp = document.querySelector('[data-al-song-add]'); inp.files = files.files; inp.onchange();
        let songs = await until(() => !songsBusy && mine() === '880-440') && songsOf().length === before + 2 && songsOf().slice(-1)[0].dur === 3;
        songs = await click('.al-songs li:last-child [data-al-song-move="-1"]', () => mine() === '440-880') && songs;
        const kept = (await readDataFile('album.json')).doc.music[carnet].map(m => m.name).slice(-2).join() === '440.wav,880.wav';
        out.push('chansons:' + (songs && kept ? 2 : 0)); closeModal('stat-popup-modal');
        for (const Y of recapYears()) {
          await openRecap(Y); await wait(300);
          if (RC) {
            const total = RC.slides.length; for (let i = 1; i < total; i++) { recapGo(i); await wait(150); } out.push('récap ' + Y + ':' + total);
            // Before the photos of each trip, its maps, under the title of its sheet: each box gets its drawing
            let maps = 0, names = true; const told = yearTrips(Y);
            for (const c of RC.R.chapters) {
              const i = RC.slides.findIndex(s => s.ways && s.ways.flights === c.flights), t = told.find(t => t.start === c.start && t.end === c.end);
              names = names && c.title === t.title && t.title === (sheets?.find(s => s.id === t.sheetId)?.title || t.title) && RC.slides[i + 1]?.media?.id === c.items[0].id;
              recapGo(i); const boxes = [...document.querySelectorAll('.rc-ways .j-map-box')];
              if (boxes.length === (t.sheetId && RC.slides[i].ways.spot ? 2 : 1) && await until(() => boxes.every(b => b.querySelector('path.trk, path.gc, .num, .ap')))) maps++;
            }
            recapGo(total - 1); out.push('au revoir:' + (/Takk for det gamle et à l'année prochaine/.test(document.querySelector('.rc-bye')?.textContent) ? document.querySelectorAll('.rc-bye svg path').length : 0));
            if (RC.R.chapters.length) out.push('cartes des voyages:' + (names && maps === RC.R.chapters.length ? maps : 0));
            // The film must go on by itself: after 12 s, it is past the first screens
            const heard = [], seen = setInterval(() => { if (RC?.audio && !RC.audio.paused && RC.songs[RC.song].name !== heard[heard.length - 1]) heard.push(RC.songs[RC.song].name); }, 100);
            recapFilm(); await wait(12000); clearInterval(seen); out.push('film:' + (RC.i >= 2 ? RC.i : 0));
            // One song, then the other, then the first again
            out.push('musique:' + (heard.join() === '440.wav,880.wav,440.wav' || heard.join() === '440.wav,880.wav,440.wav,880.wav' ? heard.length : 0));
            closeRecap();
          }
        }
        // The video maker: the first 3 screens must give a playable MP4 of the right length
        await openRecap(); await wait(300);
        const blob = await recapMakeFilm({ limit: 3, silent: true });
        closeRecap();
        if (blob) {
          const v = document.createElement('video'); v.muted = true; v.src = URL.createObjectURL(blob);
          const dur = await new Promise(r => { v.onloadedmetadata = () => r(v.duration); v.onerror = () => r(0); setTimeout(() => r(0), 5000); });
          out.push('vidéo:' + (dur > 10 ? dur.toFixed(1) + 's' : 0));
          // Its sound: the note heard at 1.5 s, 5 s and 8.5 s (counting how often the wave goes up through zero)
          const snd = await new OfflineAudioContext(1, 48000, 48000).decodeAudioData(await blob.arrayBuffer()), wave = snd.getChannelData(0);
          const hz = t => { let n = 0; for (let i = Math.round(t * snd.sampleRate), end = i + snd.sampleRate / 2; i < end; i++) if (wave[i] <= 0 && wave[i + 1] > 0) n++; return n * 2; };
          const near = (t, f) => Math.abs(hz(t) - f) < 15;
          out.push('son de la vidéo:' + (near(1.5, 440) && near(5, 880) && near(8.5, 440) ? 'les chansons se suivent' : 0));
        } else out.push('vidéo:0');
        // Taken out again, one by one: the list is as before, and their files are gone
        await openAlbum(); let left = true;
        for (let k = 1; k >= 0; k--) left = await click('.al-songs li:last-child [data-al-song-del]', () => songsOf().length === before + k) && left;
        await queue(async () => {}); const dir = await (await ghFetch(ghUrl('music'))).json().catch(() => []);
        out.push('chansons retirées:' + (left && dir.length === 0 ? 2 : 0)); closeModal('stat-popup-modal');
        // The book maker: its first 3 pages and its cover must give two PDFs, at CEWE's sizes (in mm)
        await openRecap(); await wait(300);
        const book = await recapMakeBook({ limit: 3, silent: true });
        // (a trip opens on a large photo facing its flights, then come its map on the spot and its photos; the same for a trip without a flight, or its way alone when it has no photo)
        // The order of the book: the title first, the traveller of the year last, CEWE's count, each trip whole, from a left page;
        // the flights, then the achievements with next year beside them, from a left page too. Checked with fewer and fewer photos
        // The copy of the data has no photo files: an empty picture stands for each one
        const realURL = mediaURL; mediaURL = async x => 'data:,' + [x.id, x.w, x.h, x.big ? 1 : 0].join('_');
        const is = (h, c) => h.includes('bk-page ' + c), RY = await recapFor(lastRecapYear()); let P;
        const order = P => {
          const at = c => P.map((h, i) => i).filter(i => is(P[i], c)), row = l => l.every((i, k) => !k || i === l[k - 1] + 1);
          const logs = at('bk-logpage'), news = [...at('bk-achpage'), ...at('bk-nextpage')];
          return P.length >= BOOK.minPages && (P.length - BOOK.minPages) % BOOK.step === 0 && is(P[0], 'bk-title') && is(P[P.length - 1], 'bk-closing')
            && at('bk-opener').every(i => i % 2 === 1 && (is(P[i], 'bk-opener bk-ground') || is(P[i], 'bk-opener bk-photo-open bk-ground') || is(P[i], 'bk-opener bk-photo-open') && is(P[i + 1], 'bk-tripflights')))
            && at('bk-tripflights').every(i => is(P[i - 1], 'bk-opener'))
            && at('bk-photos').every(i => ['bk-photos', 'bk-opener', 'bk-tripflights', 'bk-waypage'].some(c => is(P[i - 1], c))) && at('bk-waypage').every(i => ['bk-opener', 'bk-tripflights', 'bk-waypage'].some(c => is(P[i - 1], c)))
            && row(logs) && (logs.length === 1 || (logs.length % 2 === 0 && logs[0] % 2 === 1)) && at('bk-achpage').length > 0 && row(news) && news[0] % 2 === 1;
        };
        // Every photo once (those of the trips without a flight too), whole, inside its page, away from the others; one marked « En grand » is alone or the largest; the first one opens the trip
        const placed = (P, chapters) => {
          const pages = P.map(h => [...h.matchAll(/<img src="data:,([^_"]+)_([0-9]+)_([0-9]+)_([01])" alt="" style="left:([-0-9.]+)px;top:([-0-9.]+)px;width:([0-9.]+)px;height:([0-9.]+)px">/g)].map(m => ({ id: m[1], r: m[2] / m[3], big: +m[4], x: +m[5], y: +m[6], w: +m[7], h: +m[8] })));
          const want = [...chapters.map(c => c.items), ...ground].map(l => l.filter(x => x.kind === 'photo')), seen = pages.flat().map(p => p.id), firsts = P.flatMap((h, i) => (h.includes('bk-photo-open') ? [pages[i][0].id] : []));
          return want.flat().every(x => seen.filter(id => id === x.id).length === 1) && want.filter(l => l.length).every(l => firsts.includes(l[0].id))
            && pages.every(l => l.every(p => Math.abs(p.w - p.r * p.h) < 0.6 && p.x > -1 && p.y > -1 && p.x + p.w < 625 && p.y + p.h < 625
              && l.every(o => o === p || ((o.x > p.x + p.w - 1 || p.x > o.x + o.w - 1 || o.y > p.y + p.h - 1 || p.y > o.y + o.h - 1) && (!p.big || p.w * p.h > o.w * o.h)))));
        };
        const ground = (RY.ways?.ground || []).map(g => tripItems({ sheetId: g.id, start: g.start, end: g.end, keys: [] }).filter(isPicked)); let good = true;
        for (let k = 6; k >= 0; k--) {
          const chapters = RY.chapters.map((c, i) => ({ ...c, items: c.items.slice(0, Math.max(0, c.items.length - k * (i % 3 + 1))).map((x, j) => (k % 2 && (i + j) % 4 === 1 ? { ...x, big: true } : x)) }));
          P = await bookPages({ ...RY, chapters }); good = good && order(P) && placed(P, chapters);
        }
        mediaURL = realURL; const nPages = (await bookPages(RY)).length;   // the width of the spine depends on it
        out.push('pages du livre:' + (good ? P.length : 0));
        closeRecap();
        const mm = async b => [...new Set([...(await b.text()).matchAll(/MediaBox \\[0 0 ([\\d.]+) ([\\d.]+)/g)].map(m => (m[1] / 72 * 25.4).toFixed(1) + 'x' + (m[2] / 72 * 25.4).toFixed(1)))].join('/');
        const sizes = book ? await mm(book.pages) + ' ' + await mm(book.cover) : '', spine = 7 + 1.3 * Math.floor((nPages - 26) / 16);
        out.push('livre:' + (book && book.pages.size > 50000 && book.cover.size > 20000 && sizes === '208.0x211.0 ' + (440 + spine).toFixed(1) + 'x230.0' ? Math.round((book.pages.size + book.cover.size) / 1024) + 'Ko' : 0));
        return out;
      })()`);
      const empty = r.filter(x => /:(0|-1)$/.test(x) && !/album/.test(x));
      empty.length ? fail('vide : ' + empty.join(', ')) : ok('onglets, rang, album et récap : ' + r.join(' · '));
    } catch (e) { fail('parcours interrompu : ' + e.message); }
    // An upcoming flight: typed in the form, it changes no figure of the logbook; once past, "yes" puts it there. No weather request
    try {
      const bad = await evaluate(`(async () => {
        const until = async t => { for (let k = 0; k < 60; k++) { if (t()) return true; await new Promise(r => setTimeout(r, 100)); } return false; };
        const figures = () => JSON.stringify([logTotals(), flights.length, progression().points, countryInfo().visited.length, buildTrips().length]);
        const set = (id, v) => { $(id).value = v; $(id).dispatchEvent(new Event('input', { bubbles: true })); };
        const realWeather = weatherFor, bad = [], check = (t, m) => { if (!t) bad.push(m); }, file = async f => JSON.stringify((await readDataFile(f)).doc);
        weatherFor = async () => null;
        const before = figures(), n = flights.length, was = upcoming.map(u => u.id), book = await file(dataFile()), old = flights[flights.length - 1];
        openModal(); selectAirport('from', old.to); selectAirport('to', old.from); set('flight-date', addDays(todayISO(), 40)); set('sched-dep', '10:00'); set('sched-arr', '18:00');
        check($('modal-title').textContent === 'Vol à venir', 'le formulaire ne passe pas en « Vol à venir »');
        $('flight-form').requestSubmit(); await until(() => !$('flight-modal').classList.contains('open') && !saving);
        const u = upcoming.find(x => !was.includes(x.id));
        check(u && u.who.join() === carnet, 'le vol à venir n\\'est pas enregistré');
        check(figures() === before && await file(dataFile()) === book, 'un vol à venir change le carnet ou ses chiffres');
        check(/dans 40 jours/.test($('up-flights').innerHTML), 'le vol à venir ne s\\'affiche pas');
        if (u) {
          await changeUpcoming(list => list.map(x => x.id === u.id ? { ...x, date: addDays(todayISO(), -3) } : x), 'test'); renderUpcoming();
          check(document.querySelector('#up-passport [data-up-yes="' + u.id + '"]'), 'la question « Tu l\\'as pris ? » manque');
          await takeUpcoming(u.id, u.who); pgcClose();
          check(flights.length === n + 1 && !upcoming.some(x => x.id === u.id) && (await file(dataFile())) !== book, '« Oui » n\\'ajoute pas le vol au carnet');
          clearTimeout(searchTimer);
          const s = JSON.parse(await file('recherches.json')).flights.find(x => x.id === u.id), f = flights.find(x => x.id === s?.in[carnet]);
          check(f && f.date === s.date, '« Oui » ne demande pas la recherche FlightAware'); check(f && /Recherche en cours/.test(searchHTML(f)), 'la fiche ne montre pas la recherche FlightAware');
        }
        weatherFor = realWeather;
        // Someone named differently in each logbook: typed once, written with the right name everywhere
        const doc = travelersDoc;
        setTravelers({ travelers: [{ id: 'a', name: 'Léa', file: 'a.json' }, { id: 'b', name: 'Thomas', file: 'b.json', aka: 'Papa' }], people: [{ a: 'Maman', b: 'Anna' }] });
        for (const typed of ['Maman, Papa, Zoé', 'Léa, anna, Zoé', 'Maman, Anna, Zoé']) {
          const x = { who: ['a', 'b'], coTravelers: typed }, got = ['a', 'b'].map(id => upMates(x, id).join()).join(' / ');
          check(got === 'Papa,Maman,Zoé / Léa,Anna,Zoé', 'compagnons mal nommés dans un carnet : ' + typed + ' donne ' + got);
        }
        setTravelers(doc);
        return bad;
      })()`);
      bad.length ? bad.forEach(m => fail('vols à venir : ' + m)) : ok('vol à venir : saisi sans compter, puis ajouté au carnet une fois confirmé');
    } catch (e) { fail('vols à venir : ' + e.message); }
    // A trip without a flight: typed, completed with a stop and a comment, changed, then removed. No figure moves; the city search is imitated
    try {
      const bad = await evaluate(`(async () => {
        if (!sheets) return null;
        const until = async t => { for (let k = 0; k < 80; k++) { if (t()) return true; await new Promise(r => setTimeout(r, 100)); } return false; };
        const figures = () => JSON.stringify([logTotals(), flights.length, progression().points, countryInfo().visited.length, buildTrips().length]);
        const set = (id, v) => { $(id).value = v; $(id).dispatchEvent(new Event('input', { bubbles: true })); };
        const set2 = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, closed = m => until(() => !$(m).classList.contains('open') && !sheetSaving), bad = [], check = (t, m) => { if (!t) bad.push(m); };
        const file = async f => JSON.stringify((await readDataFile(f)).doc), realFetch = window.fetch, realConfirm = window.confirm, asked = [];
        // The place search and the map service answer from here: what is sent to them is checked, and nothing leaves the test
        const sent = { photon: [], plan: [] }, json = x => Promise.resolve(new Response(JSON.stringify(x))); let planDown = true;
        const spots = [{ properties: { name: 'Musée d\\'essai', osm_value: 'museum', city: 'Testville' }, geometry: { coordinates: [11.66, 58.125] } }, { properties: { name: 'Trop loin', osm_value: 'restaurant' }, geometry: { coordinates: [12.1, 58.2] } }];
        const ways = [{ type: 'way', tags: { highway: 'primary', name: 'Rue' }, geometry: [{ lat: 58.1, lon: 11.6 }, { lat: 58.15, lon: 11.7 }] }, { type: 'way', tags: { natural: 'coastline' }, geometry: [{ lat: 58, lon: 11.664 }, { lat: 58.3, lon: 11.664 }] }];
        window.fetch = (u, o) => String(u).startsWith(PHOTON) ? (sent.photon.push(String(u)), json({ features: /Restaurant/.test(u) ? [] : spots })) : String(u).startsWith(PLAN_API) ? (sent.plan.push(String(o.body)), planDown ? Promise.resolve(new Response('', { status: 504 })) : json({ elements: ways })) : String(u).startsWith(GEO) ? (asked.push(String(u)), Promise.resolve(new Response(JSON.stringify({ results: [{ name: 'Testville', latitude: /name=D/.test(u) ? 48 : 58.123456, longitude: 11.654321, country_code: 'SE', country: 'Suède', admin1: 'Test' }] })))) : realFetch(u, o);
        window.confirm = () => true;
        const before = figures(), start = await file(SHEET_FILE), book = await file(dataFile()), was = sheets.map(t => t.id), find = async id => { await searchPlace(id); $(id + '-list').querySelector('button')?.click(); };
        showView('journal');
        $('journal-add').click(); set('trip-title', 'Essai <b>automatique</b>'); set('trip-start', '2019-03-01'); set('trip-end', '2019-03-04'); set('trip-with', 'des amis');
        set('trip-from', '12 rue du Test'); await searchPlace('trip-from'); check(!asked.length, 'une adresse part vers la recherche de villes');
        set('trip-from', 'Départville'); check(!asked.length, 'la recherche part pendant la frappe'); await find('trip-from');
        check(asked.length === 1 && !asked[0].includes('amis'), 'la recherche de villes n\\'envoie pas seulement la ville');
        $('trip-form').requestSubmit(); check(await closed('trip-modal'), 'le voyage ne s\\'enregistre pas');
        const id = sheets.find(t => !was.includes(t.id))?.id, trip = () => sheets.find(t => t.id === id), card = () => document.querySelector('#journal .j-trip[data-trip="v' + id + '"]');
        check(trip()?.from?.at && trip().people[carnet].join() === 'des amis' && card()?.open, 'le voyage enregistré n\\'est pas complet ou pas affiché');
        if (id) {
          card().querySelector('.j-add button').click(); set('stop-place', 'Testville'); await find('stop-place'); $('stop-stay').value = 'friends'; stopStayChanged(); set('stop-stay-name', 'Nom privé');
          addMomentRow(); $('stop-moments').querySelector('input[type=text]').value = 'Une activité';
          $('stop-form').requestSubmit(); check(await closed('stop-modal'), 'l\\'étape ne s\\'enregistre pas');
          const s = trip().stops[0];
          check(s && s.at.join() === '58.12,11.65' && !s.stay.name && s.moments.length === 1, 'chez des amis : la position ou le nom ne sont pas réduits');
          await saveTripNote(trip(), s, carnet, 'Un commentaire'); renderJournal();
          card().querySelector('.j-stop [data-stop-edit]').click(); set('stop-place', 'Autreville'); $('stop-form').requestSubmit(); await closed('stop-modal');
          check(trip().stops[0].place === 'Autreville' && !trip().stops[0].at && trip().stops[0].notes[carnet] === 'Un commentaire', 'modifier une étape perd le commentaire ou garde l\\'ancienne position');
          check(/Autreville/.test(card().innerHTML) && !/<b>automatique/.test(card().innerHTML), 'la carte du voyage est fausse');
          card().querySelector('.j-stop [data-stop-edit]').click(); addMomentRow(); addMomentRow();
          const rows = () => momentRows(), said = () => rows().map(r => r.querySelector('input[type=text]').value).join(), put = (r, d, w) => { r.querySelector('input[type=date]').value = d; r.querySelector('input[type=text]').value = w; };
          put(rows()[1], '2019-03-03', 'Le 3'); put(rows()[2], '2019-03-02', 'Le 2'); sortMomentRows();
          check(said() === 'Une activité,Le 2,Le 3' && rows()[1].querySelector('[data-moment-move="1"]').disabled, 'les activités ne se classent pas par date');
          rows()[0].querySelector('[data-moment-move="1"]').click(); check(said() === 'Le 2,Une activité,Le 3', 'la flèche ne déplace pas une activité sans date');
          $('stop-form').requestSubmit(); await closed('stop-modal');
          check(trip().stops[0].moments.map(m => m.what).join() === 'Le 2,Une activité,Le 3', 'l\\'ordre des activités n\\'est pas enregistré');
          // « Placer sur la carte »: an activity and the hotel, the plan of the town, and what leaves the browser
          const edit = () => { card().querySelector('.j-stop [data-stop-edit]').click(); return $('stop-modal'); }, press = (box, what) => box.querySelector('[data-spot-do="' + what + '"]').click(), row = () => rows()[0].querySelector('.spot'), bed = $('stop-stay-spot');
          const seek = async (box, name) => { press(box, 'open'); if (name) box.querySelector('[data-spot-find]').value = name; press(box, 'find'); return until(() => !/Recherche…/.test(box.querySelector('.form-hint').textContent)); };
          const save = async () => { $('stop-form').requestSubmit(); return await closed('stop-modal') && until(() => !planning.size); }, stop = () => trip().stops[0], drawn = () => [...card().querySelectorAll('.j-map[data-map=plan] svg text.name')].map(x => x.textContent).join();
          edit(); check(bed.hidden, 'un logement privé peut être cherché'); await seek(row(), 'Musée d\\'essai'); check(!sent.photon.length && /ville/.test(row().textContent), 'la recherche part sans la position de la ville');
          set('stop-place', 'Testville'); await find('stop-place'); $('stop-stay').value = 'hotel'; stopStayChanged(); set('stop-stay-name', 'Hôtel Essai Testville'); check(!bed.hidden, 'pas de bouton pour un hôtel');
          press(row(), 'close'); await seek(row(), '12 rue du Test'); check(!sent.photon.length, 'une adresse part vers la recherche de lieux');
          press(row(), 'close'); await seek(row(), 'Musée d\\'essai'); const q = new URL(sent.photon[0] || PHOTON).searchParams;
          check(sent.photon.length === 1 && [...q.keys()].sort().join() === 'bbox,lang,lat,limit,lon,q' && q.get('q') === 'Musée d\\'essai' && q.get('lat') === '58.1' && q.get('lon') === '11.7', 'la recherche de lieux n\\'envoie pas seulement le nom et la zone');
          check(row().querySelectorAll('[data-spot-pick]').length === 2, 'les lieux trouvés ne s\\'affichent pas'); momentText(rows()[0]).value = 'Une activité dont le texte est bien trop long'; row().querySelector('[data-spot-pick]').click(); check(row().querySelector('[data-spot-name]').value === 'Musée d\\'essai', 'un texte trop long va sur la carte');
          press(row(), 'drop'); await seek(row(), 'Musée d\\'essai'); set2(momentText(rows()[0]), 'Visite courte'); row().querySelector('[data-spot-pick]').click(); check(row().querySelector('[data-spot-name]').value === 'Visite courte', 'la carte ne reprend pas le texte de l\\'activité');
          set2(momentText(rows()[0]), 'Visite du soir'); check(row().querySelector('[data-spot-name]').value === 'Visite du soir', 'le nom sur la carte ne suit pas le texte'); row().querySelector('[data-spot-name]').value = 'Le musée';
          set2(momentText(rows()[0]), 'Le 2'); check(row().querySelector('[data-spot-name]').value === 'Le musée', 'un nom choisi à la main est remplacé');
          await seek(bed); bed.querySelector('[data-spot-pick]').click(); await save();
          check(stop().moments[0].spot?.name === 'Le musée' && stop().moments[0].spot.at.join() === '58.125,11.66' && stop().stay.at && !stop().moments[1].spot, 'les lieux placés ne sont pas enregistrés');
          check(!stop().plan && card().querySelector('[data-plan-new]'), 'sans réponse du service de cartes, l\\'étape ou le bouton du plan manque');
          planDown = false; card().querySelector('[data-plan-new]').click(); await until(() => stop().plan && !planning.size); await until(() => drawn()); const body = decodeURIComponent(sent.plan.join().replace(/\\+/g, ' '));
          check(stop().plan?.streets.length === 1 && stop().plan.water.length === 1 && drawn() === 'Le musée,Hôtel Essai' || drawn() === 'Le musée · Hôtel Essai', 'le plan de la ville n\\'est pas dessiné : ' + drawn());
          check(!/essai|musée|testville/i.test(body), 'la demande du plan contient un nom');
          const say = () => stop().moments[0].note, more = what => rows()[0].querySelector('[data-note-field="' + what + '"]').click(), field = () => rows()[0].querySelector('[data-moment-note]');
          edit(); more('open'); field().value = 'Sous la pluie'; await save(); check(say() === 'Sous la pluie' && /Sous la pluie/.test(card().innerHTML), 'la précision d\\'une activité n\\'est pas enregistrée');
          edit(); check(field().value === 'Sous la pluie', 'la précision n\\'est pas dans le formulaire'); field().value = 'Au soleil'; await save(); check(say() === 'Au soleil', 'la précision ne se change pas');
          edit(); more('drop'); await save(); check(!say() && !/Au soleil/.test(card().innerHTML), 'la précision ne se retire pas');
          const calls = sent.plan.length; edit(); await save(); check(stop().moments[0].spot?.name === 'Le musée' && stop().stay.at && stop().plan && sent.plan.length === calls, 'enregistrer sans rien changer perd un lieu ou refait le plan');
          edit(); set('stop-stay-name', 'Autre hôtel'); await save(); check(!stop().stay.at && stop().moments[0].spot, 'un autre hôtel garde la position de l\\'ancien');
          edit(); press(row(), 'drop'); await save(); check(!stop().moments[0].spot && !card().querySelector('.j-map[data-map=plan]'), 'un lieu retiré reste sur la carte');
          edit(); await seek(row(), 'Restaurant Trop loin'); check(sent.photon.slice(-2).map(u => new URL(u).searchParams.get('q')).join() === 'Restaurant Trop loin,Trop loin', 'un restaurant introuvable n\\'est pas cherché par son seul nom'); row().querySelectorAll('[data-spot-pick]')[1].click(); await save(); const near = () => [...card().querySelectorAll('.j-map[data-map=around] svg text.name')].map(x => x.textContent).join();
          await until(near); check(stop().around && !card().querySelector('.j-map[data-map=plan]') && near() === 'Testville,Le 2' && !wayPlaces(trip()).length, 'un lieu hors de la ville n\\'est pas sur la carte des alentours : ' + near());
          const main = roadMapData(trip()).marks.map(m => m.name).join(); check(!/Le 2/.test(main) && !wayPlaces({ ...trip(), points: [{ name: 'Repère', at: stop().moments[0].spot.at }] }).length, 'une activité est sur la carte principale : ' + main);
          check(!/essai|loin|testville|le 2/i.test(decodeURIComponent(sent.plan.join()).replace(/\\+/g, ' ')), 'la demande des alentours contient un nom');
          edit(); await seek(bed); bed.querySelector('[data-spot-pick]').click(); await save(); await until(() => /Autre/.test(near())); check(near() === 'Testville · Autre hôtel,Le 2' && !card().querySelector('.j-map[data-map=plan]'), 'l\\'hôtel seul n\\'est pas sur la carte des alentours : ' + near());
          edit(); await seek(rows()[1].querySelector('.spot'), 'Musée'); rows()[1].querySelector('[data-spot-pick]').click(); await save(); await until(() => /Une/.test(drawn())); check(/Une activité/.test(drawn()) && /Autre hôtel/.test(drawn()) && near() === 'Testville,Le 2', 'la ville et ses alentours n\\'ont pas chacun leur carte : ' + drawn() + ' / ' + near());
          check(figures() === before && await file(dataFile()) === book, 'un voyage sans vol change le carnet ou ses chiffres');
          // A photo of a trip without a flight: in the album and beside its map in the book, never in the recap; the sheet stays while it has one
          const photo = { id: 'essai', path: 'photos/album/essai.jpg', kind: 'photo', w: 4, h: 3, carnet, pick: {}, role: {}, trip: { start: trip().start, end: trip().end, keys: [], sheet: id } }, realMedia = mediaURL; album.items.push(photo);
          const g = groundTrips(2019).find(t => t.sheetId === id), RY = recapData(lastRecapYear()), ways = recapWays(2019); mediaURL = async () => 'data:,';
          check(g && albumTrips(2019).some(t => t.sheetId === id) && tripItems(g).length === 1 && !yearTrips(2019).some(t => tripItems(t).includes(photo)), 'la photo d\\'un voyage sans vol est mal rattachée');
          const sixMore = Array.from({ length: 6 }, (_, i) => ({ ...photo, id: 'essai' + i, h: i % 2 ? 3 : 6, pick: { [carnet]: i < 5 } })); album.items.push(...sixMore);
          const pages = await bookPages({ ...RY, ways: { maps: [], ground: ways.ground } }), at = pages.findIndex(h => h.includes('bk-ground') && h.includes('Essai')); mediaURL = realMedia;
          check(fineCoasts?.length > 1000 && fineCoasts.every(r => r.length > 3 && r.every(([x, y]) => Math.abs(x) <= 180.01 && Math.abs(y) <= 90)), 'les côtes fines du livre (coasts.js) ne sont pas lues');
          check(at > 0 && at % 2 === 1 && pages[at].includes('bk-photo-open') && pages[at + 1].includes('bk-waypage') && pages[at + (pages[at + 2].includes('bk-waypage') ? 3 : 2)].includes('bk-photos') && !pages.join('').includes('<b>automatique</b>'), 'le voyage sans vol manque dans le livre');
          check(pages.filter(h => (h.includes('bk-page bk-photos') || h.includes('bk-photo-open')) && h.includes('Essai')).join('').split('<img').length - 1 === 6, 'le livre ne prend pas toutes les photos cochées d\\'un voyage sans vol, ou en prend une décochée');
          const paper = document.createElement('div'); paper.className = 'bk-stage'; paper.innerHTML = pages[at + 1]; document.body.append(paper); bookPrep(paper.firstElementChild);
          check([...paper.querySelectorAll('.bk-way .name')].some(n => n.style.paintOrder.startsWith('stroke')), 'les noms de la carte seraient cachés par leur contour dans le PDF');
          check([...paper.querySelectorAll('.bk-way .num-t')].every(n => n.style.fontSize === '12px'), 'les numéros de la carte sortiraient de leur boîte dans le PDF'); paper.remove();
          album.items = album.items.filter(x => x !== photo && !sixMore.includes(x));
          // « + Photos »: added from the trip, shown there, and removed before the trip can go
          await loadAlbum(); const kept = JSON.stringify(album.items), strip = () => card().querySelectorAll('.j-photos img').length, boxed = $('stat-popup-body');
          const pic = await new Promise(r => { const c = document.createElement('canvas'); c.width = 40; c.height = 30; c.getContext('2d').fillRect(0, 0, 20, 20); c.toBlob(r, 'image/jpeg'); });
          card().querySelector('[data-trip-album]').click(); await until(() => boxed.querySelector('[data-al-add]')); check(boxed.querySelectorAll('.al-trip').length === 1 && !boxed.querySelector('.al-music'), 'l\\'album ne s\\'ouvre pas sur le seul voyage');
          const give = async (...files) => { const d = new DataTransfer(); files.forEach(x => d.items.add(x)); const i = boxed.querySelector('[data-al-add]'); i.files = d.files; await i.onchange(); };
          await give(new File([pic], 'un.jpg', { type: 'image/jpeg' }), new File(['x'], 'film.mp4', { type: 'video/mp4' }), new File([pic], 'deux.jpg', { type: 'image/jpeg' }));
          const mine = () => album.items.filter(x => x.trip.sheet === id); check(mine().length === 2 && mine().every(x => x.kind === 'photo' && !x.trip.keys.length) && JSON.parse(await file(ALBUM_FILE)).items.length === album.items.length, 'les photos ne sont pas enregistrées');
          check(!boxed.querySelector('[data-al-pick],[data-al-big],[data-al-role]') && !/livre|récap|vidéo/i.test(boxed.textContent), 'une photo d\\'avant 2026 parle du livre ou du récap');
          await until(() => strip() === 2); check(strip() === 2, 'les photos ne sont pas dans le voyage : ' + strip());
          closeModal('stat-popup-modal'); openTripForm(id); await deleteTripSheet(); check(trip(), 'un voyage est supprimé avec ses photos'); closeModal('trip-modal');
          card().querySelector('[data-trip-album]').click(); await until(() => boxed.querySelector('[data-al-del]'));
          for (let n = 2; n; n--) { const b = boxed.querySelector('[data-al-del]'); b.click(); await b.onclick(); }
          await until(() => !strip()); check(!strip() && card().querySelector('.j-photos').hidden && JSON.stringify(album.items) === kept, 'les photos retirées restent'); closeModal('stat-popup-modal');
          openTripForm(id); await deleteTripSheet(); await closed('trip-modal');
        }
        check(await file(SHEET_FILE) === start, 'le fichier des voyages n\\'est pas revenu à son état de départ');
        window.fetch = realFetch; window.confirm = realConfirm;
        return bad;
      })()`);
      if (bad) bad.length ? bad.forEach(m => fail('voyage sans vol : ' + m)) : ok('voyage sans vol : saisi, complété, modifié et supprimé, sans changer un chiffre');
    } catch (e) { fail('voyage sans vol : ' + e.message); }
    // A trip with flights from before the recaps: told from its card, shared with the other logbook, with a stop and a photo, then back to its flights alone
    try {
      const bad = await evaluate(`(async () => {
        const old = sheets && journalTrips().find(t => !t.sheet && tripDates(t) && t.end < RECAP_FROM + '-' && keysOf(t).length);
        if (!old) return null;
        const until = async t => { for (let k = 0; k < 80; k++) { if (t()) return true; await new Promise(r => setTimeout(r, 100)); } return false; };
        const bad = [], check = (t, m) => { if (!t) bad.push(m); }, file = async f => JSON.stringify((await readDataFile(f)).doc), saved = () => until(() => !$('trip-modal').classList.contains('open') && !$('stop-modal').classList.contains('open') && !sheetSaving);
        const figures = () => JSON.stringify([logTotals(), flights.length, progression().points, buildTrips().length]), realConfirm = window.confirm; window.confirm = () => true;
        const key = tripKey(old), keys = keysOf(old), now = () => journalTrips().find(t => tripKey(t) === key), card = () => document.querySelector('#journal .j-trip[data-trip="' + CSS.escape(key) + '"]'), boxed = $('stat-popup-body');
        const before = figures(), start = await file(SHEET_FILE), book = await file(dataFile()), open = async sel => { card().querySelector(sel).click(); return until(() => $('trip-modal').classList.contains('open')); };
        showView('journal'); card().open = true; card().scrollIntoView();   // its photos load near the screen
        check(journalTrips().every(t => !!document.querySelector('#journal .j-trip[data-trip="' + CSS.escape(tripKey(t)) + '"] [data-trip-tell],#journal .j-trip[data-trip="' + CSS.escape(tripKey(t)) + '"] [data-stop-edit]') === !!(t.sheet || keysOf(t).length)), 'un voyage avec des dates ne peut pas être raconté');
        check(await open('[data-trip-tell]') && $('trip-start').value === tripDates(old)[0] && $('trip-end').value === tripDates(old)[1] && $('trip-by-wrap').hidden && $('trip-from-wrap').hidden, 'le formulaire ne reprend pas les dates des vols');
        $('trip-start').value = '2099-01-01'; $('trip-end').value = '2099-01-02'; $('trip-form').requestSubmit(); check($('trip-modal').classList.contains('open') && !sheetSaving, 'des dates sans les vols sont acceptées');
        [$('trip-start').value, $('trip-end').value] = tripDates(old); $('trip-title').value = 'Essai <b>ancien</b>'; $('trip-story').value = 'Un récit'; $('trip-with').value = 'des amis';
        const others = upTicked('trip-who'), all = []; for (const x of otherCarnets()) { const log = new Set((await otherLogRead(x)).map(flightKeyOf)); if (keys.every(k => log.has(k)) && !sheets.some(s => s.people[x] && s.keys.some(k => keys.includes(k)))) all.push(x); }
        check(others.join() === all.join(), 'le voyage n\\'est pas proposé aux bons carnets : ' + others);
        $('trip-form').requestSubmit(); check(await saved(), 'le voyage ne s\\'enregistre pas'); const s = () => now()?.sheet;
        check(s() && s().keys.join() === keys.join() && s().people[carnet].includes('des amis') && others.every(x => s().people[x]) && /Un récit/.test(card().innerHTML) && !/<b>ancien/.test(card().innerHTML), 'la fiche du voyage est incomplète ou mal affichée');
        if (s()) {
          card().querySelector('.j-add [data-stop-edit]').click(); $('stop-place').value = 'Testville'; $('stop-form').requestSubmit(); await saved(); await saveTripNote(s(), null, carnet, 'Un commentaire');
          check(s().stops.length === 1 && s().stops[0].from === tripDates(old)[0], 'l\\'étape d\\'un ancien voyage ne s\\'enregistre pas'); renderJournal();
          const told = await file(SHEET_FILE); await open('[data-trip-edit]'); check($('trip-with').value === 'des amis' && $('trip-story').value === 'Un récit', 'le formulaire ne reprend pas la fiche'); $('trip-form').requestSubmit(); await saved();
          check(await file(SHEET_FILE) === told, 'enregistrer sans rien changer modifie la fiche');
          // Its photo: tied to the flights, so that it stays when the sheet goes
          await loadAlbum(); const kept = JSON.stringify(album.items), strip = () => card().querySelectorAll('.j-photos img').length;
          const pic = await new Promise(r => { const c = document.createElement('canvas'); c.width = 40; c.height = 30; c.getContext('2d').fillRect(0, 0, 20, 20); c.toBlob(r, 'image/jpeg'); });
          card().querySelector('[data-trip-album]').click(); await until(() => boxed.querySelector('[data-al-add]'));
          const d = new DataTransfer(), add = boxed.querySelector('[data-al-add]'); d.items.add(new File([pic], 'un.jpg', { type: 'image/jpeg' })); d.items.add(new File(['x'], 'film.mp4', { type: 'video/mp4' })); add.files = d.files; await add.onchange();
          const mine = album.items.slice(JSON.parse(kept).length); check(mine.length === 1 && mine[0].trip.keys.join() === keys.join() && !mine[0].trip.sheet && boxed.querySelectorAll('.al-trip').length === 1 && !/livre|récap|vidéo/i.test(boxed.textContent), 'la photo d\\'un ancien voyage est mal enregistrée');
          check(await until(() => strip() === 1), 'la photo n\\'est pas dans le voyage'); closeModal('stat-popup-modal');
          await open('[data-trip-edit]'); await deleteTripSheet(); await saved(); check(!s() && card().querySelector('[data-trip-tell]') && await until(() => strip() === 1), 'retirer la fiche ne rend pas le voyage à ses vols, avec sa photo');
          card().querySelector('[data-trip-album]').click(); await until(() => boxed.querySelector('[data-al-del]')); const b = boxed.querySelector('[data-al-del]'); b.click(); await b.onclick();
          check(await until(() => !strip()) && JSON.stringify(album.items) === kept, 'la photo retirée reste'); closeModal('stat-popup-modal');
        }
        check(figures() === before && await file(dataFile()) === book && await file(SHEET_FILE) === start, 'raconter un ancien voyage change les vols, les chiffres ou les autres voyages');
        window.confirm = realConfirm;
        return bad;
      })()`);
      if (bad) bad.length ? bad.forEach(m => fail('ancien voyage : ' + m)) : ok('ancien voyage avec vols : raconté, partagé, illustré puis rendu à ses vols, sans changer un chiffre');
    } catch (e) { fail('ancien voyage : ' + e.message); }
    try {
      // The maps of the told trips, at three widths: drawn without an error, and every place of a town map has its name
      const r = await evaluate(`(() => {
        const bad = []; let n = 0;
        const draw = (title, data, names) => { n++; for (const W of [286, 356, 480]) {
          const svg = tripMapSVG(data, W, 380, '');
          if (/NaN|Infinity|undefined/.test(svg)) bad.push(title + ' : position impossible en largeur ' + W);
          for (const name of names) if (!svg.includes(esc(name))) bad.push(title + ' : ' + name + ' manque en largeur ' + W);
        } };
        for (const s of (sheets || []).filter(s => s.people[carnet])) {
          if (hasRoadMap(s)) draw(s.title, roadMapData(s), []);
          for (const x of s.stops) if (x.plan) draw(s.title + ', ' + x.place, townMapData(s, x), townMarks(s, x).map(m => m.name));
          for (const x of s.stops) if (x.around) draw(s.title + ', autour, ' + x.place, aroundMapData(s, x), [x.place, ...aroundMarks(s, x).map(m => m.name)]);
        }
        return { n, bad };
      })()`);
      if (r?.n) r.bad.length ? r.bad.forEach(m => fail('carte de voyage, ' + m)) : ok(`${r.n} cartes de voyage dessinées, tous les lieux des villes nommés`);
    } catch (e) { fail('cartes des voyages : ' + e.message); }
    const mine = errors.slice(before);
    mine.length ? mine.forEach(e => fail('erreur JavaScript : ' + e)) : ok('aucune erreur JavaScript');
  }
} catch (e) { fail(e.message); }
finally { try { ws?.close(); } catch (e) {} stop(); }

console.log(problems.length ? `\n${problems.length} problème(s).` : '\nTout est bon.');
process.exit(problems.length ? 1 : 0);
