// Films the demo in action for the home page (img/accueil/*.mp4 and a still .jpg each): invented logbooks only.
//   node demo/clips.mjs [name ...]        (default: every clip)
// Each clip is a short silent loop: Chrome shows the demo, the screen is recorded (screencast), then encoded
// as H.264 MP4 in Chrome itself (WebCodecs and lib/mp4-muxer.js). Needs Google Chrome and Python 3.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(SITE, 'img', 'accueil');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 8940 + Math.floor(Math.random() * 40), DEBUG = PORT + 300, FPS = 25;
const sleep = ms => new Promise(r => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });

const DESK = { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false, out: [1280, 800], bitrate: 1100000 };
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, out: [586, 1266], bitrate: 900000 };

// Helpers available in the page during a scene
const HELPERS = `
  window.__sl = ms => new Promise(r => setTimeout(r, ms));
  // Chrome sends a picture only when the screen changes: a tiny, invisible animation keeps the pictures coming
  { const k = document.createElement('div'); k.style.cssText = 'position:fixed;left:0;bottom:0;width:2px;height:2px;z-index:2147483647;pointer-events:none;background:rgba(0,0,0,.004);animation:__kp .2s steps(2) infinite';
    const st = document.createElement('style'); st.textContent = '@keyframes __kp{to{background:rgba(0,0,0,.008)}}'; document.head.appendChild(st); document.body.appendChild(k); }
  window.__type = async (id, text, ms = 120) => { const el = document.getElementById(id); el.focus(); for (const ch of text) { el.value += ch; el.dispatchEvent(new Event('input', { bubbles: true })); await __sl(ms); } };
  window.__pickFirst = async list => { await __sl(350); document.querySelector('#' + list + ' .autocomplete-item')?.click(); };
  window.__scroll = (to, ms, el = document.scrollingElement) => new Promise(r => { const from = el.scrollTop, t0 = performance.now();
    const step = now => { const p = Math.min(1, (now - t0) / ms), e = p < .5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2; el.scrollTop = from + (to - from) * e; p < 1 ? requestAnimationFrame(step) : r(); }; requestAnimationFrame(step); });
  1`;

// The scenes: where to open, then what happens while the screen is recorded
const SCENES = {
  carte: { size: DESK, route: 'thomas/carte', wait: 4500, play: `(async () => {
    await __sl(1800);
    for (const y of ['2024', '2025', '2026', '']) { document.querySelector('[data-map-year="' + y + '"]').click(); await __sl(2100); }
  })()` },
  ajout: { size: DESK, route: 'thomas/vols', wait: 1500, play: `(async () => {
    openModal(); await __sl(900);
    await __type('from-input', 'Lyon'); await __pickFirst('from-list'); await __sl(300);
    await __type('to-input', 'Montr'); await __pickFirst('to-list'); await __sl(300);
    const d = document.getElementById('flight-date'); d.value = '2026-04-11'; d.dispatchEvent(new Event('change', { bubbles: true })); await __sl(500);
    await __type('flight-number', 'AF346', 150); await __sl(300);
    await __type('airline', 'Air France', 90); await __sl(500);
    await __scroll(420, 1400, document.querySelector('#flight-modal .modal')); await __sl(1500);
  })()` },
  journal: { size: DESK, route: 'thomas/journal', wait: 1500, play: `(async () => {
    await __sl(700);
    const trips = [...document.querySelectorAll('#journal .j-trip')];
    trips[3]?.scrollIntoView({ block: 'center' }); window.scrollBy(0, -260); await __sl(200);
    await __scroll(scrollY + 300, 1800); trips[3]?.setAttribute('open', ''); await __sl(1600);
    await __scroll(scrollY + 700, 2600); await __sl(900);
  })()` },
  recap: { size: PHONE, route: 'thomas/passeport', wait: 1500,
    prep: `(async () => { await openRecap(2026); await new Promise(r => setTimeout(r, 2500)); })()`,
    play: `(async () => { recapFilm(); await __sl(14000); })()` },
  carnets: { size: PHONE, route: 'thomas/passeport', wait: 1500,
    prep: `(async () => { await switchCarnet('lea'); await new Promise(r => setTimeout(r, 1200)); await switchCarnet('thomas'); await new Promise(r => setTimeout(r, 1200)); renderAll(); showView('passport'); window.scrollTo(0, 0); await new Promise(r => setTimeout(r, 800)); })()`,
    play: `(async () => {
    await __sl(1300); document.querySelector('#who [data-carnet="lea"]').click(); await __sl(2200);
    await __scroll(520, 1500); await __sl(900); await __scroll(0, 900);
    document.querySelector('#who [data-carnet="thomas"]').click(); await __sl(1800);
  })()` },
  succes: { size: DESK, route: 'thomas/succes', wait: 1800, play: `(async () => {
    await __sl(800); await __scroll(900, 3500); await __sl(900); await __scroll(1700, 2600); await __sl(900);
  })()` }
};

const server = spawn('python3', ['-I', '-m', 'http.server', String(PORT), '--bind', '127.0.0.1', '--directory', SITE], { stdio: 'ignore' });
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'clips-'))}`,
  '--no-first-run', '--hide-scrollbars', '--enable-unsafe-swiftshader', 'about:blank'], { stdio: 'ignore' });
let ws, id = 0; const pending = {}; let frames = [];
const send = (method, params = {}) => new Promise(r => { const i = ++id; pending[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async expr => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'erreur');
  return r.result?.result?.value;
};

async function record(name, sc) {
  const { size } = sc;
  await send('Emulation.setDeviceMetricsOverride', size);
  await send('Page.navigate', { url: 'about:blank' }); await sleep(200);
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/?demo=1#${sc.route}` });
  for (let k = 0; k < 60; k++) { await sleep(250); try { if (await ev(`typeof flights !== 'undefined' && flights.length > 0`)) break; } catch (e) {} }
  await sleep(sc.wait);
  if (sc.prep) await ev(sc.prep);   // e.g. load both logbooks once, so switching is instant on film
  await ev(`document.getElementById('demo-bar')?.remove(); document.getElementById('sync-status').style.visibility = 'hidden';
    if (typeof pgcClose === 'function') pgcClose(); document.querySelectorAll('.pgc-overlay').forEach(e => e.remove()); window.scrollTo(0, 0); 1`);
  await ev(HELPERS);
  await sleep(400);
  // The first picture is taken by hand: the screencast sends nothing while the screen does not move
  const first = await send('Page.captureScreenshot', { format: 'jpeg', quality: 85 });
  frames = [];
  await send('Page.startScreencast', { format: 'jpeg', quality: 85, everyNthFrame: 1 });
  await sleep(300);
  const t0 = Date.now() / 1000;
  frames.unshift({ data: first.result.data, ts: t0 - 1 });
  await ev(sc.play);
  const t1 = Date.now() / 1000;
  await send('Page.stopScreencast');
  return { frames: frames.filter((f, i) => i === 0 || f.ts >= t0 - 0.05).sort((x, y) => x.ts - y.ts), t0, t1 };
}

// The encoder, in a blank page: JPEG frames in, MP4 out
async function encode(name, size, rec) {
  await send('Emulation.clearDeviceMetricsOverride');
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/version.txt` }); await sleep(400);   // a secure page: WebCodecs needs one
  await ev(readFileSync(join(SITE, 'lib', 'mp4-muxer.js'), 'utf8') + ';1');
  const [W, H] = size.out;
  await ev(`(async () => {
    const W = ${W}, H = ${H}, c = new OffscreenCanvas(W, H), g = c.getContext('2d', { willReadFrequently: true });
    const target = new Mp4Muxer.ArrayBufferTarget();
    const muxer = new Mp4Muxer.Muxer({ target, fastStart: 'in-memory', video: { codec: 'avc', width: W, height: H, frameRate: ${FPS} } });
    let cfg = null;
    for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.42e028']) { const cc = { codec, width: W, height: H, bitrate: ${size.bitrate}, framerate: ${FPS}, bitrateMode: 'variable', avc: { format: 'avc' } }; if ((await VideoEncoder.isConfigSupported(cc)).supported) { cfg = cc; break; } }
    const enc = new VideoEncoder({ output: (ch, m) => muxer.addVideoChunk(ch, m), error: e => { window.__err = e; } });
    enc.configure(cfg);
    let k = 0, last = null;
    window.__add = async (b64, same) => {
      if (!same || !last) { const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
        last?.close(); last = await createImageBitmap(new Blob([u], { type: 'image/jpeg' })); }
      const s = Math.max(W / last.width, H / last.height); g.drawImage(last, (W - last.width * s) / 2, (H - last.height * s) / 2, last.width * s, last.height * s);
      const px = g.getImageData(0, 0, W, H);
      const fr = new VideoFrame(px.data, { format: 'RGBA', codedWidth: W, codedHeight: H, timestamp: Math.round(k / ${FPS} * 1e6), duration: Math.round(1e6 / ${FPS}) });
      enc.encode(fr, { keyFrame: k % ${FPS * 2} === 0 }); fr.close(); k++;
      if (k === 1) window.__poster = await c.convertToBlob({ type: 'image/jpeg', quality: .8 }).then(b => b.arrayBuffer()).then(a => { const v = new Uint8Array(a); let s = ''; for (let i = 0; i < v.length; i += 0x8000) s += String.fromCharCode(...v.subarray(i, i + 0x8000)); return btoa(s); });
      if (enc.encodeQueueSize > 8) await new Promise(r => setTimeout(r, 5));
      return k;
    };
    window.__end = async () => { await enc.flush(); muxer.finalize(); if (window.__err) throw window.__err;
      const v = new Uint8Array(target.buffer); let s = ''; for (let i = 0; i < v.length; i += 0x8000) s += String.fromCharCode(...v.subarray(i, i + 0x8000)); return { mp4: btoa(s), poster: window.__poster, n: k }; };
    return 1;
  })()`);
  const { frames: fs, t0, t1 } = rec;
  const n = Math.round((t1 - t0) * FPS);
  let j = 0, prev = -1;
  for (let k = 0; k < n; k++) {
    const t = t0 + k / FPS;
    while (j + 1 < fs.length && fs[j + 1].ts <= t) j++;
    await ev(`__add(${JSON.stringify(fs[j].data)}, ${j === prev})`);
    prev = j;
  }
  const res = await ev(`__end()`);
  writeFileSync(join(OUT, `${name}.mp4`), Buffer.from(res.mp4, 'base64'));
  writeFileSync(join(OUT, `${name}.jpg`), Buffer.from(res.poster, 'base64'));
  console.log(`  ${name}.mp4 : ${(n / FPS).toFixed(1)} s, ${fs.length} images filmées, ${(Buffer.from(res.mp4, 'base64').length / 1024).toFixed(0)} Ko`);
}

try {
  let t; for (let k = 0; k < 40; k++) { await sleep(250); try { t = (await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json()).find(x => x.type === 'page'); if (t) break; } catch (e) {} }
  ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (d.id && pending[d.id]) { pending[d.id](d); delete pending[d.id]; }
    if (d.method === 'Page.screencastFrame') {
      frames.push({ data: d.params.data, ts: d.params.metadata.timestamp });
      ws.send(JSON.stringify({ id: ++id, method: 'Page.screencastFrameAck', params: { sessionId: d.params.sessionId } }));
    }
  };
  await send('Page.enable'); await send('Runtime.enable');
  console.log(`Vidéos de la page d'accueil (${OUT})`);
  const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SCENES);
  for (const name of names) {
    const rec = await record(name, SCENES[name]);
    await encode(name, SCENES[name].size, rec);
  }
} finally { try { ws?.close(); } catch (e) {} chrome.kill(); server.kill(); }
process.exit(0);
