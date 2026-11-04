import { useEffect, useId, useRef } from 'react';
import type { FaceEmotion, Phase } from '../shared/types';
import { FACE_LABELS, FACE_PRESETS, faceMoodForPhase, speechVisemes, VISEMES } from './face-model';
import type { FacePose, Viseme } from './face-model';

export interface EvaFaceProps {
  emotion: FaceEmotion;
  phase: Phase;
  talking?: boolean;
  speechText?: string;
  automatic?: boolean;
  mini?: boolean;
}

const keys = Object.keys(FACE_PRESETS.neutral) as (keyof FacePose)[];
const lerp = (a: number, b: number, ratio: number) => a + (b - a) * ratio;
const fmt = (value: number) => value.toFixed(2);

/** Animation drawn procedurally as SVG vectors (not frames/GIF images).
 * Numeric interpolation gives continuous transitions between 16 expressions.
 * It uses its own rAF loop to avoid 60 React renders per second.
 */
export function EvaFace({
  emotion, phase, talking = false, speechText = '', automatic = true, mini = false,
}: EvaFaceProps) {
  const id = useId().replace(/:/g, '') + 'eva';
  const root = useRef<SVGSVGElement>(null);
  const live = useRef({
    target: { ...FACE_PRESETS.neutral },
    talking,
    speechText,
  });
  const effectiveMood = faceMoodForPhase(phase, emotion, automatic);
  live.current.target = FACE_PRESETS[effectiveMood];
  live.current.talking = talking;
  live.current.speechText = speechText;

  useEffect(() => {
    const svg = root.current;
    if (!svg) return;
    const path = (name: string) => {
      const element = svg.querySelector<SVGPathElement>(`[data-face="${name}"]`);
      if (!element) throw new Error(`Missing EVA face shape: ${name}`);
      return element;
    };
    const ellipse = (name: string) => {
      const element = svg.querySelector<SVGEllipseElement>(`[data-face="${name}"]`);
      if (!element) throw new Error(`Missing EVA face shape: ${name}`);
      return element;
    };
    const nodes = {
      browL: path('browL'), browR: path('browR'),
      lidL: path('lidL'), lidR: path('lidR'),
      lowerL: path('lowerL'), lowerR: path('lowerR'),
      clipL: path('clipL'), clipR: path('clipR'),
      pupilL: ellipse('pupilL'), pupilR: ellipse('pupilR'),
      shineL: ellipse('shineL'), shineR: ellipse('shineR'),
      upper: path('upper'), lower: path('lower'),
      fill: path('fill'), teeth: path('teeth'),
    };
    const current: FacePose = { ...live.current.target };
    let frame = 0;
    let last = performance.now();
    let nextBlink = last + 2000;
    let blinkAt = -1000;
    let blinkLength = 160;
    let nextGaze = last + 1800;
    let gazeX = 0; let gazeY = 0;
    let nextGazeX = 0; let nextGazeY = 0;
    let mouthWidth = current.mouthW;
    let mouthOpen = current.mouthOpen;
    let mouthSmile = current.smile;
    let mouthTilt = current.mouthTilt;
    let sequence = speechVisemes(live.current.speechText);
    let previousText = live.current.speechText;
    let previousTalking = false;
    let nextMouth = last;
    let mouthIndex = 0;
    let activeViseme: Viseme = 'rest';
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;

    const eye = (
      side: 'L' | 'R', centerX: number, openness: number, browRaise: number,
      browArch: number, tilt: number, px: number, py: number, scale: number, blink: number,
    ) => {
      const lid = side === 'L' ? nodes.lidL : nodes.lidR;
      const lower = side === 'L' ? nodes.lowerL : nodes.lowerR;
      const clip = side === 'L' ? nodes.clipL : nodes.clipR;
      const brow = side === 'L' ? nodes.browL : nodes.browR;
      const pupil = side === 'L' ? nodes.pupilL : nodes.pupilR;
      const shine = side === 'L' ? nodes.shineL : nodes.shineR;
      const middle = 115;
      const left = centerX - 44;
      const right = centerX + 44;
      const open = Math.max(.01, openness * (1 - blink * .995));
      const rise = 11 + open * 17;
      lid.setAttribute('d',
        `M ${fmt(left)} ${fmt(middle + tilt)} Q ${fmt(centerX)} ${fmt(middle - rise)} ${fmt(right)} ${fmt(middle - tilt)}`);
      lower.setAttribute('d',
        `M ${fmt(left + 12)} ${fmt(middle + 14 + tilt * .4)} Q ${fmt(centerX)} ${fmt(middle + 22 + open * 5)} ${fmt(right - 12)} ${fmt(middle + 14 - tilt * .4)}`);
      clip.setAttribute('d',
        `M ${fmt(left)} ${fmt(middle + tilt)} Q ${fmt(centerX)} ${fmt(middle - rise)} ${fmt(right)} ${fmt(middle - tilt)} L ${fmt(right)} ${fmt(middle + 4 + open * 33)} Q ${fmt(centerX)} ${fmt(middle + 9 + open * 40)} ${fmt(left)} ${fmt(middle + 4 + open * 33)} Z`);
      // Brows were already lowered once from the original prototype.
      // Bring them another 9 SVG units closer to the eyelids throughout
      // all 16 expressions; their emotion-specific arch stays intact.
      const browY = 75 - browRaise;
      brow.setAttribute('d',
        `M ${fmt(centerX - 43)} ${fmt(browY + tilt * .35)} Q ${fmt(centerX)} ${fmt(browY - 11 - browArch)} ${fmt(centerX + 43)} ${fmt(browY - tilt * .35)}`);
      const opacity = Math.min(1, Math.max(0, (open - .14) * 1.55));
      const x = centerX + px;
      const y = middle + 8 + py;
      pupil.setAttribute('cx', fmt(x));
      pupil.setAttribute('cy', fmt(y));
      pupil.setAttribute('rx', fmt(8.2 * scale));
      pupil.setAttribute('ry', fmt((15 + open * 2) * scale));
      pupil.style.opacity = String(opacity);
      shine.setAttribute('cx', fmt(x - 2.8));
      shine.setAttribute('cy', fmt(y - 6));
      shine.style.opacity = String(.8 * opacity);
      lower.style.opacity = String(.07 + open * .13);
    };

    const drawMouth = (width: number, open: number, smile: number, tilt: number) => {
      const cx = 300; const cy = 188;
      const l = cx - width / 2; const r = cx + width / 2;
      const ly = cy - smile * 3 + tilt;
      const ry = cy - smile * 3 - tilt;
      const mid = cy + smile * 12;
      const upperMid = mid - open * .17;
      const lowerMid = mid + open * .92;
      nodes.fill.setAttribute('d',
        `M ${fmt(l)} ${fmt(ly)} Q ${fmt(cx)} ${fmt(upperMid)} ${fmt(r)} ${fmt(ry)} Q ${fmt(cx)} ${fmt(lowerMid)} ${fmt(l)} ${fmt(ly)} Z`);
      nodes.upper.setAttribute('d',
        `M ${fmt(l)} ${fmt(ly)} Q ${fmt(cx)} ${fmt(upperMid)} ${fmt(r)} ${fmt(ry)}`);
      nodes.lower.setAttribute('d',
        `M ${fmt(l)} ${fmt(ly)} Q ${fmt(cx)} ${fmt(lowerMid)} ${fmt(r)} ${fmt(ry)}`);
      nodes.fill.style.opacity = String(Math.max(0, Math.min(1, open / 5)));
      nodes.lower.style.opacity = String(Math.max(0, Math.min(1, (open - 1) / 6)));
      nodes.teeth.setAttribute('d',
        `M ${fmt(cx - width * .31)} ${fmt(mid + open * .08)} Q ${fmt(cx)} ${fmt(mid + open * .35)} ${fmt(cx + width * .31)} ${fmt(mid + open * .08)} Q ${fmt(cx)} ${fmt(mid + open * .48)} ${fmt(cx - width * .31)} ${fmt(mid + open * .08)} Z`);
      nodes.teeth.style.opacity = String(Math.max(0, Math.min(.55, (open - 4) / 15 * .55)));
    };

    const tick = (now: number) => {
      const dt = Math.min(65, Math.max(1, now - last));
      last = now;
      const smoothing = reducedMotion ? 1 : 1 - Math.exp(-dt / 165);
      const target = live.current.target;
      for (const key of keys) current[key] = lerp(current[key], target[key], smoothing);
      let blink = 0;
      if (!reducedMotion) {
        if (now >= nextBlink) {
          blinkAt = now;
          blinkLength = 120 + Math.random() * 75;
          nextBlink = now + 2200 + Math.random() * 3900;
        }
        const blinkProgress = (now - blinkAt) / blinkLength;
        if (blinkProgress > 0 && blinkProgress < 1) {
          blink = Math.pow(Math.sin(Math.PI * blinkProgress), 1.4);
        }
        if (now >= nextGaze) {
          nextGazeX = (Math.random() - .5) * 11;
          nextGazeY = (Math.random() - .5) * 7;
          nextGaze = now + 1500 + Math.random() * 2900;
        }
        const gazeMix = 1 - Math.exp(-dt / 270);
        gazeX = lerp(gazeX, nextGazeX, gazeMix);
        gazeY = lerp(gazeY, nextGazeY, gazeMix);
      }
      eye('L', 194, current.eyeL, current.bL, current.aL, current.tL,
        current.gx + gazeX, current.gy + gazeY, current.pupil, blink);
      eye('R', 406, current.eyeR, current.bR, current.aR, current.tR,
        current.gx + gazeX, current.gy + gazeY, current.pupil, blink);

      if (live.current.speechText !== previousText) {
        previousText = live.current.speechText;
        sequence = speechVisemes(previousText);
        mouthIndex = 0;
        nextMouth = now;
      }
      if (live.current.talking && !previousTalking) {
        mouthIndex = 0;
        nextMouth = now;
      }
      previousTalking = live.current.talking;
      if (live.current.talking && now >= nextMouth && sequence.length) {
        const item = sequence[mouthIndex++ % sequence.length];
        activeViseme = item.shape;
        nextMouth = now + item.duration;
      }
      const viseme = live.current.talking ? VISEMES[activeViseme] : null;
      const width = viseme ? viseme.width * (1 - current.smile * .12) : current.mouthW;
      const open = viseme ? viseme.open + (effectiveFaceMood() === 'laugh' ? 4 : 0) : current.mouthOpen;
      const smile = viseme ? current.smile * .58 : current.smile;
      const mouthMix = reducedMotion ? 1 : 1 - Math.exp(-dt / (viseme ? 48 : 95));
      mouthWidth = lerp(mouthWidth, width, mouthMix);
      mouthOpen = lerp(mouthOpen, open, mouthMix);
      mouthSmile = lerp(mouthSmile, smile, mouthMix);
      mouthTilt = lerp(mouthTilt, current.mouthTilt, mouthMix);
      drawMouth(mouthWidth, mouthOpen, mouthSmile, mouthTilt);
      frame = requestAnimationFrame(tick);
    };
    const effectiveFaceMood = () => {
      if (live.current.target === FACE_PRESETS.laugh) return 'laugh';
      return 'neutral';
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  return <svg ref={root} className={`eva-face ${mini ? 'eva-face--mini' : ''}`}
    viewBox={mini ? '90 45 420 166' : '115 38 370 184'}
    xmlns="http://www.w3.org/2000/svg" role="img"
    aria-label={`Лицо: ${FACE_LABELS[effectiveMood]}`}>
    <defs>
      <linearGradient id={`${id}-pupil`} x1="0" y1="0" x2="0" y2="1">
        <stop stopColor="#d5f1ff"/><stop offset=".6" stopColor="#9ad0ff"/>
        <stop offset="1" stopColor="#5caffe"/>
      </linearGradient>
      <linearGradient id={`${id}-mouth`} x1="0" y1="0" x2="0" y2="1">
        <stop stopColor="#15375d"/><stop offset=".5" stopColor="#3b7dbe"/>
        <stop offset="1" stopColor="#8dccff"/>
      </linearGradient>
      <filter id={`${id}-glow`} x="-100%" y="-100%" width="300%" height="300%">
        <feGaussianBlur stdDeviation="2.3" result="blur"/>
        <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
      </filter>
      <clipPath id={`${id}-clipL`}><path data-face="clipL"/></clipPath>
      <clipPath id={`${id}-clipR`}><path data-face="clipR"/></clipPath>
    </defs>
    <path data-face="browL" stroke="#8fc7ff" strokeWidth="5.5" fill="none"
      strokeLinecap="round" filter={`url(#${id}-glow)`}/>
    <path data-face="browR" stroke="#8fc7ff" strokeWidth="5.5" fill="none"
      strokeLinecap="round" filter={`url(#${id}-glow)`}/>
    <path data-face="lowerL" stroke="#75b5fa" strokeWidth="2" fill="none" strokeLinecap="round"/>
    <path data-face="lowerR" stroke="#75b5fa" strokeWidth="2" fill="none" strokeLinecap="round"/>
    <g clipPath={`url(#${id}-clipL)`}>
      <ellipse data-face="pupilL" fill={`url(#${id}-pupil)`}/>
      <ellipse data-face="shineL" rx="2.3" ry="4" fill="#f1fbff"/>
    </g>
    <g clipPath={`url(#${id}-clipR)`}>
      <ellipse data-face="pupilR" fill={`url(#${id}-pupil)`}/>
      <ellipse data-face="shineR" rx="2.3" ry="4" fill="#f1fbff"/>
    </g>
    <path data-face="lidL" stroke="#a3d7ff" strokeWidth="6.5" fill="none"
      strokeLinecap="round" filter={`url(#${id}-glow)`}/>
    <path data-face="lidR" stroke="#a3d7ff" strokeWidth="6.5" fill="none"
      strokeLinecap="round" filter={`url(#${id}-glow)`}/>
    <path data-face="fill" fill={`url(#${id}-mouth)`}/>
    <path data-face="teeth" fill="#d3efff"/>
    <path data-face="upper" stroke="#96ccff" strokeWidth="5" fill="none"
      strokeLinecap="round" filter={`url(#${id}-glow)`}/>
    <path data-face="lower" stroke="#80c3ff" strokeWidth="4" fill="none"
      strokeLinecap="round" filter={`url(#${id}-glow)`}/>
  </svg>;
}
