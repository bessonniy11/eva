import type { FaceEmotion, Phase } from '../shared/types';

/** Numeric facial controls adapted from the approved EVA animation prototype. */
export interface FacePose {
  eyeL: number; eyeR: number; bL: number; bR: number; aL: number; aR: number;
  tL: number; tR: number; gx: number; gy: number; pupil: number;
  smile: number; mouthW: number; mouthOpen: number; mouthTilt: number;
}
export const FACE_PRESETS: Record<FaceEmotion, FacePose> = {
  neutral:   {eyeL:1,eyeR:1,bL:0,bR:0,aL:2,aR:2,tL:0,tR:0,gx:0,gy:0,pupil:1,smile:.16,mouthW:31,mouthOpen:0,mouthTilt:0},
  listening: {eyeL:1.12,eyeR:1.12,bL:5,bR:5,aL:5,aR:5,tL:0,tR:0,gx:0,gy:0,pupil:1,smile:.22,mouthW:33,mouthOpen:0,mouthTilt:0},
  thinking:  {eyeL:.72,eyeR:.94,bL:1,bR:9,aL:2,aR:7,tL:-3,tR:2,gx:8,gy:-7,pupil:1,smile:-.12,mouthW:27,mouthOpen:0,mouthTilt:-1},
  // A happy squint keeps a visible iris and pupil: the previous nearly
  // closed eyes (0.16/0.08) + pupil:0 made EVA look blank-eyed.
  happy:     {eyeL:.78,eyeR:.78,bL:3,bR:3,aL:5,aR:5,tL:0,tR:0,gx:0,gy:0,pupil:1,smile:1,mouthW:63,mouthOpen:3,mouthTilt:0},
  laugh:     {eyeL:.58,eyeR:.58,bL:6,bR:6,aL:8,aR:8,tL:0,tR:0,gx:0,gy:1,pupil:.95,smile:.85,mouthW:67,mouthOpen:19,mouthTilt:0},
  irony:     {eyeL:.69,eyeR:.5,bL:9,bR:-1,aL:9,aR:0,tL:4,tR:-5,gx:8,gy:1,pupil:1,smile:.28,mouthW:37,mouthOpen:0,mouthTilt:-4},
  skeptic:   {eyeL:.55,eyeR:.43,bL:3,bR:-5,aL:1,aR:0,tL:6,tR:-7,gx:7,gy:1,pupil:1,smile:-.38,mouthW:37,mouthOpen:0,mouthTilt:-2},
  surprise:  {eyeL:1.46,eyeR:1.46,bL:17,bR:17,aL:5,aR:5,tL:0,tR:0,gx:0,gy:0,pupil:1.16,smile:-.04,mouthW:24,mouthOpen:16,mouthTilt:0},
  shock:     {eyeL:1.66,eyeR:1.66,bL:23,bR:23,aL:8,aR:8,tL:0,tR:0,gx:0,gy:0,pupil:1.23,smile:-.1,mouthW:30,mouthOpen:25,mouthTilt:0},
  angry:     {eyeL:.63,eyeR:.63,bL:-7,bR:-7,aL:-2,aR:-2,tL:-10,tR:10,gx:0,gy:0,pupil:1,smile:-.7,mouthW:45,mouthOpen:0,mouthTilt:0},
  annoyed:   {eyeL:.56,eyeR:.68,bL:-3,bR:0,aL:0,aR:0,tL:-7,tR:6,gx:-5,gy:0,pupil:1,smile:-.4,mouthW:40,mouthOpen:0,mouthTilt:-2},
  sad:       {eyeL:.76,eyeR:.76,bL:4,bR:4,aL:-5,aR:-5,tL:8,tR:-8,gx:0,gy:7,pupil:.92,smile:-.86,mouthW:40,mouthOpen:0,mouthTilt:0},
  fear:      {eyeL:1.36,eyeR:1.36,bL:16,bR:16,aL:9,aR:9,tL:3,tR:-3,gx:-5,gy:2,pupil:1.05,smile:-.35,mouthW:27,mouthOpen:12,mouthTilt:0},
  shy:       {eyeL:.7,eyeR:.7,bL:3,bR:3,aL:3,aR:3,tL:0,tR:0,gx:-7,gy:5,pupil:1,smile:.58,mouthW:31,mouthOpen:0,mouthTilt:-1},
  tired:     {eyeL:.3,eyeR:.33,bL:-8,bR:-8,aL:0,aR:0,tL:0,tR:0,gx:0,gy:4,pupil:.9,smile:-.12,mouthW:29,mouthOpen:1,mouthTilt:0},
  curious:   {eyeL:1.27,eyeR:1.03,bL:13,bR:4,aL:10,aR:3,tL:0,tR:3,gx:7,gy:-3,pupil:1.1,smile:.45,mouthW:35,mouthOpen:0,mouthTilt:0},
};

export const FACE_LABELS: Record<FaceEmotion, string> = {
  neutral: 'Спокойна', listening: 'Слушает', thinking: 'Думает',
  happy: 'Радуется', laugh: 'Смеётся', irony: 'Иронизирует',
  skeptic: 'Скептична', surprise: 'Удивлена', shock: 'В шоке',
  angry: 'Сердится', annoyed: 'Недовольна', sad: 'Грустит',
  fear: 'Испугалась', shy: 'Смущена', tired: 'Устала', curious: 'Любопытна',
};

export function faceMoodForPhase(
  phase: Phase, context: FaceEmotion, automatic = true,
): FaceEmotion {
  if (phase === 'paused') return 'tired';
  if (phase === 'error') return 'skeptic';
  if (phase === 'hearing' || phase === 'transcribing') return 'listening';
  if (phase === 'thinking' || phase === 'searching') {
    return automatic && ['shock', 'fear', 'sad', 'surprise'].includes(context)
      ? context : 'thinking';
  }
  return automatic ? context : 'neutral';
}

export type Viseme = 'rest' | 'closed' | 'soft' | 'a' | 'e' | 'i' | 'o' | 'u' | 'f';
export const VISEMES: Record<Viseme, { width: number; open: number }> = {
  rest: { width: 32, open: 0 }, closed: { width: 26, open: 0 },
  soft: { width: 35, open: 4 }, a: { width: 55, open: 18 },
  e: { width: 55, open: 9 }, i: { width: 47, open: 4 },
  o: { width: 26, open: 22 }, u: { width: 22, open: 10 },
  f: { width: 40, open: 3 },
};

export function speechVisemes(raw: string): { shape: Viseme; duration: number }[] {
  const result: { shape: Viseme; duration: number }[] = [];
  for (const ch of raw.toLocaleLowerCase('ru-RU').replace(/ё/g, 'е').slice(0, 1800)) {
    let shape: Viseme = 'soft'; let duration = 95;
    if ('мбп'.includes(ch)) { shape = 'closed'; duration = 105; }
    else if ('ауя'.includes(ch)) { shape = 'a'; duration = 135; }
    else if (ch === 'о') { shape = 'o'; duration = 138; }
    else if ('ую'.includes(ch)) { shape = 'u'; duration = 122; }
    else if ('иы'.includes(ch)) { shape = 'i'; duration = 112; }
    else if ('еэ'.includes(ch)) { shape = 'e'; duration = 114; }
    else if ('вф'.includes(ch)) { shape = 'f'; duration = 105; }
    else if (ch === ' ') { shape = 'rest'; duration = 76; }
    else if (/[,.!?—;:]/.test(ch)) { shape = 'rest'; duration = 190; }
    if (/[а-яa-z,.!?—;: ]/.test(ch)) result.push({ shape, duration });
  }
  result.push({ shape: 'rest', duration: 160 });
  return result;
}
