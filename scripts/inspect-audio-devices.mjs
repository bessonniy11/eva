/**
 * Inspect audio routing from a locally running *debug* Electron window.
 * No microphone recordings, API keys, or transcript text are inspected.
 * Use only with --remote-debugging-address=127.0.0.1.
 */
const port = Number(process.argv[2] || '9238');
if (![9235, 9238].includes(port)) throw new Error('Unsupported local debug port');
const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json());
const page = pages.find(p => p.type === 'page' &&
  (p.url?.startsWith('file:') || p.url?.startsWith('http://127.0.0.1:5173/')));
if (!page?.webSocketDebuggerUrl) throw new Error('EVA window not found');
const ws = new WebSocket(page.webSocketDebuggerUrl);
const timeout = setTimeout(() => { process.exitCode = 1; ws.close(); }, 12_000);
ws.addEventListener('open', () => ws.send(JSON.stringify({
  id: 71,
  method: 'Runtime.evaluate',
  params: {
    expression: `(async () => {
      const state = await window.eva.getSnapshot();
      const devices = await navigator.mediaDevices.enumerateDevices();
      return {
        listening: state.listening,
        speakerChoice: state.settings.speakerDeviceId === 'default'
          ? 'default' : state.settings.speakerDeviceId ? 'custom' : '(system default)',
        microphones: devices.filter(d => d.kind === 'audioinput').map(d => ({
          label: d.label,
          selected: d.deviceId === state.settings.micDeviceId,
          isDefault: d.deviceId === 'default'
        })),
        speakers: devices.filter(d => d.kind === 'audiooutput').map(d => ({
          label: d.label,
          selected: d.deviceId === state.settings.speakerDeviceId,
          isDefault: d.deviceId === 'default'
        }))
      };
    })()`,
    returnByValue: true,
    awaitPromise: true,
  },
})));
ws.addEventListener('message', data => {
  const reply = JSON.parse(data.data);
  if (reply.id !== 71) return;
  clearTimeout(timeout);
  console.log(JSON.stringify(reply.result?.result?.value ?? reply.result, null, 2));
  ws.close();
});
ws.addEventListener('error', () => { clearTimeout(timeout); process.exitCode = 1; });
