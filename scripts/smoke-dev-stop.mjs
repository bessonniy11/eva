/**
 * End-to-end local voice stop check in a RUNNING development Electron.
 *
 * Uses a locally synthesized command WAV (passed as first argument).
 * Asks a date question (no OpenAI GPT/STT call), and feeds the command into
 * the same local IPC path as the microphone while TTS is preparing/playing.
 * A small Yandex TTS call may be made; no voice recording is saved.
 */
import { readFileSync } from 'node:fs';

const file = process.argv[2];
if (!file) throw new Error('Usage: node scripts/smoke-dev-stop.mjs <eva-stop.wav>');
const wav = readFileSync(file);
if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF') {
  throw new Error('Expected 16 kHz mono 16-bit WAV');
}
const audio = wav.subarray(44);
const packaged = process.argv.includes('--packaged');
const pages = await fetch(`http://127.0.0.1:${packaged ? 9238 : 9235}/json/list`).then(r => r.json());
const page = pages.find(p => p.type === 'page' &&
  (packaged ? p.url?.startsWith('file:') : p.url?.startsWith('http://127.0.0.1:5173/')));
if (!page?.webSocketDebuggerUrl) throw new Error('EVA dev window is unavailable');
const ws = new WebSocket(page.webSocketDebuggerUrl);
const timeout = setTimeout(() => {
  console.error('Timed out waiting for voice-stop test');
  process.exitCode = 1;
  ws.close();
}, 35_000);

ws.addEventListener('open', () => ws.send(JSON.stringify({
  id: 4,
  method: 'Runtime.evaluate',
  params: {
    expression: `(async () => {
      const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
      const initial = await window.eva.getSnapshot();
      const previousEntryIds = new Set(initial.entries.map(e => e.id));
      if (initial.busy) return {error:'EVA is already busy'};
      if (initial.voiceStopStatus !== 'ready') return {error:'Local recognizer is not ready'};
      if (!initial.listening) await window.eva.setListening(true);
      window.__evaDevStopSmoke = true;
      try {
      const bytes = Uint8Array.from(atob('${audio.toString('base64')}'), c => c.charCodeAt(0));
      let done = false;
      const task = window.eva.sendText('Какое сегодня число?').finally(() => { done = true; });
      let sawSpeaking = false;
      for (let i = 0; i < 150; i++) {
        const state = await window.eva.getSnapshot();
        if (state.phase === 'speaking') { sawSpeaking = true; break; }
        await sleep(50);
      }
      if (!sawSpeaking) {
        await task;
        return {error:'Never entered speaking phase'};
      }
      const sentStart = performance.now();
      for (let offset = 0; offset < bytes.length && !done; offset += 960) {
        window.eva.interruptAudio(bytes.slice(offset, offset + 960).buffer);
        await sleep(30);
      }
      await Promise.race([task, sleep(15_000)]);
      const after = await window.eva.getSnapshot();
      return {
        sentAudioSeconds: Math.round((performance.now()-sentStart)/100)/10,
        sawSpeaking, phase: after.phase, busy: after.busy,
        localStatus: after.voiceStopStatus,
        interrupts: after.entries.filter(e => e.kind === 'INTERRUPT' && !previousEntryIds.has(e.id))
          .map(e => e.text),
        lastKinds: after.entries.slice(-8).map(e => e.kind),
      };
      } finally {
        window.__evaDevStopSmoke = false;
        if (!initial.listening) await window.eva.setListening(false);
      }
    })()`,
    awaitPromise: true,
    returnByValue: true,
  },
})));
ws.addEventListener('message', event => {
  const result = JSON.parse(event.data);
  if (result.id !== 4) return;
  clearTimeout(timeout);
  if (result.result?.exceptionDetails) {
    console.error(result.result.exceptionDetails.text);
    process.exitCode = 1;
  } else {
    const status = result.result?.result?.value;
    console.log(JSON.stringify(status, null, 2));
    if (status?.error) {
      console.error('Voice stop smoke test cannot run:', status.error);
      process.exitCode = 1;
    }
    const shouldInterrupt = process.argv.includes('--no-interrupt') === false;
    const interrupted = status?.interrupts?.some(text =>
      text.toLocaleLowerCase('ru-RU').includes('стоп'));
    if (shouldInterrupt !== Boolean(interrupted)) {
      console.error('Voice interruption was NOT confirmed');
      process.exitCode = 1;
    }
  }
  ws.close();
});
ws.addEventListener('error', () => {
  clearTimeout(timeout);
  process.exitCode = 1;
});
