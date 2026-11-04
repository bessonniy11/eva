import { useEffect, useRef, useState } from 'react';
import type { AppSnapshot } from '../shared/types';

const TARGET_RATE = 16_000;

/** Resample small microphone frames for the local stop detector, not cloud STT. */
export function toStopPcm(samples: Float32Array, inputRate: number): ArrayBuffer {
  if (!Number.isFinite(inputRate) || inputRate <= 0) throw new Error('Некорректная частота микрофона');
  const length = Math.ceil(samples.length * TARGET_RATE / inputRate);
  const output = new ArrayBuffer(length * 2);
  const view = new DataView(output);
  for (let i = 0; i < length; i++) {
    const position = i * inputRate / TARGET_RATE;
    const lower = Math.min(Math.floor(position), samples.length - 1);
    const upper = Math.min(lower + 1, samples.length - 1);
    const blend = position - lower;
    const sample = (samples[lower] ?? 0) * (1 - blend) + (samples[upper] ?? 0) * blend;
    const clipped = Math.max(-1, Math.min(1, sample));
    view.setInt16(i * 2, clipped < 0 ? clipped * 32768 : clipped * 32767, true);
  }
  return output;
}

export function makeWave(samples: Float32Array, inputRate: number): ArrayBuffer {
  if (inputRate <= 0) throw new Error('Некорректная частота записи');
  const outputLength = Math.ceil(samples.length * TARGET_RATE / inputRate);
  const wav = new ArrayBuffer(44 + outputLength * 2);
  const view = new DataView(wav);
  const write = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index++) view.setUint8(offset + index, value.charCodeAt(index));
  };
  write(0, 'RIFF');
  view.setUint32(4, wav.byteLength - 8, true);
  write(8, 'WAVE');
  write(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, TARGET_RATE, true);
  view.setUint32(28, TARGET_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, 'data');
  view.setUint32(40, outputLength * 2, true);
  for (let index = 0; index < outputLength; index++) {
    const sourceIndex = index * inputRate / TARGET_RATE;
    const lower = Math.min(Math.floor(sourceIndex), samples.length - 1);
    const upper = Math.min(lower + 1, samples.length - 1);
    const blend = sourceIndex - lower;
    const normalized = (samples[lower] ?? 0) * (1 - blend) + (samples[upper] ?? 0) * blend;
    const clipped = Math.max(-1, Math.min(1, normalized));
    view.setInt16(44 + index * 2, clipped < 0 ? clipped * 32768 : clipped * 32767, true);
  }
  return wav;
}

function concat(chunks: Float32Array[]): Float32Array {
  const total = chunks.reduce((length, chunk) => length + chunk.length, 0);
  const samples = new Float32Array(total);
  let index = 0;
  for (const chunk of chunks) {
    samples.set(chunk, index);
    index += chunk.length;
  }
  return samples;
}

export function isMicrophonePermissionDenied(error: unknown): boolean {
  const name = error instanceof Error ? error.name : '';
  return name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError';
}

/**
 * Lightweight local VAD for the first Windows release.
 * One WebRTC microphone stream is shared between normal cloud STT and a local,
 * offline voice-stop recognizer. During GPT/TTS the normal VAD is disabled,
 * but "Ева, стоп" and "Стоп" remain available in the headphones.
 */
export function useMicrophone(
  snapshot: AppSnapshot | null,
  onError: (message: string) => void
): { level: number; recording: boolean; permission: 'idle' | 'granted' | 'denied' | 'recovering' } {
  const [level, setLevel] = useState(0);
  const [recording, setRecording] = useState(false);
  const [permission, setPermission] = useState<'idle' | 'granted' | 'denied' | 'recovering'>('idle');
  const lastLevelAt = useRef(0);
  const latestError = useRef(onError);
  latestError.current = onError;
  const currentSnapshot = useRef(snapshot);
  currentSnapshot.current = snapshot;

  const enabled = Boolean(snapshot?.listening);
  const selectedMic = snapshot?.settings.micDeviceId || '';
  const threshold = snapshot?.settings.micThreshold ?? 0.028;

  useEffect(() => {
    if (!enabled || !window.eva) {
      setLevel(0);
      setRecording(false);
      setPermission('idle');
      return;
    }

    let closed = false;
    let opening = false;
    let retryCount = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let healthTimer: ReturnType<typeof setInterval> | null = null;
    let lastFrameAt = performance.now();
    let stream: MediaStream | null = null;
    let context: AudioContext | null = null;
    let processor: ScriptProcessorNode | null = null;
    let input: MediaStreamAudioSourceNode | null = null;
    let mute: GainNode | null = null;

    let preroll: Float32Array[] = [];
    let frames: Float32Array[] = [];
    let speechAt = 0;
    let loudCount = 0;
    let quietMs = 0;
    let loudMs = 0;
    let isRecording = false;
    let wasBusy = false;
    let ignoreUntil = 0;

    const reset = () => {
      frames = [];
      preroll = [];
      speechAt = 0;
      loudCount = 0;
      quietMs = 0;
      loudMs = 0;
      isRecording = false;
      if (!closed) setRecording(false);
    };

    const releaseDevices = () => {
      const previousProcessor = processor;
      const previousInput = input;
      const previousMute = mute;
      const previousStream = stream;
      const previousContext = context;
      processor = null;
      input = null;
      mute = null;
      stream = null;
      context = null;
      if (previousProcessor) {
        previousProcessor.onaudioprocess = null;
        previousProcessor.disconnect();
      }
      previousInput?.disconnect();
      previousMute?.disconnect();
      previousStream?.getTracks().forEach(track => {
        track.onended = null;
        track.stop();
      });
      if (previousContext) {
        previousContext.onstatechange = null;
        void previousContext.close().catch(() => undefined);
      }
      reset();
      if (!closed) setLevel(0);
    };

    const retryConnection = (reason: unknown) => {
      if (closed || retryTimer) return;
      releaseDevices();
      if (isMicrophonePermissionDenied(reason)) {
        setPermission('denied');
        latestError.current('Нет доступа к микрофону. Разреши микрофон для Евы в настройках Windows.');
        return;
      }
      // Device may be busy right after playback, disconnected, or restarting.
      // Transient failures are not permission denials and must not kill capture.
      setPermission('recovering');
      const delay = Math.min(12_000, 700 * (2 ** Math.min(retryCount, 4)));
      retryCount += 1;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void open();
      }, delay);
    };

    const finish = (sampleRate: number) => {
      if (!isRecording) return;
      const all = concat(frames);
      const valid = loudMs >= 340 && all.length >= sampleRate * 0.4;
      const started = speechAt;
      reset();
      if (!valid || closed) return;
      const wav = makeWave(all, sampleRate);
      void window.eva.submitAudio(wav, started).catch(error => {
        latestError.current(error instanceof Error ? error.message : 'Ошибка отправки голоса');
      });
    };

    const open = async () => {
      if (closed || opening) return;
      opening = true;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: selectedMic
            ? { deviceId: { ideal: selectedMic }, echoCancellation: true, noiseSuppression: true, autoGainControl: false }
            : { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
          video: false
        });
        if (closed) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        context = new AudioContext();
        await context.resume();
        input = context.createMediaStreamSource(stream);
        // ScriptProcessor is supported in Electron's Chromium. It avoids a
        // separate external audio dependency for a simple 16kHz STT pipeline.
        processor = context.createScriptProcessor(2048, 1, 1);
        mute = context.createGain();
        mute.gain.value = 0;

        processor.onaudioprocess = event => {
          if (closed || !context) return;
          lastFrameAt = performance.now();
          // Development-only synthetic end-to-end tests feed the IPC audio
          // themselves. Do not interleave real microphone PCM into the fixture.
          if ((import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV &&
              (window as Window & { __evaDevStopSmoke?: boolean }).__evaDevStopSmoke) return;
          const data = event.inputBuffer.getChannelData(0);
          const chunk = new Float32Array(data);
          let power = 0;
          for (let i = 0; i < chunk.length; i++) power += chunk[i] * chunk[i];
          const rms = Math.sqrt(power / chunk.length);
          const loud = rms >= threshold;
          const ms = chunk.length * 1000 / context.sampleRate;

          if (performance.now() - lastLevelAt.current > 70) {
            setLevel(Math.min(1, rms * 9));
            lastLevelAt.current = performance.now();
          }
          const active = currentSnapshot.current;
          if (active?.busy) {
            // Never submit cloud STT while the assistant is busy. Send small
            // frames only to the LOCAL offline stop detector instead.
            if (isRecording) reset();
            wasBusy = true;
            if (active.settings.voiceInterruptEnabled &&
                ['thinking', 'searching', 'speaking'].includes(active.phase)) {
              window.eva.interruptAudio(toStopPcm(chunk, context.sampleRate));
            }
            return;
          }
          if (wasBusy) {
            reset();
            wasBusy = false;
            ignoreUntil = performance.now() + 400;
          }
          if (performance.now() < ignoreUntil) return;
          if (!isRecording) {
            preroll.push(chunk);
            if (preroll.length > 8) preroll.shift();
            loudCount = loud ? loudCount + 1 : 0;
            if (loudCount >= 3) {
              isRecording = true;
              speechAt = Date.now();
              frames = [...preroll];
              setRecording(true);
              loudMs = loudCount * ms;
            }
            return;
          }

          frames.push(chunk);
          quietMs = loud ? 0 : quietMs + ms;
          if (loud) loudMs += ms;
          const duration = frames.reduce((length, frame) => length + frame.length, 0) / context.sampleRate;
          if (quietMs >= 780 || duration >= 11) finish(context.sampleRate);
        };

        input.connect(processor);
        processor.connect(mute);
        mute.connect(context.destination);
        lastFrameAt = performance.now();
        stream.getAudioTracks().forEach(track => {
          track.onended = () => retryConnection(new Error('Microphone disconnected'));
        });
        context.onstatechange = () => {
          if (closed || !context) return;
          if (context.state === 'suspended') {
            void context.resume().catch(retryConnection);
          } else if (context.state === 'closed') {
            retryConnection(new Error('Audio context unexpectedly closed'));
          }
        };
        retryCount = 0;
        setPermission('granted');
      } catch (error) {
        if (closed) return;
        retryConnection(error);
      } finally {
        opening = false;
      }
    };

    healthTimer = setInterval(() => {
      // Some Windows drivers leave the audio track apparently 'live' but stop
      // delivering frames. Recover instead of displaying 'СЛУШАЮ' forever.
      if (!closed && context && !opening && performance.now() - lastFrameAt > 5_000) {
        retryConnection(new Error('Microphone audio stream stalled'));
      }
    }, 2_000);
    void open();
    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (healthTimer) clearInterval(healthTimer);
      releaseDevices();
    };
  }, [enabled, selectedMic, threshold]);

  return { level, recording, permission };
}
