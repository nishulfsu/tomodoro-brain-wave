import test from 'node:test';
import assert from 'node:assert/strict';

import {
  STORAGE_KEY,
  SCHEMA_VERSION,
  DEFAULT_SETTINGS,
  BACKUP_APP_ID,
  StorageService,
  defaultState,
  normalizeState,
  exportSessionsCSV,
  exportSessionsJSON,
  buildBackup,
  parseBackup,
} from '../js/storage.js';

const BASE_TIME = Date.parse('2026-01-01T00:00:00.000Z');

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      store.set(key, String(value));
    },
    removeItem: (key) => {
      store.delete(key);
    },
    clear: () => store.clear(),
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
    _dump: () => Object.fromEntries(store),
  };
}

function createThrowingStorage() {
  return {
    getItem() {
      throw new Error('SecurityError: storage access denied');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
    removeItem() {
      throw new Error('SecurityError');
    },
  };
}

function createService(options = {}) {
  const storage = options.storage ?? createMemoryStorage();
  let counter = 0;
  const service = new StorageService({
    storage,
    now: () => BASE_TIME,
    idFactory: (prefix) => `${prefix}-${++counter}`,
    ...options,
  });
  return { service, storage };
}

function seedSessions(service) {
  const first = service.addTask('Deep work');
  const second = service.addTask('Ship, test "quote"');
  service.addSession({
    cycleId: 'cycle-b',
    taskId: second.id,
    task: 'Ship, test "quote"',
    mode: 'short',
    durationSec: 300,
    completedAt: '2026-01-01T09:00:00.000Z',
  });
  service.addSession({
    cycleId: 'cycle-a',
    taskId: first.id,
    task: 'Deep work',
    mode: 'focus',
    durationSec: 1500,
    completedAt: '2026-01-02T10:00:00.000Z',
  });
  return { first, second };
}

test('module exports the contract surface', () => {
  assert.equal(typeof STORAGE_KEY, 'string');
  assert.equal(SCHEMA_VERSION, 2);
  assert.equal(typeof StorageService, 'function');
  assert.equal(typeof defaultState, 'function');
  assert.equal(typeof normalizeState, 'function');
  assert.equal(typeof exportSessionsCSV, 'function');
  assert.equal(typeof exportSessionsJSON, 'function');
  assert.equal(typeof buildBackup, 'function');
  assert.equal(typeof parseBackup, 'function');
  assert.equal(DEFAULT_SETTINGS.focusSec, 1500);
});

test('defaults are used when storage is missing or empty', () => {
  const { service } = createService({ storage: null });
  assert.deepEqual(service.getState(), defaultState());
  assert.equal(service.getState().version, SCHEMA_VERSION);
  assert.equal(service.getState().timer, null);
  assert.deepEqual(service.getState().tasks, []);
  assert.deepEqual(service.getState().sessions, []);
});

test('a throwing storage never escapes the constructor', () => {
  const service = new StorageService({ storage: createThrowingStorage() });
  assert.deepEqual(service.getState(), defaultState());
  assert.equal(service.save(), false);
  const task = service.addTask('Still works');
  assert.equal(task.name, 'Still works');
  assert.equal(service.getSelectedTask(), null);
});

test('corrupt JSON in storage falls back to defaults', () => {
  const storage = createMemoryStorage({ [STORAGE_KEY]: '{"settings": {' });
  const service = new StorageService({ storage, now: () => BASE_TIME });
  assert.deepEqual(service.getState(), defaultState());
});

test('state written by one instance is readable by the next', () => {
  const storage = createMemoryStorage();
  let counter = 0;
  const first = new StorageService({
    storage,
    now: () => BASE_TIME,
    idFactory: (prefix) => `${prefix}-${++counter}`,
  });

  const task = first.addTask('Write spec');
  first.selectTask(task.id);
  first.updateSettings({ focusSec: 1800, audioMode: 'isochronic', preset: 'gamma' });
  first.addSession({
    cycleId: 'cycle-1',
    taskId: task.id,
    mode: 'focus',
    durationSec: 1800,
    completedAt: '2026-01-01T05:00:00.000Z',
  });
  first.saveTimerSnapshot({
    mode: 'focus',
    endTimestamp: BASE_TIME + 60000,
    remainingMs: 60000,
    isRunning: true,
    activeTaskId: task.id,
    roundCount: 2,
    durationMs: 1800000,
    cycleId: 'cycle-1',
  });

  let counter2 = 0;
  const second = new StorageService({
    storage,
    now: () => BASE_TIME,
    idFactory: (prefix) => `${prefix}-re-${++counter2}`,
  });

  const state = second.getState();
  assert.equal(state.settings.focusSec, 1800);
  assert.equal(state.settings.audioMode, 'isochronic');
  assert.equal(state.settings.preset, 'gamma');
  assert.equal(state.tasks.length, 1);
  assert.equal(state.tasks[0].name, 'Write spec');
  assert.equal(state.ui.selectedTaskId, task.id);
  assert.equal(state.sessions.length, 1);
  assert.equal(state.sessions[0].task, 'Write spec');
  assert.equal(state.timer.isRunning, true);
  assert.equal(state.timer.roundCount, 2);
});

test('invalid persisted values are sanitized to safe defaults', () => {
  const storage = createMemoryStorage({
    [STORAGE_KEY]: JSON.stringify({
      version: 1,
      settings: {
        focusSec: 'abc',
        shortSec: -50,
        longSec: 1e9,
        longBreakInterval: 0,
        volume: 400,
        beatHz: 900,
        audioMode: 'loud',
        preset: 'nope',
        muted: 'yes',
        notifications: 7,
        customTheme: { background: 'red', surface: '#00ff00' },
        webhookUrl: '   ',
      },
      tasks: [{ id: '', name: '   ' }, { name: 'Valid' }, 'nope', null],
      sessions: [{ durationSec: -1 }, { cycleId: 'c1', mode: 'focus', durationSec: 60 }],
      timer: { mode: 'focus', remainingMs: -10, durationMs: 0 },
      ui: { selectedTaskId: 'ghost' },
    }),
  });

  const { service } = createService({ storage });
  const state = service.getState();

  assert.equal(state.version, SCHEMA_VERSION);
  assert.equal(state.settings.focusSec, DEFAULT_SETTINGS.focusSec);
  assert.equal(state.settings.shortSec, 1);
  assert.equal(state.settings.longSec, 86400);
  assert.equal(state.settings.longBreakInterval, 1);
  assert.equal(state.settings.volume, 100);
  assert.equal(state.settings.beatHz, 50);
  assert.equal(state.settings.audioMode, 'binaural');
  assert.equal(state.settings.preset, 'beta');
  assert.equal(state.settings.muted, false);
  assert.equal(state.settings.notifications, 'enabled');
  assert.equal(state.settings.webhookUrl, '');
  assert.equal(state.settings.customTheme.background, '#222230');
  assert.equal(state.settings.customTheme.surface, '#00ff00');

  assert.equal(state.tasks.length, 1);
  assert.equal(state.tasks[0].name, 'Valid');
  assert.equal(state.sessions.length, 1);
  assert.equal(state.timer, null);
  assert.equal(state.ui.selectedTaskId, null);
});

test('defaultState returns independent copies', () => {
  const a = defaultState();
  const b = defaultState();
  a.settings.customTheme.accent = '#ff0000';
  a.settings.volume = 5;
  assert.equal(b.settings.customTheme.accent, '#b2b2ff');
  assert.equal(b.settings.volume, 70);
  assert.notEqual(a.settings, b.settings);
});

test('updateSettings merges patches and clamps out-of-range values', () => {
  const { service } = createService();
  const settings = service.updateSettings({ focusSec: 2500, volume: 140, muted: true });
  assert.equal(settings.focusSec, 2500);
  assert.equal(settings.volume, 100);
  assert.equal(settings.muted, true);
  assert.equal(settings.shortSec, DEFAULT_SETTINGS.shortSec);
  assert.equal(service.getState().settings.focusSec, 2500);
  assert.deepEqual(service.updateSettings(null), service.getState().settings);
});

test('addTask trims names and rejects empty input', () => {
  const { service } = createService();
  const task = service.addTask('  Read a book  ');
  assert.equal(task.name, 'Read a book');
  assert.equal(task.completed, false);
  assert.equal(typeof task.id, 'string');
  assert.ok(task.createdAt.startsWith('2026-01-01'));
  assert.equal(service.addTask('   '), null);
  assert.equal(service.addTask(''), null);
  assert.equal(service.addTask(42), null);
  assert.equal(service.getState().tasks.length, 1);
});

test('task selection, completion toggle and deletion', () => {
  const { service } = createService();
  const first = service.addTask('One');
  const second = service.addTask('Two');

  assert.equal(service.getSelectedTask(), null);
  assert.equal(service.selectTask(second.id).id, second.id);
  assert.equal(service.getSelectedTask().name, 'Two');
  assert.equal(service.selectTask('missing'), null);

  assert.equal(service.toggleTaskCompleted(first.id).completed, true);
  assert.equal(service.toggleTaskCompleted(first.id, false).completed, false);
  assert.equal(service.toggleTaskCompleted('missing'), null);

  assert.equal(service.deleteTask(first.id), true);
  assert.equal(service.deleteTask(first.id), false);
  assert.equal(service.getState().tasks.length, 1);

  assert.equal(service.selectTask(second.id).id, second.id);
  service.deleteTask(second.id);
  assert.equal(service.state.ui.selectedTaskId, null);
  assert.equal(service.getSelectedTask(), null);
  assert.equal(service.selectTask(null), null);
  assert.equal(service.getState().ui.selectedTaskId, null);
});

test('addSession records entries and resolves the task name from taskId', () => {
  const { service } = createService();
  const task = service.addTask('Focus block');
  const { added, session } = service.addSession({
    cycleId: 'cycle-9',
    taskId: task.id,
    mode: 'focus',
    durationSec: 1500.4,
    completedAt: '2026-01-01T06:30:00.000Z',
  });

  assert.equal(added, true);
  assert.equal(session.task, 'Focus block');
  assert.equal(session.durationSec, 1500);
  assert.equal(session.cycleId, 'cycle-9');
  assert.equal(session.mode, 'focus');
  assert.equal(service.getSessions().length, 1);
});

test('addSession deduplicates by cycleId', () => {
  const { service } = createService();
  const first = service.addSession({
    cycleId: 'dup-cycle',
    task: 'First',
    mode: 'focus',
    durationSec: 1500,
    completedAt: '2026-01-01T06:00:00.000Z',
  });
  assert.equal(first.added, true);

  const second = service.addSession({
    cycleId: 'dup-cycle',
    task: 'Second',
    mode: 'focus',
    durationSec: 1500,
    completedAt: '2026-01-01T07:00:00.000Z',
  });
  assert.equal(second.added, false);
  assert.equal(second.session.task, 'First');
  assert.equal(service.getSessions().length, 1);

  const noCycle = service.addSession({ task: 'No cycle', mode: 'short', durationSec: 300 });
  assert.equal(noCycle.added, true);
  const otherNoCycle = service.addSession({ task: 'No cycle', mode: 'short', durationSec: 300 });
  assert.equal(otherNoCycle.added, true);
  assert.equal(service.getSessions().length, 3);
});

test('addSession rejects entries without a usable duration', () => {
  const { service } = createService();
  assert.deepEqual(service.addSession({ cycleId: 'x', mode: 'focus' }), {
    added: false,
    session: null,
  });
  assert.equal(service.addSession(null).added, false);
  assert.equal(service.addSession('nope').added, false);
  assert.equal(service.getSessions().length, 0);
});

test('duplicate cycleIds in persisted data collapse on load', () => {
  const storage = createMemoryStorage({
    [STORAGE_KEY]: JSON.stringify({
      sessions: [
        { cycleId: 'same', task: 'A', mode: 'focus', durationSec: 1500 },
        { cycleId: 'same', task: 'B', mode: 'focus', durationSec: 1500 },
        { cycleId: '', task: 'C', mode: 'focus', durationSec: 1500 },
        { cycleId: '', task: 'D', mode: 'focus', durationSec: 1500 },
      ],
    }),
  });
  const { service } = createService({ storage });
  assert.deepEqual(
    service.getSessions().map((session) => session.task),
    ['A', 'C', 'D'],
  );
});

test('timer snapshot save, load and clear', () => {
  const { service } = createService();
  assert.equal(service.loadTimerSnapshot(), null);
  assert.equal(service.clearTimerSnapshot(), false);

  const snapshot = service.saveTimerSnapshot({
    mode: 'short',
    endTimestamp: BASE_TIME + 30000,
    remainingMs: 30000,
    isRunning: true,
    activeTaskId: null,
    roundCount: 1,
    durationMs: 300000,
    cycleId: 'cycle-s',
  });
  assert.equal(snapshot.mode, 'short');
  assert.deepEqual(service.loadTimerSnapshot(), snapshot);

  assert.equal(service.clearTimerSnapshot(), true);
  assert.equal(service.loadTimerSnapshot(), null);
  assert.equal(service.getState().timer, null);

  const storage = createMemoryStorage();
  const persisted = new StorageService({ storage, now: () => BASE_TIME });
  persisted.saveTimerSnapshot({ mode: 'focus', remainingMs: 10, durationMs: 10 });
  const reloaded = new StorageService({ storage, now: () => BASE_TIME });
  assert.equal(reloaded.loadTimerSnapshot().mode, 'focus');
  assert.equal(reloaded.loadTimerSnapshot().roundCount, 1);
});

test('a corrupt persisted snapshot is discarded', () => {
  const storage = createMemoryStorage({
    [STORAGE_KEY]: JSON.stringify({ timer: { mode: '', remainingMs: 'x', durationMs: null } }),
  });
  const { service } = createService({ storage });
  assert.equal(service.loadTimerSnapshot(), null);
});

test('backup export and import round-trip', () => {
  const { service } = createService();
  seedSessions(service);
  service.updateSettings({ webhookUrl: 'https://example.dev/hook', volume: 33 });
  service.saveTimerSnapshot({
    mode: 'focus',
    endTimestamp: BASE_TIME + 1000,
    remainingMs: 1000,
    isRunning: true,
    roundCount: 3,
    durationMs: 1500000,
    cycleId: 'keep-me',
  });

  const exported = service.exportBackup();
  const parsed = JSON.parse(exported);
  assert.equal(parsed.app, BACKUP_APP_ID);
  assert.equal(parsed.version, SCHEMA_VERSION);
  assert.ok(parsed.exportedAt);
  assert.equal(parsed.settings.volume, 33);
  assert.equal(parsed.tasks.length, 2);
  assert.equal(parsed.sessions.length, 2);

  const other = createMemoryStorage();
  let counter = 0;
  const fresh = new StorageService({
    storage: other,
    now: () => BASE_TIME,
    idFactory: (prefix) => `${prefix}-imp-${++counter}`,
  });
  const state = fresh.importBackup(exported);

  assert.equal(state.settings.volume, 33);
  assert.equal(state.settings.webhookUrl, 'https://example.dev/hook');
  assert.equal(state.tasks.length, 2);
  assert.equal(state.sessions.length, 2);
  assert.equal(state.timer, null);

  const restored = fresh.importBackup(exported);
  assert.equal(restored.sessions.length, 2);
  fresh.saveTimerSnapshot({
    mode: 'focus',
    remainingMs: 5,
    durationMs: 10,
    cycleId: 'keep-me',
  });
  const withTimer = fresh.importBackup(exported);
  assert.equal(withTimer.timer.cycleId, 'keep-me');
});

test('importBackup preserves the timer and repairs a stale selection', () => {
  const { service } = createService();
  const task = service.addTask('Old task');
  service.selectTask(task.id);
  service.saveTimerSnapshot({ mode: 'focus', remainingMs: 5, durationMs: 10 });

  const backup = JSON.stringify({
    app: BACKUP_APP_ID,
    version: SCHEMA_VERSION,
    settings: { focusSec: 1200 },
    tasks: [{ id: 'new-1', name: 'New task' }],
    sessions: [],
  });

  const state = service.importBackup(backup);
  assert.equal(state.settings.focusSec, 1200);
  assert.equal(state.tasks.length, 1);
  assert.equal(state.ui.selectedTaskId, null);
  assert.equal(state.timer.mode, 'focus');
});

test('importBackup rejects malformed backups', () => {
  const { service } = createService();
  const bad = [
    '',
    '   ',
    'not json',
    '[]',
    'null',
    '"a string"',
    JSON.stringify({ foo: 1 }),
    JSON.stringify({ app: 'other-app', tasks: [], sessions: [] }),
    JSON.stringify({ app: BACKUP_APP_ID, settings: {} }),
  ];

  for (const input of bad) {
    assert.throws(() => service.importBackup(input), Error, `expected rejection for ${input}`);
  }
  assert.deepEqual(service.getState().tasks, []);
  assert.throws(() => parseBackup('{broken'), Error);
  assert.deepEqual(parseBackup(JSON.stringify({ tasks: [{ name: 'ok' }] })).tasks, [
    { name: 'ok' },
  ]);
});

test('CSV export has the contract header, escaping and ascending order', () => {
  const { service } = createService();
  seedSessions(service);
  service.addSession({
    cycleId: 'cycle-c',
    task: 'Line\nbreak',
    mode: 'long',
    durationSec: 900,
    completedAt: '2026-01-03T11:00:00.000Z',
  });

  const csv = service.exportSessionsCSV();
  const expected = [
    'date,task,mode,duration_sec',
    '2026-01-01T09:00:00.000Z,"Ship, test ""quote""",short,300',
    '2026-01-02T10:00:00.000Z,Deep work,focus,1500',
    '2026-01-03T11:00:00.000Z,"Line\nbreak",long,900',
  ].join('\r\n');

  assert.equal(csv, expected);
  assert.equal(csv.split('\r\n')[0], 'date,task,mode,duration_sec');
});

test('CSV export of no sessions is header only', () => {
  const { service } = createService();
  assert.equal(exportSessionsCSV([]), 'date,task,mode,duration_sec');
  assert.equal(service.exportSessionsCSV(), 'date,task,mode,duration_sec');
});

test('JSON export uses date, task, mode and duration_sec', () => {
  const { service } = createService();
  seedSessions(service);

  const rows = JSON.parse(service.exportSessionsJSON());
  assert.equal(rows.length, 2);
  assert.deepEqual(Object.keys(rows[0]), ['date', 'task', 'mode', 'duration_sec']);
  assert.deepEqual(rows.map((row) => row.date), [
    '2026-01-01T09:00:00.000Z',
    '2026-01-02T10:00:00.000Z',
  ]);
  assert.equal(rows[1].duration_sec, 1500);
  assert.deepEqual(JSON.parse(exportSessionsJSON(null)), []);
});

test('buildBackup normalizes a partial state object', () => {
  const backup = buildBackup({ settings: { volume: 10 }, tasks: null, sessions: undefined });
  assert.equal(backup.app, BACKUP_APP_ID);
  assert.equal(backup.version, SCHEMA_VERSION);
  assert.equal(backup.settings.volume, 10);
  assert.equal(backup.settings.focusSec, DEFAULT_SETTINGS.focusSec);
  assert.deepEqual(backup.tasks, []);
  assert.deepEqual(backup.sessions, []);
  assert.equal(buildBackup(null).app, BACKUP_APP_ID);
});

test('normalizeState tolerates non-object input', () => {
  assert.deepEqual(normalizeState(undefined), defaultState());
  assert.deepEqual(normalizeState('nope'), defaultState());
  assert.deepEqual(normalizeState([]), defaultState());
});

test('reset clears persisted data and in-memory state', () => {
  const { service, storage } = createService();
  service.addTask('Temp');
  service.save();
  assert.ok(storage._dump()[STORAGE_KEY]);

  const state = service.reset();
  assert.deepEqual(state, defaultState());
  assert.equal(storage._dump()[STORAGE_KEY], undefined);
});

test('persists task estimates, task presets, and extended audio/goal/sync settings', () => {
  const { service } = createService();
  const task = service.addTask('Build API', { estimatedPomodoros: 4, defaultPreset: 'gamma' });
  assert.equal(task.estimatedPomodoros, 4);
  assert.equal(task.defaultPreset, 'gamma');

  const updated = service.updateTask(task.id, { estimatedPomodoros: 6, defaultPreset: 'alpha' });
  assert.equal(updated.estimatedPomodoros, 6);
  assert.equal(updated.defaultPreset, 'alpha');

  const settings = service.updateSettings({
    dailyGoalMinutes: 180,
    keepAwake: true,
    ambientBed: 'rain',
    ambientVolume: 50,
    chimeStyle: 'bowl',
    chimeVolume: 90,
    phasePresets: { focus: 'gamma', short: 'alpha', long: 'delta' },
    syncUrl: '/api/sync',
    syncToken: 'tok-123',
  });
  assert.equal(settings.dailyGoalMinutes, 180);
  assert.equal(settings.keepAwake, true);
  assert.equal(settings.ambientBed, 'rain');
  assert.equal(settings.ambientVolume, 50);
  assert.equal(settings.chimeStyle, 'bowl');
  assert.equal(settings.chimeVolume, 90);
  assert.deepEqual(settings.phasePresets, { focus: 'gamma', short: 'alpha', long: 'delta' });
  assert.equal(settings.syncUrl, '/api/sync');
  assert.equal(settings.syncToken, 'tok-123');
});