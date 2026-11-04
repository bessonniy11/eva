/**
 * Verify actual Face Mode SVG inside the packaged Electron renderer.
 * Does not call GPT/TTS, capture audio, or inspect keys/transcripts.
 * Requires local packaged debug port 9238 explicitly enabled by the tester.
 */
const pages = await fetch('http://127.0.0.1:9238/json/list').then(r => r.json());
const page = pages.find(p => p.type === 'page' && p.url?.startsWith('file:'));
if (!page?.webSocketDebuggerUrl) throw new Error('Packaged EVA debug window is not available');
const ws = new WebSocket(page.webSocketDebuggerUrl);
const timeout = setTimeout(() => {
  console.error('EVA face integration test timed out');
  process.exitCode = 1;
  ws.close();
}, 45_000);
ws.addEventListener('open', () => ws.send(JSON.stringify({
  id: 4, method: 'Runtime.evaluate',
  params: {
    expression: `(async () => {
      const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
      const original = await window.eva.getSnapshot();
      const tests = [];
      const assertFace = async (mode, width, height) => {
        await delay(550);
        const face = document.querySelector('.app-shell > .compact-header + .mini-widget-main svg.eva-face') ||
          document.querySelector('.widget-main svg.eva-face') ||
          document.querySelector('.expanded-header__status svg.eva-face');
        const brow = face?.querySelector('[data-face="browL"]')?.getAttribute('d');
        const mouth = face?.querySelector('[data-face="upper"]')?.getAttribute('d');
        const s = await window.eva.getSnapshot();
        const result = { mode, width:window.innerWidth, height:window.innerHeight,
          visualizer:s.settings.visualizer, face:!!face,
          brow:!!brow && brow.startsWith('M '), mouth:!!mouth && mouth.startsWith('M ') };
        tests.push(result);
        if (!face || !result.brow || !result.mouth || result.width!==width ||
            result.height!==height || s.windowMode!==mode || result.visualizer!=='face') {
          throw new Error('Face failed in '+mode+': '+JSON.stringify(result));
        }
      };
      try {
        await window.eva.updateSettings({ visualizer:'face', autoFaceEmotion:true, compact:true });
        await window.eva.setCompact(true);
        await assertFace('mini',320,128);
        await window.eva.updateSettings({compact:false});
        await assertFace('standard',390,300);
        await window.eva.setCompact(false);
        await assertFace('expanded',1100,720);
        document.querySelector('.sidebar__link:nth-of-type(3)')?.click();
        await delay(300);
        const preview = document.querySelector('.settings-face-preview svg.eva-face');
        if (!preview) throw new Error('No SVG face preview in settings');
        const brow = preview.querySelector('[data-face="browL"]');
        const before = brow?.getAttribute('d') ?? '';
        const picker = Array.from(document.querySelectorAll('select')).find(select =>
          Array.from(select.options).some(option => option.value==='shock'));
        if (!picker) throw new Error('16-emotion picker missing');
        const nativeSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;
        nativeSetter.call(picker,'shock');
        picker.dispatchEvent(new Event('change',{bubbles:true}));
        await delay(600);
        const changedBrow = brow?.getAttribute('d') ?? '';
        if (!changedBrow || changedBrow===before) {
          throw new Error('Facial eyebrow shape did not morph on emotion change');
        }
        // Regression: happy/laugh used to set pupil:0 and close both eyes.
        // Verify ACTUAL rendered SVG pupils, not merely numeric presets.
        for (const mood of ['happy','laugh']) {
          nativeSetter.call(picker,mood);
          picker.dispatchEvent(new Event('change',{bubbles:true}));
          await delay(650);
          const pupil = preview.querySelector('[data-face="pupilL"]');
          let opacity = 0;
          for (let sample=0;sample<5;sample++) {
            opacity=Math.max(opacity,Number(pupil?.style.opacity ?? '0'));
            await delay(110); // short random blink should not fail test
          }
          const radius = Number(pupil?.getAttribute('rx'));
          const browPath=preview.querySelector('[data-face="browL"]')?.getAttribute('d') ?? '';
          const browStart=Number(browPath.split(' ')[2]);
          if (radius < 7 || opacity < .65 || !Number.isFinite(browStart) ||
              browStart < 64 || browStart > 77)
            throw new Error('Joyful eyes or lowered brows not visible: '+
              JSON.stringify({mood,radius,opacity,browStart}));
          tests.push({mood,pupilVisible:true,opacity:+opacity.toFixed(2),
            loweredBrow:true,browStart});
        }
        const talk = Array.from(document.querySelectorAll('button')).find(btn =>
          btn.textContent?.includes('Проверить движение губ'));
        if (!talk) throw new Error('Mouth preview button missing');
        talk.click();
        await delay(190);
        const lip = preview.querySelector('[data-face="upper"]');
        const lipA = lip?.getAttribute('d');
        await delay(220);
        const lipB = lip?.getAttribute('d');
        if (!lipA || !lipB || lipA===lipB) throw new Error('Mouth did not articulate');
        talk.click();
        tests.push({previewEmotion:'shock', morphed:true, talking:true});
        await window.eva.updateSettings({visualizer:'equalizer'});
        await delay(400);
        if (document.querySelector('.expanded-header__status svg.eva-face') ||
            !document.querySelector('.expanded-header__status .waveform')) {
          throw new Error('Equalizer fallback is unavailable');
        }
        tests.push({equalizerFallback:true});
        return {ok:true, tests};
      } finally {
        await window.eva.updateSettings({
          visualizer:original.settings.visualizer,
          autoFaceEmotion:original.settings.autoFaceEmotion,
          compact:original.settings.compact,
        });
        if (original.windowMode==='expanded') await window.eva.setCompact(false);
        else await window.eva.setCompact(true);
      }
    })()`,
    awaitPromise: true, returnByValue: true,
  },
})));
ws.addEventListener('message', event => {
  const message = JSON.parse(event.data);
  if (message.id !== 4) return;
  clearTimeout(timeout);
  const value = message.result?.result?.value;
  if (message.result?.exceptionDetails) {
    console.error(message.result.exceptionDetails.exception?.description ||
      message.result.exceptionDetails.text);
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify(value ?? message.result, null, 2));
    if (!value?.ok) process.exitCode = 1;
  }
  ws.close();
});
ws.addEventListener('error', () => { clearTimeout(timeout); process.exitCode = 1; });
