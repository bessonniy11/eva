/**
 * Interactive regression test against real, packaged Windows Electron.
 * Exercises the ACTUAL Settings toggle and Save button via the renderer DOM,
 * checks all three layouts (mini 320x128, classic 390x300, full 1100x720).
 * Does not inspect or mutate credentials, audio, conversation or model usage.
 * Only runs when the local debug port 9238 was explicitly enabled.
 */
const targets = await fetch('http://127.0.0.1:9238/json/list').then(r => r.json());
const target = targets.find(p => p.type === 'page' && p.url?.startsWith('file:'));
if (!target?.webSocketDebuggerUrl) throw new Error('Packaged EVA debug window not found');
const socket = new WebSocket(target.webSocketDebuggerUrl);
const timer = setTimeout(() => {
  console.error('Compact window smoke test timed out');
  process.exitCode = 1;
  socket.close();
}, 45_000);
socket.addEventListener('open', () => socket.send(JSON.stringify({
  id: 93,
  method: 'Runtime.evaluate',
  params: {
    expression: `(async () => {
      const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
      const initial = await window.eva.getSnapshot();
      const observations = [];
      const check = async (stage, expectedPreference, expectedMode) => {
        await delay(550);
        const s = await window.eva.getSnapshot();
        const bounds = {
          mini: [320, 128], standard: [390, 300], expanded: [1100, 720]
        }[expectedMode];
        const row = { stage, preference: s.settings.compact,
          mode: s.windowMode,
          width: window.innerWidth, height: window.innerHeight,
          microButtons: document.querySelectorAll('.mini-widget-button').length,
          waveform: Boolean(document.querySelector('.mini-widget-wave .waveform')),
          face: Boolean(document.querySelector('.mini-widget-wave svg.eva-face')),
          visualizer: s.settings.visualizer,
          transcript: Boolean(document.querySelector('.mini-widget-caption')),
          classicButtons: document.querySelectorAll('.widget-controls .circle-button').length,
          stopStatusVisible: Boolean(document.querySelector('.voice-stop-indicator, .mini-widget-stop')),
          obsoleteJournalButton: Boolean(document.querySelector('button[title="Открыть полный журнал"]')),
          toggle: document.querySelector('button[aria-label="Компактный режим"]')?.getAttribute('aria-pressed') ?? null
        };
        observations.push(row);
        if (row.preference !== expectedPreference ||
            row.mode !== expectedMode ||
            row.width !== bounds[0] || row.height !== bounds[1] ||
            row.stopStatusVisible || row.obsoleteJournalButton ||
            (expectedMode === 'mini' &&
              (row.microButtons !== 3 || !row.transcript ||
                !(row.visualizer === 'face' ? row.face : row.waveform))) ||
            (expectedMode === 'standard' && row.classicButtons !== 3)) {
          throw new Error(stage + ': unexpected compact state ' + JSON.stringify(row));
        }
        return row;
      };
      const click = (selector) => {
        const target = document.querySelector(selector);
        if (!target) throw new Error('Missing UI: ' + selector);
        target.click();
      };
      const checkTextClipping = (selector) => {
        const area = document.querySelector(selector);
        if (!area) throw new Error('Transcript field absent: ' + selector);
        const span = area.querySelector('span');
        if (!span) throw new Error('Transcript span absent: ' + selector);
        const originalText = span.textContent;
        span.textContent = 'Очень-длинный-текст-который-должен-остаться-внутри-поля '.repeat(35);
        const parentBounds = area.getBoundingClientRect();
        const textBounds = span.getBoundingClientRect();
        const style = getComputedStyle(span);
        const passes = textBounds.left >= parentBounds.left &&
          textBounds.right <= parentBounds.right &&
          textBounds.top >= parentBounds.top &&
          textBounds.bottom <= parentBounds.bottom &&
          style.overflow === 'hidden';
        span.textContent = originalText;
        if (!passes) throw new Error('Transcript escapes its bounds: '+selector);
        observations.push({stage:'Long text fits '+selector, clipped:true});
      };
      try {
        await window.eva.updateSettings({ compact: true });
        await check('Saved compact', true, 'mini');
        checkTextClipping('.mini-widget-caption');
        click('button[title="Настройки"]');
        const settings = await check('Expanded settings', true, 'expanded');
        if (settings.toggle !== 'true') throw new Error('Saved switch incorrectly reset when settings opened');

        click('button[aria-label="Компактный режим"]'); // false draft
        await delay(150); // React must commit the new toggle before Save becomes enabled
        click('.settings-actions button.primary-button'); // save via UI
        await check('Save classic widget via switch', false, 'standard');
        checkTextClipping('.widget-transcript');
        click('button[title="Настройки"]');
        const classicSettings = await check('Expanded settings from classic widget', false, 'expanded');
        if (classicSettings.toggle !== 'false') throw new Error('Classic setting not retained');
        click('button[aria-label="Компактный режим"]'); // true draft
        await delay(150);
        click('.settings-actions button.primary-button'); // save via UI
        await check('Save mini via switch', true, 'mini');

        click('button[title="Настройки"]');
        const returnToSettings = await check('Reopen settings', true, 'expanded');
        if (returnToSettings.toggle !== 'true') throw new Error('Compact preference did not survive reopening settings');
        click('button[title="Вернуться к виджету"]');
        await check('Temporary manual collapse', true, 'mini');
        click('button[title="Настройки"]');
        await check('Reopen settings for direct collapse', true, 'expanded');
        const collapseButton = Array.from(document.querySelectorAll('button'))
          .find(button => button.textContent?.includes('Свернуть в виджет сейчас'));
        if (!collapseButton) throw new Error('Missing direct collapse button');
        collapseButton.click();
        await check('Direct collapse from settings', true, 'mini');

        click('button[title="Настройки"]');
        await check('Open settings before classic save', true, 'expanded');
        click('button[aria-label="Компактный режим"]');
        await delay(150);
        click('.settings-actions button.primary-button');
        await check('Switch mini to classic', false, 'standard');
        click('button[title="Развернуть диалог"]');
        await check('Open dialog from classic', false, 'expanded');
        click('button[title="Вернуться к виджету"]');
        await check('Return to classic from dialog', false, 'standard');
        click('button[title="Развернуть диалог"]');
        await check('Open dialog before journal', false, 'expanded');
        const journalLink = Array.from(document.querySelectorAll('.sidebar__link'))
          .find(button => button.textContent?.includes('Журнал событий'));
        if (!journalLink) throw new Error('Journal is missing from the full application');
        journalLink.click();
        await delay(250);
        if (!document.querySelector('.sidebar__link.selected')?.textContent?.includes('Журнал событий')) {
          throw new Error('The full journal navigation did not work');
        }
        await check('Open journal from sidebar', false, 'expanded');
        click('button[title="Вернуться к виджету"]');
        await check('Return to classic from journal', false, 'standard');
        return { ok: true, observations };
      } finally {
        // Preserve original preference and active mode for the user.
        await window.eva.updateSettings({ compact: initial.settings.compact });
        if (initial.windowMode === 'expanded') await window.eva.setCompact(false);
        else await window.eva.setCompact(true);
      }
    })()`,
    awaitPromise: true,
    returnByValue: true,
  },
})));
socket.addEventListener('message', event => {
  const response = JSON.parse(event.data);
  if (response.id !== 93) return;
  clearTimeout(timer);
  const exception = response.result?.exceptionDetails;
  if (exception) {
    console.error('Compact regression failed:', exception.text,
      exception.exception?.description ?? '');
    process.exitCode = 1;
  } else {
    const output = response.result?.result?.value;
    console.log(JSON.stringify(output, null, 2));
    if (!output?.ok) process.exitCode = 1;
  }
  socket.close();
});
socket.addEventListener('error', () => {
  clearTimeout(timer);
  process.exitCode = 1;
});
