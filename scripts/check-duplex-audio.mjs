/**
 * Live audio-duplex smoke test for a locally debugged Windows EVA.
 * Leaves microphone listening and speaks one short LOCAL clock answer
 * through the configured output while the separate mic remains active.
 * Does not read secrets, record microphone samples or send GPT/STT requests.
 */
const targets = await fetch('http://127.0.0.1:9238/json/list').then(response => response.json());
const target = targets.find(item => item.type === 'page' && item.url?.startsWith('file:'));
if (!target?.webSocketDebuggerUrl) throw new Error('EVA diagnostic window not available');
const ws = new WebSocket(target.webSocketDebuggerUrl);
const timer = setTimeout(() => {
  console.error('Live audio test timed out');
  process.exitCode = 1;
  ws.close();
}, 40_000);
ws.addEventListener('open', () => ws.send(JSON.stringify({
  id: 83,
  method: 'Runtime.evaluate',
  params: {
    expression: `(async () => {
      const before = await window.eva.getSnapshot();
      if (before.busy) return {error:'Assistant is already busy'};
      await window.eva.setListening(true);
      const oldEvents = new Set(before.entries.map(e => e.id));
      await window.eva.sendText('Который час?');
      const after = await window.eva.getSnapshot();
      const fresh = after.entries.filter(e => !oldEvents.has(e.id));
      const devices = await navigator.mediaDevices.enumerateDevices();
      const mic = devices.find(d => d.kind === 'audioinput' &&
        d.deviceId === after.settings.micDeviceId);
      const speaker = devices.find(d => d.kind === 'audiooutput' &&
        d.deviceId === (after.settings.speakerDeviceId || 'default'));
      return {
        microphone: mic?.label ?? '(unknown)',
        playbackDevice: speaker?.label ?? '(unknown)',
        listening: after.listening,
        busy: after.busy,
        phase: after.phase,
        playbackSucceeded: fresh.some(e => e.kind === 'BOT') &&
          fresh.some(e => e.kind === 'READY'),
        failure: fresh.some(e => e.kind === 'ERROR'),
        newKinds: fresh.map(e => e.kind)
      };
    })()`,
    returnByValue: true,
    awaitPromise: true,
  },
})));
ws.addEventListener('message', event => {
  const msg = JSON.parse(event.data);
  if (msg.id !== 83) return;
  clearTimeout(timer);
  const result = msg.result?.result?.value;
  console.log(JSON.stringify(result ?? msg.result, null, 2));
  if (!result?.playbackSucceeded || !result?.listening || result?.failure) process.exitCode = 1;
  ws.close();
});
ws.addEventListener('error', () => { clearTimeout(timer); process.exitCode = 1; });
