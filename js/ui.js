/**
 * Tomodoro — Brainwave Edition UI controller.
 *
 * Pure helpers are exported for unit tests; every DOM and browser API access
 * lives inside boot(), which only runs when a document is present.
 */
import { TimerEngine, MODE_LABELS, formatTime } from './timer.js';
import { AudioEngine, PRESETS, matchPreset } from './audio-engine.js';
import { StorageService, STORAGE_KEY } from './storage.js';
import { PipController, computeProgress, supportsDocumentPictureInPicture } from './pip.js';
import { isValidWebhookUrl, buildCompletionPayload, sendCompletionWebhook } from './webhook.js';
import { TabSync, isValidSyncUrl, syncWithRemote } from './sync.js';

/* ----------------------------------------------------------- theme tables */

export const THEMES = Object.freeze({
  dark: Object.freeze({ id: 'dark', label: 'Dark', colorScheme: 'dark', defaultAccent: 'lavender' }),
  black: Object.freeze({ id: 'black', label: 'Black', colorScheme: 'dark', defaultAccent: 'lavender' }),
  light: Object.freeze({ id: 'light', label: 'Light', colorScheme: 'light', defaultAccent: 'red' }),
  white: Object.freeze({ id: 'white', label: 'White', colorScheme: 'light', defaultAccent: 'red' }),
});

export const ACCENTS = Object.freeze({
  red: Object.freeze({
    dark: Object.freeze({ bg: '#252222', bg2: '#403333', color: '#ffeeee', accent: '#ffaaaa' }),
    black: Object.freeze({ bg: '#000000', bg2: '#403333', color: '#ffeeee', accent: '#ffaaaa' }),
    light: Object.freeze({ bg: '#fff3f3', bg2: '#ffd2d2', color: '#222222', accent: '#d64f4f' }),
    white: Object.freeze({ bg: '#ffffff', bg2: '#ffd2d2', color: '#222222', accent: '#ee7777' }),
  }),
  violet: Object.freeze({
    dark: Object.freeze({ bg: '#252225', bg2: '#3a2a3a', color: '#ffeeff', accent: '#ee82ee' }),
    black: Object.freeze({ bg: '#000000', bg2: '#312131', color: '#ffeeff', accent: '#ee82ee' }),
    light: Object.freeze({ bg: '#fff3ff', bg2: '#ffd2ff', color: '#222222', accent: '#ee82ee' }),
    white: Object.freeze({ bg: '#ffffff', bg2: '#ffd2ff', color: '#222222', accent: '#ee82ee' }),
  }),
  blue: Object.freeze({
    dark: Object.freeze({ bg: '#131320', bg2: '#1d3752', color: '#eeeeff', accent: '#9bb2ff' }),
    black: Object.freeze({ bg: '#000000', bg2: '#1d3752', color: '#eeeeff', accent: '#9bb2ff' }),
    light: Object.freeze({ bg: '#f3f3ff', bg2: '#d2d2ff', color: '#222222', accent: '#4169e4' }),
    white: Object.freeze({ bg: '#ffffff', bg2: '#d2d2ff', color: '#222222', accent: '#4169e4' }),
  }),
  lavender: Object.freeze({
    dark: Object.freeze({ bg: '#222230', bg2: '#333340', color: '#eeeeff', accent: '#b2b2ff' }),
    black: Object.freeze({ bg: '#000000', bg2: '#333340', color: '#eeeeff', accent: '#b2b2ff' }),
    light: Object.freeze({ bg: '#faf1ff', bg2: '#e2d4ff', color: '#222222', accent: '#8b51ff' }),
    white: Object.freeze({ bg: '#ffffff', bg2: '#e2d4ff', color: '#222222', accent: '#8b51ff' }),
  }),
  green: Object.freeze({
    dark: Object.freeze({ bg: '#1d201d', bg2: '#143814', color: '#eeffee', accent: '#8dd48d' }),
    black: Object.freeze({ bg: '#000000', bg2: '#143814', color: '#eeffee', accent: '#8dd48d' }),
    light: Object.freeze({ bg: '#f3fff3', bg2: '#cafcc1', color: '#222222', accent: '#39743d' }),
    white: Object.freeze({ bg: '#ffffff', bg2: '#cafcc1', color: '#222222', accent: '#39743d' }),
  }),
  teal: Object.freeze({
    dark: Object.freeze({ bg: '#111f1f', bg2: '#334040', color: '#eeffff', accent: '#00aaaa' }),
    black: Object.freeze({ bg: '#000000', bg2: '#303f3f', color: '#eeffff', accent: '#00aaaa' }),
    light: Object.freeze({ bg: '#faffff', bg2: '#cbebeb', color: '#222222', accent: '#008080' }),
    white: Object.freeze({ bg: '#ffffff', bg2: '#cbebeb', color: '#222222', accent: '#008080' }),
  }),
  grey: Object.freeze({
    dark: Object.freeze({ bg: '#222222', bg2: '#444444', color: '#dddddd', accent: '#aaaaaa' }),
    black: Object.freeze({ bg: '#000000', bg2: '#444444', color: '#dddddd', accent: '#aaaaaa' }),
    light: Object.freeze({ bg: '#ffffff', bg2: '#dddddd', color: '#333333', accent: '#555555' }),
    white: Object.freeze({ bg: '#ffffff', bg2: '#dddddd', color: '#333333', accent: '#555555' }),
  }),
});

export const MODE_COLORS = Object.freeze({
  focus: '#d64f4f',
  short: '#26baba',
  long: '#5fbbe6',
});

const CUSTOM_THEME_DEFAULTS = Object.freeze({
  background: '#222230',
  surface: '#333340',
  text: '#eeeeff',
  accent: '#b2b2ff',
});

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MODE_KEYS = ['focus', 'short', 'long'];
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const DEFAULT_INK_DARK = '#14141c';
const DEFAULT_INK_LIGHT = '#ffffff';

/* ------------------------------------------------------------ color utils */

function isOwn(object, key) {
  return Boolean(object) && Object.prototype.hasOwnProperty.call(object, key);
}

function safeHex(value, fallback) {
  return typeof value === 'string' && HEX_COLOR.test(value.trim()) ? value.trim() : fallback;
}

function hexToRgb(hex) {
  const clean = safeHex(hex, '#000000').slice(1);
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

function channelLuminance(channel) {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex) {
  const { r, g, b } = hexToRgb(hex);
  return 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b);
}

function contrastRatio(first, second) {
  const a = relativeLuminance(first);
  const b = relativeLuminance(second);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Pick dark or light ink for text drawn on top of the accent color. */
export function accentInkFor(accent) {
  const background = safeHex(accent, CUSTOM_THEME_DEFAULTS.accent);
  const darkContrast = contrastRatio(background, DEFAULT_INK_DARK);
  const lightContrast = contrastRatio(background, DEFAULT_INK_LIGHT);
  return darkContrast >= lightContrast ? DEFAULT_INK_DARK : DEFAULT_INK_LIGHT;
}

function rgbaFromHex(hex, alpha) {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Resolve stored theme settings into concrete colors and scheme metadata. */
export function resolveTheme(settings = {}) {
  const source = settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {};
  const requestedTheme = source.theme;
  const themeKey =
    typeof requestedTheme === 'string' && requestedTheme === 'custom'
      ? 'custom'
      : typeof requestedTheme === 'string' && isOwn(THEMES, requestedTheme)
        ? requestedTheme
        : 'dark';

  if (themeKey === 'custom') {
    const custom = source.customTheme && typeof source.customTheme === 'object' ? source.customTheme : {};
    const background = safeHex(custom.background, CUSTOM_THEME_DEFAULTS.background);
    const surface = safeHex(custom.surface, CUSTOM_THEME_DEFAULTS.surface);
    const text = safeHex(custom.text, CUSTOM_THEME_DEFAULTS.text);
    const accent = safeHex(custom.accent, CUSTOM_THEME_DEFAULTS.accent);
    return {
      themeKey: 'custom',
      accentKey: 'custom',
      colorScheme: relativeLuminance(background) > 0.45 ? 'light' : 'dark',
      background,
      surface,
      text,
      accent,
      focus: MODE_COLORS.focus,
      short: MODE_COLORS.short,
      long: MODE_COLORS.long,
      accentInk: accentInkFor(accent),
      accentSoft: rgbaFromHex(accent, 0.16),
      accentLine: rgbaFromHex(accent, 0.42),
    };
  }

  const theme = THEMES[themeKey];
  const palette = isOwn(ACCENTS, source.accent) ? ACCENTS[source.accent] : null;
  const accentKey = palette && isOwn(palette, themeKey) ? source.accent : theme.defaultAccent;
  const colors = ACCENTS[accentKey][themeKey];
  return {
    themeKey,
    accentKey,
    colorScheme: theme.colorScheme,
    background: colors.bg,
    surface: colors.bg2,
    text: colors.color,
    accent: colors.accent,
    focus: MODE_COLORS.focus,
    short: MODE_COLORS.short,
    long: MODE_COLORS.long,
    accentInk: accentInkFor(colors.accent),
    accentSoft: rgbaFromHex(colors.accent, 0.16),
    accentLine: rgbaFromHex(colors.accent, 0.42),
  };
}

/* ------------------------------------------------------ document helpers */

/** Build the window title from timer state and the active task name. */
export function buildTitle(state = {}, taskName = '') {
  const source = state && typeof state === 'object' ? state : {};
  const mode = isOwn(MODE_LABELS, source.mode) ? source.mode : 'focus';
  const remaining = Number.isFinite(source.remainingMs) ? Math.max(0, source.remainingMs) : 0;
  const duration =
    Number.isFinite(source.durationMs) && source.durationMs > 0 ? source.durationMs : remaining;
  let title = `${formatTime(remaining)} • ${MODE_LABELS[mode]}`;
  if (!source.isRunning && remaining > 0 && remaining < duration) title += ' (Paused)';
  const task = typeof taskName === 'string' ? taskName.trim().slice(0, 48) : '';
  if (task) title += ` — ${task}`;
  return title;
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Render a small favicon with progress ring and play/pause glyph as a data URI. */
export function buildFaviconDataUri({
  mode = 'focus',
  progress = 0,
  background = '#222230',
  modeColor = MODE_COLORS[mode] || MODE_COLORS.focus,
  accent = '#b2b2ff',
  paused = false,
  running = false,
  text = '',
} = {}) {
  const safeMode = isOwn(MODE_COLORS, mode) ? mode : 'focus';
  const bg = safeHex(background, '#222230');
  const ring = safeHex(modeColor, MODE_COLORS[safeMode]);
  const ink = safeHex(accent, '#b2b2ff');
  const numeric = Number(progress);
  const clamped = Number.isFinite(numeric) ? Math.min(1, Math.max(0, numeric)) : 0;
  const offset = Math.round((100 - clamped * 100) * 100) / 100;
  const label = typeof text === 'string' ? text.trim() : '';
  const shortLabel = Array.from(label).slice(0, 6).join('');

  let glyph;
  if (paused) {
    glyph = `<rect x="24" y="23" width="5" height="18" rx="2.5" fill="${ink}"/><rect x="35" y="23" width="5" height="18" rx="2.5" fill="${ink}"/>`;
  } else if (running) {
    glyph = `<polygon points="26,22 44,32 26,42" fill="${ink}"/>`;
  } else if (shortLabel) {
    glyph = `<text x="32" y="37" text-anchor="middle" font-family="system-ui, sans-serif" font-size="16" font-weight="700" fill="${ink}">${escapeXml(shortLabel)}</text>`;
  } else {
    glyph = `<circle cx="32" cy="32" r="4" fill="${ring}"/>`;
  }

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">` +
    `<rect width="64" height="64" rx="14" fill="${bg}"/>` +
    `<circle cx="32" cy="32" r="24" fill="none" stroke="${ink}" stroke-opacity="0.22" stroke-width="5"/>` +
    `<circle cx="32" cy="32" r="24" fill="none" stroke="${ring}" stroke-width="5" stroke-linecap="round" pathLength="100" stroke-dasharray="100" stroke-dashoffset="${offset}" transform="rotate(-90 32 32)"/>` +
    glyph +
    `</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** True when keyboard input should be left alone because the user is typing. */
export function isTypingTarget(target) {
  if (!target) return false;
  const tag = typeof target.tagName === 'string' ? target.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (target.isContentEditable === true) return true;
  if (typeof target.closest === 'function') {
    const editable = target.closest('[contenteditable]');
    if (editable && editable.getAttribute('contenteditable') !== 'false') return true;
  }
  return false;
}

/** Map a keydown event to a global shortcut action, or null when not applicable. */
export function shortcutAction(event) {
  if (!event) return null;
  if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return null;
  if (event.isComposing || event.keyCode === 229) return null;
  const code = event.code;
  if (code === 'Space') return 'toggle';
  if (code === 'KeyR') return 'reset';
  if (code === 'KeyM') return 'mute';
  if (code === 'Digit1' || code === 'Numpad1') return 'focus';
  if (code === 'Digit2' || code === 'Numpad2') return 'short';
  if (code === 'Digit3' || code === 'Numpad3') return 'long';
  const key = typeof event.key === 'string' ? event.key : '';
  if (key === ' ' || key === 'Spacebar') return 'toggle';
  if (key === 'r' || key === 'R') return 'reset';
  if (key === 'm' || key === 'M') return 'mute';
  if (key === '1') return 'focus';
  if (key === '2') return 'short';
  if (key === '3') return 'long';
  return null;
}

/** Decide whether a shortcut must yield to typing or a native control action. */
export function shouldIgnoreShortcut(event, target) {
  if (isTypingTarget(target)) return true;
  const action = shortcutAction(event);
  if (action === 'toggle' && target && typeof target.closest === 'function') {
    if (target.closest('button, a, summary, [role="button"]')) return true;
  }
  return false;
}

/** Compact human duration from seconds (e.g. 90s, 25m, 1h 30m). */
export function formatDuration(totalSeconds) {
  const numeric = Number(totalSeconds);
  let seconds = Number.isFinite(numeric) ? Math.round(numeric) : 0;
  if (seconds < 0) seconds = 0;
  if (seconds === 0) return '0m';
  if (seconds < 60) return `${seconds}s`;
  const totalMinutes = Math.round(seconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}

/** Local calendar date key, YYYY-MM-DD, independent of UTC conversion. */
export function localDateKey(value = new Date()) {
  if (value === null) return '';
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/* ----------------------------------------------------------- stats helpers */

function parseTime(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim()) return Date.parse(value);
  return NaN;
}

function normalizeSessionEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const rawDuration = entry.durationSec;
  if (rawDuration === null || rawDuration === '' || typeof rawDuration === 'boolean') return null;
  const durationSec = Number(rawDuration);
  if (!Number.isFinite(durationSec) || durationSec < 0) return null;
  const time = parseTime(entry.completedAt);
  if (!Number.isFinite(time)) return null;
  const mode = MODE_KEYS.includes(entry.mode) ? entry.mode : 'focus';
  const task = typeof entry.task === 'string' ? entry.task.trim() : '';
  const rawTaskId = typeof entry.taskId === 'string' ? entry.taskId.trim() : '';
  const session = {
    ...entry,
    mode,
    task,
    taskId: rawTaskId || null,
    durationSec,
  };
  return { session, time };
}

function roundMinutes(seconds) {
  return Math.round((seconds / 60) * 10) / 10;
}

function compareLabels(first, second) {
  const a = String(first || '');
  const b = String(second || '');
  const lowerA = a.toLowerCase();
  const lowerB = b.toLowerCase();
  if (lowerA < lowerB) return -1;
  if (lowerA > lowerB) return 1;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Aggregate focus sessions into totals, per-task rows, and a 7-day series. */
export function computeFocusStats(sessions, now = Date.now()) {
  const source = Array.isArray(sessions) ? sessions : [];
  const entries = [];
  for (const entry of source) {
    const item = normalizeSessionEntry(entry);
    if (item) entries.push(item);
  }

  const nowTime = parseTime(now);
  const reference = Number.isFinite(nowTime) ? new Date(nowTime) : new Date();
  const todayKey = localDateKey(reference);

  const byMode = {
    focus: { sessions: 0, seconds: 0, minutes: 0 },
    short: { sessions: 0, seconds: 0, minutes: 0 },
    long: { sessions: 0, seconds: 0, minutes: 0 },
  };
  const daily = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const day = new Date(reference.getFullYear(), reference.getMonth(), reference.getDate() - offset, 12, 0, 0, 0);
    daily.push({
      key: localDateKey(day),
      label: WEEKDAY_LABELS[day.getDay()],
      seconds: 0,
      minutes: 0,
    });
  }
  const dailyIndex = new Map(daily.map((day, index) => [day.key, index]));

  let totalSec = 0;
  let todaySec = 0;
  let sessionCount = 0;
  const taskMap = new Map();
  const activeFocusDays = new Set();

  for (const { session, time } of entries) {
    const bucket = byMode[session.mode];
    bucket.sessions += 1;
    bucket.seconds += session.durationSec;
    if (session.mode !== 'focus') continue;

    totalSec += session.durationSec;
    sessionCount += 1;

    const dayKey = localDateKey(new Date(time));
    if (dayKey && session.durationSec > 0) activeFocusDays.add(dayKey);
    if (dayKey === todayKey) todaySec += session.durationSec;
    const index = dailyIndex.get(dayKey);
    if (index !== undefined) daily[index].seconds += session.durationSec;

    const label = session.task || 'Unassigned';
    const key = session.taskId ? `id:${session.taskId}` : `name:${label}`;
    let row = taskMap.get(key);
    if (!row) {
      row = { key, taskId: session.taskId || null, task: label, seconds: 0, minutes: 0, sessions: 0 };
      taskMap.set(key, row);
    }
    row.seconds += session.durationSec;
    row.sessions += 1;
  }

  const { streakDays, longestStreak } = computeStreaks(activeFocusDays, reference);

  for (const key of MODE_KEYS) {
    byMode[key].minutes = roundMinutes(byMode[key].seconds);
  }
  for (const day of daily) day.minutes = roundMinutes(day.seconds);

  const byTask = Array.from(taskMap.values());
  for (const row of byTask) row.minutes = roundMinutes(row.seconds);
  byTask.sort((a, b) => b.seconds - a.seconds || compareLabels(a.task, b.task));

  const avgSec = sessionCount > 0 ? totalSec / sessionCount : 0;
  return {
    totalSec,
    totalMinutes: roundMinutes(totalSec),
    todaySec,
    todayMinutes: roundMinutes(todaySec),
    sessionCount,
    avgSec,
    avgMinutes: roundMinutes(avgSec),
    streakDays,
    longestStreak,
    byTask,
    daily,
    byMode,
    sessions: entries.map((item) => item.session),
  };
}

function shiftLocalDateKey(date, deltaDays) {
  const copy = new Date(date.getFullYear(), date.getMonth(), date.getDate() + deltaDays, 12, 0, 0, 0);
  return localDateKey(copy);
}

function parseDateKeyUtcDay(key) {
  const parts = String(key).split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  return Math.floor(Date.UTC(parts[0], parts[1] - 1, parts[2]) / 86_400_000);
}

/**
 * Compute current consecutive-day streak (counting back from today, or yesterday
 * if today has not started yet) and longest all-time streak.
 */
export function computeStreaks(dayKeys, referenceDate = new Date()) {
  const set = dayKeys instanceof Set ? dayKeys : new Set(Array.isArray(dayKeys) ? dayKeys : []);
  if (set.size === 0) return { streakDays: 0, longestStreak: 0 };

  const ref = referenceDate instanceof Date && !Number.isNaN(referenceDate.getTime()) ? referenceDate : new Date();
  const todayKey = localDateKey(ref);
  const yesterdayKey = shiftLocalDateKey(ref, -1);

  let streakDays = 0;
  let offset = set.has(todayKey) ? 0 : set.has(yesterdayKey) ? -1 : null;
  if (offset !== null) {
    while (set.has(shiftLocalDateKey(ref, offset))) {
      streakDays += 1;
      offset -= 1;
    }
  }

  const sortedDays = Array.from(set)
    .map(parseDateKeyUtcDay)
    .filter((n) => n !== null)
    .sort((a, b) => a - b);

  let longestStreak = 0;
  let currentRun = 0;
  let previousDay = null;
  for (const day of sortedDays) {
    if (previousDay === null || day === previousDay + 1) {
      currentRun += 1;
    } else if (day !== previousDay) {
      currentRun = 1;
    }
    if (currentRun > longestStreak) longestStreak = currentRun;
    previousDay = day;
  }

  return { streakDays, longestStreak };
}

/**
 * Optional Screen Wake Lock helper. Acquires a wake lock only when requested
 * and the tab is visible; releases cleanly on pause or unsupported platforms.
 */
export class WakeLockManager {
  constructor({ navigatorObj = globalThis.navigator, documentObj = globalThis.document } = {}) {
    this._nav = navigatorObj;
    this._doc = documentObj;
    this._sentinel = null;
    this._wanted = false;
    this._pending = false;
  }

  get isSupported() {
    return Boolean(this._nav?.wakeLock && typeof this._nav.wakeLock.request === 'function');
  }

  get isActive() {
    return Boolean(this._sentinel && !this._sentinel.released);
  }

  async sync(shouldHold) {
    this._wanted = Boolean(shouldHold);
    if (!this.isSupported) return false;
    if (!this._wanted) {
      await this.release();
      return false;
    }
    if (this._doc && this._doc.visibilityState && this._doc.visibilityState !== 'visible') {
      return false;
    }
    if (this.isActive || this._pending) return this.isActive;
    this._pending = true;
    try {
      const sentinel = await this._nav.wakeLock.request('screen');
      if (!this._wanted) {
        try {
          await sentinel?.release?.();
        } catch {
          /* ignore */
        }
        return false;
      }
      this._sentinel = sentinel || null;
      if (this._sentinel && typeof this._sentinel.addEventListener === 'function') {
        this._sentinel.addEventListener(
          'release',
          () => {
            if (this._sentinel === sentinel) this._sentinel = null;
          },
          { once: true },
        );
      }
      return Boolean(this._sentinel);
    } catch {
      this._sentinel = null;
      return false;
    } finally {
      this._pending = false;
    }
  }

  async release() {
    const current = this._sentinel;
    this._sentinel = null;
    if (!current || typeof current.release !== 'function') return;
    try {
      await current.release();
    } catch {
      /* ignore */
    }
  }

  handleVisibilityChange() {
    if (this._wanted && (!this._doc || this._doc.visibilityState === 'visible')) {
      return this.sync(true);
    }
    return Promise.resolve(false);
  }

  dispose() {
    this._wanted = false;
    return this.release();
  }
}

/** Return valid sessions newest first, optionally restricted to one mode. */
export function filterSessions(sessions, mode = 'all') {
  const source = Array.isArray(sessions) ? sessions : [];
  const entries = [];
  source.forEach((entry, index) => {
    const item = normalizeSessionEntry(entry);
    if (item) entries.push({ ...item, index });
  });
  const filter = MODE_KEYS.includes(mode) ? mode : 'all';
  return entries
    .filter((item) => filter === 'all' || item.session.mode === filter)
    .sort((a, b) => b.time - a.time || a.index - b.index)
    .map((item) => item.session);
}

/* ------------------------------------------------- settings mapping helpers */

export function timerConfigFromSettings(settings = {}) {
  const source = settings && typeof settings === 'object' ? settings : {};
  return {
    focusSec: source.focusSec,
    shortSec: source.shortSec,
    longSec: source.longSec,
    longBreakInterval: source.longBreakInterval,
    autoStartFocus: source.autoStartFocus,
    autoStartBreak: source.autoStartBreak,
  };
}

export function audioSettingsFromSettings(settings = {}) {
  const source = settings && typeof settings === 'object' ? settings : {};
  return {
    mode: source.audioMode,
    preset: source.preset,
    beatHz: source.beatHz,
    carrierHz: source.carrierHz,
    volume: source.volume,
    muted: source.muted,
    chimeEnabled: source.chimeEnabled,
    phaseAutoSwitch: source.phaseAutoSwitch,
  };
}

/* ---------------------------------------------------------------- runtime */

function boot() {
  const byId = (id) => document.getElementById(id);
  const els = {
    themeMeta: byId('theme-meta'),
    appFavicon: byId('app-favicon'),
    taskSelect: byId('task-select'),
    tasksBtn: byId('tasks-btn'),
    statsBtn: byId('stats-btn'),
    pipBtn: byId('pip-btn'),
    settingsBtn: byId('settings-btn'),
    timerCard: byId('timer-card'),
    roundLabel: byId('round-label'),
    timerProgress: byId('timer-progress'),
    timerModeLabel: byId('timer-mode-label'),
    timerTime: byId('timer-time'),
    timerState: byId('timer-state'),
    timerStateText: byId('timer-state-text'),
    activeTaskName: byId('active-task-name'),
    activeTaskProgress: byId('active-task-progress'),
    resetBtn: byId('reset-btn'),
    toggleBtn: byId('toggle-btn'),
    toggleIconUse: byId('toggle-icon-use'),
    toggleLabel: byId('toggle-label'),
    skipBtn: byId('skip-btn'),
    adjustMinusBtn: byId('adjust-minus-btn'),
    adjustPlusBtn: byId('adjust-plus-btn'),
    statToday: byId('stat-today'),
    statSessions: byId('stat-sessions'),
    statStreak: byId('stat-streak'),
    statAvg: byId('stat-avg'),
    dailyGoalWrap: byId('daily-goal-wrap'),
    dailyGoalText: byId('daily-goal-text'),
    dailyGoalBar: byId('daily-goal-bar'),
    dailyGoalFill: byId('daily-goal-fill'),
    audioStatus: byId('audio-status'),
    audioToggleIconUse: byId('audio-toggle-icon-use'),
    audioStatusText: byId('audio-status-text'),
    headphoneNoteText: byId('headphone-note-text'),
    customTuningBadge: byId('custom-tuning-badge'),
    presetUse: byId('preset-use'),
    beatOutput: byId('beat-output'),
    beatSlider: byId('beat-slider'),
    carrierOutput: byId('carrier-output'),
    carrierSlider: byId('carrier-slider'),
    volumeOutput: byId('volume-output'),
    volumeSlider: byId('volume-slider'),
    muteBtn: byId('mute-btn'),
    muteIconUse: byId('mute-icon-use'),
    muteLabel: byId('mute-label'),
    ambientVolumeWrap: byId('ambient-volume-wrap'),
    ambientVolumeSlider: byId('ambient-volume-slider'),
    ambientVolumeOutput: byId('ambient-volume-output'),
    phaseAutoSwitch: byId('phase-auto-switch'),
    tasksModal: byId('tasks-modal'),
    taskSummary: byId('task-summary'),
    taskForm: byId('task-form'),
    taskInput: byId('task-input'),
    taskEstimateInput: byId('task-estimate-input'),
    taskPresetSelect: byId('task-preset-select'),
    taskList: byId('task-list'),
    statsModal: byId('stats-modal'),
    statsTotalFocus: byId('stats-total-focus'),
    statsTotalSessions: byId('stats-total-sessions'),
    statsToday: byId('stats-today'),
    statsAvg: byId('stats-avg'),
    statsStreak: byId('stats-streak'),
    statsBestStreak: byId('stats-best-streak'),
    statsDailyChart: byId('stats-daily-chart'),
    statsTaskList: byId('stats-task-list'),
    historyFilter: byId('history-filter'),
    historyTable: byId('history-table'),
    historyBody: byId('stats-history-body'),
    historyEmpty: byId('history-empty'),
    statsExportCsv: byId('stats-export-csv'),
    statsExportJson: byId('stats-export-json'),
    settingsModal: byId('settings-modal'),
    settingFocus: byId('setting-focus'),
    settingShort: byId('setting-short'),
    settingLong: byId('setting-long'),
    settingInterval: byId('setting-interval'),
    settingDailyGoal: byId('setting-daily-goal'),
    settingAutoFocus: byId('setting-auto-focus'),
    settingAutoBreak: byId('setting-auto-break'),
    settingKeepAwake: byId('setting-keep-awake'),
    wakeLockHint: byId('wake-lock-hint'),
    settingAudioMode: byId('setting-audio-mode'),
    settingAutoplay: byId('setting-autoplay'),
    settingChime: byId('setting-chime'),
    settingChimeStyle: byId('setting-chime-style'),
    settingChimeVolume: byId('setting-chime-volume'),
    chimeVolumeOutput: byId('chime-volume-output'),
    testChimeBtn: byId('test-chime-btn'),
    settingPhaseAuto: byId('setting-phase-auto'),
    settingPhaseFocus: byId('setting-phase-focus'),
    settingPhaseShort: byId('setting-phase-short'),
    settingPhaseLong: byId('setting-phase-long'),
    settingNotifications: byId('setting-notifications'),
    notifyPermissionBtn: byId('notify-permission-btn'),
    notificationStatus: byId('notification-status'),
    settingTheme: byId('setting-theme'),
    accentPicker: byId('accent-picker'),
    customThemeFields: byId('custom-theme-fields'),
    customBackground: byId('custom-background'),
    customSurface: byId('custom-surface'),
    customText: byId('custom-text'),
    customAccent: byId('custom-accent'),
    settingPipMethod: byId('setting-pip-method'),
    settingPipDoubleClick: byId('setting-pip-double-click'),
    pipSupportHint: byId('pip-support-hint'),
    settingWebhook: byId('setting-webhook'),
    webhookHint: byId('webhook-hint'),
    tabSyncHint: byId('tab-sync-hint'),
    settingSyncUrl: byId('setting-sync-url'),
    settingSyncToken: byId('setting-sync-token'),
    syncNowBtn: byId('sync-now-btn'),
    syncStatus: byId('sync-status'),
    exportBackupBtn: byId('export-backup-btn'),
    importBackupBtn: byId('import-backup-btn'),
    importBackupInput: byId('import-backup-input'),
    exportCsvBtn: byId('export-csv-btn'),
    exportJsonBtn: byId('export-json-btn'),
    toastRegion: byId('toast-region'),
  };
  if (!els.timerCard || !els.toggleBtn || !els.taskSelect) return;

  const modeTabs = Array.from(document.querySelectorAll('.mode-tab[data-mode]'));
  const audioModeButtons = Array.from(document.querySelectorAll('.audio-mode-btn[data-audio-mode]'));
  const presetChips = Array.from(document.querySelectorAll('.preset-chip[data-preset]'));
  const ambientBedButtons = Array.from(document.querySelectorAll('.ambient-pill[data-ambient-bed]'));
  const accentSwatches = Array.from(document.querySelectorAll('#accent-swatches .swatch[data-accent]'));
  const modalList = [els.tasksModal, els.statsModal, els.settingsModal];
  const closeButtons = Array.from(document.querySelectorAll('[data-close-modal]'));

  const store = new StorageService();
  let settings = store.getState().settings;
  let currentTheme = resolveTheme(settings);
  let openModalEl = null;
  let lastFocused = null;
  let lastPersistKey = '';
  let audioSuppressedForRun = false;
  let applyingExternalSync = false;
  let remoteSyncInFlight = false;

  const savedSnapshot = store.loadTimerSnapshot();
  const initialTasks = store.getState().tasks;
  let initialTask = store.getSelectedTask();
  if (savedSnapshot && savedSnapshot.activeTaskId) {
    const savedTask = initialTasks.find((task) => task.id === savedSnapshot.activeTaskId);
    if (savedTask) initialTask = savedTask;
  }
  if (!initialTask && initialTasks.length) initialTask = initialTasks[0];
  if (initialTask) store.selectTask(initialTask.id);

  const timer = new TimerEngine({
    config: timerConfigFromSettings(settings),
    activeTaskId: initialTask ? initialTask.id : null,
  });
  const audio = new AudioEngine({
    settings: {
      ...audioSettingsFromSettings(settings),
      phasePresets: settings.phasePresets,
      ambientBed: settings.ambientBed,
      ambientVolume: settings.ambientVolume,
      chimeStyle: settings.chimeStyle,
      chimeVolume: settings.chimeVolume,
    },
  });
  const wakeLock = new WakeLockManager({ navigatorObj: navigator, documentObj: document });
  const tabSync = new TabSync({
    onMessage: (message) => {
      if (message?.kind === 'state-sync') {
        applyExternalStorageUpdate();
      }
    },
  });
  const pip = new PipController({
    timer,
    window,
    document,
    method: settings.pipMethod,
    doubleClickRestore: settings.pipDoubleClickRestore,
    getTaskName: () => store.getSelectedTask()?.name || '',
    getTheme: readThemeVars,
    onOpenChange: (open) => {
      els.pipBtn.setAttribute('aria-pressed', String(Boolean(open)));
    },
    onUserGesture: () => {
      audio
        .unlock()
        .then(() => {
          if (timer.getState().isRunning && settings.autoplayAudio && !audioSuppressedForRun && !audio.isPlaying) {
            audio.start();
          }
          syncAudioControls();
        })
        .catch(() => {});
    },
    onError: () => {
      els.pipBtn.setAttribute('aria-pressed', 'false');
      toast('Picture-in-Picture could not be opened in this browser.', 'error');
    },
  });

  /* ------------------------------------------------------------ utilities */

  function clampInteger(value, min, max, fallback) {
    if (value === '' || value === null || value === undefined) return fallback;
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return fallback;
    return Math.min(max, Math.max(min, Math.round(numeric)));
  }

  function toast(message, tone = 'success') {
    if (!els.toastRegion) return;
    const item = document.createElement('div');
    item.className = 'toast';
    item.dataset.tone = tone === 'error' ? 'error' : 'success';
    item.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    item.textContent = message;
    els.toastRegion.appendChild(item);
    window.setTimeout(() => {
      item.classList.add('is-leaving');
      window.setTimeout(() => item.remove(), 240);
    }, 3200);
  }

  function createIcon(id) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#${id}`);
    svg.appendChild(use);
    return svg;
  }

  function broadcastStateChange() {
    if (applyingExternalSync) return;
    tabSync.broadcast('state-sync', { updatedAt: Date.now() });
  }

  function syncWakeLock() {
    const shouldHold = Boolean(settings.keepAwake) && Boolean(timer.getState().isRunning);
    wakeLock.sync(shouldHold).catch(() => {});
  }

  function commitSettings(patch) {
    settings = store.updateSettings(patch);
    broadcastStateChange();
    return settings;
  }

  function persistSnapshot({ broadcast = false } = {}) {
    store.saveTimerSnapshot(timer.snapshot());
    if (broadcast) broadcastStateChange();
  }

  function applyExternalStorageUpdate() {
    if (applyingExternalSync) return;
    applyingExternalSync = true;
    try {
      store.load();
      settings = store.getState().settings;
      timer.updateConfig(timerConfigFromSettings(settings));
      const snap = store.loadTimerSnapshot();
      if (snap) timer.restore(snap);
      const selected = store.getSelectedTask();
      timer.setActiveTaskId(selected ? selected.id : null);
      resyncAudioFromSettings();
      applyAppearance();
      syncSettingsControls();
      renderTasks();
      renderActiveTask();
      renderTimer();
      renderStats();
      syncWakeLock();
      lastPersistKey = persistenceKey(timer.getState());
    } finally {
      applyingExternalSync = false;
    }
  }

  function updateSyncStatus(message) {
    if (els.syncStatus) els.syncStatus.textContent = message;
  }

  async function runRemoteSync({ interactive = false } = {}) {
    const url = String(settings.syncUrl || '').trim();
    if (!url) {
      updateSyncStatus('Local-only mode.');
      if (interactive) toast('Enter a LAN Sync URL first.', 'error');
      return false;
    }
    if (!isValidSyncUrl(url)) {
      updateSyncStatus('Enter a valid URL or /api/sync path.');
      if (interactive) toast('Enter a valid sync URL (e.g. /api/sync).', 'error');
      return false;
    }
    if (remoteSyncInFlight) return false;
    remoteSyncInFlight = true;
    if (els.syncNowBtn) els.syncNowBtn.disabled = true;
    updateSyncStatus('Syncing…');
    try {
      const localState = { ...store.getState(), updatedAt: new Date().toISOString() };
      const result = await syncWithRemote(url, localState, { token: settings.syncToken });
      if (!result.ok || !result.state) {
        updateSyncStatus(`Sync failed (${result.error || 'offline'}). Local data intact.`);
        if (interactive) toast('Could not reach sync server. Local data is safe.', 'error');
        return false;
      }
      applyingExternalSync = true;
      try {
        store.replaceState({
          ...result.state,
          timer: timer.snapshot(),
        });
        settings = store.getState().settings;
        timer.updateConfig(timerConfigFromSettings(settings));
        resyncAudioFromSettings();
        applyAppearance();
        syncSettingsControls();
        renderTasks();
        renderActiveTask();
        renderTimer();
        renderStats();
        syncWakeLock();
      } finally {
        applyingExternalSync = false;
      }
      broadcastStateChange();
      const stamp = new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
      updateSyncStatus(`Synced at ${stamp}.`);
      if (interactive) toast('Synced with server.', 'success');
      return true;
    } finally {
      remoteSyncInFlight = false;
      if (els.syncNowBtn) els.syncNowBtn.disabled = false;
    }
  }

  function persistenceKey(state) {
    const remaining = Math.max(0, Number(state.remainingMs) || 0);
    return [
      Math.floor(remaining / 1000),
      state.isRunning ? 'run' : 'idle',
      state.mode || '',
      state.roundCount ?? '',
      state.activeTaskId || '',
    ].join('|');
  }

  function readThemeVars() {
    const fallback = currentTheme || resolveTheme(settings);
    try {
      const styles = window.getComputedStyle(document.documentElement);
      const read = (name, value) => {
        const computed = styles.getPropertyValue(name).trim();
        return computed || value;
      };
      return {
        background: read('--bgcolor', fallback.background),
        surface: read('--bgcolor2', fallback.surface),
        text: read('--color', fallback.text),
        accent: read('--coloraccent', fallback.accent),
        focus: read('--focus', MODE_COLORS.focus),
        short: read('--short', MODE_COLORS.short),
        long: read('--long', MODE_COLORS.long),
      };
    } catch {
      return {
        background: fallback.background,
        surface: fallback.surface,
        text: fallback.text,
        accent: fallback.accent,
        focus: MODE_COLORS.focus,
        short: MODE_COLORS.short,
        long: MODE_COLORS.long,
      };
    }
  }

  function updateDocumentMedia(state = timer.getState(), taskName) {
    const selected = store.getSelectedTask();
    const name = taskName === undefined ? selected?.name || '' : taskName;
    const mode = isOwn(MODE_COLORS, state.mode) ? state.mode : 'focus';
    const duration = Number(state.durationMs) || 0;
    const remaining = Math.max(0, Number(state.remainingMs) || 0);
    const paused = !state.isRunning && remaining > 0 && remaining < duration;
    const title = buildTitle(state, name);
    if (document.title !== title) document.title = title;
    const href = buildFaviconDataUri({
      mode,
      progress: computeProgress(state),
      background: currentTheme.background,
      modeColor: MODE_COLORS[mode],
      accent: currentTheme.accent,
      paused,
      running: Boolean(state.isRunning),
      text: '',
    });
    if (els.appFavicon && els.appFavicon.getAttribute('href') !== href) {
      els.appFavicon.setAttribute('href', href);
    }
  }

  function updateRangeFill(input) {
    if (!input) return;
    const min = Number(input.min);
    const max = Number(input.max);
    const value = Number(input.value);
    const pct =
      Number.isFinite(min) && Number.isFinite(max) && max > min && Number.isFinite(value)
        ? Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100))
        : 0;
    input.style.setProperty('--fill', `${pct}%`);
  }

  /* ------------------------------------------------------------- rendering */

  function applyAppearance() {
    currentTheme = resolveTheme(settings);
    const root = document.documentElement;
    root.dataset.theme = currentTheme.themeKey;
    root.dataset.accent = currentTheme.accentKey;
    root.dataset.scheme = currentTheme.colorScheme;
    root.style.colorScheme = currentTheme.colorScheme;
    root.style.setProperty('--bgcolor', currentTheme.background);
    root.style.setProperty('--bgcolor2', currentTheme.surface);
    root.style.setProperty('--color', currentTheme.text);
    root.style.setProperty('--coloraccent', currentTheme.accent);
    root.style.setProperty('--accent-ink', currentTheme.accentInk);
    root.style.setProperty('--accent-soft', currentTheme.accentSoft);
    root.style.setProperty('--accent-line', currentTheme.accentLine);
    if (els.themeMeta) els.themeMeta.setAttribute('content', currentTheme.background);
    els.settingTheme.value = currentTheme.themeKey;
    els.accentPicker.hidden = currentTheme.themeKey === 'custom';
    els.customThemeFields.hidden = currentTheme.themeKey !== 'custom';
    for (const swatch of accentSwatches) {
      swatch.setAttribute('aria-pressed', String(swatch.dataset.accent === currentTheme.accentKey));
    }
    const custom = settings.customTheme || {};
    els.customBackground.value = safeHex(custom.background, CUSTOM_THEME_DEFAULTS.background);
    els.customSurface.value = safeHex(custom.surface, CUSTOM_THEME_DEFAULTS.surface);
    els.customText.value = safeHex(custom.text, CUSTOM_THEME_DEFAULTS.text);
    els.customAccent.value = safeHex(custom.accent, CUSTOM_THEME_DEFAULTS.accent);
    updateDocumentMedia();
    pip.refresh();
  }

  function syncPipSupportHint() {
    const supported = supportsDocumentPictureInPicture(window);
    els.pipSupportHint.textContent = supported
      ? 'Document Picture-in-Picture is available in this browser.'
      : 'Document Picture-in-Picture is not available here; the canvas mini player fallback will be used.';
  }

  function updateWebhookHint() {
    const url = String(settings.webhookUrl || '').trim();
    if (!url) {
      els.webhookHint.textContent = 'Optional. Leave blank to disable.';
    } else if (isValidWebhookUrl(url)) {
      els.webhookHint.textContent = 'Webhook enabled. Completion events will POST to this URL.';
    } else {
      els.webhookHint.textContent = 'Enter a valid http(s) URL (for example https://example.com/hook).';
    }
  }

  function syncNotificationControls() {
    const supported = typeof window !== 'undefined' && 'Notification' in window;
    if (!supported) {
      els.notificationStatus.textContent = 'Notifications are not supported in this browser.';
      els.settingNotifications.value = settings.notifications;
      els.notifyPermissionBtn.disabled = true;
      return;
    }
    els.notifyPermissionBtn.disabled = false;
    const permission = window.Notification.permission;
    if (permission === 'granted') {
      els.notificationStatus.textContent = 'Permission granted.';
      if (settings.notifications === 'denied') settings = commitSettings({ notifications: 'enabled' });
    } else if (permission === 'denied') {
      els.notificationStatus.textContent = 'Permission blocked by browser.';
      if (settings.notifications === 'enabled' || settings.notifications === 'silent') {
        settings = commitSettings({ notifications: 'denied' });
      }
    } else {
      els.notificationStatus.textContent = 'Permission not requested yet.';
    }
    els.settingNotifications.value = settings.notifications;
  }

  function syncAudioControls() {
    const audioState = audio.getState();
    const activePreset = PRESETS[audioState.preset] ? audioState.preset : 'custom';
    for (const button of audioModeButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.audioMode === audioState.mode));
    }
    for (const chip of presetChips) {
      chip.setAttribute('aria-pressed', String(chip.dataset.preset === activePreset));
    }
    els.customTuningBadge.hidden = activePreset !== 'custom';
    els.presetUse.textContent = PRESETS[activePreset]?.use || 'Custom beat and carrier tuning';
    els.beatSlider.value = String(audioState.beatHz);
    els.carrierSlider.value = String(audioState.carrierHz);
    els.volumeSlider.value = String(audioState.volume);
    els.beatOutput.textContent = `${audioState.beatHz} Hz`;
    els.carrierOutput.textContent = `${audioState.carrierHz} Hz`;
    els.volumeOutput.textContent = `${audioState.volume}%`;
    updateRangeFill(els.beatSlider);
    updateRangeFill(els.carrierSlider);
    updateRangeFill(els.volumeSlider);
    els.headphoneNoteText.textContent =
      audioState.mode === 'binaural'
        ? 'Headphones required: each ear receives a slightly different frequency.'
        : 'Isochronic pulses work on speakers too; headphones give the clearest result.';
    els.muteBtn.setAttribute('aria-pressed', String(audioState.muted));
    els.muteBtn.setAttribute('aria-label', audioState.muted ? 'Unmute brainwave audio' : 'Mute brainwave audio');
    els.muteBtn.title = audioState.muted ? 'Unmute (M)' : 'Mute (M)';
    els.muteLabel.textContent = audioState.muted ? 'Unmute' : 'Mute';
    els.muteIconUse.setAttribute('href', audioState.muted ? '#i-mute' : '#i-volume');
    els.audioStatus.dataset.playing = String(audioState.isPlaying);
    els.audioStatus.setAttribute('aria-pressed', String(audioState.isPlaying));
    els.audioStatus.setAttribute('aria-label', audioState.isPlaying ? 'Stop brainwave audio' : 'Play brainwave audio');
    els.audioStatus.title = audioState.isPlaying ? 'Stop brainwave audio' : 'Play brainwave audio';
    if (els.audioToggleIconUse) {
      els.audioToggleIconUse.setAttribute('href', audioState.isPlaying ? '#i-pause' : '#i-play');
    }
    els.audioStatusText.textContent = audioState.isPlaying ? (audioState.muted ? 'Muted' : 'Playing') : 'Play';
    for (const button of ambientBedButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.ambientBed === audioState.ambientBed));
    }
    if (els.ambientVolumeWrap) {
      els.ambientVolumeWrap.hidden = audioState.ambientBed === 'off';
    }
    if (els.ambientVolumeSlider) {
      els.ambientVolumeSlider.value = String(audioState.ambientVolume);
      updateRangeFill(els.ambientVolumeSlider);
    }
    if (els.ambientVolumeOutput) {
      els.ambientVolumeOutput.textContent = `${audioState.ambientVolume}%`;
    }
    els.phaseAutoSwitch.checked = Boolean(audioState.phaseAutoSwitch);
    els.settingPhaseAuto.checked = Boolean(audioState.phaseAutoSwitch);
    els.settingAudioMode.value = audioState.mode;
    els.settingAutoplay.checked = Boolean(settings.autoplayAudio);
    els.settingChime.checked = Boolean(settings.chimeEnabled);
    if (els.settingChimeStyle) els.settingChimeStyle.value = audioState.chimeStyle || 'bell';
    if (els.settingChimeVolume) {
      els.settingChimeVolume.value = String(audioState.chimeVolume ?? 75);
      updateRangeFill(els.settingChimeVolume);
    }
    if (els.chimeVolumeOutput) els.chimeVolumeOutput.textContent = `${audioState.chimeVolume ?? 75}%`;
    const phasePresets = audioState.phasePresets || settings.phasePresets || {};
    if (els.settingPhaseFocus) els.settingPhaseFocus.value = phasePresets.focus || 'beta';
    if (els.settingPhaseShort) els.settingPhaseShort.value = phasePresets.short || 'alpha';
    if (els.settingPhaseLong) els.settingPhaseLong.value = phasePresets.long || 'theta';
  }

  function syncSettingsControls() {
    els.settingFocus.value = String(Math.max(1, Math.round(settings.focusSec / 60)));
    els.settingShort.value = String(Math.max(1, Math.round(settings.shortSec / 60)));
    els.settingLong.value = String(Math.max(1, Math.round(settings.longSec / 60)));
    els.settingInterval.value = String(settings.longBreakInterval);
    if (els.settingDailyGoal) els.settingDailyGoal.value = String(settings.dailyGoalMinutes ?? 120);
    els.settingAutoFocus.checked = Boolean(settings.autoStartFocus);
    els.settingAutoBreak.checked = Boolean(settings.autoStartBreak);
    if (els.settingKeepAwake) {
      els.settingKeepAwake.checked = Boolean(settings.keepAwake);
      els.settingKeepAwake.disabled = !wakeLock.isSupported;
    }
    if (els.wakeLockHint) {
      els.wakeLockHint.textContent = wakeLock.isSupported
        ? settings.keepAwake
          ? 'Screen Wake Lock will stay active while the timer runs.'
          : 'Screen Wake Lock is supported in this browser.'
        : 'Screen Wake Lock is unavailable in this browser or context (requires HTTPS or localhost).';
    }
    els.settingAudioMode.value = settings.audioMode;
    els.settingAutoplay.checked = Boolean(settings.autoplayAudio);
    els.settingChime.checked = Boolean(settings.chimeEnabled);
    els.settingPhaseAuto.checked = Boolean(settings.phaseAutoSwitch);
    els.settingPipMethod.value = pip.method;
    els.settingPipDoubleClick.checked = Boolean(settings.pipDoubleClickRestore);
    if (document.activeElement !== els.settingWebhook) {
      els.settingWebhook.value = settings.webhookUrl || '';
    }
    if (els.tabSyncHint) {
      els.tabSyncHint.textContent = tabSync.isSupported
        ? 'Cross-tab sync active via BroadcastChannel.'
        : 'Cross-tab sync active via storage events.';
    }
    if (els.settingSyncUrl && document.activeElement !== els.settingSyncUrl) {
      els.settingSyncUrl.value = settings.syncUrl || '';
    }
    if (els.settingSyncToken && document.activeElement !== els.settingSyncToken) {
      els.settingSyncToken.value = settings.syncToken || '';
    }
    if (els.syncStatus && !remoteSyncInFlight) {
      const url = String(settings.syncUrl || '').trim();
      if (!url) els.syncStatus.textContent = 'Local-only mode.';
      else if (!isValidSyncUrl(url)) els.syncStatus.textContent = 'Enter a valid URL or /api/sync path.';
    }
    els.customBackground.value = safeHex(settings.customTheme?.background, CUSTOM_THEME_DEFAULTS.background);
    els.customSurface.value = safeHex(settings.customTheme?.surface, CUSTOM_THEME_DEFAULTS.surface);
    els.customText.value = safeHex(settings.customTheme?.text, CUSTOM_THEME_DEFAULTS.text);
    els.customAccent.value = safeHex(settings.customTheme?.accent, CUSTOM_THEME_DEFAULTS.accent);
    updateWebhookHint();
    syncPipSupportHint();
    syncNotificationControls();
    syncAudioControls();
  }

  function renderTimer() {
    const state = timer.getState();
    const mode = isOwn(MODE_COLORS, state.mode) ? state.mode : 'focus';
    document.body.dataset.mode = mode;
    els.timerCard.dataset.mode = mode;
    for (const tab of modeTabs) {
      tab.setAttribute('aria-pressed', String(tab.dataset.mode === mode));
    }
    els.timerModeLabel.textContent = MODE_LABELS[mode];
    els.timerTime.textContent = formatTime(state.remainingMs);
    const duration = Number(state.durationMs) || 0;
    const remaining = Math.max(0, Number(state.remainingMs) || 0);
    const progress = duration > 0 ? Math.min(1, Math.max(0, (duration - remaining) / duration)) : 0;
    els.timerProgress.style.strokeDashoffset = String(100 - progress * 100);

    let status = 'ready';
    let label = 'Ready';
    if (state.isRunning) {
      status = 'running';
      label = 'Running';
    } else if (remaining <= 0) {
      status = 'done';
      label = 'Done';
    } else if (remaining < duration) {
      status = 'paused';
      label = 'Paused';
    }
    els.timerState.dataset.state = status;
    els.timerStateText.textContent = label;

    const interval = state.config?.longBreakInterval ?? settings.longBreakInterval ?? 4;
    els.roundLabel.textContent = `Round ${state.roundCount} of ${interval}`;

    const paused = !state.isRunning && remaining > 0 && remaining < duration;
    if (state.isRunning) {
      els.toggleLabel.textContent = 'Pause';
      els.toggleBtn.setAttribute('aria-label', 'Pause timer');
      els.toggleIconUse.setAttribute('href', '#i-pause');
    } else if (paused) {
      els.toggleLabel.textContent = 'Resume';
      els.toggleBtn.setAttribute('aria-label', 'Resume timer');
      els.toggleIconUse.setAttribute('href', '#i-play');
    } else {
      els.toggleLabel.textContent = 'Start';
      els.toggleBtn.setAttribute('aria-label', 'Start timer');
      els.toggleIconUse.setAttribute('href', '#i-play');
    }
    updateDocumentMedia(state);
  }

  function renderActiveTask() {
    const task = store.getSelectedTask();
    const name = task ? task.name : 'No active task';
    els.activeTaskName.textContent = name;
    els.activeTaskName.title = task ? task.name : '';
    if (els.activeTaskProgress) {
      const estimate = task ? Number(task.estimatedPomodoros) || 0 : 0;
      if (task && estimate > 0) {
        const stats = computeFocusStats(store.getState().sessions);
        const row =
          stats.byTask.find((entry) => entry.taskId === task.id) ||
          stats.byTask.find((entry) => !entry.taskId && entry.task === task.name);
        const done = row ? row.sessions : 0;
        els.activeTaskProgress.textContent = `${done}/${estimate}`;
        els.activeTaskProgress.title = `${done} of ${estimate} estimated focus blocks completed`;
        els.activeTaskProgress.hidden = false;
      } else {
        els.activeTaskProgress.hidden = true;
      }
    }
    updateDocumentMedia(timer.getState(), task ? task.name : '');
    pip.refresh();
  }

  function renderTasks() {
    const state = store.getState();
    const tasks = state.tasks;
    const selectedId = tasks.some((task) => task.id === state.ui.selectedTaskId) ? state.ui.selectedTaskId : null;
    const stats = computeFocusStats(state.sessions);

    const select = els.taskSelect;
    select.replaceChildren();
    if (!tasks.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'No tasks yet';
      option.disabled = true;
      option.selected = true;
      select.appendChild(option);
      select.disabled = true;
    } else {
      select.disabled = false;
      if (!selectedId) {
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = 'Select a task';
        placeholder.disabled = true;
        placeholder.selected = true;
        select.appendChild(placeholder);
      }
      for (const task of tasks) {
        const option = document.createElement('option');
        option.value = task.id;
        option.textContent = task.name;
        select.appendChild(option);
      }
      select.value = selectedId || '';
    }

    const openCount = tasks.filter((task) => !task.completed).length;
    const completedCount = tasks.length - openCount;
    els.taskSummary.textContent = tasks.length
      ? `${openCount} open task${openCount === 1 ? '' : 's'} · ${completedCount} completed`
      : 'No tasks yet';

    const list = els.taskList;
    list.replaceChildren();
    if (!tasks.length) {
      const empty = document.createElement('li');
      empty.className = 'empty-state';
      empty.textContent = 'No tasks yet. Add one above to get started.';
      list.appendChild(empty);
      return;
    }

    for (const task of tasks) {
      const selected = task.id === selectedId;
      const item = document.createElement('li');
      item.className = 'task-item';
      item.dataset.taskId = task.id;
      item.dataset.selected = String(selected);
      item.dataset.completed = String(Boolean(task.completed));

      const check = document.createElement('button');
      check.type = 'button';
      check.className = 'task-check';
      check.dataset.action = 'toggle-complete';
      check.setAttribute('aria-pressed', String(Boolean(task.completed)));
      check.setAttribute('aria-label', task.completed ? 'Mark task as open' : 'Mark task as complete');
      check.title = task.completed ? 'Reopen task' : 'Complete task';
      check.appendChild(createIcon('i-check'));

      const nameButton = document.createElement('button');
      nameButton.type = 'button';
      nameButton.className = 'task-name-btn';
      nameButton.dataset.action = 'select';
      nameButton.setAttribute('aria-label', selected ? `${task.name} (active task)` : `Set ${task.name} as active task`);
      nameButton.title = selected ? 'Active task' : 'Make active';
      const nameSpan = document.createElement('span');
      nameSpan.className = 'task-name';
      nameSpan.textContent = task.name;
      nameButton.appendChild(nameSpan);

      const minutesRow =
        stats.byTask.find((row) => row.taskId === task.id) ||
        stats.byTask.find((row) => !row.taskId && row.task === task.name);
      const focusedSeconds = minutesRow ? minutesRow.seconds : 0;
      const doneBlocks = minutesRow ? minutesRow.sessions : 0;
      const estimate = Number(task.estimatedPomodoros) || 0;
      const presetObj = task.defaultPreset ? PRESETS[task.defaultPreset] : null;
      if (selected || focusedSeconds > 0 || estimate > 0 || presetObj) {
        const meta = document.createElement('span');
        meta.className = 'task-meta';
        if (selected) {
          const badge = document.createElement('span');
          badge.className = 'task-badge';
          badge.textContent = 'Active';
          meta.appendChild(badge);
        }
        if (presetObj) {
          const presetBadge = document.createElement('span');
          presetBadge.className = 'task-preset-badge';
          presetBadge.textContent = presetObj.name;
          meta.appendChild(presetBadge);
        }
        if (estimate > 0) {
          const progress = document.createElement('span');
          progress.className = 'task-minutes';
          progress.textContent = `${doneBlocks}/${estimate} blocks`;
          meta.appendChild(progress);
        }
        if (focusedSeconds > 0) {
          const minutes = document.createElement('span');
          minutes.className = 'task-minutes';
          minutes.textContent = `${formatDuration(focusedSeconds)} focused`;
          meta.appendChild(minutes);
        }
        nameButton.appendChild(meta);
      }

      const stepper = document.createElement('div');
      stepper.className = 'task-estimate-step';
      const decBtn = document.createElement('button');
      decBtn.type = 'button';
      decBtn.className = 'task-step-btn';
      decBtn.dataset.action = 'dec-estimate';
      decBtn.setAttribute('aria-label', `Decrease estimate for ${task.name}`);
      decBtn.title = 'Decrease estimated blocks';
      decBtn.textContent = '−';
      const incBtn = document.createElement('button');
      incBtn.type = 'button';
      incBtn.className = 'task-step-btn';
      incBtn.dataset.action = 'inc-estimate';
      incBtn.setAttribute('aria-label', `Increase estimate for ${task.name}`);
      incBtn.title = 'Increase estimated blocks';
      incBtn.textContent = '+';
      stepper.append(decBtn, incBtn);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'task-delete';
      remove.dataset.action = 'delete';
      remove.setAttribute('aria-label', `Delete ${task.name}`);
      remove.title = 'Delete task';
      remove.appendChild(createIcon('i-trash'));

      item.append(check, nameButton, stepper, remove);
      list.appendChild(item);
    }
  }

  function formatSessionDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return date.toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }

  function renderHistory() {
    const state = store.getState();
    const rows = filterSessions(state.sessions, els.historyFilter.value || 'all');
    els.historyBody.replaceChildren();
    for (const session of rows) {
      const row = document.createElement('tr');
      const dateCell = document.createElement('td');
      dateCell.textContent = formatSessionDate(session.completedAt);
      const taskCell = document.createElement('td');
      const taskSpan = document.createElement('span');
      taskSpan.className = 'history-task';
      taskSpan.textContent = session.task || '—';
      taskCell.appendChild(taskSpan);
      const modeCell = document.createElement('td');
      const badge = document.createElement('span');
      badge.className = 'mode-badge';
      badge.dataset.mode = session.mode;
      badge.textContent = MODE_LABELS[session.mode] || session.mode || 'Focus';
      modeCell.appendChild(badge);
      const durationCell = document.createElement('td');
      durationCell.textContent = formatDuration(session.durationSec);
      row.append(dateCell, taskCell, modeCell, durationCell);
      els.historyBody.appendChild(row);
    }
    els.historyTable.hidden = rows.length === 0;
    els.historyEmpty.hidden = rows.length > 0;
  }

  function renderDailyChart(daily) {
    const chart = els.statsDailyChart;
    chart.replaceChildren();
    const max = daily.reduce((highest, day) => Math.max(highest, day.seconds), 0);
    const todayKey = daily.length ? daily[daily.length - 1].key : '';
    const labels = [];
    for (const day of daily) {
      const bar = document.createElement('div');
      bar.className = 'daily-bar';
      bar.dataset.today = String(day.key === todayKey);
      const isEmpty = !(day.seconds > 0);
      bar.dataset.empty = String(isEmpty);
      const percent = !isEmpty && max > 0 ? Math.max(6, Math.round((day.seconds / max) * 100)) : 0;
      bar.title = `${day.key}: ${formatDuration(day.seconds)}`;
      const track = document.createElement('div');
      track.className = 'daily-bar-track';
      const fill = document.createElement('div');
      fill.className = 'daily-bar-fill';
      fill.style.setProperty('--bar-height', `${percent}%`);
      track.appendChild(fill);
      const value = document.createElement('div');
      value.className = 'daily-bar-value';
      value.textContent = formatDuration(day.seconds);
      const label = document.createElement('div');
      label.className = 'daily-bar-label';
      label.textContent = day.label;
      bar.append(track, value, label);
      chart.appendChild(bar);
      labels.push(`${day.label} ${formatDuration(day.seconds)}`);
    }
    chart.setAttribute('aria-label', `Focus over the last 7 days: ${labels.join(', ')}`);
  }

  function renderTaskBreakdown(rows) {
    const list = els.statsTaskList;
    list.replaceChildren();
    if (!rows.length) {
      const empty = document.createElement('li');
      empty.className = 'empty-state';
      empty.textContent = 'No focus sessions yet.';
      list.appendChild(empty);
      return;
    }
    const max = rows.reduce((highest, row) => Math.max(highest, row.seconds), 0);
    for (const row of rows) {
      const item = document.createElement('li');
      item.className = 'task-break-row';
      const head = document.createElement('div');
      head.className = 'task-break-head';
      const name = document.createElement('span');
      name.className = 'task-break-name';
      name.textContent = row.task || 'Unassigned';
      name.title = row.task || 'Unassigned';
      const value = document.createElement('span');
      value.className = 'task-break-value';
      value.textContent = `${formatDuration(row.seconds)} · ${row.sessions} session${row.sessions === 1 ? '' : 's'}`;
      head.append(name, value);
      const track = document.createElement('div');
      track.className = 'task-break-track';
      const fill = document.createElement('div');
      fill.className = 'task-break-fill';
      const width = max > 0 && row.seconds > 0 ? Math.max(4, Math.round((row.seconds / max) * 100)) : 0;
      fill.style.setProperty('--bar-width', `${width}%`);
      track.appendChild(fill);
      item.append(head, track);
      list.appendChild(item);
    }
  }

  function renderStats() {
    const state = store.getState();
    const stats = computeFocusStats(state.sessions);
    els.statsTotalFocus.textContent = formatDuration(stats.totalSec);
    els.statsTotalSessions.textContent = `${stats.sessionCount} focus session${stats.sessionCount === 1 ? '' : 's'}`;
    els.statsToday.textContent = formatDuration(stats.todaySec);
    els.statsAvg.textContent = formatDuration(stats.avgSec);
    if (els.statsStreak) els.statsStreak.textContent = `${stats.streakDays}d`;
    if (els.statsBestStreak) els.statsBestStreak.textContent = `Best: ${stats.longestStreak}d`;
    els.statToday.textContent = formatDuration(stats.todaySec);
    els.statSessions.textContent = String(stats.sessionCount);
    if (els.statStreak) els.statStreak.textContent = `${stats.streakDays}d`;
    els.statAvg.textContent = formatDuration(stats.avgSec);

    if (els.dailyGoalWrap) {
      const goalMin = Number(settings.dailyGoalMinutes) || 0;
      if (goalMin <= 0) {
        els.dailyGoalWrap.hidden = true;
      } else {
        els.dailyGoalWrap.hidden = false;
        const pct = Math.min(100, Math.round((stats.todaySec / (goalMin * 60)) * 100));
        if (els.dailyGoalText) {
          els.dailyGoalText.textContent = `${formatDuration(stats.todaySec)} / ${formatDuration(goalMin * 60)} · ${pct}%`;
        }
        if (els.dailyGoalBar) els.dailyGoalBar.setAttribute('aria-valuenow', String(pct));
        if (els.dailyGoalFill) els.dailyGoalFill.style.setProperty('--goal-width', `${pct}%`);
      }
    }

    renderDailyChart(stats.daily);
    renderTaskBreakdown(stats.byTask);
    renderHistory();
  }

  /* --------------------------------------------------------------- audio UI */

  function persistAudioTuning() {
    const audioState = audio.getState();
    const preset = PRESETS[audioState.preset] ? audioState.preset : settings.preset;
    settings = commitSettings({
      beatHz: audioState.beatHz,
      carrierHz: audioState.carrierHz,
      preset,
    });
    syncAudioControls();
  }

  function setAudioMode(mode) {
    if (!audio.setMode(mode)) return;
    settings = commitSettings({ audioMode: mode });
    syncAudioControls();
  }

  function toggleAudioPlayback() {
    if (audio.isPlaying) {
      audio.stop();
      if (timer.getState().isRunning) audioSuppressedForRun = true;
      syncAudioControls();
      return;
    }
    audioSuppressedForRun = false;
    audio
      .unlock()
      .then((ok) => {
        if (ok && !audio.isPlaying) audio.start();
        syncAudioControls();
      })
      .catch(() => {});
    if (audio.isUnlocked && !audio.isPlaying) audio.start();
    syncAudioControls();
  }

  function toggleMute() {
    const next = !audio.getState().muted;
    audio.setMuted(next);
    settings = commitSettings({ muted: next });
    syncAudioControls();
  }

  function activeTaskFocusPreset() {
    const task = store.getSelectedTask();
    return task && task.defaultPreset && PRESETS[task.defaultPreset] ? task.defaultPreset : null;
  }

  function applyCurrentPhasePreset(mode = timer.getState().mode) {
    const override = mode === 'focus' ? activeTaskFocusPreset() : null;
    return audio.applyPhasePreset(mode, override);
  }

  function setPhaseAuto(enabled) {
    const on = Boolean(enabled);
    settings = commitSettings({ phaseAutoSwitch: on });
    audio.setPhaseAutoSwitch(on);
    if (on) {
      const applied = applyCurrentPhasePreset(timer.getState().mode);
      if (applied) persistAudioTuning();
      else syncAudioControls();
    } else {
      syncAudioControls();
    }
  }

  function resyncAudioFromSettings() {
    audio.setMode(settings.audioMode);
    audio.setPhasePresets(settings.phasePresets);
    audio.setAmbientBed(settings.ambientBed);
    audio.setAmbientVolume(settings.ambientVolume);
    audio.setChimeStyle(settings.chimeStyle);
    audio.setChimeVolume(settings.chimeVolume);
    audio.setTuning({ beatHz: settings.beatHz, carrierHz: settings.carrierHz });
    audio.setVolume(settings.volume);
    audio.setMuted(settings.muted);
    audio.setChimeEnabled(settings.chimeEnabled);
    audio.setPhaseAutoSwitch(settings.phaseAutoSwitch);
    if (settings.phaseAutoSwitch) {
      const applied = applyCurrentPhasePreset(timer.getState().mode);
      if (applied) {
        persistAudioTuning();
        return;
      }
    }
    syncAudioControls();
  }

  /* ------------------------------------------------------------- timer UI */

  function handleStart() {
    audioSuppressedForRun = false;
    audio
      .unlock()
      .then(() => {
        if (timer.getState().isRunning && settings.autoplayAudio && !audioSuppressedForRun && !audio.isPlaying) {
          audio.start();
        }
        syncAudioControls();
      })
      .catch(() => {});
    if (settings.autoplayAudio) audio.start();
    syncAudioControls();
    syncWakeLock();
    persistSnapshot({ broadcast: true });
    renderTimer();
  }

  function handlePause() {
    audioSuppressedForRun = false;
    audio.pause();
    syncAudioControls();
    syncWakeLock();
    persistSnapshot({ broadcast: true });
  }

  function handleReset() {
    audioSuppressedForRun = false;
    audio.pause();
    syncAudioControls();
    syncWakeLock();
    persistSnapshot({ broadcast: true });
  }

  function handleAdjust() {
    persistSnapshot({ broadcast: true });
    renderTimer();
  }

  function handleSkip(payload = {}) {
    if (!payload.autoStarted) audio.pause();
    syncAudioControls();
    syncWakeLock();
  }

  function maybeNotifyCompletion({ completedMode, task, nextMode, autoStarted, cycleId }) {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (settings.notifications !== 'enabled' && settings.notifications !== 'silent') return;
    if (window.Notification.permission !== 'granted') return;
    try {
      const completedLabel = MODE_LABELS[completedMode] || 'Session';
      const nextLabel = MODE_LABELS[nextMode] || 'the next block';
      const bodyParts = [];
      if (completedMode === 'focus' && task) bodyParts.push(task);
      bodyParts.push(autoStarted ? `${nextLabel} started.` : `${nextLabel} is ready.`);
      const notification = new window.Notification(`${completedLabel} complete`, {
        body: bodyParts.join(' '),
        tag: cycleId || undefined,
        silent: settings.notifications === 'silent',
      });
      notification.onclick = () => {
        try {
          window.focus();
          notification.close();
        } catch {
          /* focus/close are best-effort */
        }
      };
    } catch {
      /* desktop notifications are best-effort */
    }
  }

  function handleComplete(payload = {}) {
    const completedMode = payload.completedMode || payload.mode || 'focus';
    const durationSec = Number(payload.durationSec) || 0;
    const completedAt = payload.completedAt || new Date().toISOString();
    const cycleId = payload.cycleId || '';
    const selected = store.getSelectedTask();
    const task = completedMode === 'focus' && selected ? selected.name : '';
    const taskId = completedMode === 'focus' && selected ? selected.id : null;

    store.addSession({
      cycleId,
      taskId,
      task,
      mode: completedMode,
      durationSec,
      completedAt,
    });

    if (settings.chimeEnabled) audio.playChime();
    if (settings.webhookUrl && isValidWebhookUrl(settings.webhookUrl)) {
      sendCompletionWebhook(
        settings.webhookUrl,
        buildCompletionPayload({ mode: completedMode, task, durationSec, completedAt }),
      ).catch(() => {});
    }
    maybeNotifyCompletion({
      completedMode,
      task,
      nextMode: payload.nextMode,
      autoStarted: Boolean(payload.autoStarted),
      cycleId,
    });

    const completedLabel = MODE_LABELS[completedMode] || 'Session';
    const nextLabel = MODE_LABELS[payload.nextMode] || 'the next block';
    toast(
      payload.autoStarted
        ? `${completedLabel} complete — ${nextLabel} started.`
        : `${completedLabel} complete — ${nextLabel} is ready.`,
      'success',
    );

    if (!payload.autoStarted) audio.pause();
    syncAudioControls();
    syncWakeLock();
    renderTasks();
    renderActiveTask();
    renderStats();
    broadcastStateChange();
    if (settings.syncUrl && isValidSyncUrl(settings.syncUrl)) {
      runRemoteSync({ interactive: false }).catch(() => {});
    }
  }

  function handleModeChange(payload = {}) {
    if (settings.phaseAutoSwitch) {
      const applied = applyCurrentPhasePreset(payload.mode);
      if (applied) persistAudioTuning();
    }
    if (payload.reason === 'switchMode') audio.pause();
    syncAudioControls();
    syncWakeLock();
    persistSnapshot({ broadcast: true });
    pip.refresh();
  }

  function handleConfigChange() {
    persistSnapshot({ broadcast: true });
    renderTimer();
  }

  function handleRestore() {
    syncWakeLock();
    renderTimer();
  }

  function handleTick() {
    const state = timer.getState();
    renderTimer();
    const key = persistenceKey(state);
    if (key !== lastPersistKey) {
      lastPersistKey = key;
      persistSnapshot();
    }
  }

  function toggleTimer() {
    if (timer.getState().isRunning) timer.pause();
    else timer.start();
  }

  function performShortcut(action) {
    if (action === 'toggle') toggleTimer();
    else if (action === 'reset') timer.reset();
    else if (action === 'focus' || action === 'short' || action === 'long') timer.switchMode(action);
    else if (action === 'mute') toggleMute();
  }

  /* ------------------------------------------------------------- modal UI */

  function getFocusable(container) {
    return Array.from(
      container.querySelectorAll('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])'),
    ).filter((element) => !element.disabled && !element.hidden && !element.closest('[hidden]'));
  }

  function focusDialog(modal) {
    const dialog = modal.querySelector('[role="dialog"]');
    if (dialog && typeof dialog.focus === 'function') dialog.focus();
  }

  function openModal(modal) {
    if (!modal) return;
    if (modal === openModalEl) {
      if (modal === els.tasksModal) renderTasks();
      else if (modal === els.statsModal) renderStats();
      else if (modal === els.settingsModal) {
        syncSettingsControls();
        syncNotificationControls();
      }
      return;
    }
    if (openModalEl) {
      openModalEl.hidden = true;
      document.body.classList.remove('modal-open');
      openModalEl = null;
    } else {
      lastFocused = document.activeElement;
    }
    openModalEl = modal;
    modal.hidden = false;
    document.body.classList.add('modal-open');
    if (modal === els.tasksModal) {
      renderTasks();
      els.taskInput.focus();
    } else if (modal === els.statsModal) {
      renderStats();
      focusDialog(modal);
    } else if (modal === els.settingsModal) {
      syncSettingsControls();
      syncNotificationControls();
      focusDialog(modal);
    }
  }

  function closeModal({ restoreFocus = true } = {}) {
    if (!openModalEl) return;
    const modal = openModalEl;
    openModalEl = null;
    modal.hidden = true;
    document.body.classList.remove('modal-open');
    if (restoreFocus && lastFocused && typeof lastFocused.focus === 'function' && document.contains(lastFocused)) {
      lastFocused.focus();
    }
    lastFocused = null;
  }

  /* --------------------------------------------------------- notifications */

  function requestNotificationPermission() {
    if (!('Notification' in window)) {
      toast('Notifications are not supported in this browser.', 'error');
      return;
    }
    const current = window.Notification.permission;
    if (current === 'granted') {
      toast('Notifications are already allowed.', 'success');
      syncNotificationControls();
      return;
    }
    if (current === 'denied') {
      toast('Notifications are blocked by the browser. Allow them in site settings first.', 'error');
      syncNotificationControls();
      return;
    }
    let settled = false;
    const finish = (permission) => {
      if (settled) return;
      settled = true;
      if (permission === 'granted') {
        if (settings.notifications !== 'silent') settings = commitSettings({ notifications: 'enabled' });
        toast('Notifications enabled.', 'success');
      } else if (permission === 'denied') {
        settings = commitSettings({ notifications: 'denied' });
        toast('Notifications were blocked by the browser.', 'error');
      } else {
        toast('Notification permission was not granted.', 'error');
      }
      syncNotificationControls();
    };
    try {
      const result = window.Notification.requestPermission(finish);
      if (result && typeof result.then === 'function') {
        result.then(finish).catch(() => finish(window.Notification.permission));
      } else if (typeof result === 'string') {
        finish(result);
      }
    } catch {
      toast('Notification permission could not be requested.', 'error');
    }
  }

  /* ------------------------------------------------------------ exports UI */

  function downloadText(filename, content, mime) {
    try {
      const blob = new Blob([content], { type: mime });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.rel = 'noopener';
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      toast('Export failed in this browser.', 'error');
    }
  }

  function exportFilename(kind, extension) {
    const date = localDateKey(new Date()) || 'today';
    return `tomodoro-${kind}-${date}.${extension}`;
  }

  function readFileText(file) {
    if (typeof file.text === 'function') return file.text();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('Could not read file'));
      reader.readAsText(file);
    });
  }

  async function handleImportFile(file) {
    if (!file) return;
    let text;
    try {
      text = await readFileText(file);
    } catch {
      toast("That file couldn't be read. Try exporting a fresh backup.", 'error');
      return;
    }
    try {
      store.importBackup(text);
    } catch {
      toast("That file isn't a valid Tomodoro backup.", 'error');
      return;
    }
    settings = store.getState().settings;
    const state = store.getState();
    let activeTask =
      state.tasks.find((task) => task.id === timer.getState().activeTaskId) ||
      state.tasks.find((task) => task.id === state.ui.selectedTaskId) ||
      state.tasks[0] ||
      null;
    if (activeTask) store.selectTask(activeTask.id);
    else store.selectTask(null);
    timer.setActiveTaskId(activeTask ? activeTask.id : null);
    timer.updateConfig(timerConfigFromSettings(settings));
    resyncAudioFromSettings();
    applyAppearance();
    syncSettingsControls();
    syncAudioControls();
    renderTasks();
    renderActiveTask();
    renderTimer();
    renderStats();
    persistSnapshot();
    pip.refresh();
    toast('Backup imported.', 'success');
  }

  /* ------------------------------------------------------------- settings UI */

  function updateDurationSetting(key, maxMinutes) {
    const input = key === 'focusSec' ? els.settingFocus : key === 'shortSec' ? els.settingShort : els.settingLong;
    const fallbackMinutes = Math.max(1, Math.round(settings[key] / 60));
    const minutes = clampInteger(input.value, 1, maxMinutes, fallbackMinutes);
    input.value = String(minutes);
    const nextSec = minutes * 60;
    if (nextSec === settings[key]) return;
    settings = commitSettings({ [key]: nextSec });
    timer.updateConfig(timerConfigFromSettings(settings));
    persistSnapshot();
    syncSettingsControls();
  }

  function updateIntervalSetting() {
    const fallback = settings.longBreakInterval;
    const interval = clampInteger(els.settingInterval.value, 1, 12, fallback);
    els.settingInterval.value = String(interval);
    if (interval === settings.longBreakInterval) return;
    settings = commitSettings({ longBreakInterval: interval });
    timer.updateConfig(timerConfigFromSettings(settings));
    persistSnapshot();
    syncSettingsControls();
  }

  function updateAutoSetting(key, checked) {
    settings = commitSettings({ [key]: Boolean(checked) });
    timer.updateConfig(timerConfigFromSettings(settings));
    persistSnapshot();
    syncSettingsControls();
  }

  function updateDailyGoalSetting() {
    if (!els.settingDailyGoal) return;
    const fallback = settings.dailyGoalMinutes ?? 120;
    const goal = clampInteger(els.settingDailyGoal.value, 0, 720, fallback);
    els.settingDailyGoal.value = String(goal);
    if (goal === settings.dailyGoalMinutes) return;
    settings = commitSettings({ dailyGoalMinutes: goal });
    renderStats();
    syncSettingsControls();
  }

  function applyTaskSelectionPreset(task) {
    if (!task || !task.defaultPreset || !PRESETS[task.defaultPreset]) return;
    if (timer.getState().mode !== 'focus') return;
    if (audio.setPreset(task.defaultPreset)) {
      persistAudioTuning();
    }
  }

  /* -------------------------------------------------------------- event wiring */

  timer.on('start', handleStart);
  timer.on('pause', handlePause);
  timer.on('reset', handleReset);
  timer.on('adjust', handleAdjust);
  timer.on('skip', handleSkip);
  timer.on('complete', handleComplete);
  timer.on('modechange', handleModeChange);
  timer.on('configchange', handleConfigChange);
  timer.on('restore', handleRestore);
  timer.on('tick', handleTick);

  els.toggleBtn.addEventListener('click', toggleTimer);
  els.resetBtn.addEventListener('click', () => timer.reset());
  els.skipBtn.addEventListener('click', () => timer.skip());
  if (els.adjustMinusBtn) {
    els.adjustMinusBtn.addEventListener('click', () => timer.adjustTime(-300));
  }
  if (els.adjustPlusBtn) {
    els.adjustPlusBtn.addEventListener('click', () => timer.adjustTime(300));
  }
  for (const tab of modeTabs) {
    tab.addEventListener('click', () => timer.switchMode(tab.dataset.mode));
  }

  els.tasksBtn.addEventListener('click', () => openModal(els.tasksModal));
  els.statsBtn.addEventListener('click', () => openModal(els.statsModal));
  els.settingsBtn.addEventListener('click', () => openModal(els.settingsModal));
  els.pipBtn.addEventListener('click', () => {
    pip.toggle()
      .then((open) => {
        els.pipBtn.setAttribute('aria-pressed', String(Boolean(open)));
      })
      .catch(() => {
        els.pipBtn.setAttribute('aria-pressed', 'false');
      });
  });

  for (const modal of modalList) {
    if (!modal) continue;
    modal.addEventListener('click', (event) => {
      if (event.target === modal) closeModal();
    });
  }
  for (const button of closeButtons) {
    button.addEventListener('click', () => closeModal());
  }

  els.historyFilter.addEventListener('change', renderHistory);
  els.statsExportCsv.addEventListener('click', () => {
    downloadText(exportFilename('sessions', 'csv'), store.exportSessionsCSV(), 'text/csv;charset=utf-8');
  });
  els.statsExportJson.addEventListener('click', () => {
    downloadText(exportFilename('sessions', 'json'), store.exportSessionsJSON(), 'application/json');
  });

  els.taskForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const name = els.taskInput.value.trim();
    if (!name) return;
    const estimatedPomodoros = els.taskEstimateInput
      ? clampInteger(els.taskEstimateInput.value, 0, 99, 0)
      : 0;
    const defaultPreset = els.taskPresetSelect ? els.taskPresetSelect.value || null : null;
    const created = store.addTask(name, { estimatedPomodoros, defaultPreset });
    if (!created) {
      toast('Task names must be between 1 and 200 characters.', 'error');
      return;
    }
    if (!store.getSelectedTask()) {
      store.selectTask(created.id);
      timer.setActiveTaskId(created.id);
      applyTaskSelectionPreset(created);
      persistSnapshot();
    }
    broadcastStateChange();
    els.taskInput.value = '';
    if (els.taskEstimateInput) els.taskEstimateInput.value = '';
    if (els.taskPresetSelect) els.taskPresetSelect.value = '';
    renderTasks();
    renderActiveTask();
    els.taskInput.focus();
  });

  els.taskList.addEventListener('click', (event) => {
    const actionEl = event.target?.closest?.('[data-action]');
    if (!actionEl || !els.taskList.contains(actionEl)) return;
    const item = actionEl.closest('.task-item[data-task-id]');
    if (!item) return;
    const taskId = item.dataset.taskId;
    const action = actionEl.dataset.action;
    if (action === 'toggle-complete') {
      store.toggleTaskCompleted(taskId);
      broadcastStateChange();
      renderTasks();
    } else if (action === 'inc-estimate' || action === 'dec-estimate') {
      const currentTask = store.getState().tasks.find((entry) => entry.id === taskId);
      if (!currentTask) return;
      const currentEst = Number(currentTask.estimatedPomodoros) || 0;
      const nextEst = Math.max(0, Math.min(99, currentEst + (action === 'inc-estimate' ? 1 : -1)));
      store.updateTask(taskId, { estimatedPomodoros: nextEst });
      broadcastStateChange();
      renderTasks();
      renderActiveTask();
    } else if (action === 'select') {
      const task = store.selectTask(taskId);
      if (!task) return;
      timer.setActiveTaskId(task.id);
      applyTaskSelectionPreset(task);
      persistSnapshot({ broadcast: true });
      renderTasks();
      renderActiveTask();
    } else if (action === 'delete') {
      if (!store.deleteTask(taskId)) return;
      const after = store.getState();
      let active = after.tasks.find((task) => task.id === timer.getState().activeTaskId) || null;
      if (!active) {
        active = store.getSelectedTask() || after.tasks[0] || null;
        if (active) {
          store.selectTask(active.id);
          timer.setActiveTaskId(active.id);
        } else {
          timer.setActiveTaskId(null);
        }
      }
      persistSnapshot({ broadcast: true });
      renderTasks();
      renderActiveTask();
      toast('Task deleted.', 'success');
    }
  });

  els.taskSelect.addEventListener('change', () => {
    const id = els.taskSelect.value;
    if (!id) return;
    const task = store.selectTask(id);
    if (!task) {
      renderTasks();
      return;
    }
    timer.setActiveTaskId(task.id);
    applyTaskSelectionPreset(task);
    persistSnapshot({ broadcast: true });
    renderTasks();
    renderActiveTask();
  });

  for (const button of audioModeButtons) {
    button.addEventListener('click', () => setAudioMode(button.dataset.audioMode));
  }
  for (const chip of presetChips) {
    chip.addEventListener('click', () => {
      const presetId = chip.dataset.preset;
      const preset = PRESETS[presetId];
      if (!preset) return;
      if (!audio.setPreset(presetId)) return;
      settings = commitSettings({
        preset: presetId,
        beatHz: preset.beatHz,
        carrierHz: preset.carrierHz,
      });
      syncAudioControls();
    });
  }
  els.beatSlider.addEventListener('input', () => {
    audio.setTuning({
      beatHz: Number(els.beatSlider.value),
      carrierHz: Number(els.carrierSlider.value),
    });
    persistAudioTuning();
  });
  els.carrierSlider.addEventListener('input', () => {
    audio.setTuning({
      beatHz: Number(els.beatSlider.value),
      carrierHz: Number(els.carrierSlider.value),
    });
    persistAudioTuning();
  });
  els.volumeSlider.addEventListener('input', () => {
    audio.setVolume(Number(els.volumeSlider.value));
    settings = commitSettings({ volume: audio.getState().volume });
    syncAudioControls();
  });
  els.audioStatus.addEventListener('click', toggleAudioPlayback);
  els.muteBtn.addEventListener('click', toggleMute);
  for (const button of ambientBedButtons) {
    button.addEventListener('click', () => {
      const bed = button.dataset.ambientBed;
      if (!audio.setAmbientBed(bed)) return;
      settings = commitSettings({ ambientBed: bed });
      syncAudioControls();
    });
  }
  if (els.ambientVolumeSlider) {
    els.ambientVolumeSlider.addEventListener('input', () => {
      const vol = audio.setAmbientVolume(Number(els.ambientVolumeSlider.value));
      settings = commitSettings({ ambientVolume: vol });
      syncAudioControls();
    });
  }
  els.phaseAutoSwitch.addEventListener('change', () => setPhaseAuto(els.phaseAutoSwitch.checked));
  els.settingPhaseAuto.addEventListener('change', () => setPhaseAuto(els.settingPhaseAuto.checked));

  els.settingFocus.addEventListener('change', () => updateDurationSetting('focusSec', 180));
  els.settingShort.addEventListener('change', () => updateDurationSetting('shortSec', 180));
  els.settingLong.addEventListener('change', () => updateDurationSetting('longSec', 180));
  els.settingInterval.addEventListener('change', updateIntervalSetting);
  if (els.settingDailyGoal) {
    els.settingDailyGoal.addEventListener('change', updateDailyGoalSetting);
  }
  els.settingAutoFocus.addEventListener('change', () =>
    updateAutoSetting('autoStartFocus', els.settingAutoFocus.checked),
  );
  els.settingAutoBreak.addEventListener('change', () =>
    updateAutoSetting('autoStartBreak', els.settingAutoBreak.checked),
  );
  if (els.settingKeepAwake) {
    els.settingKeepAwake.addEventListener('change', () => {
      settings = commitSettings({ keepAwake: els.settingKeepAwake.checked });
      syncWakeLock();
      syncSettingsControls();
    });
  }

  els.settingAudioMode.addEventListener('change', () => setAudioMode(els.settingAudioMode.value));
  els.settingAutoplay.addEventListener('change', () => {
    settings = commitSettings({ autoplayAudio: els.settingAutoplay.checked });
    syncAudioControls();
  });
  els.settingChime.addEventListener('change', () => {
    settings = commitSettings({ chimeEnabled: els.settingChime.checked });
    audio.setChimeEnabled(settings.chimeEnabled);
    syncAudioControls();
  });
  if (els.settingChimeStyle) {
    els.settingChimeStyle.addEventListener('change', () => {
      const style = audio.setChimeStyle(els.settingChimeStyle.value);
      settings = commitSettings({ chimeStyle: style });
      syncAudioControls();
    });
  }
  if (els.settingChimeVolume) {
    els.settingChimeVolume.addEventListener('input', () => {
      const vol = audio.setChimeVolume(Number(els.settingChimeVolume.value));
      settings = commitSettings({ chimeVolume: vol });
      syncAudioControls();
    });
  }
  if (els.testChimeBtn) {
    els.testChimeBtn.addEventListener('click', () => {
      audio
        .unlock()
        .then((ok) => {
          if (ok) audio.playChime({ force: true });
        })
        .catch(() => {});
    });
  }
  const phaseSelects = [
    [els.settingPhaseFocus, 'focus'],
    [els.settingPhaseShort, 'short'],
    [els.settingPhaseLong, 'long'],
  ];
  for (const [selectEl, phaseKey] of phaseSelects) {
    if (!selectEl) continue;
    selectEl.addEventListener('change', () => {
      const nextMap = audio.setPhasePresets({ [phaseKey]: selectEl.value });
      settings = commitSettings({ phasePresets: nextMap });
      if (settings.phaseAutoSwitch && timer.getState().mode === phaseKey) {
        if (applyCurrentPhasePreset(phaseKey)) persistAudioTuning();
      } else {
        syncAudioControls();
      }
    });
  }
  els.settingNotifications.addEventListener('change', () => {
    settings = commitSettings({ notifications: els.settingNotifications.value });
    syncNotificationControls();
  });
  els.notifyPermissionBtn.addEventListener('click', requestNotificationPermission);

  els.settingTheme.addEventListener('change', () => {
    const themeKey = els.settingTheme.value;
    if (themeKey === 'custom') {
      settings = commitSettings({ theme: 'custom' });
    } else if (isOwn(THEMES, themeKey)) {
      settings = commitSettings({ theme: themeKey, accent: THEMES[themeKey].defaultAccent });
    } else {
      return;
    }
    applyAppearance();
    syncSettingsControls();
  });
  for (const swatch of accentSwatches) {
    swatch.addEventListener('click', () => {
      if (currentTheme.themeKey === 'custom') return;
      const accent = swatch.dataset.accent;
      if (!isOwn(ACCENTS, accent) || !isOwn(ACCENTS[accent], currentTheme.themeKey)) return;
      settings = commitSettings({ accent });
      applyAppearance();
      syncSettingsControls();
    });
  }
  const customColorFields = [
    [els.customBackground, 'background'],
    [els.customSurface, 'surface'],
    [els.customText, 'text'],
    [els.customAccent, 'accent'],
  ];
  for (const [input, field] of customColorFields) {
    input.addEventListener('input', () => {
      const value = input.value;
      if (!HEX_COLOR.test(value)) return;
      settings = commitSettings({
        theme: 'custom',
        customTheme: { ...settings.customTheme, [field]: value },
      });
      applyAppearance();
    });
  }

  els.settingPipMethod.addEventListener('change', () => {
    settings = commitSettings({ pipMethod: els.settingPipMethod.value });
    pip.setMethod(settings.pipMethod);
    syncPipSupportHint();
  });
  els.settingPipDoubleClick.addEventListener('change', () => {
    settings = commitSettings({ pipDoubleClickRestore: els.settingPipDoubleClick.checked });
    pip.setDoubleClickRestore(settings.pipDoubleClickRestore);
  });

  els.settingWebhook.addEventListener('input', () => {
    const raw = els.settingWebhook.value.trim();
    settings = commitSettings({ webhookUrl: raw });
    updateWebhookHint();
  });
  els.settingWebhook.addEventListener('blur', () => {
    els.settingWebhook.value = settings.webhookUrl || '';
  });

  if (els.settingSyncUrl) {
    els.settingSyncUrl.addEventListener('input', () => {
      const raw = els.settingSyncUrl.value.trim();
      settings = commitSettings({ syncUrl: raw });
      if (!raw) updateSyncStatus('Local-only mode.');
      else if (isValidSyncUrl(raw)) updateSyncStatus('Sync endpoint saved. Click Sync now to test.');
      else updateSyncStatus('Enter a valid URL or /api/sync path.');
    });
    els.settingSyncUrl.addEventListener('blur', () => {
      els.settingSyncUrl.value = settings.syncUrl || '';
    });
  }
  if (els.settingSyncToken) {
    els.settingSyncToken.addEventListener('input', () => {
      settings = commitSettings({ syncToken: els.settingSyncToken.value.trim() });
    });
  }
  if (els.syncNowBtn) {
    els.syncNowBtn.addEventListener('click', () => {
      runRemoteSync({ interactive: true }).catch(() => {});
    });
  }

  els.exportBackupBtn.addEventListener('click', () => {
    downloadText(exportFilename('backup', 'json'), store.exportBackup(), 'application/json');
  });
  els.importBackupBtn.addEventListener('click', () => els.importBackupInput.click());
  els.importBackupInput.addEventListener('change', () => {
    const file = els.importBackupInput.files && els.importBackupInput.files[0];
    els.importBackupInput.value = '';
    if (file) handleImportFile(file);
  });
  els.exportCsvBtn.addEventListener('click', () => {
    downloadText(exportFilename('sessions', 'csv'), store.exportSessionsCSV(), 'text/csv;charset=utf-8');
  });
  els.exportJsonBtn.addEventListener('click', () => {
    downloadText(exportFilename('sessions', 'json'), store.exportSessionsJSON(), 'application/json');
  });

  /* ---------------------------------------------------------- global input */

  document.addEventListener(
    'pointerdown',
    (event) => {
      if (event.target?.closest?.('#audio-status')) return;
      audio
        .unlock()
        .then(() => {
          if (timer.getState().isRunning && settings.autoplayAudio && !audioSuppressedForRun && !audio.isPlaying) {
            audio.start();
          }
          syncAudioControls();
        })
        .catch(() => {});
    },
    { passive: true },
  );

  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape' && openModalEl) {
        event.preventDefault();
        event.stopPropagation();
        closeModal();
        return;
      }
      const action = shortcutAction(event);
      if (!action) return;
      if (shouldIgnoreShortcut(event, event.target)) return;
      event.preventDefault();
      performShortcut(action);
    },
    true,
  );

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab' || !openModalEl) return;
    const focusable = getFocusable(openModalEl);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || !openModalEl.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !openModalEl.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      timer.tick();
      wakeLock.handleVisibilityChange().catch(() => {});
    } else {
      persistSnapshot();
    }
  });
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY) applyExternalStorageUpdate();
  });
  window.addEventListener('pagehide', () => {
    persistSnapshot();
    wakeLock.dispose().catch(() => {});
    tabSync.close();
  });
  window.addEventListener('beforeunload', persistSnapshot);

  /* ---------------------------------------------------------- initial paint */

  applyAppearance();
  syncSettingsControls();
  syncAudioControls();
  renderTasks();
  renderActiveTask();
  renderTimer();
  renderStats();

  timer.restore(savedSnapshot);
  const restoredState = timer.getState();
  const tasksAfterRestore = store.getState().tasks;
  let activeTask = tasksAfterRestore.find((task) => task.id === restoredState.activeTaskId) || null;
  if (!activeTask) {
    const selected = store.getSelectedTask();
    activeTask = selected || tasksAfterRestore[0] || null;
    if (activeTask) {
      store.selectTask(activeTask.id);
      timer.setActiveTaskId(activeTask.id);
    } else if (restoredState.activeTaskId !== null) {
      timer.setActiveTaskId(null);
    }
  }
  if (activeTask && store.getState().ui.selectedTaskId !== activeTask.id) store.selectTask(activeTask.id);

  renderTasks();
  renderActiveTask();
  renderTimer();
  renderStats();
  syncAudioControls();
  syncSettingsControls();
  persistSnapshot();
  lastPersistKey = persistenceKey(timer.getState());
  syncWakeLock();

  if (settings.syncUrl && isValidSyncUrl(settings.syncUrl)) {
    runRemoteSync({ interactive: false }).catch(() => {});
  }

  if ('serviceWorker' in navigator && /^https?:$/.test(window.location.protocol)) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
}
