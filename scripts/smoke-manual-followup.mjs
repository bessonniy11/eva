/**
 * Runs a LIVE packaged Electron test (remote debug on localhost only).
 * First stops a local-date spoken answer, then sends a synthetic follow-up
 * without the wake word through the normal OpenAI STT path.
 * This uses one STT request and one/two short Yandex TTS requests.
 */
import { readFileSync } from 'node:fs';
const wavPath = process.argv[2];
if (!wavPath) throw new Error('Usage: node scripts/smoke-manual-followup.mjs <followup.wav>');
const wav = readFileSync(wavPath);
if (wav.toString('ascii', 0, 4) !== 'RIFF') throw new Error('Expected WAV');
const targets = await fetch('http://127.0.0.1:9238/json/list').then(r => r.json());
const target = targets.find(p => p.type === 'page' && p.url?.startsWith('file:'));
if (!target?.webSocketDebuggerUrl) throw new Error('Packaged Electron debug window not found');

const socket = new WebSocket(target.webSocketDebuggerUrl);
const deadline = setTimeout(() => {
  console.error('Live manual stop test timed out');
  process.exitCode = 1;
  socket.close();
}, 90_000);
socket.addEventListener('open', () => socket.send(JSON.stringify({
  id: 21,
  method: 'Runtime.evaluate',
  params: {
    expression: `(async () => {
      const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
      const before = await window.eva.getSnapshot();
      if (before.busy) return {error: 'App was already busy'};
      if (!before.listening) await window.eva.setListening(true);
      try {
        const first = window.eva.sendText('Который час?');
        let speaking = false;
        for (let i = 0; i < 240; ++i) {
          const state = await window.eva.getSnapshot();
          if (state.phase === 'speaking') { speaking = true; break; }
          await pause(100);
        }
        if (!speaking) return {error: 'Could not start the spoken test answer'};
        await window.eva.stop();
        const stopped = await window.eva.getSnapshot();
        const immediatelyReady = !stopped.busy && stopped.listening && stopped.phase === 'ready';
        await first.catch(() => undefined);
        const seen = new Set(stopped.entries.map(e => e.id));
        const wav = Uint8Array.from(atob('${wav.toString('base64')}'), c => c.charCodeAt(0));
        await window.eva.submitAudio(wav.buffer, Date.now());
        const after = await window.eva.getSnapshot();
        const fresh = after.entries.filter(e => !seen.has(e.id));
        return {
          speaking,
          immediatelyReady,
          nextQuestionAccepted: fresh.some(e => e.kind === 'BOT'),
          listening: after.listening,
          busy: after.busy,
          phase: after.phase,
          newEventKinds: fresh.map(e => e.kind),
        };
      } finally {
        if (!before.listening) await window.eva.setListening(false);
      }
    })()`,
    awaitPromise: true,
    returnByValue: true,
  },
})));
socket.addEventListener('message', event => {
  const response = JSON.parse(event.data);
  if (response.id !== 21) return;
  clearTimeout(deadline);
  if (response.result?.exceptionDetails) {
    console.error('Test exception:', response.result.exceptionDetails.text);
    process.exitCode = 1;
  } else {
    const status = response.result?.result?.value;
    console.log(JSON.stringify(status, null, 2));
    if (!status?.immediatelyReady || !status?.nextQuestionAccepted) {
      console.error('Manual stop / follow-up verification failed');
      process.exitCode = 1;
    }
  }
  socket.close();
});
socket.addEventListener('error', () => {
  clearTimeout(deadline);
  process.exitCode = 1;
});
