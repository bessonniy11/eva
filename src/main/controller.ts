import type {
  AppSnapshot,
  EntryKind,
  LogEntry,
  Phase,
  SecretStatus,
  Settings,
  WindowMode,
} from '../shared/types';
import { chunkText } from './audio';
import { ConversationMemory } from './conversation';
import { emotionFromUser } from './face-emotion';
import { recordDiagnostic } from './diagnostics';
import { HistoryStore, syncHistoryPersistence } from './history';
import { RemoteServiceError } from './http';
import { answerLocalDateTime } from './local-intents';
import { BusyError, SingleFlight } from './operation';
import { createAssistantResponse, shouldUseWebSearch, transcribeWav } from './openai';
import { PlaybackCoordinator, PlaybackFailure } from './playback';
import { QuotaExceededError, QuotaStore } from './quota';
import { SecretStorageUnavailableError, SecretStore, type SecretValues } from './secrets';
import { DEFAULT_SETTINGS, SettingsStore, validateSettingsPatch } from './settings';
import { synthesizeOpenAi, synthesizeYandex } from './tts';
import { WakeGate } from './wake';

const MAX_LOG_ENTRIES = 300;

export interface EvaControllerOptions {
  settingsStore: SettingsStore;
  secretStore: SecretStore;
  quotaStore: QuotaStore;
  historyStore: HistoryStore;
  emitSnapshot: (snapshot: AppSnapshot) => void;
  emitPlayback: (id: string, wavBase64: string) => void;
  emitStopPlayback: () => void;
  setWindowMode: (mode: WindowMode) => void;
  setAlwaysOnTop: (value: boolean) => void;
  setStartOnLogin: (value: boolean) => void;
}

export class EvaController {
  private readonly flight = new SingleFlight();
  private readonly wakeGate = new WakeGate();
  private readonly playback: PlaybackCoordinator;
  private readonly conversation = new ConversationMemory(5);
  private operationEpoch = 0;
  private initialized = false;
  private historyWrite: Promise<void> = Promise.resolve();
  private quotaWebUsed = 0;
  private quotaSttUsed = 0;
  private state: AppSnapshot = {
    settings: { ...DEFAULT_SETTINGS },
    windowMode: DEFAULT_SETTINGS.compact ? 'mini' : 'standard',
    secrets: { openai: false, yandex: false },
    phase: 'paused',
    listening: false,
    busy: false,
    entries: [],
    sttUsed: 0,
    webUsed: 0,
    transcript: '',
    faceEmotion: 'neutral',
    voiceStopStatus: 'loading',
  };

  constructor(private readonly options: EvaControllerOptions) {
    this.playback = new PlaybackCoordinator(options.emitPlayback, options.emitStopPlayback);
  }

  async initialize(): Promise<AppSnapshot> {
    if (this.initialized) return this.snapshot();

    const settings = await this.options.settingsStore.get();
    this.state.settings = settings;
    this.state.windowMode = settings.compact ? 'mini' : 'standard';
    if (settings.saveTranscripts) {
      const history = await this.options.historyStore.load();
      this.state.entries = history.entries;
      this.state.transcript = history.transcript;
    } else {
      await this.options.historyStore.clear();
    }
    this.options.quotaStore.setLimits(settings.webDailyLimit, settings.sttLimit);
    const quota = await this.options.quotaStore.snapshot();
    this.quotaWebUsed = quota.webUsed;
    this.quotaSttUsed = quota.sttUsed;
    this.state.webUsed = quota.webUsed;
    this.state.sttUsed = quota.sttUsed;
    this.applySettings(settings);

    try {
      const secrets = await this.options.secretStore.load();
      this.state.secrets = secretStatus(secrets);
    } catch (error) {
      this.state.secrets = { openai: false, yandex: false };
      this.state.error = safeErrorMessage(error);
      this.state.phase = 'error';
      this.addEntry('ERROR', this.state.error);
    }

    if (this.state.phase !== 'error') {
      this.addEntry('STATUS', 'Голосовое прослушивание приостановлено.');
    }
    this.initialized = true;
    this.publish();
    return this.snapshot();
  }

  getSnapshot(): AppSnapshot {
    return this.snapshot();
  }

  async updateSettings(rawPatch: unknown): Promise<AppSnapshot> {
    const patch = validateSettingsPatch(rawPatch);
    const previousPersona = this.state.settings.persona;
    const settings = await this.options.settingsStore.update(patch);
    this.state.settings = settings;
    this.state.error = undefined;
    try {
      if (patch.persona !== undefined) {
        this.conversation.resetIfPersonaChanged(previousPersona, settings.persona);
      }
      this.options.quotaStore.setLimits(settings.webDailyLimit, settings.sttLimit);
      this.applySettings(settings, patch);
      const quota = await this.options.quotaStore.snapshot();
      this.quotaWebUsed = quota.webUsed;
      this.quotaSttUsed = quota.sttUsed;
      this.state.webUsed = quota.webUsed;
      this.state.sttUsed = quota.sttUsed;
      if (patch.saveTranscripts !== undefined) await this.syncHistory();
    } catch (error) {
      // The file is already saved. A failed resize must not hide the new settings.
      recordDiagnostic('settings-apply-failed', {
        kind: error instanceof Error ? error.name : 'UnknownError',
      });
    }
    this.publish();
    return this.snapshot();
  }

  async saveSecret(rawName: unknown, rawValue: unknown): Promise<SecretStatus> {
    const name = validateSecretName(rawName);
    if (typeof rawValue !== 'string' || !rawValue.trim() || rawValue.length > 16_384) {
      throw new Error('Secret value must contain 1-16384 characters');
    }
    await this.options.secretStore.update({ [name]: rawValue.trim() });
    const secrets = await this.options.secretStore.load();
    this.state.secrets = secretStatus(secrets);
    this.state.error = undefined;
    this.addEntry('OK', `Ключ ${name === 'openai' ? 'OpenAI' : 'Yandex'} сохранён безопасно.`);
    this.publish();
    return { ...this.state.secrets };
  }

  async clearSecret(rawName: unknown): Promise<SecretStatus> {
    const name = validateSecretName(rawName);
    await this.options.secretStore.update({ [name]: undefined });
    const secrets = await this.options.secretStore.load();
    this.state.secrets = secretStatus(secrets);
    this.state.error = undefined;
    this.addEntry('OK', `Ключ ${name === 'openai' ? 'OpenAI' : 'Yandex'} удалён.`);
    this.publish();
    return { ...this.state.secrets };
  }

  async setListening(rawEnabled: unknown): Promise<void> {
    if (typeof rawEnabled !== 'boolean') throw new Error('Listening state must be boolean');
    if (this.state.listening === rawEnabled) return;
    this.state.listening = rawEnabled;
    if (!rawEnabled) this.wakeGate.reset();
    if (!this.flight.busy) this.state.phase = rawEnabled ? 'ready' : 'paused';
    this.state.error = undefined;
    this.addEntry(
      rawEnabled ? 'READY' : 'STATUS',
      rawEnabled ? 'Голосовое прослушивание включено.' : 'Голосовое прослушивание приостановлено.',
    );
    this.publish();
  }

  async sendText(rawText: unknown): Promise<void> {
    const text = validateText(rawText);
    this.state.faceEmotion = this.state.settings.autoFaceEmotion ? emotionFromUser(text) : 'neutral';
    this.addEntry('USER', text);
    await this.runExclusive((signal) => this.respondToText(text, signal));
  }

  async submitAudio(rawAudio: unknown, rawSpeechStartedAt: unknown): Promise<void> {
    const wav = validateWav(rawAudio);
    const speechStartedAt = validateSpeechStartedAt(rawSpeechStartedAt);
    if (!this.state.listening) {
      this.addEntry('SKIP', 'Аудио пропущено: голосовое прослушивание приостановлено.');
      this.publish();
      return;
    }

    await this.runExclusive(async (signal) => {
      recordDiagnostic('audio-submitted', { phase: this.state.phase });
      this.setPhase('hearing');
      this.addEntry('HEARING', 'Речь обнаружена.');
      this.setPhase('transcribing');

      const quota = await this.options.quotaStore.consume('stt');
      this.quotaSttUsed = quota.sttUsed;
      this.state.sttUsed = quota.sttUsed;
      this.publish();

      const secrets = await this.requireSecrets();
      recordDiagnostic('transcription-start', { phase: this.state.phase });
      const transcript = await transcribeWav(
        requireSecret(secrets, 'openai', 'OpenAI API key'),
        wav,
        this.state.settings.sttModel,
        signal,
      );
      if (signal.aborted) throw abortFromSignal(signal);
      recordDiagnostic('transcription-complete', { phase: this.state.phase });

      this.state.transcript = transcript;
      this.queueHistorySync();
      this.addEntry('STT', transcript || '(речь не распознана)');
      if (!transcript) {
        this.addEntry('SKIP', 'Речь не распознана.');
        this.finishPhase();
        return;
      }

      const gate = this.wakeGate.check(
        transcript,
        this.state.settings.wakeWord,
        speechStartedAt,
      );
      recordDiagnostic('wake-gate', {
        kind: gate.accepted ? (gate.triggeredWake ? 'Wake' : 'Followup') : 'Ignored',
      });
      if (!gate.accepted) {
        this.addEntry('SKIP', `Ключевое слово «${this.state.settings.wakeWord}» не обнаружено.`);
        this.finishPhase();
        return;
      }

      // An accepted utterance consumes the previous follow-up window. A new
      // one is armed only after the response audio has fully finished playing.
      this.wakeGate.reset();

      if (!gate.text) {
        this.addEntry('BOT', 'Да?');
        await this.speakText('Да?', secrets, signal);
        this.wakeGate.armFollowup(this.state.settings.followupSeconds);
        this.finishPhase();
        return;
      }

      this.addEntry('USER', gate.text);
      this.state.faceEmotion = this.state.settings.autoFaceEmotion
        ? emotionFromUser(gate.text) : 'neutral';
      await this.respondToText(gate.text, signal, secrets, true);
    });
  }

  async stop(): Promise<void> {
    const wasBusy = this.flight.busy || this.playback.waiting;
    if (wasBusy) this.operationEpoch += 1;
    this.playback.stop();
    this.flight.stop();
    if (wasBusy) {
      // A manual stop is a continuation of the active conversation, not the
      // end of it. Without this, a follow-up without the wake name is silently
      // discarded, making the assistant appear to have lost its microphone.
      if (this.state.listening) {
        this.wakeGate.armFollowup(this.state.settings.followupSeconds);
        recordDiagnostic('manual-stop-followup', { kind: 'Armed' });
        if (this.state.settings.followupSeconds > 0) {
          this.addEntry('READY',
            `Можно продолжить без имени в течение ${this.state.settings.followupSeconds} секунд.`);
        }
      } else {
        this.wakeGate.reset();
      }
      this.addEntry('INTERRUPT', 'Остановлено. Можно продолжить разговор.');
    }
    this.state.error = undefined;
    this.state.phase = this.state.listening ? 'ready' : 'paused';
    this.state.speechText = undefined;
    this.state.faceEmotion = 'neutral';
    this.publish();
  }

  async stopFromVoice(mode: 'named' | 'bare'): Promise<void> {
    if (!this.flight.busy && !this.playback.waiting) return;
    this.operationEpoch += 1;
    this.playback.stop();
    this.flight.stop();
    this.wakeGate.armFollowup(this.state.settings.followupSeconds);
    this.state.error = undefined;
    this.state.phase = this.state.listening ? 'ready' : 'paused';
    this.state.speechText = undefined;
    this.state.faceEmotion = 'neutral';
    this.addEntry('INTERRUPT',
      mode === 'named' ? `Услышала «${this.state.settings.wakeWord}, стоп». Ответ прерван.`
        : 'Услышала «Стоп». Ответ прерван.');
    this.publish();
  }

  setVoiceStopStatus(status: 'off' | 'loading' | 'ready' | 'unavailable'): void {
    if (this.state.voiceStopStatus === status) return;
    this.state.voiceStopStatus = status;
    if (status === 'ready') {
      this.addEntry('STATUS',
        `Голосовые команды «${this.state.settings.wakeWord}, стоп» и «Стоп» готовы (локально).`);
    } else if (status === 'unavailable') {
      this.addEntry('STATUS',
        'Локальное голосовое прерывание недоступно; кнопка остановки продолжает работать.');
    }
    this.publish();
  }

  playbackFinished(rawId: unknown): boolean {
    if (typeof rawId !== 'string' || rawId.length < 1 || rawId.length > 128) return false;
    return this.playback.acknowledge(rawId);
  }

  playbackFailed(rawId: unknown, rawReason: unknown): boolean {
    if (typeof rawId !== 'string' || rawId.length < 1 || rawId.length > 128) return false;
    const reason = typeof rawReason === 'string' && rawReason.length <= 200
      ? rawReason : 'Ошибка воспроизведения звука';
    return this.playback.fail(rawId, reason);
  }

  async setCompact(rawCompact: unknown): Promise<void> {
    if (typeof rawCompact !== 'boolean') throw new Error('compact must be boolean');
    // false opens the full dialog/settings temporarily. true returns to the
    // saved preference: miniature 320x128 OR classic 390x300 widget.
    const mode: WindowMode = rawCompact
      ? this.state.settings.compact ? 'mini' : 'standard'
      : 'expanded';
    if (this.state.windowMode === mode) return;
    this.options.setWindowMode(mode);
    this.state.windowMode = mode;
    this.publish();
  }

  async setAlwaysOnTop(rawValue: unknown): Promise<void> {
    if (typeof rawValue !== 'boolean') throw new Error('alwaysOnTop must be boolean');
    await this.updateSettings({ alwaysOnTop: rawValue });
  }

  async clearHistory(): Promise<void> {
    this.state.entries = [];
    this.state.transcript = '';
    this.state.error = undefined;
    this.conversation.clear();
    await this.syncHistory();
    this.publish();
  }

  private async respondToText(
    text: string,
    signal: AbortSignal,
    providedSecrets?: SecretValues,
    armFollowupAfterPlayback = false,
  ): Promise<void> {
    if (signal.aborted) throw abortFromSignal(signal);
    const localAnswer = answerLocalDateTime(text, this.state.settings.timezone);
    if (localAnswer) {
      const secrets = providedSecrets ?? (await this.requireSecrets());
      if (signal.aborted) throw abortFromSignal(signal);
      this.addEntry('BOT', localAnswer);
      this.state.faceEmotion = 'neutral';
      await this.speakText(localAnswer, secrets, signal);
      if (!this.conversation.commitCompleted(text, localAnswer, signal)) throw abortFromSignal(signal);
      if (armFollowupAfterPlayback) this.wakeGate.armFollowup(this.state.settings.followupSeconds);
      this.finishPhase();
      return;
    }

    const secrets = providedSecrets ?? (await this.requireSecrets());
    if (signal.aborted) throw abortFromSignal(signal);
    const openAiKey = requireSecret(secrets, 'openai', 'OpenAI API key');
    const wantsFreshWeb = this.state.settings.webEnabled && shouldUseWebSearch(text);

    if (wantsFreshWeb) {
      this.setPhase('searching');
      this.addEntry('WEB', 'Ищу свежую информацию в интернете.');
      const quota = await this.options.quotaStore.consume('web');
      this.quotaWebUsed = quota.webUsed;
      this.state.webUsed = quota.webUsed;
      this.publish();
    } else {
      this.setPhase('thinking');
    }
    this.addEntry('THINK', 'Готовлю ответ.');

    const response = await createAssistantResponse(
      openAiKey,
      text,
      {
        persona: this.state.settings.persona,
        model: this.state.settings.model,
        reasoningEffort: this.state.settings.reasoningEffort,
        timezone: this.state.settings.timezone,
        city: this.state.settings.city,
        enableWebSearch: wantsFreshWeb,
        webSearchConfigured: this.state.settings.webEnabled,
        history: this.conversation.messages(),
        includeFaceEmotion: this.state.settings.visualizer === 'face' &&
          this.state.settings.autoFaceEmotion,
      },
      signal,
    );
    if (signal.aborted) throw abortFromSignal(signal);
    this.state.faceEmotion = this.state.settings.autoFaceEmotion
      ? response.emotion ?? 'neutral' : 'neutral';

    for (const source of response.sources) {
      console.info(`[EVA] Web source: ${source}`);
      this.addEntry('SOURCE', safeSourceLabel(source), source);
    }
    this.addEntry('BOT', response.text);
    await this.speakText(response.text, secrets, signal);
    if (!this.conversation.commitCompleted(text, response.text, signal)) throw abortFromSignal(signal);
    if (armFollowupAfterPlayback) this.wakeGate.armFollowup(this.state.settings.followupSeconds);
    this.finishPhase();
  }

  private async speakText(
    text: string,
    secrets: SecretValues,
    signal: AbortSignal,
  ): Promise<void> {
    this.setPhase('speaking');
    const settings = this.state.settings;
    for (const chunk of chunkText(text, 1_800)) {
      if (signal.aborted) throw abortFromSignal(signal);
      const wav =
        settings.ttsProvider === 'yandex'
          ? await synthesizeYandex(
              chunk,
              {
                apiKey: requireSecret(secrets, 'yandex', 'Yandex API key'),
                voice: settings.yandexVoice,
                language: detectYandexLanguage(chunk),
                speed: settings.voiceSpeed,
              },
              signal,
            )
          : await synthesizeOpenAi(
              requireSecret(secrets, 'openai', 'OpenAI API key'),
              chunk,
              settings.openaiVoice,
              settings.voiceSpeed,
              signal,
            );
      if (signal.aborted) throw abortFromSignal(signal);
      this.state.speechText = chunk;
      this.publish();
      await this.playback.play(wav, signal);
      recordDiagnostic('playback-complete', { phase: this.state.phase });
    }
    this.state.speechText = undefined;
    this.publish();
  }

  private async requireSecrets(): Promise<SecretValues> {
    const secrets = await this.options.secretStore.load();
    this.state.secrets = secretStatus(secrets);
    return secrets;
  }

  private async runExclusive(work: (signal: AbortSignal) => Promise<void>): Promise<void> {
    // Each accepted operation has its own generation. A canceled request can
    // still settle later; it must not change the status of a newer request.
    if (this.flight.busy) {
      const message = new BusyError().message;
      this.addEntry('WORK', message);
      this.publish();
      return;
    }
    const epoch = ++this.operationEpoch;
    try {
      await this.flight.run(work);
    } catch (error) {
      if (epoch !== this.operationEpoch) {
        recordDiagnostic('stale-request-ignored', { kind: 'Canceled' });
        return;
      }
      recordDiagnostic('request-failure', {
        phase: this.state.phase,
        kind: error instanceof Error ? error.name : 'UnknownError',
        ...(error instanceof RemoteServiceError ? { httpStatus: error.status } : {}),
        ...(error instanceof Error && error.cause && typeof error.cause === 'object' &&
          'code' in error.cause && typeof error.cause.code === 'string'
          ? { causeCode: error.cause.code } : {}),
      });
      if (error instanceof BusyError) {
        this.state.error = error.message;
        this.addEntry('WORK', error.message);
      } else if (isAbortError(error)) {
        this.state.error = undefined;
        this.state.phase = this.state.listening ? 'ready' : 'paused';
      } else if (error instanceof PlaybackFailure) {
        const message = safeErrorMessage(error);
        this.state.error = message;
        this.addEntry('ERROR', message);
        // Audio errors must not leave the assistant stuck in speaking/error.
        // The renderer can now reopen the microphone on the next snapshot.
        this.state.phase = this.state.listening ? 'ready' : 'paused';
      } else {
        const message = safeErrorMessage(error);
        this.state.phase = 'error';
        this.state.error = message;
        this.addEntry('ERROR', message);
      }
    } finally {
      if (epoch === this.operationEpoch) {
        this.state.speechText = undefined;
        recordDiagnostic('request-finalized', { phase: this.state.phase });
        this.state.busy = this.flight.busy;
        this.publish();
      }
    }
  }

  private applySettings(settings: Settings, patch?: Partial<Settings>): void {
    if (!patch || patch.compact !== undefined) {
      const mode: WindowMode = settings.compact ? 'mini' : 'standard';
      this.options.setWindowMode(mode);
      this.state.windowMode = mode;
    }
    if (!patch || patch.alwaysOnTop !== undefined) this.options.setAlwaysOnTop(settings.alwaysOnTop);
    if (!patch || patch.startOnLogin !== undefined) this.options.setStartOnLogin(settings.startOnLogin);
  }

  private setPhase(phase: Phase): void {
    this.state.phase = phase;
    this.state.error = undefined;
    this.publish();
  }

  private finishPhase(): void {
    this.state.phase = this.state.listening ? 'ready' : 'paused';
    if (this.state.listening) this.addEntry('READY', 'Готова.');
    this.publish();
  }

  private addEntry(kind: EntryKind, text: string, url?: string): void {
    const entry: LogEntry = {
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      kind,
      text: text.slice(0, 20_000),
      ...(url ? { url } : {}),
    };
    this.state.entries = [...this.state.entries, entry].slice(-MAX_LOG_ENTRIES);
    this.queueHistorySync();
  }

  private queueHistorySync(): void {
    const save = this.state.settings.saveTranscripts;
    const history = {
      entries: this.state.entries.map((entry) => ({ ...entry })),
      transcript: this.state.transcript,
    };
    this.historyWrite = this.historyWrite
      .catch(() => undefined)
      .then(() => syncHistoryPersistence(this.options.historyStore, save, history))
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : 'unknown history error';
        console.error(`[EVA] History persistence failed: ${message.replace(/[\r\n\t]+/g, ' ').slice(0, 160)}`);
      });
  }

  private async syncHistory(): Promise<void> {
    this.queueHistorySync();
    await this.historyWrite;
  }

  private publish(): void {
    this.options.emitSnapshot(this.snapshot());
  }

  private snapshot(): AppSnapshot {
    return {
      ...this.state,
      busy: this.flight.busy,
      settings: { ...this.state.settings },
      secrets: { ...this.state.secrets },
      entries: this.state.entries.map((entry) => ({ ...entry })),
      sttUsed: this.quotaSttUsed,
      webUsed: this.quotaWebUsed,
      ...(this.state.error ? { error: this.state.error } : { error: undefined }),
    };
  }
}

function validateText(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Text input must be a string');
  const text = value.trim();
  if (!text || text.length > 20_000) throw new Error('Text input must contain 1-20000 characters');
  return text;
}

function validateWav(value: unknown): Uint8Array {
  let bytes: Uint8Array;
  if (value instanceof ArrayBuffer) {
    bytes = new Uint8Array(value);
  } else if (value instanceof Uint8Array) {
    bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  } else if (ArrayBuffer.isView(value)) {
    bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  } else {
    throw new Error('Audio input must be a WAV ArrayBuffer');
  }
  if (bytes.byteLength < 44 || bytes.byteLength > 25 * 1024 * 1024) {
    throw new Error('WAV input must be between 44 bytes and 25 MiB');
  }
  if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 12) !== 'WAVE') {
    throw new Error('Audio input is not a RIFF/WAVE file');
  }
  return new Uint8Array(bytes);
}

function validateSpeechStartedAt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error('speechStartedAt must be a non-negative timestamp');
  }
  if (value > Date.now() + 5 * 60_000) throw new Error('speechStartedAt is too far in the future');
  return value;
}

function validateSecretName(value: unknown): keyof SecretStatus {
  if (value !== 'openai' && value !== 'yandex') throw new Error('Unknown secret name');
  return value;
}

function secretStatus(secrets: SecretValues): SecretStatus {
  return {
    openai: Boolean(secrets.openai),
    yandex: Boolean(secrets.yandex),
  };
}

function requireSecret(secrets: SecretValues, key: keyof SecretStatus, label: string): string {
  const value = secrets[key];
  if (!value) throw new Error(`${label} is not configured`);
  return value;
}

function detectYandexLanguage(text: string): string {
  return /[\u0400-\u04ff]/u.test(text) ? 'ru-RU' : 'en-US';
}

function safeSourceLabel(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    return url.hostname || rawUrl;
  } catch {
    return 'Источник';
  }
}

function safeErrorMessage(error: unknown): string {
  if (
    error instanceof PlaybackFailure ||
    error instanceof BusyError ||
    error instanceof QuotaExceededError ||
    error instanceof SecretStorageUnavailableError ||
    error instanceof RemoteServiceError
  ) {
    return error.message;
  }
  if (error instanceof TypeError && /fetch/i.test(error.message)) return 'Ошибка сетевого запроса';
  if (error instanceof Error && /^[A-Za-z0-9 .,:'()/_-]{1,240}$/.test(error.message)) return error.message;
  return 'Запрос не выполнен';
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === 'AbortError'
    : error instanceof Error && error.name === 'AbortError';
}

function abortFromSignal(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  return new DOMException('Operation aborted', 'AbortError');
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.subarray(start, end));
}
