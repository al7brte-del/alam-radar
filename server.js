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
const CALL_STALE_MS = 5 * 60 * 1000;
const CHAT_STALE_MS = 6 * 60 * 60 * 1000;
const rooms = new Map();
const callRooms = new Map();
const chatRooms = new Map();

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

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8' };
const HTML_HEADERS = { 'Content-Type': 'text/html; charset=utf-8' };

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
  for (const [roomId, room] of callRooms.entries()) {
    if (now - room.updatedAt > CALL_STALE_MS) {
      callRooms.delete(roomId);
    }
  }
  for (const [roomId, room] of chatRooms.entries()) {
    if (now - room.updatedAt > CHAT_STALE_MS) {
      chatRooms.delete(roomId);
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

function normalizeSignalRoom(value) {
  const raw = String(value || '').trim();
  if (!raw || raw === '0000' || raw === 'live' || raw === 'default') {
    return 'live-0000';
  }
  if (/^[a-zA-Z0-9_-]{1,80}$/.test(raw)) {
    return raw;
  }
  return '';
}

function legalPage(title, bodyHtml) {
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} — عَلام</title>
  <style>
    :root { color-scheme: dark; }
    body {
      margin: 0;
      font-family: "Tajawal", "Segoe UI", Tahoma, sans-serif;
      background: #070B14;
      color: #F3F7FF;
      line-height: 1.8;
    }
    main {
      max-width: 760px;
      margin: 0 auto;
      padding: 28px 20px 64px;
    }
    h1 { color: #00E5FF; font-size: 1.8rem; margin-bottom: 8px; }
    h2 { color: #7AFFFF; font-size: 1.15rem; margin-top: 28px; }
    p, li { color: #D5E4F5; }
    a { color: #00E5FF; }
    .card {
      background: #0C1424;
      border: 1px solid #23415c;
      border-radius: 18px;
      padding: 18px 18px 8px;
    }
    .muted { color: #9BB0C9; }
  </style>
</head>
<body>
  <main>
    <p class="muted">عَلام — رادار الأصدقاء</p>
    <h1>${title}</h1>
    <div class="card">
      ${bodyHtml}
    </div>
  </main>
</body>
</html>`;
}

const PRIVACY_HTML = legalPage('سياسة الخصوصية', `
  <p>توضح هذه السياسة كيف يتعامل تطبيق عَلام — رادار الأصدقاء مع البيانات عند استخدام الرادار المباشر والمحادثات الخاصة واتصال الفيديو.</p>
  <h2>البيانات التي نستخدمها</h2>
  <ul>
    <li><strong>الكاميرا:</strong> لعرض رادار الواقع المعزّز، ومعاينة مكالمة الفيديو، والتقاط صورة الملف عند اختيارك.</li>
    <li><strong>الموقع:</strong> لإظهار الأصدقاء القريبين واتجاههم أثناء فتح الرادار. تُشارك إحداثيات الجلسة مؤقتاً مع المتصلين في الغرفة المشتركة، ولا تُحفظ في قاعدة بيانات دائمة.</li>
    <li><strong>الميكروفون:</strong> لصوت مكالمة الفيديو فقط أثناء المكالمة. لا نسجّل المكالمات ولا نحتفظ بالصوت على الخادم.</li>
    <li><strong>الصور والملف الشخصي:</strong> الاسم والمعرّف والنبذة وصورة العرض والغلاف تُحفظ محلياً على جهازك.</li>
    <li><strong>المحادثات وإشارات الاتصال:</strong> تُحفظ مؤقتاً في ذاكرة الخادم لتصل الرسالة أو المكالمة إلى الطرف الآخر، ثم تنتهي صلاحيتها تلقائياً.</li>
  </ul>
  <h2>ما لا نفعله</h2>
  <p>لا نبيع البيانات، ولا نستخدم وضع الجهة الحكومية إلا كمعاينة تجريبية ببيانات وهمية. لا يوجد ربط رسمي مع أي جهة حكومية.</p>
  <h2>حذف الحساب</h2>
  <p>يمكنك حذف الحساب من داخل التطبيق عبر الإعدادات ثم <strong>حذف الحساب نهائياً</strong>. يؤدي ذلك إلى مسح بيانات الملف والإعدادات والصور المحفوظة محلياً على جهازك وإعادتك إلى شاشة الدخول. لطلب مساعدة إضافية راسل الدعم على <a href="mailto:al3nzi662@hotmail.com">al3nzi662@hotmail.com</a>.</p>
  <h2>التواصل</h2>
  <p>للاستفسارات المتعلقة بالخصوصية: <a href="mailto:al3nzi662@hotmail.com">al3nzi662@hotmail.com</a>.</p>
  <p class="muted">آخر تحديث: 20 ديسمبر 2026</p>
`);

const TERMS_HTML = legalPage('الشروط والأحكام', `
  <p>باستخدامك تطبيق عَلام فإنك توافق على هذه الشروط.</p>
  <h2>طبيعة الخدمة</h2>
  <p>عَلام تطبيق لمساعدة الأصدقاء على إيجاد بعضهم في التجمعات عبر رادار الكاميرا والموقع. بعض الميزات، ومنها وضع الجهة الحكومية، تجريبية وتعرض بيانات وهمية للمعاينة فقط.</p>
  <h2>الاستخدام المقبول</h2>
  <ul>
    <li>استخدم الكاميرا والموقع والميكروفون فقط بعد موافقتك، ولغرض العثور على الأصدقاء أو إجراء مكالمة فيديو.</li>
    <li>لا تستخدم التطبيق لمضايقة الآخرين أو تتبعهم دون علمهم، ويمكنك حظر أي مستخدم من المحادثة أو قائمة المتابعة.</li>
    <li>أنت مسؤول عن المحتوى الذي ترسله في المحادثات الخاصة.</li>
  </ul>
  <h2>المكالمات والمحادثات</h2>
  <p>المحادثات واتصال الفيديو يعتمدان على اتصال الشبكة بين الأجهزة. قد تنقطع المكالمة إذا ضعف الاتصال أو رُفض إذن الكاميرا أو الميكروفون.</p>
  <h2>إنهاء الحساب</h2>
  <p>يمكنك التوقف عن استخدام التطبيق في أي وقت، أو حذف الحساب نهائياً من الإعدادات. حذف الحساب يمسح البيانات المحلية ويعيدك إلى شاشة الدخول.</p>
  <h2>الدعم</h2>
  <p>للدعم الفني أو ملاحظات الحساب: <a href="mailto:al3nzi662@hotmail.com">al3nzi662@hotmail.com</a>.</p>
  <p class="muted">آخر تحديث: 20 ديسمبر 2026</p>
`);

function callRoom(roomId) {
  const existing = callRooms.get(roomId);
  if (existing) {
    return existing;
  }
  const created = { seq: 0, updatedAt: Date.now(), messages: [] };
  callRooms.set(roomId, created);
  return created;
}

function chatRoom(roomId) {
  const existing = chatRooms.get(roomId);
  if (existing) {
    return existing;
  }
  const created = { updatedAt: Date.now(), messages: [] };
  chatRooms.set(roomId, created);
  return created;
}

async function handleApi(req, res, url) {
  if (req.method === 'OPTIONS') {
    send(res, 204, '');
    return true;
  }

  if (req.method === 'GET' && (url.pathname === '/privacy' || url.pathname === '/privacy/')) {
    send(res, 200, PRIVACY_HTML, HTML_HEADERS);
    return true;
  }
  if (req.method === 'GET' && (url.pathname === '/terms' || url.pathname === '/terms/')) {
    send(res, 200, TERMS_HTML, HTML_HEADERS);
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
        send(res, 400, { error: 'invalid room or user' }, JSON_HEADERS);
        return true;
      }
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        send(res, 400, { error: 'invalid coordinates' }, JSON_HEADERS);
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
      send(res, 200, { ok: true, roomCode, count: users.size }, JSON_HEADERS);
    } catch (error) {
      send(res, 400, { error: 'invalid json' }, JSON_HEADERS);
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
      JSON_HEADERS,
    );
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/call/signal') {
    try {
      const body = JSON.parse((await readBody(req)) || '{}');
      const roomId = normalizeSignalRoom(body.roomId);
      const peerId = String(body.peerId || '').trim().slice(0, 80);
      const type = String(body.type || '').trim();
      const allowed = new Set(['offer', 'answer', 'ice', 'ring', 'accept', 'hangup', 'reject']);
      if (!roomId || !peerId || !allowed.has(type)) {
        send(res, 400, { error: 'invalid signal' }, JSON_HEADERS);
        return true;
      }
      expireStale();
      const room = callRoom(roomId);
      room.seq += 1;
      room.updatedAt = Date.now();
      const message = {
        seq: room.seq,
        roomId,
        peerId,
        toPeer: String(body.toPeer || '').trim().slice(0, 80),
        type,
        displayName: String(body.displayName || 'صديق').slice(0, 40),
        targetName: String(body.targetName || '').slice(0, 40),
        payload: body.payload == null ? null : body.payload,
        createdAt: room.updatedAt,
      };
      room.messages.push(message);
      if (room.messages.length > 400) {
        room.messages.splice(0, room.messages.length - 400);
      }
      send(res, 200, { ok: true, roomId, seq: message.seq }, JSON_HEADERS);
    } catch (error) {
      send(res, 400, { error: 'invalid json' }, JSON_HEADERS);
    }
    return true;
  }

  const callMatch = url.pathname.match(/^\/api\/call\/signal\/([^/]+)$/);
  if (req.method === 'GET' && callMatch) {
    expireStale();
    const roomId = normalizeSignalRoom(decodeURIComponent(callMatch[1]));
    const since = Number(url.searchParams.get('since') || 0);
    const forPeer = String(url.searchParams.get('forPeer') || '').trim();
    if (!roomId || !forPeer) {
      send(res, 400, { error: 'invalid room or peer' }, JSON_HEADERS);
      return true;
    }
    const room = callRooms.get(roomId);
    const messages = !room
      ? []
      : room.messages.filter((message) => {
          if (message.seq <= since) {
            return false;
          }
          if (message.peerId === forPeer) {
            return false;
          }
          if (message.toPeer && message.toPeer !== forPeer) {
            return false;
          }
          return true;
        });
    send(res, 200, {
      roomId,
      seq: room ? room.seq : 0,
      messages,
    }, JSON_HEADERS);
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/chat/messages') {
    try {
      const body = JSON.parse((await readBody(req)) || '{}');
      const roomId = normalizeSignalRoom(body.roomId);
      const senderId = String(body.senderId || '').trim().slice(0, 80);
      const text = String(body.text || '').trim().slice(0, 1000);
      if (!roomId || !senderId || !text) {
        send(res, 400, { error: 'invalid message' }, JSON_HEADERS);
        return true;
      }
      expireStale();
      const room = chatRoom(roomId);
      room.updatedAt = Date.now();
      const message = {
        id: String(body.clientId || `c${room.updatedAt}-${room.messages.length + 1}`).slice(0, 80),
        roomId,
        senderId,
        senderName: String(body.senderName || 'صديق').slice(0, 40),
        text,
        ts: room.updatedAt,
      };
      room.messages.push(message);
      if (room.messages.length > 300) {
        room.messages.splice(0, room.messages.length - 300);
      }
      send(res, 200, { ok: true, message }, JSON_HEADERS);
    } catch (error) {
      send(res, 400, { error: 'invalid json' }, JSON_HEADERS);
    }
    return true;
  }

  const chatMatch = url.pathname.match(/^\/api\/chat\/messages\/([^/]+)$/);
  if (req.method === 'GET' && chatMatch) {
    expireStale();
    const roomId = normalizeSignalRoom(decodeURIComponent(chatMatch[1]));
    const since = Number(url.searchParams.get('since') || 0);
    if (!roomId) {
      send(res, 400, { error: 'invalid room' }, JSON_HEADERS);
      return true;
    }
    const room = chatRooms.get(roomId);
    const messages = !room
      ? []
      : room.messages.filter((message) => message.ts > since);
    send(res, 200, { roomId, messages }, JSON_HEADERS);
    return true;
  }

  if (url.pathname.startsWith('/api/')) {
    send(res, 404, { error: 'not found' }, JSON_HEADERS);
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
