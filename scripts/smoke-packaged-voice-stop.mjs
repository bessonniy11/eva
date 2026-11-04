/** Verify the REAL Windows-packaged Vosk bridge with the app.asar cwd.
 *
 * No microphone capture, API keys, or network calls. Sends temporary SAPI
 * test WAVs through the same VoiceStopEngine used by packaged Electron.
 */
import { readFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '..');
const base = resolve(root, 'release/win-unpacked/resources');
const testFolder = process.argv[2];
if (!testFolder) throw new Error('Expected folder with eva-stop.wav, stop.wav and ordinary.wav');
const out = resolve(root, '.voice-stop-build/smoke-bridge.cjs');
mkdirSync(resolve(root, '.voice-stop-build'), { recursive: true });
await build({
  entryPoints: [resolve(root, 'src/main/voice-stop.ts')],
  outfile: out,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['electron'],
});
const { VoiceStopEngine } = createRequire(import.meta.url)(out);
const sleep = ms => new Promise(done => setTimeout(done, ms));
let state = 'off';
const commands = [];
const engine = new VoiceStopEngine({
  packaged: true,
  appPath: resolve(base, 'app.asar'), // deliberately a FILE!
  resourcesPath: base,
  onStop: mode => commands.push(mode),
  onStatus: value => { state = value; },
});
const snapshot = busy => ({
  settings: { voiceInterruptEnabled: true, wakeWord: 'Ева' },
  listening: true,
  busy,
  phase: busy ? 'speaking' : 'ready',
});

try {
  engine.sync(snapshot(true));
  for (let i = 0; i < 180 && state === 'loading'; i++) await sleep(100);
  if (state !== 'ready') throw new Error(`Packaged Vosk failed to start: ${state}`);
  console.log('Packaged Vosk: ready');
  for (const test of [
    { wav: 'eva-stop.wav', expected: 'named' },
    { wav: 'stop.wav', expected: 'bare' },
    { wav: 'khvatit.wav', expected: 'bare' },
    { wav: 'eva-podozhdi.wav', expected: 'named' },
    { wav: 'ordinary.wav', expected: null },
    { wav: 'quote.wav', expected: null },
  ]) {
    engine.sync(snapshot(false));
    await sleep(1300);
    engine.sync(snapshot(true));
    const data = readFileSync(resolve(testFolder, test.wav));
    if (data.toString('ascii', 0, 4) !== 'RIFF') throw new Error('Invalid WAV');
    const start = commands.length;
    for (let i = 44; i < data.length; i += 960) {
      engine.push(data.subarray(i, Math.min(i + 960, data.length)));
      await sleep(30);
    }
    await sleep(1100);
    const matches = commands.slice(start);
    console.log(test.wav, '=>', matches);
    if (test.expected === null ? matches.length !== 0 : !matches.includes(test.expected)) {
      throw new Error(`Packaged bridge did not recognize test ${test.wav} as ${test.expected}`);
    }
  }
} finally {
  engine.dispose();
}
