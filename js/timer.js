/**
 * Drift-proof Pomodoro timer state machine (Tomodoro Brainwave Edition).
 *
 * While running, remaining time is always derived from `endTimestamp - now()`.
 * The internal interval is only a tick trigger and never a countdown counter,
 * so background-tab throttling cannot introduce clock drift.
 *
 * Zero dependencies: no DOM, no workers, no imports.
 */

export const MODES = Object.freeze(['focus', 'short', 'long']);

export const MODE_LABELS = Object.freeze({
  focus: 'Focus',
  short: 'Short Break',
  long: 'Long Break',
});

export const DEFAULT_CONFIG = Object.freeze({
  focusSec: 1500,
  shortSec: 300,
  longSec: 900,
  longBreakInterval: 4,
  autoStartFocus: true,
  autoStartBreak: true,
});

const EVENTS = Object.freeze([
  'tick',
  'start',
  'pause',
  'reset',
  'adjust',
  'complete',
  'skip',
  'modechange',
  'configchange',
  'restore',
]);

const MIN_DURATION_SEC = 1;
const MAX_DURATION_SEC = 24 * 60 * 60;
const MAX_LONG_BREAK_INTERVAL = 99;
const DEFAULT_TICK_INTERVAL_MS = 250;

let fallbackIdCounter = 0;

function defaultIdFactory() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  fallbackIdCounter += 1;
  return `cycle-${Date.now().toString(36)}-${fallbackIdCounter.toString(36)}`;
}

function toFiniteNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeDurationSec(value, fallbackSec) {
  const n = toFiniteNumber(value);
  if (n === null) return fallbackSec;
  return Math.min(MAX_DURATION_SEC, Math.max(MIN_DURATION_SEC, Math.round(n)));
}

function normalizeLongBreakInterval(value, fallback) {
  const n = toFiniteNumber(value);
  if (n === null) return fallback;
  return Math.min(MAX_LONG_BREAK_INTERVAL, Math.max(1, Math.round(n)));
}

function normalizeBool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

function normalizeConfig(input) {
  const src =
    input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return {
    focusSec: normalizeDurationSec(src.focusSec, DEFAULT_CONFIG.focusSec),
    shortSec: normalizeDurationSec(src.shortSec, DEFAULT_CONFIG.shortSec),
    longSec: normalizeDurationSec(src.longSec, DEFAULT_CONFIG.longSec),
    longBreakInterval: normalizeLongBreakInterval(
      src.longBreakInterval,
      DEFAULT_CONFIG.longBreakInterval,
    ),
    autoStartFocus: normalizeBool(src.autoStartFocus, DEFAULT_CONFIG.autoStartFocus),
    autoStartBreak: normalizeBool(src.autoStartBreak, DEFAULT_CONFIG.autoStartBreak),
  };
}

/**
 * Format a millisecond duration as `MM:SS`, or `H:MM:SS` when an hour or more.
 * Negative, NaN, and non-numeric input clamp to `00:00`.
 *
 * @param {number} ms duration in milliseconds
 * @returns {string}
 */
export function formatTime(ms) {
  const n = toFiniteNumber(ms);
  let totalSeconds = n === null ? 0 : Math.round(n / 1000);
  if (totalSeconds < 0) totalSeconds = 0;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export class TimerEngine {
  /**
   * @param {object} [options]
   * @param {object} [options.config] partial config; merged over defaults
   * @param {() => number} [options.now] injectable clock returning epoch ms
   * @param {boolean} [options.autoTick=true] schedule an internal interval
   * @param {number} [options.tickIntervalMs=250] interval period when autoTick
   * @param {() => string} [options.idFactory] injectable cycle-id factory
   * @param {string|null} [options.activeTaskId=null] initial active task id
   */
  constructor(options = {}) {
    const opts =
      options && typeof options === 'object' && !Array.isArray(options)
        ? options
        : {};
    this._config = normalizeConfig(opts.config);
    this._now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    this._autoTick = opts.autoTick !== false;
    const interval = toFiniteNumber(opts.tickIntervalMs);
    this._tickIntervalMs =
      interval !== null && interval > 0 ? interval : DEFAULT_TICK_INTERVAL_MS;
    this._idFactory =
      typeof opts.idFactory === 'function' ? opts.idFactory : defaultIdFactory;
    this._listeners = new Map();
    this._intervalId = null;
    this._disposed = false;

    this._mode = 'focus';
    this._roundCount = 1;
    this._cycleId = this._makeCycleId();
    this._durationMs = this._durationFor('focus');
    this._remainingMs = this._durationMs;
    this._isRunning = false;
    this._endTimestamp = null;
    this._activeTaskId =
      typeof opts.activeTaskId === 'string' && opts.activeTaskId.length > 0
        ? opts.activeTaskId
        : null;
  }

  // ---------------------------------------------------------------- internal

  _makeCycleId() {
    const id = this._idFactory();
    const str = id === null || id === undefined ? '' : String(id);
    if (str.length > 0) return str;
    fallbackIdCounter += 1;
    return `cycle-${Date.now().toString(36)}-${fallbackIdCounter.toString(36)}`;
  }

  _durationFor(mode) {
    const sec =
      mode === 'focus'
        ? this._config.focusSec
        : mode === 'short'
          ? this._config.shortSec
          : this._config.longSec;
    return sec * 1000;
  }

  _shouldAutoStart(mode) {
    return mode === 'focus'
      ? this._config.autoStartFocus
      : this._config.autoStartBreak;
  }

  /**
   * 1-based round logic:
   *  - focus complete  -> long break when roundCount >= interval, else short
   *    (roundCount unchanged)
   *  - short complete  -> focus, roundCount = min(roundCount + 1, interval)
   *  - long complete   -> focus, roundCount = 1
   */
  _nextBlockFor(mode, roundCount) {
    if (mode === 'focus') {
      return {
        mode: roundCount >= this._config.longBreakInterval ? 'long' : 'short',
        roundCount,
      };
    }
    if (mode === 'short') {
      return {
        mode: 'focus',
        roundCount: Math.min(roundCount + 1, this._config.longBreakInterval),
      };
    }
    return { mode: 'focus', roundCount: 1 };
  }

  _startTicker() {
    if (!this._autoTick || this._disposed || this._intervalId !== null) return;
    this._intervalId = setInterval(() => this.tick(), this._tickIntervalMs);
  }

  _stopTicker() {
    if (this._intervalId !== null) {
      clearInterval(this._intervalId);
      this._intervalId = null;
    }
  }

  _beginRunning() {
    this._isRunning = true;
    this._endTimestamp = this._now() + this._remainingMs;
    this._startTicker();
  }

  _emit(event, payload) {
    const listeners = this._listeners.get(event);
    if (!listeners || listeners.size === 0) return;
    for (const listener of Array.from(listeners)) {
      try {
        listener(payload);
      } catch {
        // A misbehaving listener must never break the state machine.
      }
    }
  }

  /**
   * Emit `complete` for the current block, then advance to the next block.
   * @param {object} plan
   * @param {boolean} plan.wasRunning whether the block was running at expiry
   * @param {boolean} [plan.autoStartOverride] force autostart on/off
   */
  _completeBlock({ wasRunning, autoStartOverride }) {
    const completedMode = this._mode;
    const completedCycleId = this._cycleId;
    const durationSec = Math.max(0, Math.round(this._durationMs / 1000));
    const completedAt = new Date(this._now()).toISOString();
    const next = this._nextBlockFor(completedMode, this._roundCount);
    const autoStarted =
      autoStartOverride !== undefined
        ? autoStartOverride
        : wasRunning && this._shouldAutoStart(next.mode);

    this._emit('complete', {
      mode: completedMode,
      completedMode,
      durationSec,
      completedAt,
      cycleId: completedCycleId,
      nextMode: next.mode,
      autoStarted,
      roundCount: this._roundCount,
    });

    const previousMode = completedMode;
    this._mode = next.mode;
    this._roundCount = next.roundCount;
    this._cycleId = this._makeCycleId();
    this._durationMs = this._durationFor(next.mode);
    this._remainingMs = this._durationMs;

    this._emit('modechange', {
      ...this.snapshot(),
      previousMode,
      reason: 'complete',
    });
    if (autoStarted) this._beginRunning();
    this._emit('tick', this.snapshot());
  }

  // ----------------------------------------------------------------- public

  /** Start (or resume) the current block. No-op when already running. */
  start() {
    if (this._disposed || this._isRunning) return;
    this._beginRunning();
    this._emit('start', this.snapshot());
    this._emit('tick', this.snapshot());
  }

  /** Pause the running block, freezing remaining time. No-op when paused. */
  pause() {
    if (this._disposed || !this._isRunning) return;
    this._remainingMs = Math.max(0, this._endTimestamp - this._now());
    this._isRunning = false;
    this._endTimestamp = null;
    this._stopTicker();
    this._emit('pause', this.snapshot());
    this._emit('tick', this.snapshot());
  }

  /** Pause when running, start when paused. */
  toggle() {
    if (this._disposed) return;
    if (this._isRunning) this.pause();
    else this.start();
  }

  /** Pause and refill the current block to its full duration, keeping
   *  mode, roundCount, and cycleId. */
  reset() {
    if (this._disposed) return;
    this._stopTicker();
    this._isRunning = false;
    this._endTimestamp = null;
    this._remainingMs = this._durationMs;
    this._emit('reset', this.snapshot());
    this._emit('tick', this.snapshot());
  }

  /**
   * Adjust the current block's remaining time by `deltaSec` (e.g. +300 or -300).
   * Safe while running or paused: clamps remaining time so subtracting never
   * accidentally completes a block prematurely, and adjusts `durationMs` so
   * progress and logged duration stay accurate.
   * @param {number} deltaSec signed adjustment in seconds
   * @returns {boolean} whether the remaining time changed
   */
  adjustTime(deltaSec) {
    if (this._disposed) return false;
    const numeric = toFiniteNumber(deltaSec);
    if (numeric === null || numeric === 0) return false;
    const deltaMs = Math.round(numeric * 1000);
    const now = this._now();
    const currentRemaining = this._isRunning
      ? Math.max(0, this._endTimestamp - now)
      : this._remainingMs;

    const minRemainingMs = deltaMs < 0 && currentRemaining > 60_000 ? 60_000 : 1_000;
    const maxRemainingMs = MAX_DURATION_SEC * 1000;
    const nextRemaining = Math.min(
      maxRemainingMs,
      Math.max(minRemainingMs, currentRemaining + deltaMs),
    );
    const appliedDeltaMs = nextRemaining - currentRemaining;
    if (appliedDeltaMs === 0) return false;

    this._remainingMs = nextRemaining;
    this._durationMs = Math.min(
      maxRemainingMs,
      Math.max(nextRemaining, this._durationMs + appliedDeltaMs),
    );
    if (this._isRunning) {
      this._endTimestamp = now + nextRemaining;
    }
    this._emit('adjust', { ...this.snapshot(), deltaSec: Math.round(appliedDeltaMs / 1000) });
    this._emit('tick', this.snapshot());
    return true;
  }

  /**
   * Recompute remaining time from the end timestamp; complete the block once
   * when it has expired. Public so tests and visibility handlers can force an
   * update. When paused this only re-emits the current state.
   */
  tick() {
    if (this._disposed) return;
    if (!this._isRunning) {
      this._emit('tick', this.snapshot());
      return;
    }
    const remaining = this._endTimestamp - this._now();
    if (remaining <= 0) {
      this._remainingMs = 0;
      this._isRunning = false;
      this._endTimestamp = null;
      this._stopTicker();
      this._completeBlock({ wasRunning: true });
      return;
    }
    this._remainingMs = remaining;
    this._emit('tick', this.snapshot());
  }

  /**
   * Advance to the next block without emitting `complete` (so the UI will not
   * log, chime, or fire a webhook). Running skips follow the autostart
   * settings; paused skips stay paused.
   */
  skip() {
    if (this._disposed) return;
    const skippedMode = this._mode;
    const wasRunning = this._isRunning;
    const next = this._nextBlockFor(skippedMode, this._roundCount);
    const autoStarted = wasRunning && this._shouldAutoStart(next.mode);

    this._stopTicker();
    this._isRunning = false;
    this._endTimestamp = null;

    this._emit('skip', {
      mode: skippedMode,
      skippedMode,
      nextMode: next.mode,
      autoStarted,
      roundCount: this._roundCount,
    });

    const previousMode = skippedMode;
    this._mode = next.mode;
    this._roundCount = next.roundCount;
    this._cycleId = this._makeCycleId();
    this._durationMs = this._durationFor(next.mode);
    this._remainingMs = this._durationMs;

    this._emit('modechange', {
      ...this.snapshot(),
      previousMode,
      reason: 'skip',
    });
    if (autoStarted) this._beginRunning();
    this._emit('tick', this.snapshot());
  }

  /**
   * Manually switch to another mode: pauses, refills to that mode's full
   * duration, keeps roundCount, and starts a new cycleId.
   * @returns {boolean} whether the mode was valid and applied
   */
  switchMode(mode) {
    if (this._disposed || !MODES.includes(mode)) return false;
    const previousMode = this._mode;
    this._stopTicker();
    this._mode = mode;
    this._isRunning = false;
    this._endTimestamp = null;
    this._durationMs = this._durationFor(mode);
    this._remainingMs = this._durationMs;
    this._cycleId = this._makeCycleId();
    this._emit('modechange', {
      ...this.snapshot(),
      previousMode,
      reason: 'switchMode',
    });
    this._emit('tick', this.snapshot());
    return true;
  }

  /**
   * Merge a partial config patch (validated/normalized). While paused, a
   * duration change refreshes the current block to its new full length; while
   * running, the current block keeps its duration and remaining time and the
   * new value applies to future blocks. Emits `configchange` only when a
   * value actually changes.
   */
  updateConfig(patch) {
    if (this._disposed) return;
    const source =
      patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
    const nextConfig = normalizeConfig({ ...this._config, ...source });
    const changes = {};
    for (const key of Object.keys(DEFAULT_CONFIG)) {
      if (nextConfig[key] !== this._config[key]) changes[key] = nextConfig[key];
    }
    if (Object.keys(changes).length === 0) return;

    const mode = this._mode;
    this._config = nextConfig;

    if (!this._isRunning) {
      const durationMs = this._durationFor(mode);
      if (durationMs !== this._durationMs) {
        this._durationMs = durationMs;
        this._remainingMs = durationMs;
      }
    }

    this._emit('configchange', {
      ...this.snapshot(),
      config: { ...nextConfig },
      changes,
    });
    this._emit('tick', this.snapshot());
  }

  /** Set the active task id shown in the UI. Non-string values clear it. */
  setActiveTaskId(taskId) {
    if (this._disposed) return;
    this._activeTaskId =
      typeof taskId === 'string' && taskId.length > 0 ? taskId : null;
    this._emit('tick', this.snapshot());
  }

  /** Serializable snapshot for persistence and UI. */
  snapshot() {
    const remainingMs = this._isRunning
      ? Math.max(0, this._endTimestamp - this._now())
      : this._remainingMs;
    return {
      mode: this._mode,
      endTimestamp: this._isRunning ? this._endTimestamp : null,
      remainingMs,
      isRunning: this._isRunning,
      activeTaskId: this._activeTaskId,
      roundCount: this._roundCount,
      durationMs: this._durationMs,
      cycleId: this._cycleId,
    };
  }

  /** Full internal state including the normalized config. */
  getState() {
    return { ...this.snapshot(), config: { ...this._config } };
  }

  /**
   * Restore persisted state. Running snapshots resume from
   * `endTimestamp - now()` (accurate even after reload or throttling); an
   * already-expired running snapshot completes that block once with
   * `autoStarted=false`; paused snapshots restore `remainingMs`. Invalid
   * input is ignored without throwing.
   * @returns {boolean} whether a snapshot was restored
   */
  restore(snapshot) {
    if (this._disposed) return false;
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
      return false;
    }
    const src = snapshot;
    const hasKnownField = [
      'mode',
      'isRunning',
      'remainingMs',
      'endTimestamp',
      'durationMs',
      'roundCount',
      'cycleId',
    ].some((key) => key in src);
    if (!hasKnownField) return false;

    const mode = MODES.includes(src.mode) ? src.mode : this._mode;
    const roundCount =
      toFiniteNumber(src.roundCount) !== null && src.roundCount >= 1
        ? Math.floor(src.roundCount)
        : this._roundCount;
    const durationMs =
      toFiniteNumber(src.durationMs) !== null && src.durationMs > 0
        ? Math.round(src.durationMs)
        : this._durationFor(mode);
    const cycleId =
      typeof src.cycleId === 'string' && src.cycleId.length > 0
        ? src.cycleId
        : this._makeCycleId();
    const activeTaskId =
      typeof src.activeTaskId === 'string' && src.activeTaskId.length > 0
        ? src.activeTaskId
        : null;
    const isRunning = src.isRunning === true;

    this._mode = mode;
    this._roundCount = roundCount;
    this._cycleId = cycleId;
    this._durationMs = durationMs;
    this._activeTaskId = activeTaskId;
    this._stopTicker();

    let expired = false;
    if (isRunning && toFiniteNumber(src.endTimestamp) !== null) {
      const remaining = src.endTimestamp - this._now();
      if (remaining <= 0) {
        expired = true;
        this._isRunning = false;
        this._endTimestamp = null;
        this._remainingMs = 0;
      } else {
        this._isRunning = true;
        this._endTimestamp = src.endTimestamp;
        this._remainingMs = remaining;
        this._startTicker();
      }
    } else {
      this._isRunning = false;
      this._endTimestamp = null;
      const rawRemaining =
        toFiniteNumber(src.remainingMs) !== null && src.remainingMs >= 0
          ? Math.round(src.remainingMs)
          : durationMs;
      this._remainingMs = Math.min(rawRemaining, durationMs);
    }

    this._emit('restore', this.snapshot());

    if (expired) {
      this._completeBlock({ wasRunning: true, autoStartOverride: false });
    } else {
      this._emit('tick', this.snapshot());
    }
    return true;
  }

  /**
   * Subscribe to an event. Returns an unsubscribe function.
   * @param {string} event one of the lifecycle event names
   * @param {(payload: object) => void} listener
   * @returns {() => void}
   */
  on(event, listener) {
    if (typeof listener !== 'function' || !EVENTS.includes(event)) {
      return () => {};
    }
    if (!this._listeners.has(event)) this._listeners.set(event, new Set());
    this._listeners.get(event).add(listener);
    return () => this.off(event, listener);
  }

  /**
   * Remove a listener, or all listeners for an event when omitted.
   * @param {string} event
   * @param {Function} [listener]
   */
  off(event, listener) {
    const listeners = this._listeners.get(event);
    if (!listeners) return;
    if (listener === undefined) {
      this._listeners.delete(event);
      return;
    }
    listeners.delete(listener);
    if (listeners.size === 0) this._listeners.delete(event);
  }

  /** Stop the ticker, pause, and drop all listeners. Idempotent. */
  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this._stopTicker();
    this._isRunning = false;
    this._endTimestamp = null;
    this._listeners.clear();
  }
}
