import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { EntryKind, LogEntry } from '../shared/types';

const ENTRY_KINDS = new Set<EntryKind>([
  'USER', 'BOT', 'STATUS', 'HEARING', 'STT', 'THINK', 'WEB', 'SOURCE', 'READY',
  'ERROR', 'SKIP', 'INTERRUPT', 'OK', 'WORK',
]);

export interface StoredHistory {
  entries: LogEntry[];
  transcript: string;
}

export class HistoryStore {
  constructor(private readonly path: string) {}

  async load(): Promise<StoredHistory> {
    try {
      const raw = JSON.parse(await readFile(this.path, 'utf8')) as unknown;
      return parseHistory(raw);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || error instanceof SyntaxError) return { entries: [], transcript: '' };
      throw error;
    }
  }

  async save(history: StoredHistory): Promise<void> {
    const safe = parseHistory({ version: 1, ...history });
    await mkdir(dirname(this.path), { recursive: true });
    const tempPath = `${this.path}.tmp`;
    await writeFile(tempPath, `${JSON.stringify({ version: 1, ...safe })}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await rename(tempPath, this.path);
  }

  async clear(): Promise<void> {
    await rm(this.path, { force: true });
    await rm(`${this.path}.tmp`, { force: true });
  }
}

export async function syncHistoryPersistence(
  store: HistoryStore,
  enabled: boolean,
  history: StoredHistory,
): Promise<void> {
  if (enabled) await store.save(history);
  else await store.clear();
}

function parseHistory(value: unknown): StoredHistory {
  if (!isRecord(value) || (value.version !== undefined && value.version !== 1)) {
    return { entries: [], transcript: '' };
  }
  const entries = Array.isArray(value.entries)
    ? value.entries.map(parseEntry).filter((entry): entry is LogEntry => entry !== undefined).slice(-300)
    : [];
  const transcript = typeof value.transcript === 'string' ? value.transcript.slice(0, 20_000) : '';
  return { entries, transcript };
}

function parseEntry(value: unknown): LogEntry | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.id !== 'string' || value.id.length < 1 || value.id.length > 128) return undefined;
  if (typeof value.timestamp !== 'number' || !Number.isFinite(value.timestamp) || value.timestamp < 0) return undefined;
  if (typeof value.kind !== 'string' || !ENTRY_KINDS.has(value.kind as EntryKind)) return undefined;
  if (typeof value.text !== 'string') return undefined;
  const entry: LogEntry = {
    id: value.id,
    timestamp: value.timestamp,
    kind: value.kind as EntryKind,
    text: value.text.slice(0, 20_000),
  };
  if (typeof value.url === 'string' && isHttpsUrl(value.url)) entry.url = value.url;
  return entry;
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
