/**
 * For this Windows PC: select the independent Logitech webcam mic instead of
 * the Bluetooth headset's Hands-Free microphone, keeping the Stereo output.
 * Requires a locally running, user-initiated debug Electron window on :9238.
 * Does not read API keys, transcripts or audio frames.
 */
const pages = await fetch('http://127.0.0.1:9238/json/list').then(r => r.json());
const page = pages.find(p => p.type === 'page' && p.url?.startsWith('file:'));
if (!page?.webSocketDebuggerUrl) throw new Error('EVA packaged debug window not found');
const ws = new WebSocket(page.webSocketDebuggerUrl);
const timeout = setTimeout(() => { process.exitCode = 1; ws.close(); }, 12_000);
ws.addEventListener('open', () => ws.send(JSON.stringify({
  id: 81,
  method: 'Runtime.evaluate',
  params: {
    expression: `(async () => {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const webcam = devices.find(d => d.kind === 'audioinput' &&
        /logitech webcam c930e/i.test(d.label) && d.deviceId !== 'default');
      if (!webcam) return {error:'Logitech webcam microphone not found'};
      const settings = (await window.eva.getSnapshot()).settings;
      await window.eva.updateSettings({micDeviceId:webcam.deviceId});
      return {
        microphone: webcam.label,
        previousMicrophone: devices.find(d =>
          d.kind === 'audioinput' && d.deviceId === settings.micDeviceId)?.label ?? '(unknown)',
        playback: devices.find(d => d.kind === 'audiooutput' &&
          d.deviceId === settings.speakerDeviceId)?.label ?? '(system default)',
        saved: true
      };
    })()`,
    returnByValue: true,
    awaitPromise: true,
  },
})));
ws.addEventListener('message', data => {
  const response = JSON.parse(data.data);
  if (response.id !== 81) return;
  clearTimeout(timeout);
  const result = response.result?.result?.value ?? response.result;
  console.log(JSON.stringify(result, null, 2));
  if (!result?.saved) process.exitCode = 1;
  ws.close();
});
ws.addEventListener('error', () => { clearTimeout(timeout); process.exitCode = 1; });
