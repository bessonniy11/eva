import { app, type Tray } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { PlaybackPacket } from '../shared/types';
import { IPC_CHANNELS } from './channels';
import { EvaController } from './controller';
import { configureDiagnostics } from './diagnostics';
import { HistoryStore } from './history';
import { registerIpc } from './ipc';
import { QuotaStore } from './quota';
import { SecretStore } from './secrets';
import { DEFAULT_SETTINGS, SettingsStore } from './settings';
import { createAppTray, createWindowController, type WindowController } from './window';
import { VoiceStopEngine } from './voice-stop';

let quitting = false;
let windowController: WindowController | undefined;
let controller: EvaController | undefined;
let disposeIpc: (() => void) | undefined;
let appTray: Tray | undefined;
let voiceStop: VoiceStopEngine | undefined;

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => windowController?.show());
  app.on('before-quit', () => {
    quitting = true;
    void controller?.stop();
    voiceStop?.dispose();
    disposeIpc?.();
  });
  app.on('activate', () => windowController?.show());
  app.on('window-all-closed', () => {
    // EVA remains available from the tray on Windows after its frameless window is hidden.
  });

  void app.whenReady().then(startApplication).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'Unknown startup error';
    console.error(`[EVA] Startup failed: ${sanitizeLogLine(message)}`);
    app.quit();
  });
}

async function startApplication(): Promise<void> {
  if (process.platform === 'win32') app.setAppUserModelId('com.eva.desktop');
  const preloadPath = resolvePreloadPath();
  const rendererUrl = resolveRendererUrl();
  windowController = createWindowController({
    preloadPath,
    rendererUrl,
    isQuitting: () => quitting,
  });

  appTray = createAppTray(windowController, () => {
    quitting = true;
    app.quit();
  });
  appTray.setToolTip('EVA');

  const userData = app.getPath('userData');
  configureDiagnostics(join(userData, 'diagnostics.log'));
  const settingsStore = new SettingsStore(join(userData, 'settings.json'));
  const secretStore = new SecretStore(join(userData, 'secrets.bin'), [
    'openai',
    'yandex',
  ]);
  const quotaStore = new QuotaStore(
    join(userData, 'quota.json'),
    DEFAULT_SETTINGS.webDailyLimit,
    DEFAULT_SETTINGS.sttLimit,
  );
  const historyStore = new HistoryStore(join(userData, 'history.json'));

  controller = new EvaController({
    settingsStore,
    secretStore,
    quotaStore,
    historyStore,
    emitSnapshot(snapshot) {
      voiceStop?.sync(snapshot);
      if (!windowController?.window.isDestroyed()) {
        windowController?.window.webContents.send(IPC_CHANNELS.snapshot, snapshot);
      }
    },
    emitPlayback(id, wavBase64) {
      if (windowController?.window.isDestroyed()) return;
      const packet: PlaybackPacket = { id, wavBase64 };
      windowController?.window.webContents.send(IPC_CHANNELS.playback, packet);
    },
    emitStopPlayback() {
      if (!windowController?.window.isDestroyed()) {
        windowController?.window.webContents.send(IPC_CHANNELS.stopPlayback);
      }
    },
    setCompact(compact) {
      windowController?.setCompact(compact);
    },
    setAlwaysOnTop(value) {
      windowController?.setAlwaysOnTop(value);
    },
    setStartOnLogin(value) {
      if (process.platform !== 'win32') return;
      app.setLoginItemSettings({ openAtLogin: value });
    },
  });

  disposeIpc = registerIpc(controller, windowController.window, (audio) => voiceStop?.push(audio));
  await controller.initialize();
  voiceStop = new VoiceStopEngine({
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    onStop(mode) { void controller?.stopFromVoice(mode); },
    onStatus(status) { controller?.setVoiceStopStatus(status); },
  });
  voiceStop.sync(controller.getSnapshot());
}

function resolvePreloadPath(): string {
  const candidates = [
    process.env.EVA_PRELOAD_PATH,
    join(app.getAppPath(), 'dist-electron', 'preload.cjs'),
    join(app.getAppPath(), 'dist-electron', 'preload.js'),
  ].filter((value): value is string => Boolean(value));
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

function resolveRendererUrl(): string {
  const developmentUrl =
    process.env.EVA_DEV_SERVER_URL ||
    process.env.EVA_RENDERER_URL ||
    process.env.ELECTRON_RENDERER_URL ||
    process.env.VITE_DEV_SERVER_URL;
  if (!app.isPackaged && developmentUrl) {
    const parsed = new URL(developmentUrl);
    const localHost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1';
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && localHost) {
      return parsed.toString();
    }
    throw new Error('Development renderer URL must use HTTP(S) on localhost');
  }

  const candidates = [
    join(app.getAppPath(), 'dist', 'index.html'),
    join(app.getAppPath(), 'index.html'),
  ];
  const file = candidates.find((candidate) => existsSync(candidate));
  if (!file) throw new Error('Renderer entry file was not found');
  return pathToFileURL(file).toString();
}

function sanitizeLogLine(value: string): string {
  return value.replace(/[\r\n\t]+/g, ' ').slice(0, 300);
}
