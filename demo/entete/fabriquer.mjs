import { spawn } from 'node:child_process'; import { writeFileSync, mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
const [,, P, OUT, BR] = process.argv, PORT = 8872, DEBUG = 9672, sleep = ms => new Promise(r => setTimeout(r, ms));
const server = spawn('python3', ['-I', '-m', 'http.server', String(PORT), '--bind', '127.0.0.1', '--directory', P], { stdio: 'ignore' });
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'mt-'))}`, 'about:blank'], { stdio: 'ignore' });
let ws, id = 0; const pend = {}; const send = (m, p = {}) => new Promise(r => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method: m, params: p })); });
try {
  let t; for (let k = 0; k < 40; k++) { await sleep(250); try { t = (await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json()).find(x => x.type === 'page'); if (t) break; } catch (e) {} }
  ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r); ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; } };
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/work/montage.html` }); await sleep(1500);
  const r = await send('Runtime.evaluate', { expression: `make(${+BR || 1200000})`, awaitPromise: true, returnByValue: true, timeout: 600000 });
  if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description);
  const v = r.result.result.value;
  writeFileSync(join(OUT, 'entete.mp4'), Buffer.from(v.mp4, 'base64'));
  writeFileSync(join(OUT, 'entete.jpg'), Buffer.from(v.poster.split(',')[1], 'base64'));
  writeFileSync(join(OUT, 'sheet.jpg'), Buffer.from(v.sheet.split(',')[1], 'base64')); console.log(v.codec, v.frames, 'images');
} finally { try { ws?.close(); } catch (e) {} chrome.kill(); server.kill(); }
process.exit(0);
