import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { AppSnapshot } from '../shared/types';
import { recordDiagnostic } from './diagnostics';

type StopStatus = 'off' | 'loading' | 'ready' | 'unavailable';
type StopMode = 'named' | 'bare';

export interface VoiceStopOptions {
  packaged: boolean;
  resourcesPath: string;
  appPath: string;
  onStop: (mode: StopMode) => void;
  onStatus: (status: StopStatus) => void;
}

/** Electron's packaged appPath points to app.asar (a FILE, not a directory).
 * Child processes cannot use it as cwd: Windows fails spawn with ENOENT.
 */
export function voiceStopWorkingDirectory(
  options: Pick<VoiceStopOptions, 'packaged' | 'resourcesPath' | 'appPath'>,
): string {
  return options.packaged ? options.resourcesPath : options.appPath;
}

/** Local-only PCM bridge to a separate Russian Vosk recognizer.
 * No capture devices, credentials, transcripts or network requests here.
 */
export class VoiceStopEngine {
  private child: ChildProcessWithoutNullStreams | undefined;
  private source = '';
  private enabled = false;
  private active = false;
  private ready = false;
  private stopped = false;
  private lines = '';
  private frameCount = 0;
  private status: StopStatus = 'off';
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retryAttempts = 0;

  constructor(private readonly options: VoiceStopOptions) {}

  sync(snapshot: AppSnapshot): void {
    if (this.stopped) return;
    const enabled = snapshot.settings.voiceInterruptEnabled;
    const wake = snapshot.settings.wakeWord.trim().toLowerCase();
    if (!enabled) {
      this.enabled = false;
      this.closeProcess();
      this.setStatus('off');
      return;
    }
    if (!/^[а-яёa-z]{2,30}$/u.test(wake)) {
      this.closeProcess();
      this.setStatus('unavailable');
      return;
    }
    this.enabled = true;
    // Do not spin indefinitely if the model or Python runtime is missing.
    if (wake !== this.source ||
        (!this.child && this.status === 'off')) {
      this.closeProcess();
      this.source = wake;
      this.start(wake);
    }
    const shouldListen = Boolean(
      snapshot.listening && snapshot.busy &&
      ['thinking', 'searching', 'speaking'].includes(snapshot.phase),
    );
    if (shouldListen !== this.active) {
      this.active = shouldListen;
      this.sendReset();
    }
  }

  push(raw: unknown): void {
    if (!this.enabled || !this.ready || !this.active || !this.child?.stdin.writable) return;
    let bytes: Uint8Array;
    if (raw instanceof ArrayBuffer) {
      bytes = new Uint8Array(raw);
    } else if (ArrayBuffer.isView(raw)) {
      bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    } else {
      return;
    }
    // Limit untrusted renderer data size and skip when the child falls behind.
    if (bytes.byteLength < 2 || bytes.byteLength > 16_384 || bytes.byteLength % 2 ||
        this.child.stdin.writableLength > 128_000) return;
    this.frameCount += 1;
    if (this.frameCount % 40 === 0) {
      recordDiagnostic('localstop-frames', { durationMs: this.frameCount });
    }
    const packet = Buffer.allocUnsafe(4 + bytes.byteLength);
    packet.writeUInt32LE(bytes.byteLength, 0);
    Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).copy(packet, 4);
    this.child.stdin.write(packet);
  }

  dispose(): void {
    this.stopped = true;
    this.closeProcess();
  }

  get currentStatus(): StopStatus {
    return this.status;
  }

  private start(wake: string): void {
    const path = this.options.packaged
      ? join(this.options.resourcesPath, 'eva-stop.exe')
      : join(this.options.appPath, 'scripts', 'voice-stop.py');
    const model = this.options.packaged
      ? join(this.options.resourcesPath, 'vosk-model-small-ru-0.22')
      : join(this.options.appPath, 'assets', 'models', 'vosk-model-small-ru-0.22');
    if (!existsSync(path) || !existsSync(model)) {
      recordDiagnostic('localstop-missing-resource', { kind: 'ResourceMissing' });
      this.setStatus('unavailable');
      return;
    }
    const program = this.options.packaged
      ? path : process.env.EVA_PYTHON ?? 'python';
    const args = this.options.packaged
      ? ['--model', model, '--wake', wake]
      : ['-u', path, '--model', model, '--wake', wake];
    try {
      const child = spawn(program, args, {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        cwd: voiceStopWorkingDirectory(this.options),
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      });
      this.child = child;
      this.ready = false;
      this.lines = '';
      recordDiagnostic('localstop-start', {
        kind: this.options.packaged ? 'Packaged' : 'Development',
      });
      this.setStatus('loading');
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => this.handleOutput(child, chunk));
      child.stderr.on('data', () => {
        // Deliberately do not store raw decoder output or microphone data.
      });
      child.stdin.on('error', (error: NodeJS.ErrnoException) =>
        this.onFailure(child, error.code ?? 'PipeError'));
      child.on('error', (error: NodeJS.ErrnoException) =>
        this.onFailure(child, error.code ?? 'SpawnError'));
      child.on('exit', (code: number | null) =>
        this.onFailure(child, code === null ? 'Terminated' : `Exit${code}`));
    } catch (error) {
      recordDiagnostic('localstop-start-failed', {
        kind: error instanceof Error ? error.name : 'StartFailure',
      });
      this.scheduleRetry();
    }
  }

  private onFailure(child: ChildProcessWithoutNullStreams, reason: string): void {
    if (this.child !== child) return;
    this.child = undefined;
    this.ready = false;
    recordDiagnostic('localstop-exited', { kind: reason });
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    if (!this.enabled || this.stopped || this.retryAttempts >= 3) {
      this.setStatus('unavailable');
      return;
    }
    const attempt = ++this.retryAttempts;
    const delayMs = 600 * (2 ** (attempt - 1));
    recordDiagnostic('localstop-retry', { kind: `Attempt${attempt}`, durationMs: delayMs });
    this.setStatus('loading');
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (this.enabled && !this.stopped && !this.child) this.start(this.source);
    }, delayMs);
  }

  private handleOutput(child: ChildProcessWithoutNullStreams, chunk: string): void {
    if (this.child !== child) return;
    this.lines += chunk;
    if (this.lines.length > 8192) {
      this.lines = '';
      return;
    }
    let breakAt;
    while ((breakAt = this.lines.indexOf('\n')) !== -1) {
      const line = this.lines.slice(0, breakAt);
      this.lines = this.lines.slice(breakAt + 1);
      try {
        const event = JSON.parse(line) as { type?: string; mode?: string; reason?: string };
        if (event.type === 'ready') {
          this.ready = true;
          this.retryAttempts = 0;
          recordDiagnostic('localstop-ready', {
            kind: this.options.packaged ? 'Packaged' : 'Development',
          });
          this.setStatus('ready');
          this.sendReset();
        } else if (event.type === 'stop' &&
                   (event.mode === 'named' || event.mode === 'bare')) {
          recordDiagnostic('localstop-detected', {
            kind: this.active && this.ready ? event.mode : 'Inactive',
          });
          if (this.active && this.ready) this.options.onStop(event.mode);
        } else if (event.type === 'rejected') {
          // Never log recognized speech; only a fixed classification of why a
          // possible stop command did not pass the second local check.
          const allowed = new Set(['LowSignal', 'LowConfidence', 'OtherSpeech',
            'NoWords', 'DifferentWords']);
          recordDiagnostic('localstop-rejected', {
            kind: allowed.has(event.reason ?? '') ? event.reason : 'Unconfirmed',
          });
        } else if (event.type === 'error') {
          recordDiagnostic('localstop-python-error', {
            kind: typeof event.reason === 'string' ? event.reason : 'PythonError',
          });
        }
      } catch {
        // Only the strict, local protocol is supported.
      }
    }
  }

  private sendReset(): void {
    if (this.ready && this.child?.stdin.writable) {
      this.child.stdin.write(Buffer.alloc(4));
    }
  }

  private closeProcess(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.retryAttempts = 0;
    const previous = this.child;
    this.child = undefined;
    this.ready = false;
    this.active = false;
    if (previous) {
      previous.stdout.removeAllListeners();
      previous.stdin.on('error', () => undefined);
      previous.stdin.end();
      previous.kill();
    }
  }

  private setStatus(status: StopStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.options.onStatus(status);
  }
}
