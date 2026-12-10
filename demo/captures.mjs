// Makes the images of the home page (img/accueil/) from the demo mode: invented logbooks only, never real data.
//   node demo/captures.mjs [output folder]      (default: img/accueil)
// Needs Google Chrome and Python 3. Each image is a JPEG; the phone images are 390 x 844 points at 2x.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(process.argv[2] || join(SITE, 'img', 'accueil'));
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 8890 + Math.floor(Math.random() * 50), DEBUG = PORT + 300;
const sleep = ms => new Promise(r => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });

const server = spawn('python3', ['-I', '-m', 'http.server', String(PORT), '--bind', '127.0.0.1', '--directory', SITE], { stdio: 'ignore' });
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'captures-'))}`,
  '--no-first-run', '--hide-scrollbars', '--enable-unsafe-swiftshader', 'about:blank'], { stdio: 'ignore' });
let ws, id = 0; const pending = {};
const send = (method, params = {}) => new Promise(r => { const i = ++id; pending[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async expr => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'erreur');
  return r.result?.result?.value;
};
const base = `http://127.0.0.1:${PORT}/?demo=1`;
const DESK = { width: 1280, height: 800, deviceScaleFactor: 1.5, mobile: false };
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };

async function open(route, size) {
  await send('Emulation.setDeviceMetricsOverride', size);
  await send('Page.navigate', { url: 'about:blank' }); await sleep(200);   // a new page each time, not a change of address
  await send('Page.navigate', { url: `${base}#${route}` });
  for (let k = 0; k < 60; k++) { await sleep(250); try { if (await ev(`typeof flights !== 'undefined' && flights.length > 0`)) break; } catch (e) {} }
  await sleep(1200);
  // Clean pictures: no demo banner, no celebration, light theme
  await ev(`document.getElementById('demo-bar')?.remove(); document.getElementById('sync-status').style.visibility = 'hidden'; if (typeof pgcClose === 'function') pgcClose();
    document.querySelectorAll('.pgc-overlay').forEach(e => e.remove()); document.documentElement.dataset.theme = 'light'; window.scrollTo(0, 0); 1`);
  await sleep(300);
}
async function shot(name, clip) {
  const r = await send('Page.captureScreenshot', { format: 'jpeg', quality: 82, ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
  writeFileSync(join(OUT, name), Buffer.from(r.result.data, 'base64'));
  console.log('  ' + name);
}
// The box of one element, a little inside its rounded corners so nothing behind it shows
const rect = async sel => ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left + 1, y: Math.max(0, r.top) + 1, width: r.width - 2, height: Math.min(r.height, innerHeight - Math.max(0, r.top)) - 2 }; })()`);

try {
  let t; for (let k = 0; k < 40; k++) { await sleep(250); try { t = (await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json()).find(x => x.type === 'page'); if (t) break; } catch (e) {} }
  ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
  ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pending[d.id]) { pending[d.id](d); delete pending[d.id]; } };
  await send('Page.enable'); await send('Runtime.enable');
  console.log(`Images de la page d'accueil (${OUT})`);

  await open('thomas/passeport', DESK);
  await shot('passeport.jpg');

  await open('thomas/carte', DESK);
  await sleep(4000);
  await shot('carte.jpg');

  await open('thomas/journal', DESK);
  await ev(`document.querySelector('#journal .j-trip')?.setAttribute('open', ''); 1`);
  await sleep(400);
  await shot('journal.jpg');

  await open('thomas/vols', DESK);
  // A flight filled in, as the form looks when adding one
  await ev(`openModal(flights.find(f => f.flightNumber === 'AF346').id); document.getElementById('modal-title').textContent = 'Ajouter un vol · Thomas'; document.querySelector('#flight-modal .modal').scrollTop = 0; 1`);
  await sleep(1200);
  await ev(`document.getElementById('flight-modal').style.background = getComputedStyle(document.body).backgroundColor; 1`);   // no dark veil around the window
  await shot('ajout.jpg', await rect('#flight-modal .modal'));

  await open('thomas/passeport', PHONE);
  await ev(`openRecap(2026)`);
  await sleep(1500);
  for (const [n, name] of [[1, 'recap-1.jpg'], [3, 'recap-2.jpg']]) {
    await ev(`recapGo(${n}); 1`);
    await sleep(n === 3 ? 7000 : 3500);
    await shot(name);
  }

  await open('lea/passeport', PHONE);
  await shot('lea.jpg');
} finally { try { ws?.close(); } catch (e) {} chrome.kill(); server.kill(); }
process.exit(0);
