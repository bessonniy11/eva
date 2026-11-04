import { pcmS16LeToWav } from './audio';
import { ensureOk, fetchWithTimeout } from './http';

const OPENAI_AUDIO_URL = 'https://api.openai.com/v1/audio/speech';
const YANDEX_TTS_URL = 'https://tts.api.cloud.yandex.net/speech/v1/tts:synthesize';

export interface YandexTtsOptions {
  apiKey: string;
  voice?: string;
  language?: string;
  speed?: number;
}

export async function synthesizeYandex(
  text: string,
  options: YandexTtsOptions,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (!options.apiKey.trim()) throw new Error('Yandex API key is not configured');
  const input = text.trim();
  if (!input) throw new Error('TTS text cannot be empty');

  const form = new URLSearchParams({
    text: input,
    lang: options.language?.trim() || 'ru-RU',
    voice: options.voice?.trim() || 'alena',
    format: 'lpcm',
    sampleRateHertz: '48000',
    speed: `${clampSpeed(options.speed)}`,
  });

  const response = await fetchWithTimeout(
    YANDEX_TTS_URL,
    {
      method: 'POST',
      headers: {
        Authorization: `Api-Key ${options.apiKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    },
    45_000,
    signal,
  );
  await ensureOk(response, 'Yandex SpeechKit');
  const pcm = new Uint8Array(await response.arrayBuffer());
  if (!pcm.byteLength) throw new Error('Yandex SpeechKit returned empty audio');
  return pcmS16LeToWav(pcm, 48_000, 1);
}

export async function synthesizeOpenAi(
  apiKey: string,
  text: string,
  voice = 'alloy',
  speed = 1,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (!apiKey.trim()) throw new Error('OpenAI API key is not configured');
  const input = text.trim();
  if (!input) throw new Error('TTS text cannot be empty');

  const response = await fetchWithTimeout(
    OPENAI_AUDIO_URL,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini-tts',
        input,
        voice: voice.trim() || 'alloy',
        speed: clampSpeed(speed),
        response_format: 'pcm',
      }),
    },
    45_000,
    signal,
  );
  await ensureOk(response, 'OpenAI speech');
  const pcm = new Uint8Array(await response.arrayBuffer());
  if (!pcm.byteLength) throw new Error('OpenAI speech returned empty audio');
  return pcmS16LeToWav(pcm, 24_000, 1);
}

function clampSpeed(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
  return Math.max(0.25, Math.min(value, 4));
}
