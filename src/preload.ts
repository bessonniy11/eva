import { contextBridge, ipcRenderer } from 'electron';

import type { AppSnapshot, EvaApi, PlaybackPacket, SecretStatus, Settings } from './shared/types';
import { IPC_CHANNELS } from './main/channels';

function onSnapshot(callback: (data: AppSnapshot) => void): () => void {
  const wrapped = (_event: Electron.IpcRendererEvent, data: AppSnapshot) => callback(data);
  ipcRenderer.on(IPC_CHANNELS.snapshot, wrapped);
  return () => ipcRenderer.removeListener(IPC_CHANNELS.snapshot, wrapped);
}

function onPlayback(callback: (data: PlaybackPacket) => void): () => void {
  const wrapped = (_event: Electron.IpcRendererEvent, data: PlaybackPacket) => callback(data);
  ipcRenderer.on(IPC_CHANNELS.playback, wrapped);
  return () => ipcRenderer.removeListener(IPC_CHANNELS.playback, wrapped);
}

function onStopPlayback(callback: () => void): () => void {
  const wrapped = () => callback();
  ipcRenderer.on(IPC_CHANNELS.stopPlayback, wrapped);
  return () => ipcRenderer.removeListener(IPC_CHANNELS.stopPlayback, wrapped);
}

const evaApi: EvaApi = Object.freeze({
  getSnapshot: (): Promise<AppSnapshot> => ipcRenderer.invoke(IPC_CHANNELS.getSnapshot),
  updateSettings: (patch: Partial<Settings>): Promise<AppSnapshot> =>
    ipcRenderer.invoke(IPC_CHANNELS.updateSettings, patch),
  saveSecret: (name: keyof SecretStatus, value: string): Promise<SecretStatus> =>
    ipcRenderer.invoke(IPC_CHANNELS.saveSecret, name, value),
  clearSecret: (name: keyof SecretStatus): Promise<SecretStatus> =>
    ipcRenderer.invoke(IPC_CHANNELS.clearSecret, name),
  setListening: (enabled: boolean): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.setListening, enabled),
  sendText: (text: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.sendText, text),
  submitAudio: (wav: ArrayBuffer, speechStartedAt: number): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.submitAudio, wav, speechStartedAt),
  interruptAudio: (pcm: ArrayBuffer): void =>
    ipcRenderer.send(IPC_CHANNELS.interruptAudio, pcm),
  stop: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.stop),
  playbackFinished: (id: string): void => ipcRenderer.send(IPC_CHANNELS.playbackFinished, id),
  playbackFailed: (id: string, reason: string): void =>
    ipcRenderer.send(IPC_CHANNELS.playbackFailed, id, reason),
  setCompact: (compact: boolean): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.setCompact, compact),
  setAlwaysOnTop: (value: boolean): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.setAlwaysOnTop, value),
  minimize: (): void => ipcRenderer.send(IPC_CHANNELS.minimize),
  close: (): void => ipcRenderer.send(IPC_CHANNELS.close),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.openExternal, url),
  clearHistory: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.clearHistory),
  onSnapshot,
  onPlayback,
  onStopPlayback,
});

contextBridge.exposeInMainWorld('eva', evaApi);
