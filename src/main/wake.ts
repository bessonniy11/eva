export interface WakeResult {
  accepted: boolean;
  text: string;
  triggeredWake: boolean;
  followupActive: boolean;
}

export class WakeGate {
  private followupSince = 0;
  private followupUntil = 0;

  constructor(private readonly now: () => number = () => Date.now()) {}

  check(transcript: string, wakeWord: string, speechStartedAt: number): WakeResult {
    const text = transcript.replace(/\s+/g, ' ').trim();
    const normalizedWake = wakeWord.trim();
    const active = this.isFollowupActiveAt(speechStartedAt);
    if (!text || !normalizedWake) {
      return { accepted: false, text: '', triggeredWake: false, followupActive: active };
    }

    const prefix = '(?:(?:привет|эй|hey)\\s*[,!:\\-]?\\s*)?';
    const pattern = new RegExp(`^${prefix}${escapeRegExp(normalizedWake)}(?=$|\\s|[,.!?;:])`, 'iu');
    const match = pattern.exec(text);
    if (match) {
      const stripped = text.slice(match[0].length).replace(/^[\s,.!?;:\-]+/, '').trim();
      return { accepted: true, text: stripped, triggeredWake: true, followupActive: active };
    }

    if (active) {
      return { accepted: true, text, triggeredWake: false, followupActive: true };
    }

    return { accepted: false, text: '', triggeredWake: false, followupActive: false };
  }

  reset(): void {
    this.followupSince = 0;
    this.followupUntil = 0;
  }

  armFollowup(followupSeconds: number): void {
    const safeSeconds = Number.isFinite(followupSeconds) ? Math.max(0, Math.min(followupSeconds, 300)) : 0;
    if (safeSeconds <= 0) {
      this.reset();
      return;
    }
    const startedAt = this.now();
    this.followupSince = startedAt;
    this.followupUntil = startedAt + safeSeconds * 1000;
  }

  private isFollowupActiveAt(speechStartedAt: number): boolean {
    return Number.isFinite(speechStartedAt) &&
      speechStartedAt >= this.followupSince &&
      speechStartedAt <= this.followupUntil &&
      this.followupUntil > this.followupSince;
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
