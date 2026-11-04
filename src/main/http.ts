export class RemoteServiceError extends Error {
  readonly status: number;

  constructor(service: string, status: number) {
    super(`${service} request failed with HTTP ${status}`);
    this.name = 'RemoteServiceError';
    this.status = status;
  }
}

export async function fetchWithTimeout(
  input: string | URL,
  init: RequestInit,
  timeoutMs: number,
  parentSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException('Request timed out', 'TimeoutError'));
  }, timeoutMs);

  const abortFromParent = () => controller.abort(parentSignal?.reason);
  if (parentSignal) {
    if (parentSignal.aborted) {
      abortFromParent();
    } else {
      parentSignal.addEventListener('abort', abortFromParent, { once: true });
    }
  }

  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        // Electron's Chromium network stack follows Windows networking settings
        // and can behave better than Node/undici on unreliable DNS/TLS routes.
        // Vitest / command-line tools continue using the native Node fetch.
        if (process.versions.electron) {
          const { net } = await import('electron');
          return await net.fetch(input.toString(), { ...init, signal: controller.signal });
        }
        return await fetch(input, { ...init, signal: controller.signal });
      } catch (error) {
        if (timedOut) throw new Error('Remote request timed out');
        if (controller.signal.aborted || attempt > 0 || !isConnectFailure(error)) {
          throw error;
        }
        // No TCP/TLS connection was made. It is safe to retry this request
        // because it could not have reached the paid API endpoint.
        await new Promise(resolve => setTimeout(resolve, 350));
      }
    }
    throw new Error('Cannot connect to the server');
  } finally {
    clearTimeout(timeout);
    parentSignal?.removeEventListener('abort', abortFromParent);
  }
}

/** Only retry connection-establishment failures, never lost POST responses. */
export function isConnectFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const cause = error.cause as { code?: unknown } | undefined;
  if (typeof cause?.code === 'string' &&
      ['UND_ERR_CONNECT_TIMEOUT', 'EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED'].includes(cause.code)) {
    return true;
  }
  return /net::ERR_(?:CONNECTION_TIMED_OUT|NAME_NOT_RESOLVED|CONNECTION_REFUSED)\b/i.test(error.message);
}

export async function ensureOk(response: Response, service: string): Promise<Response> {
  if (!response.ok) {
    throw new RemoteServiceError(service, response.status);
  }
  return response;
}
