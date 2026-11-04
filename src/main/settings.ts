import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { Settings } from '../shared/types';

const systemTimezone = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
})();

export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  wakeWord: 'Ева',
  followupSeconds: 60,
  sttLimit: 200,
  webEnabled: true,
  webDailyLimit: 20,
  city: '',
  timezone: systemTimezone,
  model: 'gpt-5-mini',
  sttModel: 'gpt-4o-mini-transcribe',
  reasoningEffort: 'low',
  ttsProvider: 'yandex',
  yandexVoice: 'marina',
  openaiVoice: 'nova',
  voiceSpeed: 1,
  volume: 0.8,
  micDeviceId: '',
  speakerDeviceId: '',
  micThreshold: 0.028,
  voiceInterruptEnabled: true,
  visualizer: 'face',
  autoFaceEmotion: true,
  persona: 'Ты — Ева, остроумная ИИ-подруга. Отвечай в женском роде, естественно, тепло и с лёгкой иронией.',
  alwaysOnTop: true,
  compact: true,
  startOnLogin: false,
  saveTranscripts: true,
});

const SETTING_KEYS = new Set<keyof Settings>(Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]);

export class SettingsStore {
  private loaded?: Settings;

  constructor(private readonly path: string) {}

  async get(): Promise<Settings> {
    if (!this.loaded) this.loaded = await this.load();
    return { ...this.loaded };
  }

  async update(patch: Partial<Settings>): Promise<Settings> {
    const current = await this.get();
    const validated = validateSettingsPatch(patch);
    const next: Settings = { ...current, ...validated };
    await this.persist(next);
    this.loaded = next;
    return { ...next };
  }

  private async load(): Promise<Settings> {
    try {
      const value = JSON.parse(await readFile(this.path, 'utf8')) as unknown;
      return parseStoredSettings(value);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || error instanceof SyntaxError) return { ...DEFAULT_SETTINGS };
      throw error;
    }
  }

  private async persist(value: Settings): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const tempPath = `${this.path}.tmp`;
    await writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await rename(tempPath, this.path);
  }
}

export function validateSettingsPatch(value: unknown): Partial<Settings> {
  if (!isRecord(value)) throw new Error('Settings update must be an object');
  const result: Partial<Settings> = {};
  for (const [rawKey, rawValue] of Object.entries(value)) {
    const key = rawKey as keyof Settings;
    if (!SETTING_KEYS.has(key)) throw new Error(`Unknown setting: ${rawKey}`);
    switch (key) {
      case 'wakeWord':
        result.wakeWord = boundedText(rawValue, 'wakeWord', 1, 32);
        break;
      case 'followupSeconds':
        result.followupSeconds = boundedInteger(rawValue, 'followupSeconds', 0, 120);
        break;
      case 'sttLimit':
        result.sttLimit = boundedInteger(rawValue, 'sttLimit', 0, 1_000);
        break;
      case 'webEnabled':
        result.webEnabled = booleanValue(rawValue, 'webEnabled');
        break;
      case 'webDailyLimit':
        result.webDailyLimit = boundedInteger(rawValue, 'webDailyLimit', 0, 1_000);
        break;
      case 'city':
        result.city = boundedText(rawValue, 'city', 0, 120);
        break;
      case 'timezone': {
        const timezone = boundedText(rawValue, 'timezone', 1, 100);
        try {
          new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date());
        } catch {
          throw new Error('timezone must be a valid IANA time zone');
        }
        result.timezone = timezone;
        break;
      }
      case 'model':
        result.model = modelName(rawValue, 'model');
        break;
      case 'sttModel':
        result.sttModel = modelName(rawValue, 'sttModel');
        break;
      case 'reasoningEffort':
        if (rawValue !== 'minimal' && rawValue !== 'low' && rawValue !== 'medium') {
          throw new Error('reasoningEffort must be minimal, low, or medium');
        }
        result.reasoningEffort = rawValue;
        break;
      case 'ttsProvider':
        if (rawValue !== 'yandex' && rawValue !== 'openai') {
          throw new Error('ttsProvider must be yandex or openai');
        }
        result.ttsProvider = rawValue;
        break;
      case 'yandexVoice':
        result.yandexVoice = identifier(rawValue, 'yandexVoice', 64);
        break;
      case 'openaiVoice':
        result.openaiVoice = identifier(rawValue, 'openaiVoice', 64);
        break;
      case 'voiceSpeed':
        result.voiceSpeed = boundedNumber(rawValue, 'voiceSpeed', 0.25, 4);
        break;
      case 'volume':
        result.volume = boundedNumber(rawValue, 'volume', 0, 1);
        break;
      case 'micDeviceId':
        result.micDeviceId = boundedText(rawValue, 'micDeviceId', 0, 512);
        break;
      case 'speakerDeviceId':
        result.speakerDeviceId = boundedText(rawValue, 'speakerDeviceId', 0, 512);
        break;
      case 'micThreshold':
        result.micThreshold = boundedNumber(rawValue, 'micThreshold', 0, 1);
        break;
      case 'voiceInterruptEnabled':
        result.voiceInterruptEnabled = booleanValue(rawValue, 'voiceInterruptEnabled');
        break;
      case 'visualizer':
        if (rawValue !== 'equalizer' && rawValue !== 'face') {
          throw new Error('visualizer must be equalizer or face');
        }
        result.visualizer = rawValue;
        break;
      case 'autoFaceEmotion':
        result.autoFaceEmotion = booleanValue(rawValue, 'autoFaceEmotion');
        break;
      case 'persona':
        result.persona = boundedText(rawValue, 'persona', 1, 8_000);
        break;
      case 'alwaysOnTop':
        result.alwaysOnTop = booleanValue(rawValue, 'alwaysOnTop');
        break;
      case 'compact':
        result.compact = booleanValue(rawValue, 'compact');
        break;
      case 'startOnLogin':
        result.startOnLogin = booleanValue(rawValue, 'startOnLogin');
        break;
      case 'saveTranscripts':
        result.saveTranscripts = booleanValue(rawValue, 'saveTranscripts');
        break;
    }
  }
  return result;
}

function parseStoredSettings(value: unknown): Settings {
  if (!isRecord(value)) return { ...DEFAULT_SETTINGS };
  const result: Settings = { ...DEFAULT_SETTINGS };
  for (const key of SETTING_KEYS) {
    if (!(key in value)) continue;
    try {
      Object.assign(result, validateSettingsPatch({ [key]: value[key] }));
    } catch {
      // A bad non-secret field falls back to its default instead of preventing startup.
    }
  }
  return result;
}

function boundedText(value: unknown, name: string, min: number, max: number): string {
  if (typeof value !== 'string') throw new Error(`${name} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw new Error(`${name} must contain ${min}-${max} characters`);
  }
  return trimmed;
}

function identifier(value: unknown, name: string, max: number): string {
  const text = boundedText(value, name, 1, max);
  if (!/^[\p{L}\p{N}_.-]+$/u.test(text)) throw new Error(`${name} contains unsupported characters`);
  return text;
}

function modelName(value: unknown, name: string): string {
  const text = boundedText(value, name, 1, 100);
  if (!/^[A-Za-z0-9_.:-]+$/.test(text)) throw new Error(`${name} contains unsupported characters`);
  return text;
}

function boundedInteger(value: unknown, name: string, min: number, max: number): number {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value as number;
}

function boundedNumber(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${name} must be between ${min} and ${max}`);
  }
  return value;
}

function booleanValue(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${name} must be boolean`);
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
