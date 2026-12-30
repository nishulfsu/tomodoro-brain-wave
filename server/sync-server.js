/**
 * Optional zero-dependency LAN sync sidecar for Tomodoro — Brainwave Edition.
 *
 * Stores a single merged JSON state document on disk (`DATA_FILE`) so multiple
 * devices on your local network can share tasks, settings, and session history
 * while keeping localStorage as the offline-first primary store.
 *
 * Usage:
 *   PORT=8471 DATA_FILE=./tomodoro-sync.json node server/sync-server.js
 *   SYNC_TOKEN=my-secret PORT=8471 node server/sync-server.js
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';

const PORT = Number(process.env.PORT) || 8471;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_FILE = process.env.DATA_FILE || path.resolve(process.cwd(), 'data', 'tomodoro-sync.json');
const SYNC_TOKEN = (process.env.SYNC_TOKEN || '').trim();
const MAX_BODY_BYTES = 2 * 1024 * 1024;

function sendJson(res, status, body) {
  const payload = body === null ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(payload);
}

function isAuthorized(req) {
  if (!SYNC_TOKEN) return true;
  const header = String(req.headers.authorization || '').trim();
  return header === `Bearer ${SYNC_TOKEN}`;
}

async function readStoredState() {
  try {
    const raw = await fs.readFile(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
}

async function writeStoredState(data) {
  const dir = path.dirname(DATA_FILE);
  await fs.mkdir(dir, { recursive: true });
  const tempFile = `${DATA_FILE}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tempFile, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tempFile, DATA_FILE);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('payload-too-large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');

  if (req.method === 'OPTIONS') {
    sendJson(res, 204, null);
    return;
  }

  if (url.pathname === '/health') {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (url.pathname !== '/api/sync') {
    sendJson(res, 404, { error: 'not-found' });
    return;
  }

  if (!isAuthorized(req)) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }

  try {
    if (req.method === 'GET') {
      const state = await readStoredState();
      if (!state) {
        sendJson(res, 404, { error: 'empty' });
        return;
      }
      sendJson(res, 200, state);
      return;
    }

    if (req.method === 'PUT') {
      const raw = await readBody(req);
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        sendJson(res, 400, { error: 'invalid-json' });
        return;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        sendJson(res, 400, { error: 'invalid-state' });
        return;
      }
      await writeStoredState(parsed);
      sendJson(res, 200, { ok: true, updatedAt: parsed.updatedAt || new Date().toISOString() });
      return;
    }

    sendJson(res, 405, { error: 'method-not-allowed' });
  } catch (error) {
    const status = error && error.message === 'payload-too-large' ? 413 : 500;
    sendJson(res, status, { error: error?.message || 'internal-error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Tomodoro sync server listening on http://${HOST}:${PORT}/api/sync (file: ${DATA_FILE})`);
});
