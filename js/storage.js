/**
 * Persistence layer for Tomodoro (Brainwave Edition).
 *
 * Zero dependencies. Talks to any Storage-compatible object (localStorage by
 * default) and never throws: missing storage, throwing accessors, quota errors
 * and corrupt JSON all degrade to safe defaults instead of breaking the app.
 */

export const STORAGE_KEY = 'tomodoro-brainwave-state-v2';
export const SCHEMA_VERSION = 2;
export const BACKUP_APP_ID = 'tomodoro-brainwave';

export const DEFAULT_SETTINGS = deepFreeze({
  focusSec: 1500,
  shortSec: 300,
  longSec: 900,
  longBreakInterval: 4,
  dailyGoalMinutes: 120,
  autoStartFocus: true,
  autoStartBreak: true,
  keepAwake: false,
  notifications: 'enabled',
  audioMode: 'binaural',
  preset: 'beta',
  beatHz: 16,
  carrierHz: 200,
  volume: 70,
  muted: false,
  autoplayAudio: true,
  phaseAutoSwitch: false,
  phasePresets: {
    focus: 'beta',
    short: 'alpha',
    long: 'theta',
  },
  ambientBed: 'off',
  ambientVolume: 35,
  chimeEnabled: true,
  chimeStyle: 'bell',
  chimeVolume: 75,
  pipMethod: 'auto',
  pipDoubleClickRestore: false,
  webhookUrl: '',
  syncUrl: '',
  syncToken: '',
  theme: 'dark',
  accent: 'lavender',
  customTheme: {
    background: '#222230',
    surface: '#333340',
    text: '#eeeeff',
    accent: '#b2b2ff',
  },
});

const MAX_NAME_LENGTH = 200;
const MAX_MODE_LENGTH = 32;
const MAX_URL_LENGTH = 2000;
const MAX_TOKEN_LENGTH = 512;
const MAX_LABEL_LENGTH = 40;
const MAX_SECONDS = 86400;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const PRESET_LIST = ['gamma', 'beta', 'alpha', 'theta', 'delta'];

const NUMBER_LIMITS = {
  focusSec: { min: 1, max: MAX_SECONDS, decimals: 0 },
  shortSec: { min: 1, max: MAX_SECONDS, decimals: 0 },
  longSec: { min: 1, max: MAX_SECONDS, decimals: 0 },
  longBreakInterval: { min: 1, max: 12, decimals: 0 },
  dailyGoalMinutes: { min: 0, max: 720, decimals: 0 },
  beatHz: { min: 1, max: 50, decimals: 1 },
  carrierHz: { min: 100, max: 400, decimals: 0 },
  volume: { min: 0, max: 100, decimals: 0 },
  ambientVolume: { min: 0, max: 100, decimals: 0 },
  chimeVolume: { min: 0, max: 100, decimals: 0 },
};

const BOOLEAN_SETTINGS = [
  'autoStartFocus',
  'autoStartBreak',
  'keepAwake',
  'muted',
  'autoplayAudio',
  'phaseAutoSwitch',
  'chimeEnabled',
  'pipDoubleClickRestore',
];

const LABEL_SETTINGS = {
  notifications: { allowed: ['enabled', 'silent', 'disabled', 'denied'] },
  audioMode: { allowed: ['binaural', 'isochronic'] },
  preset: { allowed: PRESET_LIST },
  ambientBed: { allowed: ['off', 'pink', 'brown', 'rain'] },
  chimeStyle: { allowed: ['bell', 'chord', 'bowl', 'digital'] },
  pipMethod: { allowed: null },
  theme: { allowed: null },
  accent: { allowed: null },
};

const PHASE_PRESET_KEYS = ['focus', 'short', 'long'];
const CUSTOM_THEME_KEYS = ['background', 'surface', 'text', 'accent'];

/* ------------------------------------------------------------------ utils */

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function createId(prefix, idFactory) {
  if (typeof idFactory === 'function') {
    const generated = idFactory(prefix);
    if (typeof generated === 'string' && generated.trim()) return generated.trim();
  }
  const random = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${random}`;
}

function toFiniteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function clampNumber(value, { min, max, decimals }, fallback) {
  const numeric = toFiniteNumber(value);
  if (numeric === null) return fallback;
  const factor = 10 ** decimals;
  const rounded = Math.round(numeric * factor) / factor;
  return Math.min(max, Math.max(min, rounded));
}

function clampLabel(value, allowed, fallback) {
  if (typeof value !== 'string') return fallback;
  const normalized = value.trim().toLowerCase().slice(0, MAX_LABEL_LENGTH);
  if (!normalized) return fallback;
  if (allowed && !allowed.includes(normalized)) return fallback;
  return normalized;
}

function normalizeIso(value, fallback) {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return fallback;
  return new Date(parsed).toISOString();
}

function normalizeText(value, maxLength, fallback = '') {
  if (typeof value !== 'string') return fallback;
  return value.trim().slice(0, maxLength);
}

function readStorage(storage, key) {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(storage, key, value) {
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function removeStorage(storage, key) {
  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage || null;
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------- settings */

function normalizeSettings(raw) {
  const settings = clone(DEFAULT_SETTINGS);
  if (!isPlainObject(raw)) return settings;

  for (const [key, limit] of Object.entries(NUMBER_LIMITS)) {
    settings[key] = clampNumber(raw[key], limit, settings[key]);
  }
  for (const key of BOOLEAN_SETTINGS) {
    if (typeof raw[key] === 'boolean') settings[key] = raw[key];
  }
  for (const [key, { allowed }] of Object.entries(LABEL_SETTINGS)) {
    settings[key] = clampLabel(raw[key], allowed, settings[key]);
  }

  // Stored as typed; send-time validation lives in js/webhook.js and js/sync.js.
  settings.webhookUrl = normalizeText(raw.webhookUrl, MAX_URL_LENGTH);
  settings.syncUrl = normalizeText(raw.syncUrl, MAX_URL_LENGTH);
  settings.syncToken = normalizeText(raw.syncToken, MAX_TOKEN_LENGTH);

  const phasePresets = isPlainObject(raw.phasePresets) ? raw.phasePresets : {};
  for (const key of PHASE_PRESET_KEYS) {
    settings.phasePresets[key] = clampLabel(
      phasePresets[key],
      PRESET_LIST,
      settings.phasePresets[key],
    );
  }

  const customTheme = isPlainObject(raw.customTheme) ? raw.customTheme : {};
  for (const key of CUSTOM_THEME_KEYS) {
    const color = normalizeText(customTheme[key], 7);
    settings.customTheme[key] = HEX_COLOR.test(color) ? color : settings.customTheme[key];
  }

  return settings;
}

/* ----------------------------------------------------------------- tasks */

function normalizeTaskPreset(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return PRESET_LIST.includes(normalized) ? normalized : null;
}

function normalizeTask(raw, idFactory, fallbackCreatedAt) {
  if (!isPlainObject(raw)) return null;
  const name = normalizeText(raw.name, MAX_NAME_LENGTH);
  if (!name) return null;
  const createdAt = normalizeIso(raw.createdAt, fallbackCreatedAt);
  const task = {
    id: normalizeText(raw.id, 64) || createId('task', idFactory),
    name,
    completed: raw.completed === true,
    createdAt,
    estimatedPomodoros: clampNumber(raw.estimatedPomodoros, { min: 0, max: 99, decimals: 0 }, 0),
    defaultPreset: normalizeTaskPreset(raw.defaultPreset),
  };
  if (typeof raw.updatedAt === 'string' && raw.updatedAt.trim()) {
    task.updatedAt = normalizeIso(raw.updatedAt, createdAt);
  }
  return task;
}

/* -------------------------------------------------------------- sessions */

function normalizeSession(raw, idFactory, fallbackCompletedAt) {
  if (!isPlainObject(raw)) return null;

  const duration = toFiniteNumber(raw.durationSec);
  if (duration === null || duration < 0) return null;

  const taskId = normalizeText(raw.taskId, 64);
  return {
    id: normalizeText(raw.id, 64) || createId('session', idFactory),
    cycleId: normalizeText(raw.cycleId, 128),
    taskId: taskId || null,
    task: normalizeText(raw.task, MAX_NAME_LENGTH),
    mode: normalizeText(raw.mode, MAX_MODE_LENGTH) || 'focus',
    durationSec: Math.round(duration),
    completedAt: normalizeIso(raw.completedAt, fallbackCompletedAt),
  };
}

/** Drop duplicate cycleIds (same focus round logged twice) keeping the first. */
function dedupeSessions(sessions) {
  const seen = new Set();
  const unique = [];
  for (const session of sessions) {
    const key = session.cycleId || `id:${session.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(session);
  }
  return unique;
}

/* ------------------------------------------------------------ state shape */

export function defaultState() {
  return {
    version: SCHEMA_VERSION,
    settings: clone(DEFAULT_SETTINGS),
    tasks: [],
    sessions: [],
    timer: null,
    ui: { selectedTaskId: null },
  };
}

export function normalizeState(raw, options = {}) {
  const { idFactory = null, now = () => Date.now() } = options;
  if (!isPlainObject(raw)) return defaultState();

  const createdAt = new Date(now()).toISOString();
  const tasks = [];
  const taskIds = new Set();
  if (Array.isArray(raw.tasks)) {
    for (const entry of raw.tasks) {
      const task = normalizeTask(entry, idFactory, createdAt);
      if (!task || taskIds.has(task.id)) continue;
      taskIds.add(task.id);
      tasks.push(task);
    }
  }

  const sessions = [];
  if (Array.isArray(raw.sessions)) {
    for (const entry of raw.sessions) {
      const session = normalizeSession(entry, idFactory, createdAt);
      if (!session) continue;
      sessions.push(session);
    }
  }

  const selectedTaskId = normalizeText(
    isPlainObject(raw.ui) ? raw.ui.selectedTaskId : null,
    64,
  );

  return {
    version: SCHEMA_VERSION,
    settings: normalizeSettings(raw.settings),
    tasks,
    sessions: dedupeSessions(sessions),
    timer: normalizeSnapshot(raw.timer),
    ui: { selectedTaskId: taskIds.has(selectedTaskId) ? selectedTaskId : null },
  };
}

/* -------------------------------------------------------- timer snapshot */

function normalizeSnapshot(raw) {
  if (!isPlainObject(raw)) return null;

  const mode = normalizeText(raw.mode, MAX_MODE_LENGTH);
  if (!mode) return null;

  const durationMs = toFiniteNumber(raw.durationMs);
  const remainingMs = toFiniteNumber(raw.remainingMs);
  const endTimestamp = toFiniteNumber(raw.endTimestamp);
  const roundCount = toFiniteNumber(raw.roundCount);

  if (durationMs === null || durationMs <= 0) return null;
  if (remainingMs === null || remainingMs < 0) return null;

  return {
    mode,
    endTimestamp: endTimestamp === null ? null : endTimestamp,
    remainingMs: Math.round(remainingMs),
    isRunning: raw.isRunning === true,
    activeTaskId: normalizeText(raw.activeTaskId, 64) || null,
    roundCount: roundCount === null ? 1 : Math.max(1, Math.round(roundCount)),
    durationMs: Math.round(durationMs),
    cycleId: normalizeText(raw.cycleId, 128),
  };
}

/* ---------------------------------------------------------------- exports */

function csvField(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function sortSessions(sessions) {
  return [...sessions].sort((a, b) => {
    const left = a.completedAt || '';
    const right = b.completedAt || '';
    if (left === right) return 0;
    return left < right ? -1 : 1;
  });
}

function toExportRows(sessions) {
  if (!Array.isArray(sessions)) return [];
  return sortSessions(sessions).map((session) => ({
    date: session.completedAt,
    task: session.task,
    mode: session.mode,
    duration_sec: session.durationSec,
  }));
}

export function exportSessionsJSON(sessions) {
  return JSON.stringify(toExportRows(sessions), null, 2);
}

export function exportSessionsCSV(sessions) {
  const lines = ['date,task,mode,duration_sec'];
  for (const row of toExportRows(sessions)) {
    lines.push([row.date, row.task, row.mode, row.duration_sec].map(csvField).join(','));
  }
  return lines.join('\r\n');
}

export function buildBackup(state) {
  const source = isPlainObject(state) ? state : defaultState();
  return {
    app: BACKUP_APP_ID,
    version: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    settings: normalizeSettings(source.settings),
    tasks: Array.isArray(source.tasks) ? clone(source.tasks) : [],
    sessions: Array.isArray(source.sessions) ? clone(source.sessions) : [],
  };
}

/**
 * Parse and validate a backup document. Accepts a JSON string or an already
 * parsed object; throws an Error for anything that is not a usable backup.
 */
export function parseBackup(input) {
  let data = input;
  if (typeof input === 'string') {
    const text = input.trim();
    if (!text) throw new Error('Backup is empty');
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error('Backup is not valid JSON');
    }
  }

  if (!isPlainObject(data)) throw new Error('Backup is not a JSON object');
  if (data.app !== undefined && data.app !== BACKUP_APP_ID) {
    throw new Error('Backup was not created by this app');
  }
  const hasTasks = Array.isArray(data.tasks);
  const hasSessions = Array.isArray(data.sessions);
  if (!hasTasks && !hasSessions) {
    throw new Error('Backup is missing tasks and sessions');
  }

  return {
    settings: isPlainObject(data.settings) ? data.settings : {},
    tasks: hasTasks ? data.tasks : [],
    sessions: hasSessions ? data.sessions : [],
  };
}

/* ---------------------------------------------------------------- service */

export class StorageService {
  constructor(options = {}) {
    const { storage = undefined, now = () => Date.now(), idFactory = null } = options;
    this._storage = resolveStorage(storage);
    this._now = typeof now === 'function' ? now : () => Date.now();
    this._idFactory = typeof idFactory === 'function' ? idFactory : null;
    this.state = defaultState();
    this.load();
  }

  /** Re-read storage and replace the in-memory state. Always returns state. */
  load() {
    const raw = this._storage === null ? null : readStorage(this._storage, STORAGE_KEY);
    if (typeof raw !== 'string' || !raw.trim()) {
      this.state = defaultState();
      return this.getState();
    }
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.state = defaultState();
      return this.getState();
    }
    this.state = normalizeState(parsed, { idFactory: this._idFactory, now: this._now });
    return this.getState();
  }

  /** Persist the current state. Returns false when the write was blocked. */
  save() {
    if (this._storage === null) return false;
    return writeStorage(this._storage, STORAGE_KEY, JSON.stringify(this.state));
  }

  /** Deep copy of the current state; mutate via the methods below instead. */
  getState() {
    return clone(this.state);
  }

  /** Validate and install a full state object, then persist it. */
  replaceState(next) {
    this.state = normalizeState(next, { idFactory: this._idFactory, now: this._now });
    this.save();
    return this.getState();
  }

  updateSettings(patch) {
    const merged = isPlainObject(patch) ? { ...this.state.settings, ...patch } : this.state.settings;
    this.state.settings = normalizeSettings(merged);
    this.save();
    return clone(this.state.settings);
  }

  addTask(name, options = {}) {
    const opts = isPlainObject(options) ? options : {};
    const nowIso = new Date(this._now()).toISOString();
    const task = normalizeTask(
      {
        name,
        estimatedPomodoros: opts.estimatedPomodoros,
        defaultPreset: opts.defaultPreset,
        updatedAt: nowIso,
      },
      this._idFactory,
      nowIso,
    );
    if (!task) return null;
    this.state.tasks.push(task);
    this.save();
    return clone(task);
  }

  updateTask(taskId, patch = {}) {
    const task = this.state.tasks.find((entry) => entry.id === taskId);
    if (!task || !isPlainObject(patch)) return null;
    if ('name' in patch) {
      const nextName = normalizeText(patch.name, MAX_NAME_LENGTH);
      if (nextName) task.name = nextName;
    }
    if ('completed' in patch && typeof patch.completed === 'boolean') {
      task.completed = patch.completed;
    }
    if ('estimatedPomodoros' in patch) {
      task.estimatedPomodoros = clampNumber(
        patch.estimatedPomodoros,
        { min: 0, max: 99, decimals: 0 },
        task.estimatedPomodoros ?? 0,
      );
    }
    if ('defaultPreset' in patch) {
      task.defaultPreset = normalizeTaskPreset(patch.defaultPreset);
    }
    task.updatedAt = new Date(this._now()).toISOString();
    this.save();
    return clone(task);
  }

  toggleTaskCompleted(taskId, completed) {
    const task = this.state.tasks.find((entry) => entry.id === taskId);
    if (!task) return null;
    task.completed = typeof completed === 'boolean' ? completed : !task.completed;
    task.updatedAt = new Date(this._now()).toISOString();
    this.save();
    return clone(task);
  }

  deleteTask(taskId) {
    const index = this.state.tasks.findIndex((entry) => entry.id === taskId);
    if (index === -1) return false;
    this.state.tasks.splice(index, 1);
    if (this.state.ui.selectedTaskId === taskId) this.state.ui.selectedTaskId = null;
    this.save();
    return true;
  }

  /** Select an existing task; passing null/undefined clears the selection. */
  selectTask(taskId) {
    if (taskId === null || taskId === undefined || taskId === '') {
      this.state.ui.selectedTaskId = null;
      this.save();
      return null;
    }
    const task = this.state.tasks.find((entry) => entry.id === taskId);
    if (!task) return null;
    this.state.ui.selectedTaskId = task.id;
    this.save();
    return clone(task);
  }

  getSelectedTask() {
    const id = this.state.ui.selectedTaskId;
    if (!id) return null;
    const task = this.state.tasks.find((entry) => entry.id === id);
    return task ? clone(task) : null;
  }

  /** Append a session log entry. Duplicate cycleIds are ignored. */
  addSession(session) {
    const entry = normalizeSession(
      session,
      this._idFactory,
      new Date(this._now()).toISOString(),
    );
    if (!entry) return { added: false, session: null };

    if (entry.cycleId) {
      const existing = this.state.sessions.find((item) => item.cycleId === entry.cycleId);
      if (existing) return { added: false, session: clone(existing) };
    }
    if (!entry.task && entry.taskId) {
      const task = this.state.tasks.find((item) => item.id === entry.taskId);
      if (task) entry.task = task.name;
    }

    this.state.sessions.push(entry);
    this.save();
    return { added: true, session: clone(entry) };
  }

  getSessions() {
    return clone(this.state.sessions);
  }

  saveTimerSnapshot(snapshot) {
    const normalized = normalizeSnapshot(snapshot);
    this.state.timer = normalized;
    this.save();
    return normalized ? clone(normalized) : null;
  }

  loadTimerSnapshot() {
    return this.state.timer ? clone(this.state.timer) : null;
  }

  clearTimerSnapshot() {
    const had = this.state.timer !== null;
    this.state.timer = null;
    if (had) this.save();
    return had;
  }

  exportBackup() {
    return JSON.stringify(buildBackup(this.state), null, 2);
  }

  /** Replace settings/tasks/sessions from a backup; the running timer survives. */
  importBackup(input) {
    const backup = parseBackup(input);
    const normalized = normalizeState(
      {
        version: SCHEMA_VERSION,
        settings: backup.settings,
        tasks: backup.tasks,
        sessions: backup.sessions,
        timer: this.state.timer,
        ui: { selectedTaskId: this.state.ui.selectedTaskId },
      },
      { idFactory: this._idFactory, now: this._now },
    );
    this.state = normalized;
    this.save();
    return this.getState();
  }

  exportSessionsCSV() {
    return exportSessionsCSV(this.state.sessions);
  }

  exportSessionsJSON() {
    return exportSessionsJSON(this.state.sessions);
  }

  /** Test/debug helper: drop persisted data entirely. */
  reset() {
    this.state = defaultState();
    if (this._storage !== null) removeStorage(this._storage, STORAGE_KEY);
    return this.getState();
  }
}

export default StorageService;
