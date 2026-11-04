interface PendingPlayback {
  id: string;
  resolve: () => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  abortListener?: () => void;
  timeout?: ReturnType<typeof setTimeout>;
}

export class PlaybackFailure extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'PlaybackFailure';
  }
}

export type PlaybackEmitter = (id: string, wavBase64: string) => void;
export type PlaybackStopEmitter = () => void;

export class PlaybackCoordinator {
  private pending?: PendingPlayback;

  constructor(
    private readonly emitPlayback: PlaybackEmitter,
    private readonly emitStop: PlaybackStopEmitter,
  ) {}

  get waiting(): boolean {
    return this.pending !== undefined;
  }

  async play(wav: Uint8Array, signal?: AbortSignal): Promise<void> {
    if (this.pending) throw new Error('Playback is already active');
    if (!wav.byteLength) throw new Error('Cannot play empty audio');
    if (signal?.aborted) throw abortError(signal.reason);

    const id = crypto.randomUUID();
    const wavBase64 = Buffer.from(wav).toString('base64');
    await new Promise<void>((resolve, reject) => {
      const pending: PendingPlayback = { id, resolve, reject, signal };
      const onAbort = () => {
        if (this.pending !== pending) return;
        this.clearPending(pending);
        this.emitStop();
        reject(abortError(signal?.reason));
      };
      pending.abortListener = onAbort;
      this.pending = pending;
      signal?.addEventListener('abort', onAbort, { once: true });
      pending.timeout = setTimeout(() => {
        if (this.pending !== pending) return;
        this.emitStop();
        this.fail(id, 'Воспроизведение зависло: звуковое устройство не ответило');
      }, playbackDeadlineMs(wav));
      try {
        this.emitPlayback(id, wavBase64);
      } catch (error) {
        this.clearPending(pending);
        reject(error instanceof Error ? error : new Error('Playback dispatch failed'));
      }
    });
  }

  acknowledge(id: string): boolean {
    const pending = this.pending;
    if (!pending || pending.id !== id) return false;
    this.clearPending(pending);
    pending.resolve();
    return true;
  }

  fail(id: string, reason = 'Не удалось воспроизвести звук'): boolean {
    const pending = this.pending;
    if (!pending || pending.id !== id) return false;
    this.clearPending(pending);
    pending.reject(new PlaybackFailure(reason));
    return true;
  }

  stop(reason = 'Playback stopped'): void {
    const pending = this.pending;
    this.emitStop();
    if (!pending) return;
    this.clearPending(pending);
    pending.reject(abortError(reason));
  }

  private clearPending(pending: PendingPlayback): void {
    if (pending.timeout) clearTimeout(pending.timeout);
    if (pending.signal && pending.abortListener) {
      pending.signal.removeEventListener('abort', pending.abortListener);
    }
    if (this.pending === pending) this.pending = undefined;
  }
}

/** A stalled player must not hold the microphone disabled forever. */
export function playbackDeadlineMs(wav: Uint8Array): number {
  let expectedMs = 60_000;
  if (wav.byteLength >= 44) {
    const header = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    const byteRate = header.getUint32(28, true);
    const dataLength = header.getUint32(40, true);
    if (byteRate >= 1_000 && byteRate <= 1_000_000 &&
        dataLength > 0 && dataLength <= wav.byteLength - 44) {
      expectedMs = Math.ceil(dataLength * 1_000 / byteRate);
    }
  }
  return Math.max(15_000, Math.min(300_000, expectedMs + 20_000));
}

function abortError(reason: unknown): Error {
  if (reason instanceof Error) return reason;
  return new DOMException(typeof reason === 'string' ? reason : 'Operation aborted', 'AbortError');
}
