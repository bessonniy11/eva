import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export type QuotaKind = 'web' | 'stt';

interface Counter {
  key: string;
  count: number;
}

interface QuotaFile {
  version: 1;
  web: Counter;
  stt: Counter;
}

export interface QuotaSnapshot {
  webUsed: number;
  webLimit: number;
  webRemaining: number;
  sttUsed: number;
  sttLimit: number;
  sttRemaining: number;
}

export class QuotaExceededError extends Error {
  readonly kind: QuotaKind;

  constructor(kind: QuotaKind) {
    super(kind === 'web' ? 'Daily web-search quota reached' : 'Hourly transcription quota reached');
    this.name = 'QuotaExceededError';
    this.kind = kind;
  }
}

export class QuotaStore {
  private loaded = false;
  private state: QuotaFile = emptyState(new Date());

  constructor(
    private readonly path: string,
    private webDailyLimit: number,
    private sttHourlyLimit: number,
    private readonly now: () => Date = () => new Date(),
  ) {
    assertLimit(webDailyLimit, 'webDailyLimit');
    assertLimit(sttHourlyLimit, 'sttHourlyLimit');
  }

  setLimits(webDailyLimit: number, sttHourlyLimit: number): void {
    assertLimit(webDailyLimit, 'webDailyLimit');
    assertLimit(sttHourlyLimit, 'sttHourlyLimit');
    this.webDailyLimit = webDailyLimit;
    this.sttHourlyLimit = sttHourlyLimit;
  }

  async snapshot(): Promise<QuotaSnapshot> {
    await this.load();
    this.rollWindows();
    return this.toSnapshot();
  }

  async consume(kind: QuotaKind): Promise<QuotaSnapshot> {
    await this.load();
    this.rollWindows();
    const counter = this.state[kind];
    const limit = kind === 'web' ? this.webDailyLimit : this.sttHourlyLimit;
    if (counter.count >= limit) throw new QuotaExceededError(kind);
    counter.count += 1;
    await this.persist();
    return this.toSnapshot();
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = JSON.parse(await readFile(this.path, 'utf8')) as unknown;
      const parsed = parseQuotaFile(raw);
      if (parsed) this.state = parsed;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
    this.rollWindows();
  }

  private rollWindows(): void {
    const now = this.now();
    const day = localDayKey(now);
    const hour = localHourKey(now);
    if (this.state.web.key !== day) this.state.web = { key: day, count: 0 };
    if (this.state.stt.key !== hour) this.state.stt = { key: hour, count: 0 };
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const tempPath = `${this.path}.tmp`;
    await writeFile(tempPath, `${JSON.stringify(this.state)}\n`, { encoding: 'utf8', mode: 0o600 });
    await rename(tempPath, this.path);
  }

  private toSnapshot(): QuotaSnapshot {
    return {
      webUsed: this.state.web.count,
      webLimit: this.webDailyLimit,
      webRemaining: Math.max(0, this.webDailyLimit - this.state.web.count),
      sttUsed: this.state.stt.count,
      sttLimit: this.sttHourlyLimit,
      sttRemaining: Math.max(0, this.sttHourlyLimit - this.state.stt.count),
    };
  }
}

function emptyState(now: Date): QuotaFile {
  return {
    version: 1,
    web: { key: localDayKey(now), count: 0 },
    stt: { key: localHourKey(now), count: 0 },
  };
}

function parseQuotaFile(value: unknown): QuotaFile | undefined {
  if (!isRecord(value) || value.version !== 1) return undefined;
  const web = parseCounter(value.web);
  const stt = parseCounter(value.stt);
  if (!web || !stt) return undefined;
  return { version: 1, web, stt };
}

function parseCounter(value: unknown): Counter | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.key !== 'string' || value.key.length > 32) return undefined;
  if (!Number.isInteger(value.count) || (value.count as number) < 0 || (value.count as number) > 1_000_000) {
    return undefined;
  }
  return { key: value.key, count: value.count as number };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertLimit(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 1_000_000) {
    throw new Error(`${name} must be an integer between 0 and 1000000`);
  }
}

function localDayKey(date: Date): string {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function localHourKey(date: Date): string {
  return `${localDayKey(date)}T${`${date.getHours()}`.padStart(2, '0')}`;
}
