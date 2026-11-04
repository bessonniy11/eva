/**
 * A one-shot synthetic WAV through the *running* Electron UI and IPC.
 * The command is for development only and does not capture microphone data.
 * It incurs one OpenAI STT request, but no model response if the test phrase
 * does not include the configured wake word.
 */
import { readFileSync } from 'node:fs';

const path = process.argv[2];
if (!path) throw new Error('Usage: node scripts/smoke-dev-audio.mjs <test.wav>');
const wav = readFileSync(path);
if (wav.byteLength < 44 || wav.byteLength > 1_000_000 || wav.toString('ascii', 0, 4) !== 'RIFF') {
  throw new Error('Expected a small WAV test file');
}
const pages = await fetch('http://127.0.0.1:9235/json/list').then(r => r.json());
const page = pages.find(p => p.type === 'page' && p.url?.startsWith('http://127.0.0.1:5173/'));
if (!page?.webSocketDebuggerUrl) throw new Error('Running EVA dev window is not available');

const ws = new WebSocket(page.webSocketDebuggerUrl);
const timeout = setTimeout(() => {
  console.error('EVA test did not finish after 90 seconds');
  ws.close();
}, 90_000);
ws.addEventListener('open', () => ws.send(JSON.stringify({
  id: 2,
  method: 'Runtime.evaluate',
  params: {
    expression: `(async () => {
      const initial = await window.eva.getSnapshot();
      if (initial.busy) return {error:'Assistant busy; smoke test skipped'};
      if (!initial.listening) await window.eva.setListening(true);
      try {
        const bytes = Uint8Array.from(atob('${wav.toString('base64')}'), c => c.charCodeAt(0));
        await window.eva.submitAudio(bytes.buffer, Date.now());
        const after = await window.eva.getSnapshot();
        return {phase:after.phase,error:after.error ?? null,busy:after.busy,
          lastEvents: after.entries.slice(-6).filter(e =>
            ['ERROR','SKIP','READY','WORK','STT'].includes(e.kind)).map(e => ({
              kind:e.kind,
              text:e.kind === 'STT' ? '[распознанный текст скрыт]' : e.text
            }))};
      } finally {
        if (!initial.listening) await window.eva.setListening(false);
      }
    })()`,
    awaitPromise: true,
    returnByValue: true,
  },
})));
ws.addEventListener('message', event => {
  const message = JSON.parse(event.data);
  if (message.id !== 2) return;
  clearTimeout(timeout);
  if (message.result?.exceptionDetails) {
    console.error('Audio test exception:', message.result.exceptionDetails.text);
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify(message.result?.result?.value, null, 2));
  }
  ws.close();
});
ws.addEventListener('error', () => {
  clearTimeout(timeout);
  console.error('Cannot connect to EVA dev window');
  process.exitCode = 1;
});
