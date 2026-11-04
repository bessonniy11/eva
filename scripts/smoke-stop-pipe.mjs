/* Offline integration: real Node.js subprocess protocol -> real Python Vosk. */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const audioFile = process.argv[2];
if (!audioFile) throw new Error('WAV file required');
const wav = readFileSync(audioFile);
const pcm = wav.subarray(44);
const release = process.argv.includes('--release');
const packed = process.argv.includes('--exe') || release;
const modelPath = release
  ? resolve('release/win-unpacked/resources/vosk-model-small-ru-0.22')
  : resolve('assets/models/vosk-model-small-ru-0.22');
const child = spawn(packed
  ? resolve(release ? 'release/win-unpacked/resources/eva-stop.exe' : 'bin/eva-stop.exe')
  : 'python',
  packed
    ? ['--model', modelPath, '--wake', 'ева']
    : ['-u', resolve('scripts/voice-stop.py'),
      '--model', modelPath, '--wake', 'ева'], {
  env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  stdio: ['pipe', 'pipe', 'pipe'],
});
let result = '';
child.stdout.on('data', chunk => { result += chunk.toString('utf8'); });
child.stderr.on('data', chunk => {
  console.error('Decoder:', chunk.toString('utf8').slice(0, 300));
});
await new Promise((done, fail) => {
  const timeout = setTimeout(() => fail(new Error('Vosk startup timeout')), 10_000);
  child.stdout.on('data', chunk => {
    if (chunk.toString('utf8').includes('"type": "ready"')) {
      clearTimeout(timeout);
      done();
    }
  });
});
for (let offset = 0; offset < pcm.length; offset += 960) {
  const frame = pcm.subarray(offset, offset + 960);
  const payload = Buffer.allocUnsafe(frame.byteLength + 4);
  payload.writeUInt32LE(frame.byteLength, 0);
  frame.copy(payload, 4);
  child.stdin.write(payload);
  await new Promise(resolveDelay => setTimeout(resolveDelay, 30));
}
await new Promise(resolveDelay => setTimeout(resolveDelay, 900));
console.log(result);
child.kill();
if (!result.includes('"type": "stop"')) process.exitCode = 1;
