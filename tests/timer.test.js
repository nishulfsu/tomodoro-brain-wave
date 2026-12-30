import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MODES,
  MODE_LABELS,
  DEFAULT_CONFIG,
  TimerEngine,
  formatTime,
} from '../js/timer.js';

const SMALL = {
  focusSec: 1,
  shortSec: 1,
  longSec: 1,
  longBreakInterval: 4,
  autoStartFocus: true,
  autoStartBreak: true,
};

function makeClock(start = 1_700_000_000_000) {
  let t = start;
  return {
    now: () => t,
    advance(ms) {
      t += ms;
    },
    get current() {
      return t;
    },
  };
}

function makeIdFactory(prefix = 'cycle') {
  let n = 0;
  return () => `${prefix}-${(n += 1)}`;
}

function makeEngine(configOverrides = {}, optionsOverrides = {}) {
  const clock = makeClock();
  const engine = new TimerEngine({
    config: { ...SMALL, ...configOverrides },
    now: clock.now,
    autoTick: false,
    idFactory: makeIdFactory(),
    ...optionsOverrides,
  });
  return { engine, clock };
}

describe('exports', () => {
  it('exposes the contract API surface', () => {
    assert.deepEqual(MODES, ['focus', 'short', 'long']);
    assert.ok(Object.isFrozen(MODES));
    assert.equal(MODE_LABELS.focus, 'Focus');
    assert.equal(MODE_LABELS.short, 'Short Break');
    assert.equal(MODE_LABELS.long, 'Long Break');
    assert.ok(Object.isFrozen(MODE_LABELS));
    assert.deepEqual(DEFAULT_CONFIG, {
      focusSec: 1500,
      shortSec: 300,
      longSec: 900,
      longBreakInterval: 4,
      autoStartFocus: true,
      autoStartBreak: true,
    });
    assert.ok(Object.isFrozen(DEFAULT_CONFIG));
    assert.equal(typeof TimerEngine, 'function');
    assert.equal(typeof formatTime, 'function');
  });
});

describe('initial state', () => {
  it('starts paused in focus with default config', () => {
    const engine = new TimerEngine({ autoTick: false });
    const st = engine.getState();
    assert.equal(st.mode, 'focus');
    assert.equal(st.isRunning, false);
    assert.equal(st.remainingMs, 1500000);
    assert.equal(st.durationMs, 1500000);
    assert.equal(st.roundCount, 1);
    assert.equal(st.endTimestamp, null);
    assert.equal(st.activeTaskId, null);
    assert.equal(typeof st.cycleId, 'string');
    assert.ok(st.cycleId.length > 0);
    assert.deepEqual(st.config, DEFAULT_CONFIG);
  });

  it('snapshot has exactly the contract fields', () => {
    const { engine } = makeEngine();
    assert.deepEqual(Object.keys(engine.snapshot()).sort(), [
      'activeTaskId',
      'cycleId',
      'durationMs',
      'endTimestamp',
      'isRunning',
      'mode',
      'remainingMs',
      'roundCount',
    ]);
  });

  it('accepts an initial activeTaskId', () => {
    const engine = new TimerEngine({ autoTick: false, activeTaskId: 'task-1' });
    assert.equal(engine.getState().activeTaskId, 'task-1');
  });
});

describe('start / pause / resume', () => {
  it('starts, pauses, and resumes with timestamp math', () => {
    const { engine, clock } = makeEngine({
      focusSec: 120,
      autoStartFocus: false,
      autoStartBreak: false,
    });
    engine.start();
    assert.equal(engine.getState().isRunning, true);
    assert.equal(engine.getState().endTimestamp, clock.current + 120000);

    clock.advance(45000);
    engine.pause();
    assert.equal(engine.getState().isRunning, false);
    assert.equal(engine.getState().remainingMs, 75000);
    assert.equal(engine.getState().endTimestamp, null);

    engine.start();
    assert.equal(engine.getState().endTimestamp, clock.current + 75000);
    clock.advance(75000);
    engine.tick();
    assert.equal(engine.getState().isRunning, false);
    assert.equal(engine.getState().mode, 'short');
  });

  it('emits start and pause events', () => {
    const { engine, clock } = makeEngine();
    const seen = [];
    engine.on('start', () => seen.push('start'));
    engine.on('pause', () => seen.push('pause'));
    engine.start();
    clock.advance(100);
    engine.pause();
    assert.deepEqual(seen, ['start', 'pause']);
  });

  it('toggle starts when paused and pauses when running', () => {
    const { engine } = makeEngine();
    engine.toggle();
    assert.equal(engine.getState().isRunning, true);
    engine.toggle();
    assert.equal(engine.getState().isRunning, false);
  });

  it('ignores redundant start and pause calls', () => {
    const { engine } = makeEngine();
    let starts = 0;
    let pauses = 0;
    engine.on('start', () => {
      starts += 1;
    });
    engine.on('pause', () => {
      pauses += 1;
    });
    engine.start();
    engine.start();
    assert.equal(starts, 1);
    engine.pause();
    engine.pause();
    assert.equal(pauses, 1);
  });

  it('tick while paused re-emits without changing remaining', () => {
    const { engine, clock } = makeEngine();
    engine.start();
    clock.advance(300);
    engine.pause();
    const before = engine.getState().remainingMs;
    let ticks = 0;
    engine.on('tick', () => {
      ticks += 1;
    });
    clock.advance(10000);
    engine.tick();
    assert.equal(ticks, 1);
    assert.equal(engine.getState().remainingMs, before);
  });
});

describe('drift-proof timing', () => {
  it('stays within 1s of wall-clock after a 90s background jump (120s timer)', () => {
    const { engine, clock } = makeEngine({ focusSec: 120 });
    engine.start();
    clock.advance(90000);
    engine.tick();
    const remaining = engine.getState().remainingMs;
    assert.ok(
      Math.abs(remaining - 30000) <= 1000,
      `remaining ${remaining}ms not within 1s of 30000ms`,
    );
  });

  it('tracks real wall-clock time', async () => {
    const engine = new TimerEngine({ config: { focusSec: 120 }, autoTick: false });
    engine.start();
    assert.ok(engine.getState().endTimestamp > Date.now());
    await new Promise((resolve) => setTimeout(resolve, 60));
    engine.tick();
    const remaining = engine.getState().remainingMs;
    assert.ok(
      remaining < 120000 && remaining > 119000,
      `remaining ${remaining}ms outside expected window`,
    );
  });
});

describe('completion', () => {
  it('emits complete with the exact contract payload on natural expiry', () => {
    const { engine, clock } = makeEngine({
      autoStartFocus: false,
      autoStartBreak: false,
    });
    const completes = [];
    engine.on('complete', (p) => completes.push(p));
    engine.start();
    const cycleAtStart = engine.snapshot().cycleId;
    clock.advance(1000);
    engine.tick();

    assert.equal(completes.length, 1);
    const p = completes[0];
    assert.equal(p.mode, 'focus');
    assert.equal(p.completedMode, 'focus');
    assert.equal(p.durationSec, 1);
    assert.equal(typeof p.completedAt, 'string');
    assert.equal(new Date(p.completedAt).toISOString(), p.completedAt);
    assert.equal(p.cycleId, cycleAtStart);
    assert.equal(p.nextMode, 'short');
    assert.equal(p.autoStarted, false);
    assert.equal(p.roundCount, 1);
    assert.deepEqual(Object.keys(p).sort(), [
      'autoStarted',
      'completedAt',
      'completedMode',
      'cycleId',
      'durationSec',
      'mode',
      'nextMode',
      'roundCount',
    ]);
  });

  it('emits complete then modechange then tick on expiry', () => {
    const { engine, clock } = makeEngine({
      autoStartFocus: false,
      autoStartBreak: false,
    });
    engine.start();
    const order = [];
    for (const ev of ['complete', 'modechange', 'tick']) {
      engine.on(ev, () => order.push(ev));
    }
    clock.advance(1000);
    engine.tick();
    assert.deepEqual(order, ['complete', 'modechange', 'tick']);
  });

  it('runs a full 4-round cycle ending in a long break and resets roundCount', () => {
    const { engine, clock } = makeEngine();
    const sequence = [];
    engine.on('complete', (p) => sequence.push(p.completedMode));
    engine.start();
    const expected = [
      'focus',
      'short',
      'focus',
      'short',
      'focus',
      'short',
      'focus',
      'long',
    ];
    for (let i = 0; i < expected.length; i += 1) {
      clock.advance(1000);
      engine.tick();
    }
    assert.deepEqual(sequence, expected);
    assert.equal(engine.getState().mode, 'focus');
    assert.equal(engine.getState().roundCount, 1);
    assert.equal(engine.getState().isRunning, true);
  });

  it('tracks roundCount across focus/short/long transitions', () => {
    const { engine, clock } = makeEngine({
      longBreakInterval: 2,
      autoStartFocus: false,
      autoStartBreak: false,
    });
    const rounds = [];
    engine.on('complete', (p) => rounds.push(p.roundCount));

    engine.start();
    clock.advance(1000);
    engine.tick();
    assert.equal(engine.getState().roundCount, 1);

    engine.start();
    clock.advance(1000);
    engine.tick();
    assert.equal(engine.getState().roundCount, 2);

    engine.start();
    clock.advance(1000);
    engine.tick();
    assert.equal(engine.getState().mode, 'long');
    assert.equal(engine.getState().roundCount, 2);

    engine.start();
    clock.advance(1000);
    engine.tick();
    assert.equal(engine.getState().mode, 'focus');
    assert.equal(engine.getState().roundCount, 1);
    assert.deepEqual(rounds, [1, 1, 2, 2]);
  });

  it('prevents double completion of the same block', () => {
    const { engine, clock } = makeEngine({
      autoStartFocus: false,
      autoStartBreak: false,
    });
    const completes = [];
    engine.on('complete', (p) => completes.push(p));
    engine.start();
    clock.advance(5000);
    engine.tick();
    engine.tick();
    engine.tick();
    assert.equal(completes.length, 1);
    assert.equal(engine.getState().mode, 'short');
    assert.equal(engine.getState().isRunning, false);

    engine.start();
    clock.advance(1000);
    engine.tick();
    assert.equal(completes.length, 2);
    assert.equal(completes[1].completedMode, 'short');
    assert.notEqual(completes[0].cycleId, completes[1].cycleId);
  });
});

describe('autostart', () => {
  it('autostarts the next block only when running and setting enabled', () => {
    const { engine, clock } = makeEngine({
      autoStartFocus: false,
      autoStartBreak: true,
    });
    engine.start();
    clock.advance(1000);
    engine.tick();
    assert.equal(engine.getState().mode, 'short');
    assert.equal(engine.getState().isRunning, true);

    clock.advance(1000);
    engine.tick();
    assert.equal(engine.getState().mode, 'focus');
    assert.equal(engine.getState().isRunning, false);
  });

  it('does not autostart when both settings are disabled', () => {
    const { engine, clock } = makeEngine({
      autoStartFocus: false,
      autoStartBreak: false,
    });
    const completes = [];
    engine.on('complete', (p) => completes.push(p));
    engine.start();
    clock.advance(1000);
    engine.tick();
    assert.equal(completes[0].autoStarted, false);
    assert.equal(engine.getState().isRunning, false);
    assert.equal(engine.getState().mode, 'short');
  });

  it('autostarts both focus and break when enabled', () => {
    const { engine, clock } = makeEngine();
    const completes = [];
    engine.on('complete', (p) => completes.push(p));
    engine.start();
    clock.advance(1000);
    engine.tick();
    assert.equal(completes[0].autoStarted, true);
    assert.equal(engine.getState().isRunning, true);
    clock.advance(1000);
    engine.tick();
    assert.equal(completes[1].autoStarted, true);
    assert.equal(engine.getState().isRunning, true);
  });
});

describe('skip', () => {
  it('paused skip advances without complete and stays paused', () => {
    const { engine } = makeEngine();
    const events = [];
    for (const ev of ['complete', 'skip', 'modechange']) {
      engine.on(ev, () => events.push(ev));
    }
    const oldCycle = engine.snapshot().cycleId;
    engine.skip();
    assert.deepEqual(events, ['skip', 'modechange']);
    assert.equal(engine.getState().mode, 'short');
    assert.equal(engine.getState().isRunning, false);
    assert.equal(engine.getState().roundCount, 1);
    assert.notEqual(engine.snapshot().cycleId, oldCycle);
  });

  it('running skip emits the contract payload and follows autostart', () => {
    const { engine } = makeEngine({ autoStartBreak: true });
    const skips = [];
    const completes = [];
    engine.on('skip', (p) => skips.push(p));
    engine.on('complete', (p) => completes.push(p));
    engine.start();
    engine.skip();

    assert.equal(completes.length, 0);
    assert.equal(skips.length, 1);
    const p = skips[0];
    assert.equal(p.mode, 'focus');
    assert.equal(p.skippedMode, 'focus');
    assert.equal(p.nextMode, 'short');
    assert.equal(p.autoStarted, true);
    assert.equal(p.roundCount, 1);
    assert.deepEqual(Object.keys(p).sort(), [
      'autoStarted',
      'mode',
      'nextMode',
      'roundCount',
      'skippedMode',
    ]);
    assert.equal(engine.getState().mode, 'short');
    assert.equal(engine.getState().isRunning, true);
  });

  it('running skip stays paused when autostart disabled', () => {
    const { engine } = makeEngine({ autoStartBreak: false });
    const skips = [];
    engine.on('skip', (p) => skips.push(p));
    engine.start();
    engine.skip();
    assert.equal(skips[0].autoStarted, false);
    assert.equal(engine.getState().isRunning, false);
    assert.equal(engine.getState().mode, 'short');
  });

  it('skip from short increments roundCount; skip from long resets to 1', () => {
    const { engine } = makeEngine({ longBreakInterval: 4 });
    engine.switchMode('short');
    engine.skip();
    assert.equal(engine.getState().mode, 'focus');
    assert.equal(engine.getState().roundCount, 2);

    engine.switchMode('long');
    engine.skip();
    assert.equal(engine.getState().mode, 'focus');
    assert.equal(engine.getState().roundCount, 1);
  });
});

describe('reset and switchMode', () => {
  it('reset pauses and refills while keeping mode, roundCount, cycleId', () => {
    const { engine, clock } = makeEngine();
    engine.start();
    clock.advance(400);
    const { mode, roundCount, cycleId } = engine.getState();
    let resets = 0;
    engine.on('reset', () => {
      resets += 1;
    });
    engine.reset();
    assert.equal(resets, 1);
    const st = engine.getState();
    assert.equal(st.isRunning, false);
    assert.equal(st.remainingMs, st.durationMs);
    assert.equal(st.mode, mode);
    assert.equal(st.roundCount, roundCount);
    assert.equal(st.cycleId, cycleId);
  });

  it('switchMode pauses, refills, keeps roundCount, rotates cycleId', () => {
    const { engine, clock } = makeEngine();
    engine.start();
    clock.advance(300);
    const oldCycle = engine.snapshot().cycleId;
    const changes = [];
    engine.on('modechange', (p) => changes.push(p));

    assert.equal(engine.switchMode('long'), true);
    const st = engine.getState();
    assert.equal(st.mode, 'long');
    assert.equal(st.isRunning, false);
    assert.equal(st.remainingMs, 1000);
    assert.equal(st.roundCount, 1);
    assert.notEqual(st.cycleId, oldCycle);
    assert.equal(changes.length, 1);
    assert.equal(changes[0].previousMode, 'focus');
    assert.equal(changes[0].reason, 'switchMode');
  });

  it('switchMode rejects invalid modes without changing state', () => {
    const { engine } = makeEngine();
    const before = engine.getState();
    assert.equal(engine.switchMode('bogus'), false);
    assert.equal(engine.switchMode(null), false);
    assert.deepEqual(engine.getState(), before);
  });
});

describe('config updates', () => {
  it('refreshes the current block when config changes while paused', () => {
    const { engine } = makeEngine();
    let payload = null;
    engine.on('configchange', (p) => {
      payload = p;
    });
    engine.updateConfig({ focusSec: 60 });
    assert.equal(engine.getState().durationMs, 60000);
    assert.equal(engine.getState().remainingMs, 60000);
    assert.equal(payload.config.focusSec, 60);
    assert.deepEqual(payload.changes, { focusSec: 60 });
  });

  it('keeps the running block intact and applies new durations later', () => {
    const { engine, clock } = makeEngine();
    engine.start();
    engine.updateConfig({ focusSec: 5 });
    assert.equal(engine.getState().durationMs, 1000);
    assert.ok(engine.getState().remainingMs > 0);

    clock.advance(1000);
    engine.tick();
    assert.equal(engine.getState().mode, 'short');
    clock.advance(1000);
    engine.tick();
    assert.equal(engine.getState().mode, 'focus');
    assert.equal(engine.getState().durationMs, 5000);
  });

  it('does not emit configchange when nothing changes', () => {
    const { engine } = makeEngine();
    let changes = 0;
    engine.on('configchange', () => {
      changes += 1;
    });
    engine.updateConfig({ focusSec: 1 });
    engine.updateConfig({});
    engine.updateConfig(null);
    assert.equal(changes, 0);
  });

  it('normalizes invalid config values', () => {
    const engine = new TimerEngine({ autoTick: false });
    engine.updateConfig({
      focusSec: -10,
      shortSec: 'abc',
      longSec: 1e9,
      longBreakInterval: 0,
      autoStartFocus: 'yes',
    });
    const cfg = engine.getState().config;
    assert.equal(cfg.focusSec, 1);
    assert.equal(cfg.shortSec, 300);
    assert.equal(cfg.longSec, 86400);
    assert.equal(cfg.longBreakInterval, 1);
    assert.equal(cfg.autoStartFocus, true);
  });
});

describe('snapshot and restore', () => {
  it('restores a running timer from endTimestamp across a clock jump', () => {
    const clockA = makeClock();
    const engineA = new TimerEngine({
      config: { ...SMALL, autoStartFocus: false, autoStartBreak: false },
      now: clockA.now,
      autoTick: false,
      idFactory: makeIdFactory(),
    });
    engineA.setActiveTaskId('task-9');
    engineA.start();
    clockA.advance(500);
    const snap = engineA.snapshot();
    assert.equal(snap.isRunning, true);
    assert.equal(snap.remainingMs, 500);

    const clockB = makeClock(clockA.current + 200);
    const engineB = new TimerEngine({
      config: { ...SMALL, autoStartFocus: false, autoStartBreak: false },
      now: clockB.now,
      autoTick: false,
      idFactory: makeIdFactory(),
    });
    assert.equal(engineB.restore(snap), true);
    const restored = engineB.getState();
    assert.equal(restored.mode, 'focus');
    assert.equal(restored.isRunning, true);
    assert.equal(restored.remainingMs, 300);
    assert.equal(restored.activeTaskId, 'task-9');
    assert.equal(restored.cycleId, snap.cycleId);
    assert.equal(restored.endTimestamp, snap.endTimestamp);

    clockB.advance(300);
    engineB.tick();
    assert.equal(engineB.getState().isRunning, false);
    assert.equal(engineB.getState().mode, 'short');
  });

  it('restores a paused timer from remainingMs', () => {
    const { engine, clock } = makeEngine();
    engine.start();
    clock.advance(400);
    engine.pause();
    const snap = engine.snapshot();
    assert.equal(snap.isRunning, false);
    assert.equal(snap.remainingMs, 600);
    assert.equal(snap.endTimestamp, null);

    const engineB = new TimerEngine({
      config: { ...SMALL },
      now: clock.now,
      autoTick: false,
      idFactory: makeIdFactory(),
    });
    assert.equal(engineB.restore(snap), true);
    const st = engineB.getState();
    assert.equal(st.isRunning, false);
    assert.equal(st.remainingMs, 600);
    assert.equal(st.endTimestamp, null);
    assert.equal(st.mode, 'focus');
  });

  it('completes an already-expired running snapshot once on restore', () => {
    const { engine, clock } = makeEngine({ autoStartBreak: false });
    engine.start();
    const snap = engine.snapshot();

    const clockB = makeClock(clock.current + 5000);
    const engineB = new TimerEngine({
      config: { ...SMALL, autoStartBreak: false },
      now: clockB.now,
      autoTick: false,
      idFactory: makeIdFactory(),
    });
    const completes = [];
    engineB.on('complete', (p) => completes.push(p));
    assert.equal(engineB.restore(snap), true);
    assert.equal(completes.length, 1);
    assert.equal(completes[0].autoStarted, false);
    assert.equal(completes[0].completedMode, 'focus');
    assert.equal(completes[0].cycleId, snap.cycleId);
    assert.equal(engineB.getState().mode, 'short');
    assert.equal(engineB.getState().isRunning, false);

    engineB.tick();
    assert.equal(completes.length, 1);
  });

  it('ignores invalid restore input without throwing', () => {
    const { engine } = makeEngine();
    const before = engine.getState();
    let restores = 0;
    engine.on('restore', () => {
      restores += 1;
    });
    const invalid = [null, undefined, 42, 'focus', [], true, {}, { foo: 1 }];
    for (const bad of invalid) {
      assert.equal(engine.restore(bad), false);
    }
    assert.equal(restores, 0);
    assert.deepEqual(engine.getState(), before);
  });

  it('emits restore then tick on a valid restore', () => {
    const { engine, clock } = makeEngine();
    engine.start();
    clock.advance(100);
    const snap = engine.snapshot();
    const engineB = new TimerEngine({
      config: { ...SMALL },
      now: clock.now,
      autoTick: false,
      idFactory: makeIdFactory(),
    });
    const order = [];
    engineB.on('restore', () => order.push('restore'));
    engineB.on('tick', () => order.push('tick'));
    engineB.restore(snap);
    assert.deepEqual(order, ['restore', 'tick']);
  });
});

describe('events', () => {
  it('supports unsubscribe via returned function', () => {
    const { engine } = makeEngine();
    let a = 0;
    let b = 0;
    const unsubA = engine.on('tick', () => {
      a += 1;
    });
    engine.on('tick', () => {
      b += 1;
    });
    engine.start();
    assert.equal(a, 1);
    assert.equal(b, 1);
    unsubA();
    engine.pause();
    assert.equal(a, 1);
    assert.equal(b, 2);
  });

  it('supports off() by listener and by event', () => {
    const { engine } = makeEngine();
    let a = 0;
    const listener = () => {
      a += 1;
    };
    engine.on('tick', listener);
    engine.start();
    assert.equal(a, 1);
    engine.off('tick', listener);
    engine.pause();
    assert.equal(a, 1);

    engine.on('tick', () => {
      a += 10;
    });
    engine.off('tick');
    engine.start();
    assert.equal(a, 1);
  });

  it('returns a no-op unsubscribe for unknown events', () => {
    const { engine } = makeEngine();
    const unsub = engine.on('bogus', () => {});
    assert.equal(typeof unsub, 'function');
    assert.doesNotThrow(() => unsub());
  });

  it('isolates throwing listeners', () => {
    const { engine } = makeEngine();
    let secondCalled = 0;
    engine.on('tick', () => {
      throw new Error('boom');
    });
    engine.on('tick', () => {
      secondCalled += 1;
    });
    engine.start();
    assert.ok(secondCalled >= 1);
    assert.equal(engine.getState().isRunning, true);
  });
});

describe('activeTaskId and dispose', () => {
  it('sets and clears the active task id', () => {
    const engine = new TimerEngine({ autoTick: false });
    engine.setActiveTaskId('task-1');
    assert.equal(engine.getState().activeTaskId, 'task-1');
    engine.setActiveTaskId(null);
    assert.equal(engine.getState().activeTaskId, null);
    engine.setActiveTaskId(123);
    assert.equal(engine.getState().activeTaskId, null);
  });

  it('dispose stops the timer and ignores further mutation', () => {
    const { engine } = makeEngine();
    let ticks = 0;
    engine.on('tick', () => {
      ticks += 1;
    });
    engine.start();
    assert.equal(ticks, 1);
    assert.equal(engine.getState().isRunning, true);
    engine.dispose();
    assert.equal(engine.getState().isRunning, false);
    engine.start();
    engine.tick();
    engine.updateConfig({ focusSec: 10 });
    assert.equal(ticks, 1);
    assert.doesNotThrow(() => engine.dispose());
  });
});

describe('formatTime', () => {
  it('formats millisecond durations', () => {
    assert.equal(formatTime(0), '00:00');
    assert.equal(formatTime(1000), '00:01');
    assert.equal(formatTime(61000), '01:01');
    assert.equal(formatTime(1500000), '25:00');
    assert.equal(formatTime(3600000), '1:00:00');
    assert.equal(formatTime(3661000), '1:01:01');
    assert.equal(formatTime(599999), '10:00');
    assert.equal(formatTime(59400), '00:59');
  });

  it('clamps invalid input to 00:00', () => {
    assert.equal(formatTime(-1000), '00:00');
    assert.equal(formatTime(NaN), '00:00');
    assert.equal(formatTime(undefined), '00:00');
    assert.equal(formatTime('abc'), '00:00');
  });
});

describe('adjustTime', () => {
  it('adds and subtracts minutes while running and paused without premature completion', () => {
    const { engine, clock } = makeEngine({ focusSec: 600 });
    const adjustments = [];
    engine.on('adjust', (payload) => adjustments.push(payload.deltaSec));

    engine.start();
    clock.advance(120_000);
    assert.equal(engine.adjustTime(300), true);
    assert.equal(engine.getState().remainingMs, 780_000);
    assert.equal(engine.getState().durationMs, 900_000);
    assert.equal(engine.getState().endTimestamp, clock.current + 780_000);

    // Subtracting more than remaining when above 1 minute clamps safely to 60s.
    assert.equal(engine.adjustTime(-1000), true);
    assert.equal(engine.getState().remainingMs, 60_000);
    assert.equal(engine.getState().isRunning, true);

    engine.pause();
    assert.equal(engine.adjustTime(300), true);
    assert.equal(engine.getState().remainingMs, 360_000);
    assert.equal(engine.adjustTime(0), false);
    assert.equal(engine.adjustTime('bad'), false);
    assert.deepEqual(adjustments, [300, -720, 300]);
  });
});
