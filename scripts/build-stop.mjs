/** Package a standalone local Russian Vosk helper for Electron/Windows. */
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const model = resolve(root, 'assets/models/vosk-model-small-ru-0.22/am/final.mdl');
const python = resolve(root, '.voice-stop-venv/Scripts/python.exe');
if (!existsSync(model)) {
  throw new Error('Russian Vosk model missing. Run powershell -File scripts/setup-voice-stop.ps1');
}
if (!existsSync(python)) {
  throw new Error('Build venv missing. Run: python -m venv .voice-stop-venv; .voice-stop-venv/Scripts/python -m pip install -r scripts/requirements-voice-stop.txt');
}
mkdirSync(resolve(root, 'bin'), { recursive: true });
const target = resolve(root, 'bin/eva-stop.exe');
const source = resolve(root, 'scripts/voice-stop.py');
if (existsSync(target) && statSync(target).mtimeMs >= statSync(source).mtimeMs) {
  console.log('[EVA] Offline stop helper is up to date.');
  process.exit(0);
}
const result = spawnSync(python, [
  '-m', 'PyInstaller', '--noconfirm', '--clean', '--onefile',
  '--name', 'eva-stop',
  '--distpath', resolve(root, 'bin'),
  '--workpath', resolve(root, '.voice-stop-build/build'),
  '--specpath', resolve(root, '.voice-stop-build'),
  '--collect-binaries', 'vosk',
  source,
], { cwd: root, stdio: 'inherit', windowsHide: true });
if (result.error) throw result.error;
if (result.status !== 0) {
  throw new Error('Building the offline voice-stop helper failed');
}
console.log('[EVA] Standalone voice-stop helper ready.');
