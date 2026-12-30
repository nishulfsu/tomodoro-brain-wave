/**
 * Cross-tab sync (BroadcastChannel) and optional LAN server sync client for
 * Tomodoro — Brainwave Edition.
 *
 * Zero dependencies. Every network and channel operation degrades gracefully
 * and never throws or disrupts the timer.
 */

export const SYNC_CHANNEL_NAME = 'tomodoro-sync';
export const DEFAULT_SYNC_TIMEOUT_MS = 5000;

const HTTP_PROTOCOLS = new Set(['http:', 'https:']);

/**
 * Accept absolute http(s) URLs or same-origin absolute paths (e.g. `/api/sync`).
 */
export function isValidSyncUrl(url) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 2000) return false;
  if (trimmed.startsWith('/')) {
    return !trimmed.startsWith('//');
  }
  try {
    const parsed = new URL(trimmed);
    return HTTP_PROTOCOLS.has(parsed.protocol) && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

function makeTabId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function parseTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : 0;
  }
  return 0;
}

function taskTimestamp(task) {
  if (!task || typeof task !== 'object') return 0;
  return Math.max(parseTimestamp(task.updatedAt), parseTimestamp(task.createdAt));
}

/**
 * Deterministically merge local and remote state snapshots without losing
 * completed sessions or tasks.
 */
export function mergeAppStates(local = {}, remote = {}) {
  const a = local && typeof local === 'object' ? local : {};
  const b = remote && typeof remote === 'object' ? remote : {};

  // Merge sessions as a deduped union by cycleId || id.
  const sessionMap = new Map();
  for (const list of [a.sessions, b.sessions]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      const key = entry.cycleId ? `cycle:${entry.cycleId}` : entry.id ? `id:${entry.id}` : null;
      if (!key) continue;
      if (!sessionMap.has(key)) sessionMap.set(key, { ...entry });
    }
  }
  const sessions = Array.from(sessionMap.values()).sort((left, right) => {
    const l = String(left.completedAt || '');
    const r = String(right.completedAt || '');
    return l < r ? -1 : l > r ? 1 : 0;
  });

  // Merge tasks by id, preferring the newest updatedAt/createdAt.
  const taskMap = new Map();
  const order = [];
  for (const list of [a.tasks, b.tasks]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!entry || typeof entry !== 'object' || !entry.id) continue;
      if (!taskMap.has(entry.id)) {
        taskMap.set(entry.id, { ...entry });
        order.push(entry.id);
      } else {
        const current = taskMap.get(entry.id);
        if (taskTimestamp(entry) > taskTimestamp(current)) {
          taskMap.set(entry.id, { ...entry });
        }
      }
    }
  }
  const tasks = order.map((id) => taskMap.get(id));

  const localUpdated = parseTimestamp(a.updatedAt);
  const remoteUpdated = parseTimestamp(b.updatedAt);
  const remoteNewer = remoteUpdated > localUpdated;

  const baseSettings = remoteNewer
    ? { ...(a.settings || {}), ...(b.settings || {}) }
    : { ...(b.settings || {}), ...(a.settings || {}) };

  // Keep local sync endpoint credentials intact so remote state never blanks them.
  if (a.settings && typeof a.settings.syncUrl === 'string' && a.settings.syncUrl.trim()) {
    baseSettings.syncUrl = a.settings.syncUrl;
  }
  if (a.settings && typeof a.settings.syncToken === 'string' && a.settings.syncToken.trim()) {
    baseSettings.syncToken = a.settings.syncToken;
  }

  const taskIds = new Set(tasks.map((task) => task.id));
  const localSelected = a.ui?.selectedTaskId || null;
  const remoteSelected = b.ui?.selectedTaskId || null;
  const selectedTaskId =
    (localSelected && taskIds.has(localSelected) && localSelected) ||
    (remoteSelected && taskIds.has(remoteSelected) && remoteSelected) ||
    null;

  return {
    version: Math.max(Number(a.version) || 2, Number(b.version) || 2),
    updatedAt: new Date(Math.max(localUpdated, remoteUpdated, Date.now())).toISOString(),
    settings: baseSettings,
    tasks,
    sessions,
    timer: a.timer ?? null,
    ui: { selectedTaskId },
  };
}

/**
 * Lightweight BroadcastChannel wrapper for instant cross-tab synchronization.
 */
export class TabSync {
  constructor({
    channelName = SYNC_CHANNEL_NAME,
    tabId = makeTabId(),
    channelFactory = null,
    onMessage = null,
  } = {}) {
    this.tabId = tabId;
    this._onMessage = typeof onMessage === 'function' ? onMessage : null;
    this._channel = null;
    this._closed = false;

    try {
      if (typeof channelFactory === 'function') {
        this._channel = channelFactory(channelName);
      } else if (typeof globalThis.BroadcastChannel === 'function') {
        this._channel = new globalThis.BroadcastChannel(channelName);
      }
      if (this._channel) {
        this._handleMessage = (event) => {
          const data = event?.data;
          if (!data || typeof data !== 'object' || data.senderId === this.tabId) return;
          if (this._onMessage) {
            try {
              this._onMessage(data);
            } catch {
              /* listener errors must not disrupt sync */
            }
          }
        };
        if (typeof this._channel.addEventListener === 'function') {
          this._channel.addEventListener('message', this._handleMessage);
        } else {
          this._channel.onmessage = this._handleMessage;
        }
      }
    } catch {
      this._channel = null;
    }
  }

  get isSupported() {
    return Boolean(this._channel);
  }

  broadcast(kind, payload = {}) {
    if (this._closed || !this._channel || typeof this._channel.postMessage !== 'function') {
      return false;
    }
    try {
      this._channel.postMessage({
        senderId: this.tabId,
        kind,
        payload,
        sentAt: Date.now(),
      });
      return true;
    } catch {
      return false;
    }
  }

  close() {
    if (this._closed) return;
    this._closed = true;
    if (!this._channel) return;
    try {
      if (typeof this._channel.removeEventListener === 'function' && this._handleMessage) {
        this._channel.removeEventListener('message', this._handleMessage);
      }
      if (typeof this._channel.close === 'function') this._channel.close();
    } catch {
      /* ignore */
    }
    this._channel = null;
  }
}

async function fetchWithTimeout(fetchFn, url, init, timeoutMs) {
  const limit =
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : DEFAULT_SYNC_TIMEOUT_MS;
  const controller = new AbortController();
  let timer = null;
  try {
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('timeout'));
      }, limit);
    });
    return await Promise.race([
      Promise.resolve(fetchFn(url, { ...init, signal: controller.signal })),
      timeout,
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function buildAuthHeaders(token, extra = {}) {
  const headers = { ...extra };
  if (typeof token === 'string' && token.trim()) {
    headers.Authorization = `Bearer ${token.trim()}`;
  }
  return headers;
}

/**
 * Pull remote state, merge with local state, and push the merged snapshot back.
 * Never throws.
 */
export async function syncWithRemote(url, localState, options = {}) {
  const {
    token = '',
    fetchImpl = undefined,
    timeoutMs = DEFAULT_SYNC_TIMEOUT_MS,
  } = options && typeof options === 'object' ? options : {};

  if (!isValidSyncUrl(url)) {
    return { ok: false, status: null, skipped: true, error: 'invalid-url', state: null };
  }

  const fetchFn =
    typeof fetchImpl === 'function'
      ? fetchImpl
      : typeof globalThis.fetch === 'function'
        ? globalThis.fetch.bind(globalThis)
        : null;
  if (!fetchFn) {
    return { ok: false, status: null, error: 'fetch-unavailable', state: null };
  }

  const endpoint = url.trim();
  let remoteState = null;

  try {
    const getResp = await fetchWithTimeout(
      fetchFn,
      endpoint,
      {
        method: 'GET',
        headers: buildAuthHeaders(token, { Accept: 'application/json' }),
      },
      timeoutMs,
    );

    if (getResp && getResp.ok) {
      try {
        const parsed = await getResp.json();
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          remoteState = parsed;
        }
      } catch {
        remoteState = null;
      }
    } else if (getResp && getResp.status !== 404 && getResp.status !== 204) {
      return {
        ok: false,
        status: typeof getResp.status === 'number' ? getResp.status : 0,
        error: `http-${getResp.status}`,
        state: null,
      };
    }

    const merged = remoteState ? mergeAppStates(localState, remoteState) : mergeAppStates(localState, {});
    // Strip sync credentials before sending state to the remote server.
    const wireState = {
      ...merged,
      settings: {
        ...(merged.settings || {}),
        syncUrl: '',
        syncToken: '',
      },
    };

    const putResp = await fetchWithTimeout(
      fetchFn,
      endpoint,
      {
        method: 'PUT',
        headers: buildAuthHeaders(token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(wireState),
      },
      timeoutMs,
    );

    const status = typeof putResp?.status === 'number' ? putResp.status : 0;
    if (putResp && putResp.ok) {
      return { ok: true, status, state: merged };
    }
    return { ok: false, status, error: `http-${status}`, state: null };
  } catch (error) {
    return {
      ok: false,
      status: null,
      error: error && typeof error.message === 'string' ? error.message : 'network-error',
      state: null,
    };
  }
}
