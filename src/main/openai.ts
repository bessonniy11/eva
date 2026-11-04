import { ensureOk, fetchWithTimeout } from './http';
import type { ConversationMessage } from './conversation';
import { EMOTION_INSTRUCTIONS, parseEmotionAnswer } from './face-emotion';
import { VOICE_ASSISTANT_CAPABILITIES, webSearchCapabilityContext } from './voice-capabilities';
import type { FaceEmotion } from '../shared/types';

const OPENAI_BASE_URL = 'https://api.openai.com/v1';

export interface OpenAiResponseResult {
  text: string;
  emotion: FaceEmotion | null;
  sources: string[];
  usedWebSearch: boolean;
}

export interface AssistantRequestOptions {
  persona: string;
  model: string;
  reasoningEffort: 'minimal' | 'low' | 'medium';
  timezone: string;
  city: string;
  enableWebSearch: boolean;
  webSearchConfigured?: boolean;
  history?: readonly ConversationMessage[];
  includeFaceEmotion?: boolean;
}

export async function transcribeWav(
  apiKey: string,
  wav: Uint8Array,
  model: string,
  signal?: AbortSignal,
): Promise<string> {
  requireSecret(apiKey, 'OpenAI API key');
  if (wav.byteLength < 44) throw new Error('Audio payload is too small to be a WAV file');

  const boundary = `eva-${crypto.randomUUID()}`;
  const body = multipartAudio(boundary, wav, model);
  const response = await fetchWithTimeout(
    `${OPENAI_BASE_URL}/audio/transcriptions`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
      },
      body,
    },
    60_000,
    signal,
  );
  await ensureOk(response, 'OpenAI transcription');
  const data = (await response.json()) as { text?: unknown };
  if (typeof data.text !== 'string') throw new Error('OpenAI transcription returned no text');
  return data.text.trim();
}

export async function createAssistantResponse(
  apiKey: string,
  input: string,
  options: AssistantRequestOptions,
  signal?: AbortSignal,
): Promise<OpenAiResponseResult> {
  requireSecret(apiKey, 'OpenAI API key');
  const trimmed = input.trim();
  if (!trimmed) throw new Error('Assistant input cannot be empty');

  const useWebSearch = options.enableWebSearch && shouldUseWebSearch(trimmed);
  const payload = buildAssistantRequestPayload(trimmed, options, useWebSearch);

  const response = await fetchWithTimeout(
    `${OPENAI_BASE_URL}/responses`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    },
    useWebSearch ? 75_000 : 45_000,
    signal,
  );
  await ensureOk(response, 'OpenAI Responses');
  const data = (await response.json()) as unknown;
  const rawText = extractResponseText(data);
  const result = options.includeFaceEmotion
    ? parseEmotionAnswer(rawText)
    : { text: rawText, emotion: null };
  const text = result.text;
  if (!text) throw new Error('OpenAI response contained no assistant text');
  const usedWebSearch = hasWebSearchCall(data);
  return { text, emotion: options.includeFaceEmotion ? result.emotion : null,
    sources: usedWebSearch ? extractSourceUrls(data) : [], usedWebSearch };
}

export function buildAssistantRequestPayload(
  input: string,
  options: AssistantRequestOptions,
  useWebSearch = options.enableWebSearch && shouldUseWebSearch(input),
  personaAndContext = [options.persona.trim(), localDateTimeContext(options.timezone, options.city)]
    .filter(Boolean)
    .join('\n\n'),
): Record<string, unknown> {
  const history = sanitizeHistory(options.history);
  // The product's real capabilities MUST be included even if a caller
  // supplies alternative persona/context text. User-editable role presets
  // control tone only; they cannot edit this section.
  const instructions = [
    VOICE_ASSISTANT_CAPABILITIES,
    webSearchCapabilityContext(useWebSearch, options.webSearchConfigured ?? options.enableWebSearch),
    personaAndContext,
    options.includeFaceEmotion ? EMOTION_INSTRUCTIONS : '',
  ].filter(Boolean).join('\n\n');
  const payload: Record<string, unknown> = {
    model: options.model,
    instructions,
    input: [...history, { role: 'user', content: input.trim() }],
    reasoning: { effort: useWebSearch ? 'low' : options.reasoningEffort },
    store: false,
    max_output_tokens: 800,
  };
  if (useWebSearch) {
    payload.tools = [{ type: 'web_search' }];
    payload.tool_choice = 'required';
    payload.include = ['web_search_call.action.sources'];
  }
  return payload;
}

export function shouldUseWebSearch(input: string): boolean {
  const text = input.toLocaleLowerCase('ru-RU');
  if (/\b(today|tonight|tomorrow|yesterday|current(?:ly)?|latest|recent(?:ly)?|right now|this (?:week|month|year)|news|weather|forecast|price|prices|exchange rate|stock|score|schedule|open now|hours|release date|election|president|prime minister|ceo)\b/i.test(text)) {
    return true;
  }
  if (/(?:^|[^\p{L}\p{N}_])(?:погод(?:а|ы|у|е|ой)|прогноз(?:\s+погоды)?|новост(?:ь|и|ей|ями)|праздник(?:и|а|ов|ом|е)?)(?=$|[^\p{L}\p{N}_])/iu.test(text)) {
    return true;
  }
  if (/(?:^|[^\p{L}\p{N}_])(?:поищи|найди|посмотри|проверь)\s+(?:это\s+)?(?:в\s+)?интернет(?:е|у)?(?=$|[^\p{L}\p{N}_])/iu.test(text)) {
    return true;
  }
  if (/(?:^|[^\p{L}\p{N}_])(?:загугли|погугли)(?=$|[^\p{L}\p{N}_])/iu.test(text)) return true;
  return /(?:^|[^\p{L}\p{N}_])(?:сегодня|завтра|сейчас|текущ(?:ий|ая|ее|ие)|актуальн(?:ый|ая|ое|ые)|последн(?:ий|яя|ее|ие)|свеж(?:ий|ая|ее|ие))(?=$|[^\p{L}\p{N}_])/iu.test(text) &&
    /(?:^|[^\p{L}\p{N}_])(?:курс|цен[аы]|расписани[ея]|результат(?:ы|ов)?|сч[её]т|выбор(?:ы|ов)|президент|премьер|директор|ceo)(?=$|[^\p{L}\p{N}_])/iu.test(text);
}

function multipartAudio(boundary: string, wav: Uint8Array, model: string): ArrayBuffer {
  const encoder = new TextEncoder();
  const prefix = encoder.encode(
    `--${boundary}\r\n` +
      'Content-Disposition: form-data; name="model"\r\n\r\n' +
      `${model}\r\n` +
      `--${boundary}\r\n` +
      'Content-Disposition: form-data; name="file"; filename="speech.wav"\r\n' +
      'Content-Type: audio/wav\r\n\r\n',
  );
  const suffix = encoder.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(prefix.byteLength + wav.byteLength + suffix.byteLength);
  body.set(prefix, 0);
  body.set(wav, prefix.byteLength);
  body.set(suffix, prefix.byteLength + wav.byteLength);
  return body.buffer as ArrayBuffer;
}

function localDateTimeContext(timeZone: string, city: string): string {
  const now = new Date();
  const formatted = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'full',
    timeStyle: 'long',
    timeZone,
  }).format(now);
  const cityContext = city.trim() ? ` User city: ${city.trim()}.` : '';
  return `Current local date and time: ${formatted}. Time zone: ${timeZone}.${cityContext}`;
}

function extractResponseText(value: unknown): string {
  if (!isRecord(value)) return '';
  if (typeof value.output_text === 'string') return value.output_text.trim();
  if (!Array.isArray(value.output)) return '';
  const parts: string[] = [];
  for (const item of value.output) {
    if (!isRecord(item) || !Array.isArray(item.content)) continue;
    for (const content of item.content) {
      if (isRecord(content) && content.type === 'output_text' && typeof content.text === 'string') {
        parts.push(content.text);
      }
    }
  }
  return parts.join('\n').trim();
}

export function extractSourceUrls(value: unknown): string[] {
  if (!hasWebSearchCall(value)) return [];
  const urls = new Set<string>();
  walk(value, (record) => {
    if (record.type === 'url_citation') {
      addHttpsUrl(urls, record.url);
      if (isRecord(record.url_citation)) addHttpsUrl(urls, record.url_citation.url);
    }
    if (Array.isArray(record.sources)) {
      for (const source of record.sources) {
        if (isRecord(source)) addHttpsUrl(urls, source.url);
      }
    }
  });
  return [...urls].slice(0, 20);
}

export function hasWebSearchCall(value: unknown): boolean {
  let found = false;
  walk(value, (record) => {
    if (record.type === 'web_search_call') found = true;
  });
  return found;
}

function sanitizeHistory(history: readonly ConversationMessage[] | undefined): ConversationMessage[] {
  if (!history?.length) return [];
  return history
    .filter((message) => (message.role === 'user' || message.role === 'assistant') && typeof message.content === 'string')
    .map((message) => ({ role: message.role, content: message.content.trim().slice(0, 6_000) }))
    .filter((message) => message.content.length > 0)
    .slice(-10);
}

function addHttpsUrl(target: Set<string>, value: unknown): void {
  if (typeof value === 'string' && isHttpsUrl(value)) target.add(value);
}

function walk(value: unknown, visit: (value: Record<string, unknown>) => void): void {
  if (Array.isArray(value)) {
    for (const item of value) walk(item, visit);
    return;
  }
  if (!isRecord(value)) return;
  visit(value);
  for (const child of Object.values(value)) walk(child, visit);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

function requireSecret(value: string, label: string): void {
  if (!value.trim()) throw new Error(`${label} is not configured`);
}
