/**
 * Read a restricted snapshot from the locally running Electron. Never print
 * secret values, audio or text of user / assistant messages.
 */
const packaged = process.argv.includes('--packaged');
const port = packaged ? 9238 : 9235;
const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json());
const action = process.argv.slice(2).find(value => value !== '--packaged') ?? '';
if (!['', '--listen', '--pause', '--stop'].includes(action)) {
  throw new Error('Usage: npm run dev:status -- [--packaged] [--listen|--pause|--stop]');
}
const beforeSnapshot = action === '--listen'
  ? 'await window.eva.setListening(true);'
  : action === '--pause' ? 'await window.eva.setListening(false);'
    : action === '--stop' ? 'await window.eva.stop();' : '';
const page = pages.find(p => p.type === 'page' &&
  (packaged ? p.url?.startsWith('file:') : p.url?.startsWith('http://127.0.0.1:5173/')));
if (!page?.webSocketDebuggerUrl) throw new Error('Окно Евы не найдено');
const ws = new WebSocket(page.webSocketDebuggerUrl);
const timeout = setTimeout(() => {
  console.error('Время ожидания состояния Евы истекло');
  ws.close();
}, 5_000);
ws.addEventListener('open', () => ws.send(JSON.stringify({
  id: 1,
  method: 'Runtime.evaluate',
  params: {
    expression: `(async () => {
      ${beforeSnapshot}
      const s = await window.eva.getSnapshot();
      return { phase: s.phase, listening: s.listening, busy: s.busy,
        error: s.error ?? null, sttUsed: s.sttUsed,
        savedCompact: s.settings.compact,
        windowMode: s.windowMode,
        visualizer: s.settings.visualizer,
        autoFaceEmotion: s.settings.autoFaceEmotion,
        faceEmotion: s.faceEmotion,
        faceShown: Boolean(document.querySelector('svg.eva-face')),
        faceUpperLip: document.querySelector('svg.eva-face [data-face="upper"]')?.getAttribute('d')?.slice(0,80) ?? null,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        layout: document.querySelector('.app-shell')?.className ?? null,
        voiceStopStatus: s.voiceStopStatus ?? null,
        widgetState: document.querySelector('.state-pill')?.textContent?.trim() ?? null,
        voiceStopIndicator: document.querySelector('.voice-stop-indicator')?.textContent?.trim() ?? null,
        microphoneLabel: document.querySelector('.compact-live')?.textContent?.trim() ?? null,
        recentEvents: s.entries.slice(-8).filter(e =>
          ['ERROR','READY','STT','HEARING','SKIP','WORK','OK'].includes(e.kind))
          .map(e => ({kind: e.kind,
            text: e.kind === 'STT' ? '[текст скрыт]' : e.text})) };
    })()`,
    awaitPromise: true,
    returnByValue: true,
  },
})));
ws.addEventListener('message', event => {
  const message = JSON.parse(event.data);
  if (message.id !== 1) return;
  clearTimeout(timeout);
  if (message.result?.exceptionDetails) {
    console.error('Ошибка получения состояния', message.result.exceptionDetails.text);
  } else {
    console.log(JSON.stringify(message.result?.result?.value, null, 2));
  }
  ws.close();
});
ws.addEventListener('error', () => {
  clearTimeout(timeout);
  console.error('Не удалось подключиться к окну');
  process.exitCode = 1;
});
