/**
 * Packaged Electron microphone integration test. Run ONLY with Chromium's
 * --use-file-for-fake-audio-capture and a synthetic "Ева, стоп" WAV.
 * No real microphone recording, no OpenAI requests. A short local date/time
 * response uses the existing configured TTS provider.
 */
const pages = await fetch('http://127.0.0.1:9238/json/list').then(r => r.json());
const page = pages.find(p => p.type === 'page' && p.url?.startsWith('file:'));
if (!page?.webSocketDebuggerUrl) throw new Error('Packaged Electron window missing');
const socket = new WebSocket(page.webSocketDebuggerUrl);
const timeout = setTimeout(() => {
  console.error('Fake-microphone integration test timed out');
  process.exitCode = 1;
  socket.close();
}, 40_000);
socket.addEventListener('open', () => socket.send(JSON.stringify({
  id: 32,
  method: 'Runtime.evaluate',
  params: {
    expression: `(async () => {
      const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
      const before = await window.eva.getSnapshot();
      if (before.busy) return {error:'App is already busy'};
      const previous = new Set(before.entries.map(e => e.id));
      await window.eva.setListening(true);
      try {
        const task = window.eva.sendText('Который час?');
        await Promise.race([task.catch(() => undefined), delay(22_000)]);
        const after = await window.eva.getSnapshot();
        const changed = after.entries.filter(e => !previous.has(e.id));
        return {
          voiceStopStatus: after.voiceStopStatus,
          phase: after.phase,
          busy: after.busy,
          recognizedStop: changed.some(e => e.kind === 'INTERRUPT' &&
            e.text.includes('Голосовая') || e.kind === 'INTERRUPT' && e.text.includes('Услышала')),
          eventKinds: changed.map(e => e.kind)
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
  if (response.id !== 32) return;
  clearTimeout(timeout);
  if (response.result?.exceptionDetails) {
    console.error(response.result.exceptionDetails.text);
    process.exitCode = 1;
  } else {
    const result = response.result?.result?.value;
    console.log(JSON.stringify(result, null, 2));
    if (!result?.recognizedStop) {
      console.error('No stop from synthetic mic was confirmed');
      process.exitCode = 1;
    }
  }
  socket.close();
});
socket.addEventListener('error', () => {
  clearTimeout(timeout);
  process.exitCode = 1;
});
