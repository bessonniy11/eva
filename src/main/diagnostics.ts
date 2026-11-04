import { appendFileSync, existsSync, statSync, writeFileSync } from 'node:fs';

let logFile = '';

/**
 * Diagnostic breadcrumbs only. Never write API keys, transcript text, audio
 * bytes, request bodies or raw server responses to this file.
 */
export function configureDiagnostics(filename: string): void {
  logFile = filename;
  recordDiagnostic('application-start');
}

export function recordDiagnostic(
  stage: string,
  details: { phase?: string; kind?: string; causeCode?: string; httpStatus?: number; durationMs?: number } = {},
): void {
  if (!logFile) return;
  const cleaned = {
    phase: details.phase?.slice(0, 30),
    kind: details.kind?.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 50),
    causeCode: details.causeCode?.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 50),
    httpStatus: details.httpStatus,
    durationMs: details.durationMs,
  };
  try {
    if (existsSync(logFile) && statSync(logFile).size > 1_500_000) {
      writeFileSync(logFile, '', 'utf8');
    }
    appendFileSync(logFile,
      `${new Date().toISOString()} ${stage.replace(/[^a-z0-9_-]/gi, '')} ${JSON.stringify(cleaned)}\n`,
      'utf8');
  } catch {
    // Logging must never break the voice assistant.
  }
}
