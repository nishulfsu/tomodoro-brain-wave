import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SYNC_CHANNEL_NAME,
  isValidSyncUrl,
  mergeAppStates,
  TabSync,
  syncWithRemote,
} from '../js/sync.js';

test('isValidSyncUrl accepts http, https, and relative /api paths only', () => {
  assert.equal(isValidSyncUrl('/api/sync'), true);
  assert.equal(isValidSyncUrl('http://192.168.1.10:8471/api/sync'), true);
  assert.equal(isValidSyncUrl('https://focus.local/api/sync'), true);
  assert.equal(isValidSyncUrl('//evil.example/sync'), false);
  assert.equal(isValidSyncUrl('ftp://server/sync'), false);
  assert.equal(isValidSyncUrl('javascript:alert(1)'), false);
  assert.equal(isValidSyncUrl(''), false);
  assert.equal(isValidSyncUrl(null), false);
});

test('mergeAppStates unions sessions without duplicates and keeps newest task updates', () => {
  const local = {
    version: 2,
    updatedAt: '2026-01-02T10:00:00.000Z',
    settings: { focusSec: 1500, syncUrl: '/api/sync', syncToken: 'secret', theme: 'dark' },
    tasks: [
      { id: 't1', name: 'Old name', completed: false, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T01:00:00.000Z' },
      { id: 't2', name: 'Local only', completed: false, createdAt: '2026-01-02T00:00:00.000Z' },
    ],
    sessions: [
      { id: 's1', cycleId: 'c1', mode: 'focus', durationSec: 1500, completedAt: '2026-01-01T09:00:00.000Z' },
    ],
    ui: { selectedTaskId: 't2' },
  };
  const remote = {
    version: 2,
    updatedAt: '2026-01-02T12:00:00.000Z',
    settings: { focusSec: 1800, syncUrl: '', syncToken: '', theme: 'light' },
    tasks: [
      { id: 't1', name: 'Updated on phone', completed: true, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T11:00:00.000Z' },
      { id: 't3', name: 'Remote only', completed: false, createdAt: '2026-01-02T05:00:00.000Z' },
    ],
    sessions: [
      { id: 's1-copy', cycleId: 'c1', mode: 'focus', durationSec: 1500, completedAt: '2026-01-01T09:00:00.000Z' },
      { id: 's2', cycleId: 'c2', mode: 'focus', durationSec: 1800, completedAt: '2026-01-02T11:30:00.000Z' },
    ],
    ui: { selectedTaskId: 't3' },
  };

  const merged = mergeAppStates(local, remote);
  assert.equal(merged.sessions.length, 2);
  assert.deepEqual(merged.sessions.map((s) => s.cycleId), ['c1', 'c2']);
  assert.equal(merged.tasks.length, 3);
  assert.equal(merged.tasks.find((t) => t.id === 't1').name, 'Updated on phone');
  assert.equal(merged.tasks.find((t) => t.id === 't1').completed, true);
  assert.equal(merged.settings.focusSec, 1800);
  assert.equal(merged.settings.theme, 'light');
  assert.equal(merged.settings.syncUrl, '/api/sync', 'local syncUrl preserved');
  assert.equal(merged.settings.syncToken, 'secret', 'local syncToken preserved');
  assert.equal(merged.ui.selectedTaskId, 't2');
});

test('TabSync broadcasts to peers and ignores its own messages', () => {
  const listeners = new Set();
  const makeChannel = (name) => {
    assert.equal(name, SYNC_CHANNEL_NAME);
    const channel = {
      _handler: null,
      addEventListener(type, fn) {
        if (type === 'message') {
          this._handler = fn;
          listeners.add(fn);
        }
      },
      removeEventListener(type, fn) {
        if (type === 'message') listeners.delete(fn);
      },
      postMessage(data) {
        for (const fn of listeners) fn({ data });
      },
      close() {
        if (this._handler) listeners.delete(this._handler);
      },
    };
    return channel;
  };

  const seenA = [];
  const seenB = [];
  const a = new TabSync({ tabId: 'tab-a', channelFactory: makeChannel, onMessage: (m) => seenA.push(m) });
  const b = new TabSync({ tabId: 'tab-b', channelFactory: makeChannel, onMessage: (m) => seenB.push(m) });

  assert.equal(a.isSupported, true);
  assert.equal(a.broadcast('state-sync', { seq: 1 }), true);
  assert.equal(seenA.length, 0);
  assert.equal(seenB.length, 1);
  assert.equal(seenB[0].payload.seq, 1);

  a.close();
  b.close();
  assert.equal(a.broadcast('state-sync', { seq: 2 }), false);
});

test('syncWithRemote merges remote state, strips credentials on PUT, and handles errors silently', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    if (init.method === 'GET') {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            version: 2,
            updatedAt: '2026-01-02T12:00:00.000Z',
            settings: { focusSec: 1800 },
            tasks: [{ id: 'remote-1', name: 'Remote Task', completed: false, createdAt: '2026-01-02T00:00:00.000Z' }],
            sessions: [{ id: 'rs1', cycleId: 'rc1', mode: 'focus', durationSec: 1500, completedAt: '2026-01-02T10:00:00.000Z' }],
          };
        },
      };
    }
    return { ok: true, status: 200 };
  };

  const local = {
    version: 2,
    updatedAt: '2026-01-01T00:00:00.000Z',
    settings: { focusSec: 1500, syncUrl: '/api/sync', syncToken: 'top-secret' },
    tasks: [],
    sessions: [],
    ui: { selectedTaskId: null },
  };

  const result = await syncWithRemote('/api/sync', local, {
    token: 'top-secret',
    fetchImpl: fakeFetch,
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers.Authorization, 'Bearer top-secret');
  const sentBody = JSON.parse(calls[1].body);
  assert.equal(sentBody.settings.syncToken, '', 'syncToken is never uploaded to server');
  assert.equal(sentBody.settings.syncUrl, '', 'syncUrl is never uploaded to server');
  assert.equal(result.state.tasks.length, 1);

  const failed = await syncWithRemote('/api/sync', local, {
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED');
    },
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.error, 'ECONNREFUSED');
});
