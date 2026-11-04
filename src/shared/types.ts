export type Phase = 'paused' | 'ready' | 'hearing' | 'transcribing' | 'thinking' | 'searching' | 'speaking' | 'error';
export type WindowMode = 'mini' | 'standard' | 'expanded';
export type FaceEmotion =
  | 'neutral' | 'listening' | 'thinking' | 'happy' | 'laugh'
  | 'irony' | 'skeptic' | 'surprise' | 'shock' | 'angry'
  | 'annoyed' | 'sad' | 'fear' | 'shy' | 'tired' | 'curious';
export type EntryKind = 'USER' | 'BOT' | 'STATUS' | 'HEARING' | 'STT' | 'THINK' | 'WEB' | 'SOURCE' | 'READY' | 'ERROR' | 'SKIP' | 'INTERRUPT' | 'OK' | 'WORK';
export interface LogEntry {
  id: string;
  timestamp: number;
  kind: EntryKind;
  text: string;
  url?: string;
}
export interface Settings {
  wakeWord: string;
  followupSeconds: number;
  sttLimit: number;
  webEnabled: boolean;
  webDailyLimit: number;
  city: string;
  timezone: string;
  model: string;
  sttModel: string;
  reasoningEffort: 'minimal' | 'low' | 'medium';
  ttsProvider: 'yandex' | 'openai';
  yandexVoice: string;
  openaiVoice: string;
  voiceSpeed: number;
  volume: number;
  micDeviceId: string;
  speakerDeviceId: string;
  micThreshold: number;
  voiceInterruptEnabled: boolean;
  visualizer: 'equalizer' | 'face';
  autoFaceEmotion: boolean;
  persona: string;
  alwaysOnTop: boolean;
  compact: boolean;
  startOnLogin: boolean;
  saveTranscripts: boolean;
}
export interface SecretStatus { openai: boolean; yandex: boolean; }
export interface AppSnapshot {
  settings: Settings;
  /** Current native layout, distinct from saved settings.compact preference. */
  windowMode: WindowMode;
  secrets: SecretStatus;
  phase: Phase;
  listening: boolean;
  busy: boolean;
  entries: LogEntry[];
  sttUsed: number;
  webUsed: number;
  transcript: string;
  faceEmotion: FaceEmotion;
  speechText?: string;
  voiceStopStatus?: 'off' | 'loading' | 'ready' | 'unavailable';
  error?: string;
}
export interface PlaybackPacket { id: string; wavBase64: string; }
export interface EvaApi {
  getSnapshot: () => Promise<AppSnapshot>;
  updateSettings: (patch: Partial<Settings>) => Promise<AppSnapshot>;
  saveSecret: (name: keyof SecretStatus, value: string) => Promise<SecretStatus>;
  clearSecret: (name: keyof SecretStatus) => Promise<SecretStatus>;
  setListening: (enabled: boolean) => Promise<void>;
  sendText: (text: string) => Promise<void>;
  submitAudio: (wav: ArrayBuffer, speechStartedAt: number) => Promise<void>;
  interruptAudio: (pcm: ArrayBuffer) => void;
  stop: () => Promise<void>;
  playbackFinished: (id: string) => void;
  playbackFailed: (id: string, reason: string) => void;
  setCompact: (compact: boolean) => Promise<void>;
  setAlwaysOnTop: (value: boolean) => Promise<void>;
  minimize: () => void;
  close: () => void;
  openExternal: (url: string) => Promise<void>;
  clearHistory: () => Promise<void>;
  onSnapshot: (callback: (data: AppSnapshot) => void) => () => void;
  onPlayback: (callback: (data: PlaybackPacket) => void) => () => void;
  onStopPlayback: (callback: () => void) => () => void;
}
declare global { interface Window { eva: EvaApi; } }
