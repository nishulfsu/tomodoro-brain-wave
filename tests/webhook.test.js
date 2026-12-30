import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_TIMEOUT_MS,
  isValidWebhookUrl,
  buildCompletionPayload,
  sendCompletionWebhook,
} from '../js/webhook.js';

const VALID_URL = 'https://example.dev/hooks/tomodoro';

function createResponse({ ok = true, status = ok ? 200 : 500, statusText = '' } = {}) {
  return { ok, status, statusText };
}

function recordingFetch(result) {
  const calls = [];
  const fetchImpl = (url, init) => {
    calls.push({ url, init });
    return typeof result === 'function' ? result(url, init) : Promise.resolve(result);
  };
  return { fetchImpl, calls };
}

function deferredFetch() {
  const calls = [];
  let settle;
  const gate = new Promise((resolve) => {
    settle = resolve;
  });
  const fetchImpl = (url, init) => {
    calls.push({ url, init });
    return gate;
  };
  return { fetchImpl, calls, settle };
}

test('module exports the contract surface', () => {
  assert.equal(typeof DEFAULT_TIMEOUT_MS, 'number');
  assert.ok(DEFAULT_TIMEOUT_MS > 0);
  assert.equal(typeof isValidWebhookUrl, 'function');
  assert.equal(typeof buildCompletionPayload, 'function');
  assert.equal(typeof sendCompletionWebhook, 'function');
});

test('isValidWebhookUrl accepts http and https URLs only', () => {
  assert.equal(isValidWebhookUrl(VALID_URL), true);
  assert.equal(isValidWebhookUrl('http://localhost:8080/hook'), true);
  assert.equal(isValidWebhookUrl('  https://example.dev/hook?a=1  '), true);

  assert.equal(isValidWebhookUrl(''), false);
  assert.equal(isValidWebhookUrl('   '), false);
  assert.equal(isValidWebhookUrl('ftp://example.dev/hook'), false);
  assert.equal(isValidWebhookUrl('file:///tmp/hook'), false);
  assert.equal(isValidWebhookUrl('javascript:alert(1)'), false);
  assert.equal(isValidWebhookUrl('data:text/plain,hi'), false);
  assert.equal(isValidWebhookUrl('example.dev/hook'), false);
  assert.equal(isValidWebhookUrl('/relative/hook'), false);
  assert.equal(isValidWebhookUrl('not a url'), false);
  assert.equal(isValidWebhookUrl(null), false);
  assert.equal(isValidWebhookUrl(undefined), false);
  assert.equal(isValidWebhookUrl(42), false);
  assert.equal(isValidWebhookUrl({ url: VALID_URL }), false);
});

test('buildCompletionPayload emits exactly the contract keys', () => {
  const payload = buildCompletionPayload({
    mode: 'focus',
    task: 'Write spec',
    durationSec: 1500,
    completedAt: '2026-01-01T06:00:00.000Z',
  });

  assert.deepEqual(Object.keys(payload), ['event', 'mode', 'task', 'durationSec', 'completedAt']);
  assert.deepEqual(payload, {
    event: 'session_complete',
    mode: 'focus',
    task: 'Write spec',
    durationSec: 1500,
    completedAt: '2026-01-01T06:00:00.000Z',
  });
});

test('buildCompletionPayload fills safe defaults', () => {
  const payload = buildCompletionPayload({ mode: ' short ', durationSec: 299.6 });
  assert.equal(payload.event, 'session_complete');
  assert.equal(payload.mode, 'short');
  assert.equal(payload.task, '');
  assert.equal(payload.durationSec, 300);
  assert.ok(!Number.isNaN(Date.parse(payload.completedAt)));

  assert.deepEqual(Object.keys(buildCompletionPayload()), [
    'event',
    'mode',
    'task',
    'durationSec',
    'completedAt',
  ]);
  assert.equal(buildCompletionPayload(null).mode, 'focus');
  assert.equal(buildCompletionPayload({ durationSec: 'nope' }).durationSec, 0);
});

test('successful delivery reports ok with the response status', async () => {
  const { fetchImpl, calls } = recordingFetch(createResponse({ status: 204 }));
  const payload = buildCompletionPayload({ mode: 'focus', durationSec: 1500 });

  const result = await sendCompletionWebhook(VALID_URL, payload, { fetchImpl });

  assert.deepEqual(result, { ok: true, status: 204 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, VALID_URL);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[0].init.body), payload);
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  assert.equal(calls[0].init.signal.aborted, false);
});

test('an empty or invalid URL is skipped without calling fetch', async () => {
  for (const url of ['', '   ', 'ftp://example.dev/hook', 'example.dev/hook', null, undefined]) {
    const { fetchImpl, calls } = recordingFetch(createResponse());
    const result = await sendCompletionWebhook(url, buildCompletionPayload(), { fetchImpl });

    assert.equal(result.ok, false, `expected skip for ${String(url)}`);
    assert.equal(result.skipped, true);
    assert.equal(result.status, null);
    assert.equal(result.error, 'invalid-url');
    assert.equal(calls.length, 0);
  }
});

test('an unserializable payload is reported without throwing', async () => {
  const { fetchImpl, calls } = recordingFetch(createResponse());
  const circular = { event: 'session_complete' };
  circular.self = circular;

  const result = await sendCompletionWebhook(VALID_URL, circular, { fetchImpl });

  assert.equal(result.ok, false);
  assert.equal(result.error, 'payload-unserializable');
  assert.equal(calls.length, 0);
});

test('a missing fetch implementation is reported as a failure', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = undefined;
  try {
    const result = await sendCompletionWebhook(VALID_URL, buildCompletionPayload(), {
      fetchImpl: null,
    });
    assert.equal(result.ok, false);
    assert.equal(result.error, 'fetch-unavailable');
  } finally {
    globalThis.fetch = original;
  }
});

test('a network failure resolves with ok false', async () => {
  const { fetchImpl } = recordingFetch(() => Promise.reject(new Error('Failed to fetch')));
  const result = await sendCompletionWebhook(VALID_URL, buildCompletionPayload(), { fetchImpl });

  assert.equal(result.ok, false);
  assert.equal(result.status, null);
  assert.equal(result.skipped, undefined);
  assert.match(result.error, /Failed to fetch/);
});

test('a non-2xx response is reported with its status', async () => {
  const { fetchImpl } = recordingFetch(createResponse({ ok: false, status: 500 }));
  const result = await sendCompletionWebhook(VALID_URL, buildCompletionPayload(), { fetchImpl });

  assert.deepEqual(result, { ok: false, status: 500, error: 'http-500' });
});

test('a hanging request is cut off by the timeout race', async () => {
  const { fetchImpl, calls } = deferredFetch();
  const started = Date.now();

  const result = await sendCompletionWebhook(VALID_URL, buildCompletionPayload(), {
    fetchImpl,
    timeoutMs: 25,
  });
  const elapsed = Date.now() - started;

  assert.equal(result.ok, false);
  assert.equal(result.status, null);
  assert.equal(result.error, 'timeout');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.signal.aborted, true);
  assert.ok(elapsed < 2000, `timeout should not block, took ${elapsed}ms`);
});

test('a fetch that honours the abort signal still resolves promptly', async () => {
  const fetchImpl = (url, init) =>
    new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        reject(new DOMException('This operation was aborted', 'AbortError'));
      });
    });

  const result = await sendCompletionWebhook(VALID_URL, buildCompletionPayload(), {
    fetchImpl,
    timeoutMs: 20,
  });

  assert.equal(result.ok, false);
  assert.equal(result.status, null);
  assert.match(result.error, /aborted/i);
});

test('an invalid timeoutMs falls back to the default', async () => {
  const { fetchImpl, calls } = recordingFetch(createResponse());
  const result = await sendCompletionWebhook(VALID_URL, buildCompletionPayload(), {
    fetchImpl,
    timeoutMs: -5,
  });

  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
});

test('a non-object payload is normalized before sending', async () => {
  const { fetchImpl, calls } = recordingFetch(createResponse());
  await sendCompletionWebhook(VALID_URL, { mode: 'focus', durationSec: 60 }, { fetchImpl });
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');

  const second = recordingFetch(createResponse());
  await sendCompletionWebhook(VALID_URL, null, { fetchImpl: second.fetchImpl });
  const body = JSON.parse(second.calls[0].init.body);
  assert.equal(body.event, 'session_complete');
  assert.deepEqual(Object.keys(body), ['event', 'mode', 'task', 'durationSec', 'completedAt']);
});

test('repeated failures never reject', async () => {
  const outcomes = [
    () => Promise.reject(new Error('boom')),
    createResponse({ ok: false, status: 404 }),
    createResponse(),
  ];
  for (const outcome of outcomes) {
    const { fetchImpl } = recordingFetch(outcome);
    const result = await sendCompletionWebhook(VALID_URL, buildCompletionPayload(), { fetchImpl });
    assert.equal(typeof result.ok, 'boolean');
    assert.ok(result.status === null || typeof result.status === 'number');
    assert.equal(result.skipped, undefined);
  }
});