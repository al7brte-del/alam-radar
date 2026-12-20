'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';
const WEB_ROOT = fs.existsSync(path.join(__dirname, 'build', 'web', 'index.html'))
  ? path.join(__dirname, 'build', 'web')
  : __dirname;
const STALE_MS = 60 * 1000;
const rooms = new Map();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function send(res, status, body, headers) {
  const payload = typeof body === 'string' || Buffer.isBuffer(body)
    ? body
    : JSON.stringify(body);
  res.writeHead(status, {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'content-type',
    ...(headers || {}),
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function expireStale() {
  const now = Date.now();
  for (const [code, users] of rooms.entries()) {
    for (const [userId, user] of users.entries()) {
      if (now - user.updatedAt > STALE_MS) {
        users.delete(userId);
      }
    }
    if (users.size === 0) {
      rooms.delete(code);
    }
  }
}

function normalizeRoom(value) {
  return String(value || '')
    .trim()
    .replace(/[^\d\u0660-\u0669]/g, '')
    .replace(/[\u0660-\u0669]/g, (digit) =>
      String(digit.charCodeAt(0) - 0x0660),
    );
}

async function handleApi(req, res, url) {
  if (req.method === 'OPTIONS') {
    send(res, 204, '');
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/location') {
    try {
      const body = JSON.parse((await readBody(req)) || '{}');
      const roomCode = normalizeRoom(body.roomCode);
      const userId = String(body.userId || '').trim();
      const lat = Number(body.lat);
      const lng = Number(body.lng);
      if (!roomCode || roomCode.length < 4 || roomCode.length > 6 || !userId) {
        send(res, 400, { error: 'invalid room or user' }, {
          'Content-Type': 'application/json; charset=utf-8',
        });
        return true;
      }
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        send(res, 400, { error: 'invalid coordinates' }, {
          'Content-Type': 'application/json; charset=utf-8',
        });
        return true;
      }
      expireStale();
      const users = rooms.get(roomCode) || new Map();
      users.set(userId, {
        userId,
        displayName: String(body.displayName || 'صديق').slice(0, 40),
        lat,
        lng,
        accuracy: Number(body.accuracy) || 0,
        heading: Number(body.heading) || 0,
        updatedAt: Date.now(),
      });
      rooms.set(roomCode, users);
      send(res, 200, { ok: true, roomCode, count: users.size }, {
        'Content-Type': 'application/json; charset=utf-8',
      });
    } catch (error) {
      send(res, 400, { error: 'invalid json' }, {
        'Content-Type': 'application/json; charset=utf-8',
      });
    }
    return true;
  }

  const roomMatch = url.pathname.match(/^\/api\/room\/([^/]+)$/);
  if (req.method === 'GET' && roomMatch) {
    expireStale();
    const roomCode = normalizeRoom(decodeURIComponent(roomMatch[1]));
    const users = rooms.get(roomCode) || new Map();
    send(
      res,
      200,
      {
        roomCode,
        friends: Array.from(users.values()),
      },
      { 'Content-Type': 'application/json; charset=utf-8' },
    );
    return true;
  }

  if (url.pathname.startsWith('/api/')) {
    send(res, 404, { error: 'not found' }, {
      'Content-Type': 'application/json; charset=utf-8',
    });
    return true;
  }

  return false;
}

function safeFile(urlPath) {
  const decoded = decodeURIComponent(urlPath.split('?')[0]);
  const relative = decoded === '/' ? '/index.html' : decoded;
  const resolved = path.normalize(path.join(WEB_ROOT, relative));
  if (!resolved.startsWith(WEB_ROOT)) {
    return null;
  }
  return resolved;
}

function serveStatic(req, res, url) {
  let filePath = safeFile(url.pathname);
  if (!filePath) {
    send(res, 403, 'forbidden', { 'Content-Type': 'text/plain; charset=utf-8' });
    return;
  }
  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      filePath = path.join(WEB_ROOT, 'index.html');
    }
    fs.readFile(filePath, (readErr, data) => {
      if (readErr) {
        send(res, 404, 'not found', { 'Content-Type': 'text/plain; charset=utf-8' });
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      send(res, 200, data, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=60',
      });
    });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const handled = await handleApi(req, res, url);
  if (!handled) {
    serveStatic(req, res, url);
  }
});

setInterval(expireStale, 15000).unref();

server.listen(PORT, HOST, () => {
  console.log(`alam-radar listening on http://${HOST}:${PORT}`);
});
