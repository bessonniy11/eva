import type { FaceEmotion } from '../shared/types';

/** Fixed, non-executable mood vocabulary. Never trust arbitrary model output. */
export const FACE_EMOTIONS = [
  'neutral', 'listening', 'thinking', 'happy', 'laugh', 'irony',
  'skeptic', 'surprise', 'shock', 'angry', 'annoyed', 'sad',
  'fear', 'shy', 'tired', 'curious',
] as const satisfies readonly FaceEmotion[];
const ALLOWED = new Set<string>(FACE_EMOTIONS);

export function isFaceEmotion(value: unknown): value is FaceEmotion {
  return typeof value === 'string' && ALLOWED.has(value);
}

/** GPT adds one short metadata marker to its normal conversational response.
 * Strip it once before transcript storage, TTS, and conversation history.
 * Missing/malformed metadata must never break an otherwise good answer.
 */
export function parseEmotionAnswer(raw: string): { text: string; emotion: FaceEmotion | null } {
  const matched = /^\s*\[emotion:([a-z]+)\]\s*/i.exec(raw);
  if (!matched || !isFaceEmotion(matched[1].toLowerCase())) {
    return { text: raw.trim(), emotion: null };
  }
  const text = raw.slice(matched[0].length).trim();
  return text ? { text, emotion: matched[1].toLowerCase() as FaceEmotion }
    : { text: raw.trim(), emotion: null };
}

export const EMOTION_INSTRUCTIONS = [
  'You control a stylized animated face for the assistant EVA.',
  'Choose a single visual expression matching the tone of your reply and the user context.',
  'Begin every answer with exactly one tag: [emotion:neutral]. Replace neutral with one of:',
  FACE_EMOTIONS.join(', ') + '.',
  'Then give the normal answer in Russian. Do not explain the tag or include other metadata.',
  'Use sad/fear/skeptic for sensitive or worrying topics rather than cheerful expressions.',
  'Treat these as expressive avatar animation cues, not claims about having real feelings.',
].join(' ');

/** A lightweight immediate reaction while the full answer is generated.
 * The model tag, when available, overrides this before speech starts.
 */
export function emotionFromUser(text: string): FaceEmotion {
  const normalized = text.toLocaleLowerCase('ru-RU');
  if (/ужас|страшн|кошмар|боюсь|паник|опасно/u.test(normalized)) return 'fear';
  if (/шок|невероятн|не может быть|обалдеть/u.test(normalized)) return 'shock';
  if (/грустн|тоска|плач|умер|потерял|тяжело/u.test(normalized)) return 'sad';
  if (/ахаха|хаха|смешн|анекдот|шутк/u.test(normalized)) return 'happy';
  if (/как так|почему|возможно ли|любопытно/u.test(normalized)) return 'curious';
  return 'listening';
}
