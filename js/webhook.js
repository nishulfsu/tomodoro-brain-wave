/**
 * Optional completion webhook client for Tomodoro (Brainwave Edition).
 *
 * Fire-and-forget by design: every failure mode (bad URL, DNS/CORS error,
 * non-2xx response, hung request) resolves to a result object instead of
 * rejecting, so a broken endpoint can never disrupt the timer.
 */

export const DEFAULT_TIMEOUT_MS = 5000;

const HTTP_PROTOCOLS = new Set(['http:', 'https:']);

/** True for absolute http/https URLs with a host. */
export function isValidWebhookUrl(url) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 2000) return false;
  try {
    const parsed = new URL(trimmed);
    return HTTP_PROTOCOLS.has(parsed.protocol) && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

/** Normalize a completion event into the exact wire payload shape. */
export function buildCompletionPayload(completion = {}) {
  const { mode, task, durationSec, completedAt } =
    typeof completion === 'object' && completion !== null ? completion : {};

  return {
    event: 'session_complete',
    mode: typeof mode === 'string' && mode.trim() ? mode.trim() : 'focus',
    task: typeof task === 'string' ? task.trim() : '',
    durationSec: Number.isFinite(durationSec) ? Math.round(durationSec) : 0,
    completedAt:
      typeof completedAt === 'string' && completedAt.trim()
        ? completedAt
        : new Date().toISOString(),
  };
}

class TimeoutError extends Error {
  constructor(timeoutMs) {
    super(`Webhook request timed out after ${timeoutMs}ms`);
    this.name = 'TimeoutError';
    this.code = 'timeout';
  }
}

function serializePayload(payload) {
  try {
    return JSON.stringify(payload);
  } catch {
    return null;
  }
}

/**
 * POST a completion payload. Never throws.
 *
 * @returns {Promise<{ok: boolean, status: number|null, skipped?: boolean, error?: string}>}
 */
export async function sendCompletionWebhook(url, payload, options = {}) {
  const {
    fetchImpl = undefined,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    headers = {},
  } = typeof options === 'object' && options !== null ? options : {};

  if (!isValidWebhookUrl(url)) {
    return { ok: false, status: null, skipped: true, error: 'invalid-url' };
  }

  const body = serializePayload(
    payload && typeof payload === 'object' ? payload : buildCompletionPayload(payload),
  );
  if (body === null) {
    return { ok: false, status: null, error: 'payload-unserializable' };
  }

  const fetchFn =
    typeof fetchImpl === 'function'
      ? fetchImpl
      : typeof globalThis.fetch === 'function'
        ? globalThis.fetch.bind(globalThis)
        : null;
  if (!fetchFn) {
    return { ok: false, status: null, error: 'fetch-unavailable' };
  }

  const limit =
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : DEFAULT_TIMEOUT_MS;

  const controller = new AbortController();
  let timer = null;
  try {
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new TimeoutError(limit));
      }, limit);
    });

    const request = fetchFn(url.trim(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body,
      signal: controller.signal,
    });

    const response = await Promise.race([Promise.resolve(request), timeout]);
    const status = typeof response?.status === 'number' ? response.status : 0;
    if (response && response.ok) {
      return { ok: true, status };
    }
    return { ok: false, status, error: `http-${status}` };
  } catch (error) {
    if (error instanceof TimeoutError) {
      return { ok: false, status: null, error: 'timeout' };
    }
    return {
      ok: false,
      status: null,
      error: error && typeof error.message === 'string' ? error.message : 'network-error',
    };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export default sendCompletionWebhook;