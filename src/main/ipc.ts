import {
  ipcMain,
  shell,
  type BrowserWindow,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron';

import { IPC_CHANNELS } from './channels';
import { EvaController } from './controller';
import { isSafeExternalUrl } from './window';

export function registerIpc(
  controller: EvaController,
  window: BrowserWindow,
  onInterruptAudio: (pcm: unknown) => void = () => undefined,
): () => void {
  const invokeChannels = [
    IPC_CHANNELS.getSnapshot,
    IPC_CHANNELS.updateSettings,
    IPC_CHANNELS.saveSecret,
    IPC_CHANNELS.clearSecret,
    IPC_CHANNELS.setListening,
    IPC_CHANNELS.sendText,
    IPC_CHANNELS.submitAudio,
    IPC_CHANNELS.stop,
    IPC_CHANNELS.setCompact,
    IPC_CHANNELS.setAlwaysOnTop,
    IPC_CHANNELS.openExternal,
    IPC_CHANNELS.clearHistory,
  ];
  for (const channel of invokeChannels) ipcMain.removeHandler(channel);

  ipcMain.handle(IPC_CHANNELS.getSnapshot, (event) => {
    assertTrustedInvoke(event, window);
    return controller.getSnapshot();
  });
  ipcMain.handle(IPC_CHANNELS.updateSettings, (event, patch: unknown) => {
    assertTrustedInvoke(event, window);
    return controller.updateSettings(patch);
  });
  ipcMain.handle(IPC_CHANNELS.saveSecret, (event, name: unknown, value: unknown) => {
    assertTrustedInvoke(event, window);
    return controller.saveSecret(name, value);
  });
  ipcMain.handle(IPC_CHANNELS.clearSecret, (event, name: unknown) => {
    assertTrustedInvoke(event, window);
    return controller.clearSecret(name);
  });
  ipcMain.handle(IPC_CHANNELS.setListening, (event, enabled: unknown) => {
    assertTrustedInvoke(event, window);
    return controller.setListening(enabled);
  });
  ipcMain.handle(IPC_CHANNELS.sendText, (event, text: unknown) => {
    assertTrustedInvoke(event, window);
    return controller.sendText(text);
  });
  ipcMain.handle(IPC_CHANNELS.submitAudio, (event, audio: unknown, speechStartedAt: unknown) => {
    assertTrustedInvoke(event, window);
    return controller.submitAudio(audio, speechStartedAt);
  });
  ipcMain.handle(IPC_CHANNELS.stop, (event) => {
    assertTrustedInvoke(event, window);
    return controller.stop();
  });
  ipcMain.handle(IPC_CHANNELS.setCompact, (event, compact: unknown) => {
    assertTrustedInvoke(event, window);
    return controller.setCompact(compact);
  });
  ipcMain.handle(IPC_CHANNELS.setAlwaysOnTop, (event, value: unknown) => {
    assertTrustedInvoke(event, window);
    return controller.setAlwaysOnTop(value);
  });
  ipcMain.handle(IPC_CHANNELS.openExternal, async (event, rawUrl: unknown) => {
    assertTrustedInvoke(event, window);
    if (typeof rawUrl !== 'string' || rawUrl.length > 4_096 || !isSafeExternalUrl(rawUrl)) {
      throw new Error('Only valid HTTPS links can be opened');
    }
    await shell.openExternal(rawUrl);
  });
  ipcMain.handle(IPC_CHANNELS.clearHistory, (event) => {
    assertTrustedInvoke(event, window);
    return controller.clearHistory();
  });

  const playbackFinished = (event: IpcMainEvent, id: unknown) => {
    if (isTrustedEvent(event, window)) controller.playbackFinished(id);
  };
  const playbackFailed = (event: IpcMainEvent, id: unknown, reason: unknown) => {
    if (isTrustedEvent(event, window)) controller.playbackFailed(id, reason);
  };
  const interruptAudio = (event: IpcMainEvent, pcm: unknown) => {
    if (isTrustedEvent(event, window)) onInterruptAudio(pcm);
  };
  const minimize = (event: IpcMainEvent) => {
    if (isTrustedEvent(event, window)) window.minimize();
  };
  const close = (event: IpcMainEvent) => {
    if (isTrustedEvent(event, window)) window.hide();
  };

  ipcMain.on(IPC_CHANNELS.playbackFinished, playbackFinished);
  ipcMain.on(IPC_CHANNELS.playbackFailed, playbackFailed);
  ipcMain.on(IPC_CHANNELS.interruptAudio, interruptAudio);
  ipcMain.on(IPC_CHANNELS.minimize, minimize);
  ipcMain.on(IPC_CHANNELS.close, close);

  return () => {
    for (const channel of invokeChannels) ipcMain.removeHandler(channel);
    ipcMain.removeListener(IPC_CHANNELS.playbackFinished, playbackFinished);
    ipcMain.removeListener(IPC_CHANNELS.playbackFailed, playbackFailed);
    ipcMain.removeListener(IPC_CHANNELS.interruptAudio, interruptAudio);
    ipcMain.removeListener(IPC_CHANNELS.minimize, minimize);
    ipcMain.removeListener(IPC_CHANNELS.close, close);
  };
}

function assertTrustedInvoke(event: IpcMainInvokeEvent, window: BrowserWindow): void {
  if (!isTrustedSender(event.sender, event.senderFrame, window)) throw new Error('Untrusted IPC sender');
}

function isTrustedEvent(event: IpcMainEvent, window: BrowserWindow): boolean {
  return isTrustedSender(event.sender, event.senderFrame, window);
}

function isTrustedSender(
  sender: Electron.WebContents,
  senderFrame: Electron.WebFrameMain | null,
  window: BrowserWindow,
): boolean {
  return !window.isDestroyed() && sender === window.webContents && senderFrame === window.webContents.mainFrame;
}
