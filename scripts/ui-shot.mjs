// UI screenshot via the dev headless browser and raw CDP (no extra deps).
// usage: node scripts/ui-shot.mjs <url> <out.png> [width] [height] [waitMs] [clickText]
import { spawn } from 'node:child_process';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [url, out, w = '1440', h = '900', wait = '2500', click] = process.argv.slice(2);
const base = join(import.meta.dirname, '..', 'packages/renderer/node_modules/.remotion/chrome-headless-shell');
const exe = join(base, readdirSync(base)[0], 'win64/chrome-headless-shell-win64/chrome-headless-shell.exe');
const port = 9300 + Math.floor(Math.random() * 500);
const profile = join(process.env.AICLIP_DATA_DIR ?? 'D:\\AIClip Data', 'temp', 'ui-shot-profile');
const chrome = spawn(exe, [`--user-data-dir=${profile}`, '--headless', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${port}`, '--autoplay-policy=no-user-gesture-required', `--window-size=${w},${h}`, 'about:blank'], { stdio: 'ignore', windowsHide: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
for (let i = 0; i < 50 && !ws; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    ws = list.find((t) => t.type === 'page').webSocketDebuggerUrl;
  } catch {
    await sleep(200);
  }
}
const sock = new WebSocket(ws);
await new Promise((r) => sock.addEventListener('open', r));
let id = 0;
const pending = new Map();
sock.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) pending.get(m.id)(m);
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); sock.send(JSON.stringify({ id: i, method, params })); });
await send('Emulation.setDeviceMetricsOverride', { width: +w, height: +h, deviceScaleFactor: 1, mobile: false });
await send('Page.enable');
await send('Page.navigate', { url });
await sleep(+wait);
if (click) {
  for (const c of click.split('|')) {
    await send('Runtime.evaluate', { expression: `(() => { const el = [...document.querySelectorAll('button,a,[role=button]')].find(b => b.textContent.trim().includes(${JSON.stringify(c)})); el?.click(); return !!el; })()` });
    await sleep(1200);
  }
}
const shot = await send('Page.captureScreenshot', { format: 'png' });
writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
sock.close();
chrome.kill();
process.exit(0);
