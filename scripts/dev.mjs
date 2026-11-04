/**
 * Development runner: Vite HMR for React and automatic Electron restart when
 * main/preload/shared code changes. Does NOT package a Windows installer.
 */
import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, '..');
const electronBinary = require('electron');
// Vite deliberately does not export its CLI path via package exports.
const viteScript = resolve(root, 'node_modules/vite/bin/vite.js');
const watchers = [];
let vite;
let electron;
let closing = false;
let restartScheduled;
let refresh = Promise.resolve();

function log(message) {
  process.stdout.write(`[EVA dev] ${message}\n`);
}

async function buildMain() {
  for (const [input, output] of [
    ['src/main/main.ts', 'dist-electron/main.cjs'],
    ['src/preload.ts', 'dist-electron/preload.cjs'],
  ]) {
    await build({
      entryPoints: [resolve(root, input)],
      outfile: resolve(root, output),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node20',
      external: ['electron'],
      sourcemap: 'inline',
    });
  }
}

function launchElectron() {
  if (closing) return;
  log('Открываю Electron. Диагностика: %APPDATA%\\eva-windows\\diagnostics.log');
  electron = spawn(electronBinary, [
    '.',
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=9235',
  ], {
    cwd: root,
    env: { ...process.env, EVA_DEV_SERVER_URL: 'http://127.0.0.1:5173' },
    stdio: 'inherit',
  });
  const launched = electron;
  launched.on('exit', (code) => {
    if (electron === launched) electron = undefined;
    if (!closing) log(`Electron завершился с кодом ${code}. Исходники остаются под наблюдением.`);
  });
}

async function restartElectron() {
  if (closing) return;
  try {
    await buildMain();
  } catch (error) {
    log(`Ошибка сборки main/preload: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (closing) return;
  const previous = electron;
  if (previous && previous.exitCode === null) {
    log('Исходники main/preload изменились: перезапускаю Electron без сборки EXE.');
    await new Promise(resolveExit => {
      const timer = setTimeout(() => {
        // Electron is a local developer process, not an installed EXE.
        previous.kill();
        resolveExit();
      }, 4_000);
      previous.once('exit', () => {
        clearTimeout(timer);
        resolveExit();
      });
      previous.kill();
    });
  }
  launchElectron();
}

function scheduleRestart() {
  if (closing) return;
  if (restartScheduled) clearTimeout(restartScheduled);
  restartScheduled = setTimeout(() => {
    refresh = refresh.then(restartElectron).catch(error => log(String(error)));
  }, 350);
}

async function waitForVite() {
  for (let attempt = 0; attempt < 120 && !closing; attempt += 1) {
    try {
      const response = await fetch('http://127.0.0.1:5173/', { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return;
    } catch { /* Vite starting */ }
    await new Promise(resolveDelay => setTimeout(resolveDelay, 250));
  }
  throw new Error('Vite не отвечает на 127.0.0.1:5173');
}

function shutdown() {
  if (closing) return;
  closing = true;
  if (restartScheduled) clearTimeout(restartScheduled);
  for (const watcher of watchers) watcher.close();
  electron?.kill();
  vite?.kill();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

try {
  await buildMain();
  vite = spawn(process.execPath, [viteScript, '--host', '127.0.0.1'], {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
  });
  vite.on('exit', code => {
    if (!closing) {
      log(`Vite остановлен (${code}).`);
      shutdown();
    }
  });
  await waitForVite();
  for (const folder of ['src/main', 'src/shared']) {
    watchers.push(watch(resolve(root, folder), { recursive: true }, scheduleRestart));
  }
  watchers.push(watch(resolve(root, 'src/preload.ts'), scheduleRestart));
  launchElectron();
  log('Режим разработки запущен: React обновляется сразу, backend автоматически перезапускается.');
} catch (error) {
  log(error instanceof Error ? error.message : String(error));
  shutdown();
  process.exitCode = 1;
}
