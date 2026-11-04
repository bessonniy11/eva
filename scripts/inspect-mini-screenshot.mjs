/** Development-only screenshot of the compact Electron test window. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
const targets = await fetch('http://127.0.0.1:9238/json/list').then(r => r.json());
const page = targets.find(t => t.type === 'page' && t.url?.startsWith('file:'));
if (!page?.webSocketDebuggerUrl) throw new Error('Test window not running');
const ws = new WebSocket(page.webSocketDebuggerUrl);
const filename = resolve('.voice-stop-build/compact-visual-check.png');
const timer = setTimeout(() => { ws.close(); process.exitCode = 1; }, 8_000);
ws.addEventListener('open', () => ws.send(JSON.stringify({
  id: 1, method: 'Page.captureScreenshot',
  params: { format: 'png', fromSurface: true, captureBeyondViewport: false },
})));
ws.addEventListener('message', event => {
  const message = JSON.parse(event.data);
  if (message.id !== 1) return;
  clearTimeout(timer);
  if (message.result?.data) {
    mkdirSync(dirname(filename), { recursive: true });
    writeFileSync(filename, Buffer.from(message.result.data, 'base64'));
    console.log(filename);
  } else {
    console.error(message.error || 'Screenshot unavailable');
    process.exitCode = 1;
  }
  ws.close();
});
ws.addEventListener('error', () => { clearTimeout(timer); process.exitCode = 1; });
