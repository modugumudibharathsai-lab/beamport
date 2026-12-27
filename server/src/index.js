'use strict';

const http = require('http');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const { WebSocketServer, WebSocket } = require('ws');
const {
  rewriteHtml,
  rewriteCss,
  rewriteJs,
  rewriteLocation,
  rewriteCookie,
} = require('./rewrite');
const { renderStatusPage, renderGatePage, renderDeviceFramePage, renderSnapshotPage } = require('./pages');

const PORT = Number(process.env.PORT) || 4000;
const MAX_TUNNELS = 200;
const MAX_TUNNELS_PER_IP = 8;
const MAX_BODY = 10 * 1024 * 1024;
const MAX_REWRITE_BYTES = 2 * 1024 * 1024;
const MAX_PENDING_PER_TUNNEL = 16;
const MAX_INFLIGHT = 64;
const MAX_WS_PER_TUNNEL = 16;
const MAX_EARLY_WS_FRAMES = 32;
const MAX_EARLY_WS_BYTES = 256 * 1024;
const REQUEST_TIMEOUT_MS = 30000;
const STREAM_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
const HEARTBEAT_MS = 25000;
const MAX_TTL_SECONDS = 24 * 60 * 60;
const EXPIRED_MEMORY_MS = 15 * 60 * 1000;
const MAX_TOKEN_LEN = 128;
const MAX_LABEL_LEN = 80;
const AUTH_COOKIE = 'beamport_access';
const PRESENTER_COOKIE = 'beamport_presenter';
const UNLOCK_PATH = '/.beamport/unlock';
const STATUS_PATH = '/.beamport/status';
const FOLLOW_PATH = '/.beamport/follow';
const FOLLOW_EVENTS_PATH = '/.beamport/follow/events';
const MAX_FOLLOW_SUBS = 50;
const SNAPSHOT_TTL_MS = 10 * 60 * 1000;
const MAX_SNAPSHOTS = 40;
const MAX_SNAPSHOT_HTML = 192 * 1024;
const MAX_SNAPSHOT_CSS = 64 * 1024;
const MAX_CSS_FILES = 2;
const AUTH_MAX_FAILS = 5;
const AUTH_WINDOW_MS = 5 * 60 * 1000;
const AUTH_LOCK_MS = 15 * 60 * 1000;
const VISITOR_WINDOW_MS = 2 * 60 * 1000;
const MAX_VISITORS_TRACKED = 500;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const ID_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

const tunnels = new Map();
const expiredTunnels = new Map();
const authFailures = new Map();
const offlineSnapshots = new Map();
let inflight = 0;

const httpLimiter = createLimiter(300, 60_000);
const wsLimiter = createLimiter(30, 60_000);

function createLimiter(limit, windowMs) {
  const hits = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of hits) {
      if (now >= bucket.reset) hits.delete(key);
    }
  }, windowMs);
  if (typeof timer.unref === 'function') timer.unref();

  return (key) => {
    const now = Date.now();
    const bucket = hits.get(key);
    if (!bucket || now >= bucket.reset) {
      hits.set(key, { count: 1, reset: now + windowMs });
      return true;
    }
    bucket.count += 1;
    return bucket.count <= limit;
  };
}

// Periodic cleanup of expired tombstones and stale auth lockout records.
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [id, until] of expiredTunnels) {
    if (now >= until) expiredTunnels.delete(id);
  }
  for (const [id, snap] of offlineSnapshots) {
    if (now >= snap.expiresAt) offlineSnapshots.delete(id);
  }
  for (const [key, entry] of authFailures) {
    if (entry.lockedUntil && now >= entry.lockedUntil) authFailures.delete(key);
    else if (!entry.lockedUntil && now >= entry.reset) authFailures.delete(key);
  }
  for (const tunnel of tunnels.values()) {
    pruneVisitors(tunnel, now);
  }
}, 60_000);
if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

function authKey(tunnelId, ip) {
  return `${tunnelId}:${ip}`;
}

function getAuthLockMinutes(tunnelId, ip) {
  const entry = authFailures.get(authKey(tunnelId, ip));
  if (!entry || !entry.lockedUntil) return 0;
  const remaining = entry.lockedUntil - Date.now();
  if (remaining <= 0) {
    authFailures.delete(authKey(tunnelId, ip));
    return 0;
  }
  return Math.max(1, Math.ceil(remaining / 60_000));
}

function recordAuthFailure(tunnelId, ip) {
  if (authFailures.size > 5000) {
    const oldest = authFailures.keys().next().value;
    if (oldest) authFailures.delete(oldest);
  }
  const key = authKey(tunnelId, ip);
  const now = Date.now();
  const entry = authFailures.get(key);
  if (!entry || (!entry.lockedUntil && now >= entry.reset)) {
    authFailures.set(key, { count: 1, reset: now + AUTH_WINDOW_MS, lockedUntil: 0 });
    return 0;
  }
  entry.count += 1;
  if (entry.count >= AUTH_MAX_FAILS) {
    entry.lockedUntil = now + AUTH_LOCK_MS;
    return Math.ceil(AUTH_LOCK_MS / 60_000);
  }
  return 0;
}

function clearAuthFailure(tunnelId, ip) {
  authFailures.delete(authKey(tunnelId, ip));
}

function pruneVisitors(tunnel, now = Date.now()) {
  let changed = false;
  for (const [vid, lastSeen] of tunnel.visitors) {
    if (now - lastSeen > VISITOR_WINDOW_MS) {
      tunnel.visitors.delete(vid);
      changed = true;
    }
  }
  if (changed) emitVisitorStats(tunnel);
}

function trackVisitor(tunnel, req) {
  const ip = req.ip || peerIp(req);
  const ua = String(req.headers['user-agent'] || '');
  const vid = crypto.createHash('sha256').update(`${ip}|${ua}`).digest('hex').slice(0, 12);
  const now = Date.now();
  const existed = tunnel.visitors.has(vid);
  tunnel.visitors.set(vid, now);
  if (tunnel.visitors.size > MAX_VISITORS_TRACKED) {
    const oldest = tunnel.visitors.keys().next().value;
    if (oldest) tunnel.visitors.delete(oldest);
  }
  if (!existed) emitVisitorStats(tunnel);
}

function emitVisitorStats(tunnel) {
  const count = tunnel.visitors.size;
  if (count === tunnel.lastSentVisitors) return;
  const now = Date.now();
  if (now - tunnel.lastVisitorPush < 1500) return;
  tunnel.lastSentVisitors = count;
  tunnel.lastVisitorPush = now;
  sendJson(tunnel.ws, { type: 'visitor_stats', activeVisitors: count });
}

function peerIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) {
    const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
    const parts = String(raw).split(',').map((part) => part.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return req.socket?.remoteAddress || 'unknown';
}

function generateId() {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.randomBytes(6);
  let id = '';
  for (const byte of bytes) id += alphabet[byte % alphabet.length];
  return id;
}

function allocateId() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = generateId();
    if (!tunnels.has(id)) return id;
  }
  return null;
}

function tunnelsForIp(ip) {
  let count = 0;
  for (const tunnel of tunnels.values()) {
    if (tunnel.ip === ip) count += 1;
  }
  return count;
}

function splitTunnelPath(originalUrl) {
  const queryIndex = originalUrl.indexOf('?');
  const pathname = queryIndex === -1 ? originalUrl : originalUrl.slice(0, queryIndex);
  const query = queryIndex === -1 ? '' : originalUrl.slice(queryIndex + 1);
  const match = pathname.match(/^\/t\/([A-Za-z0-9-]+)(\/.*)?$/);
  if (!match) return null;
  return {
    tunnelId: match[1].toLowerCase(),
    hasTrailingPath: Boolean(match[2] && match[2].length),
    path: match[2] && match[2].length ? match[2] : '/',
    query,
  };
}

function hashToken(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

function tokenMatches(candidate, expectedHash) {
  if (!candidate || !expectedHash) return false;
  const actualHash = hashToken(candidate);
  return actualHash.length === expectedHash.length && crypto.timingSafeEqual(actualHash, expectedHash);
}

function cookieMatches(cookieToken, expectedHex) {
  if (typeof cookieToken !== 'string' || !expectedHex) return false;
  if (cookieToken.length !== expectedHex.length) return false;
  return crypto.timingSafeEqual(Buffer.from(cookieToken), Buffer.from(expectedHex));
}

function parseCookies(header) {
  const cookies = {};
  if (!header) return cookies;
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

function stripCookie(header, name) {
  if (!header) return '';
  return String(header)
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part && !part.startsWith(`${name}=`))
    .join('; ');
}

function wantsHtml(req) {
  const accept = String(req.headers.accept || '').toLowerCase();
  return accept.includes('text/html');
}

function isHttpsRequest(req) {
  const protoHeader = req.headers['x-forwarded-proto'];
  if (protoHeader) {
    const proto = String(Array.isArray(protoHeader) ? protoHeader[0] : protoHeader).split(',')[0].trim().toLowerCase();
    return proto === 'https';
  }
  return req.protocol === 'https' || Boolean(req.socket?.encrypted);
}

function saveSnapshot(tunnelId, entry) {
  if (offlineSnapshots.size >= MAX_SNAPSHOTS && !offlineSnapshots.has(tunnelId)) {
    const oldest = offlineSnapshots.keys().next().value;
    if (oldest) offlineSnapshots.delete(oldest);
  }
  offlineSnapshots.set(tunnelId, entry);
}

function buildSnapshotHtml(snap) {
  let html = snap.html;
  if (snap.css && snap.css.size) {
    for (const [cssPath, cssText] of snap.css) {
      const escapedPath = cssPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const linkRe = new RegExp(`<link\\b[^>]*href=["']${escapedPath}(?:\\?[^"']*)?["'][^>]*>`, 'i');
      if (linkRe.test(html)) {
        html = html.replace(linkRe, () => `<style>${cssText.replace(/<\/style/gi, '<\\/style')}</style>`);
      }
    }
  }
  return html;
}

function broadcastFollow(tunnel, state) {
  const payload = `event: follow\ndata: ${JSON.stringify(state)}\n\n`;
  for (const sub of tunnel.followSubs) {
    try { sub.write(payload); } catch { tunnel.followSubs.delete(sub); }
  }
}

function isPresenterRequest(req, tunnel) {
  if (!tunnel || !tunnel.presenterHashHex) return false;
  const cookies = parseCookies(req.headers.cookie);
  return cookieMatches(cookies[PRESENTER_COOKIE], tunnel.presenterHashHex);
}

function cookieHeader(name, value, tunnelId, secure) {
  const flags = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=/t/${tunnelId}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (secure) flags.push('Secure');
  return flags.join('; ');
}

function authCookieHeader(tunnelId, hashHex, secure) {
  return cookieHeader(AUTH_COOKIE, hashHex, tunnelId, secure);
}

function sendJson(ws, obj) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(obj));
    return true;
  } catch {
    return false;
  }
}

function sendStatus(req, res, status, opts) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (wantsHtml(req)) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(status).type('html').send(renderStatusPage(opts));
    return;
  }
  res.status(status).json({ error: opts.jsonError || opts.heading, ...(opts.extra || {}) });
}

function publicBase(req) {
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto = String(Array.isArray(protoHeader) ? protoHeader[0] : protoHeader || 'http').split(',')[0].trim();
  const hostHeader = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
  const host = String(Array.isArray(hostHeader) ? hostHeader[0] : hostHeader).split(',')[0].trim();
  return `${proto}://${host}`;
}

function rejectSocket(ws, code, message) {
  const payload = JSON.stringify({ type: 'error', message });
  const kill = setTimeout(() => {
    try { ws.terminate(); } catch { /* already gone */ }
  }, 1000);
  if (typeof kill.unref === 'function') kill.unref();
  try {
    ws.send(payload, () => {
      clearTimeout(kill);
      try { ws.close(code, message.slice(0, 120)); } catch { /* ignore */ }
    });
  } catch {
    clearTimeout(kill);
    try { ws.close(code, message.slice(0, 120)); } catch { /* ignore */ }
  }
}

function startHeartbeat(ws) {
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });
  const timer = setInterval(() => {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (!ws.isAlive) {
      ws.terminate();
      return;
    }
    ws.isAlive = false;
    try {
      ws.ping();
    } catch {
      ws.terminate();
    }
  }, HEARTBEAT_MS);
  if (typeof timer.unref === 'function') timer.unref();
  ws.on('close', () => clearInterval(timer));
}

function closeProxiedSockets(tunnel, code = 1001, reason = 'tunnel closed') {
  for (const [streamId, entry] of tunnel.wsStreams) {
    tunnel.wsStreams.delete(streamId);
    try { entry.ws.close(code, reason); } catch { /* ignore */ }
  }
}

function failPending(tunnel, error) {
  for (const pending of tunnel.pending.values()) {
    clearTimeout(pending.timer);
    if (pending.streaming) {
      try { pending.res.end(); } catch { /* ignore */ }
      if (pending.resolve) pending.resolve({ streamed: true, status: pending.status || 502 });
    } else if (pending.reject) {
      pending.reject(error);
    }
  }
  tunnel.pending.clear();
}

function cleanupTunnel(tunnel, id, reason = 'tunnel closed', preserveSnapshot = true) {
  if (tunnel.expiryTimer) {
    clearTimeout(tunnel.expiryTimer);
    tunnel.expiryTimer = null;
  }
  if (preserveSnapshot && tunnel.snapshotHtml) {
    saveSnapshot(id, {
      html: tunnel.snapshotHtml,
      css: tunnel.cssCache,
      savedAt: tunnel.snapshotAt || Date.now(),
      expiresAt: Date.now() + SNAPSHOT_TTL_MS,
      tokenHashHex: tunnel.tokenHashHex || null,
    });
  } else if (!preserveSnapshot) {
    offlineSnapshots.delete(id);
  }
  for (const sub of tunnel.followSubs) {
    try { sub.end(); } catch { /* ignore */ }
  }
  tunnel.followSubs.clear();
  if (tunnels.get(id)?.ws === tunnel.ws) tunnels.delete(id);
  failPending(tunnel, Object.assign(new Error(reason), { code: 'CLOSED' }));
  closeProxiedSockets(tunnel, 1001, reason);
}

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
  'accept-encoding',
  'te',
  'trailer',
]);

function outgoingHeaders(req) {
  const headers = {};
  const extra = new Set();
  if (req.headers.connection) {
    String(req.headers.connection).split(',').forEach((token) => extra.add(token.trim().toLowerCase()));
  }
  for (const [name, value] of Object.entries(req.headers)) {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower) || extra.has(lower)) continue;
    headers[lower] = value;
  }
  headers['x-forwarded-for'] = req.ip || peerIp(req);
  headers['x-forwarded-proto'] = isHttpsRequest(req) ? 'https' : 'http';
  headers['x-forwarded-host'] = req.headers['x-forwarded-host'] || req.headers.host || '';
  if (headers.cookie) {
    let cleaned = stripCookie(headers.cookie, AUTH_COOKIE);
    cleaned = stripCookie(cleaned, PRESENTER_COOKIE);
    if (cleaned) headers.cookie = cleaned;
    else delete headers.cookie;
  }
  return headers;
}

function applyResponseHeaders(res, headers, tunnelId) {
  const prefix = `/t/${tunnelId}`;
  const skip = new Set([
    'connection',
    'keep-alive',
    'proxy-connection',
    'transfer-encoding',
    'upgrade',
    'content-length',
    'te',
    'trailer',
  ]);

  for (const [name, value] of Object.entries(headers || {})) {
    const lower = name.toLowerCase();
    if (skip.has(lower) || value == null) continue;
    try {
      if (lower === 'location') {
        res.setHeader(name, rewriteLocation(value, prefix));
      } else if (lower === 'set-cookie') {
        const list = (Array.isArray(value) ? value : [value]).map((cookie) => rewriteCookie(cookie, prefix));
        res.setHeader(name, list);
      } else {
        res.setHeader(name, value);
      }
    } catch {
      // Drop headers Node refuses (for example values with CR/LF).
    }
  }
}

function contentTypeOf(headers) {
  const raw = headers && (headers['content-type'] || headers['Content-Type']);
  if (!raw) return '';
  return String(Array.isArray(raw) ? raw[0] : raw).toLowerCase();
}

function contentEncodingOf(headers) {
  const raw = headers && (headers['content-encoding'] || headers['Content-Encoding']);
  if (!raw) return '';
  return String(Array.isArray(raw) ? raw[0] : raw).trim().toLowerCase();
}

function isGzip(buffer) {
  return buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b;
}

function isJsContentType(type) {
  return type.includes('javascript') || type.includes('ecmascript');
}

function sanitizeNextUrl(tunnelId, rawNext) {
  const fallback = `/t/${tunnelId}/`;
  if (typeof rawNext !== 'string' || !rawNext) return fallback;
  if (!rawNext.startsWith(`/t/${tunnelId}/`)) return fallback;
  if (rawNext.startsWith('//') || rawNext.includes('\\')) return fallback;
  return rawNext;
}

function waitForBufferedOrStream(tunnel, requestId, res) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      tunnel.pending.delete(requestId);
      const error = new Error('timeout');
      error.code = 'TIMEOUT';
      reject(error);
    }, REQUEST_TIMEOUT_MS);
    tunnel.pending.set(requestId, { resolve, reject, timer, res, streaming: false });
  });
}

function sendOfflineOrExpired(req, res, tunnelId) {
  const expiredAt = expiredTunnels.get(tunnelId);
  if (expiredAt && Date.now() < expiredAt) {
    sendStatus(req, res, 410, {
      title: 'Showcase ended',
      badge: `/t/${tunnelId}/`,
      badgeTone: 'warn',
      heading: 'This showcase link has expired',
      message: 'The review window for this tunnel has ended. Ask the presenter for a fresh link if you still need access.',
      jsonError: 'Tunnel expired',
      extra: { tunnelId },
    });
    return;
  }
  const snap = offlineSnapshots.get(tunnelId);
  if (snap && Date.now() < snap.expiresAt && wantsHtml(req)) {
    const cookies = parseCookies(req.headers.cookie);
    const allowed = !snap.tokenHashHex || cookieMatches(cookies[AUTH_COOKIE], snap.tokenHashHex);
    if (allowed) {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Retry-After', '5');
      res.status(503).type('html').send(renderSnapshotPage({
        tunnelId,
        snapshotHtml: buildSnapshotHtml(snap),
        savedAt: snap.savedAt,
        statusUrl: `/t/${tunnelId}${STATUS_PATH}`,
        retryUrl: `/t/${tunnelId}/`,
      }));
      return;
    }
  }
  sendStatus(req, res, 404, {
    title: 'Tunnel offline',
    badge: `/t/${tunnelId}/`,
    heading: 'This showcase is offline',
    message: 'The presenter is not currently sharing this tunnel. Once they reconnect, refresh this page to view it.',
    jsonError: 'Tunnel not found',
    extra: { tunnelId },
    retryUrl: `/t/${tunnelId}/`,
  });
}

function renderPasscodeGate(req, res, tunnelId, nextUrl, invalid, lockedMinutes) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  const status = lockedMinutes ? 429 : 401;
  if (lockedMinutes) res.setHeader('Retry-After', String(lockedMinutes * 60));
  if (wantsHtml(req)) {
    res.status(status).type('html').send(renderGatePage({
      tunnelId,
      unlockUrl: `/t/${tunnelId}${UNLOCK_PATH}`,
      nextUrl: sanitizeNextUrl(tunnelId, nextUrl),
      invalid,
      lockedMinutes,
    }));
    return;
  }
  res.status(status).json({
    error: lockedMinutes ? 'Too many failed passcode attempts' : 'Passcode required',
    tunnelId,
    ...(lockedMinutes ? { retryAfterMinutes: lockedMinutes } : {}),
  });
}

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.get('/', (_req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.json({
    name: 'BeamPort',
    health: '/health',
    register: '/register',
    tunnels: '/t/<tunnelId>/',
  });
});

app.use('/health', cors());
app.get('/health', (_req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.set('Cache-Control', 'no-store');
  res.json({
    status: 'ok',
    activeTunnels: tunnels.size,
    uptime: Math.floor(process.uptime()),
  });
});

const rawBody = express.raw({ type: () => true, limit: MAX_BODY });
app.use((req, res, next) => {
  if (req.path !== '/t' && !req.path.startsWith('/t/')) return next();
  return rawBody(req, res, next);
});

app.use((req, res, next) => {
  if (req.path === '/t' || req.path === '/t/') {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(404).json({ error: 'Missing tunnel id', hint: 'Open /t/<tunnelId>/' });
    return;
  }

  const parsed = splitTunnelPath(req.originalUrl);
  if (!parsed) {
    next();
    return;
  }

  proxyTunnel(req, res, parsed).catch(next);
});

async function proxyTunnel(req, res, parsed) {
  const clientIp = req.ip || peerIp(req);
  if (!httpLimiter(clientIp)) {
    sendStatus(req, res, 429, {
      title: 'Too many requests',
      heading: 'Too many requests',
      message: 'Please wait a moment and refresh the page.',
      jsonError: 'Too many requests',
      retryUrl: req.originalUrl,
    });
    return;
  }

  // Ensure /t/<id> redirects to /t/<id>/ so relative asset URLs resolve inside the tunnel.
  if (!parsed.hasTrailingPath && (req.method === 'GET' || req.method === 'HEAD')) {
    const target = `/t/${parsed.tunnelId}/${parsed.query ? `?${parsed.query}` : ''}`;
    res.redirect(302, target);
    return;
  }

  const tunnel = tunnels.get(parsed.tunnelId);
  if (parsed.path === STATUS_PATH && req.method === 'GET') {
    const online = Boolean(tunnel && tunnel.ws.readyState === WebSocket.OPEN);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.json({ online, paused: online ? tunnel.paused : false });
    return;
  }
  if (!tunnel || tunnel.ws.readyState !== WebSocket.OPEN) {
    sendOfflineOrExpired(req, res, parsed.tunnelId);
    return;
  }

  // Handle ?presenter=<key> magic link (sets HttpOnly presenter + access cookies for Follow mode)
  const rawParams = new URLSearchParams(parsed.query);
  const presenterParam = rawParams.get('presenter');
  if (presenterParam && tunnel.presenterHash && tokenMatches(presenterParam.trim(), tunnel.presenterHash)) {
    const cookiesToSet = [
      cookieHeader(PRESENTER_COOKIE, tunnel.presenterHashHex, parsed.tunnelId, isHttpsRequest(req)),
    ];
    if (tunnel.tokenHash) {
      cookiesToSet.push(authCookieHeader(parsed.tunnelId, tunnel.tokenHashHex, isHttpsRequest(req)));
    }
    res.setHeader('Set-Cookie', cookiesToSet);
    rawParams.delete('presenter');
    rawParams.delete('token');
    const rest = rawParams.toString();
    res.redirect(302, `/t/${parsed.tunnelId}${parsed.path}${rest ? `?${rest}` : ''}`);
    return;
  }

  // Handle POST passcode unlock form without leaking passcode in URL/history.
  if (parsed.path === UNLOCK_PATH && req.method === 'POST') {
    const formRaw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    const form = new URLSearchParams(formRaw);
    const submitted = form.get('token') || '';
    const nextUrl = sanitizeNextUrl(parsed.tunnelId, form.get('next'));

    if (!tunnel.tokenHash) {
      res.redirect(302, nextUrl);
      return;
    }

    const lockedMinutes = getAuthLockMinutes(parsed.tunnelId, clientIp);
    if (lockedMinutes) {
      renderPasscodeGate(req, res, parsed.tunnelId, nextUrl, false, lockedMinutes);
      return;
    }

    if (tokenMatches(submitted.trim(), tunnel.tokenHash)) {
      clearAuthFailure(parsed.tunnelId, clientIp);
      res.setHeader('Set-Cookie', authCookieHeader(parsed.tunnelId, tunnel.tokenHashHex, isHttpsRequest(req)));
      res.redirect(302, nextUrl);
      return;
    }

    const newlyLocked = recordAuthFailure(parsed.tunnelId, clientIp);
    renderPasscodeGate(req, res, parsed.tunnelId, nextUrl, true, newlyLocked);
    return;
  }

  // Optional passcode gate for private judge/reviewer showcases.
  let cleanQuery = parsed.query;
  if (tunnel.tokenHash) {
    const params = new URLSearchParams(parsed.query);
    const queryToken = params.get('token');
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies[AUTH_COOKIE];
    const cookieValid = cookieMatches(cookieToken, tunnel.tokenHashHex);

    if (queryToken) {
      const lockedMinutes = getAuthLockMinutes(parsed.tunnelId, clientIp);
      if (lockedMinutes && !cookieValid) {
        renderPasscodeGate(req, res, parsed.tunnelId, `/t/${parsed.tunnelId}${parsed.path}`, false, lockedMinutes);
        return;
      }
      if (tokenMatches(queryToken.trim(), tunnel.tokenHash)) {
        clearAuthFailure(parsed.tunnelId, clientIp);
        res.setHeader('Set-Cookie', authCookieHeader(parsed.tunnelId, tunnel.tokenHashHex, isHttpsRequest(req)));
        params.delete('token');
        const rest = params.toString();
        if (req.method === 'GET' || req.method === 'HEAD') {
          res.redirect(302, `/t/${parsed.tunnelId}${parsed.path}${rest ? `?${rest}` : ''}`);
          return;
        }
        cleanQuery = rest;
      } else if (!cookieValid) {
        const newlyLocked = recordAuthFailure(parsed.tunnelId, clientIp);
        renderPasscodeGate(req, res, parsed.tunnelId, `/t/${parsed.tunnelId}${parsed.path}`, true, newlyLocked);
        return;
      }
    } else if (!cookieValid) {
      const lockedMinutes = getAuthLockMinutes(parsed.tunnelId, clientIp);
      const nextUrl = `/t/${parsed.tunnelId}${parsed.path}${parsed.query ? `?${parsed.query}` : ''}`;
      renderPasscodeGate(req, res, parsed.tunnelId, nextUrl, false, lockedMinutes);
      return;
    }
  }

  // Live co-browsing ("Follow Presenter") endpoints hosted directly on the relay
  const preParams = new URLSearchParams(cleanQuery);
  if (parsed.path === FOLLOW_EVENTS_PATH && req.method === 'GET') {
    if (tunnel.followSubs.size >= MAX_FOLLOW_SUBS) {
      res.status(429).json({ error: 'Too many follow subscribers' });
      return;
    }
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write(`event: follow\ndata: ${JSON.stringify({ enabled: tunnel.followEnabled, path: tunnel.followPath, scrollRatio: tunnel.followScrollRatio })}\n\n`);
    tunnel.followSubs.add(res);
    req.on('close', () => tunnel.followSubs.delete(res));
    return;
  }

  if (parsed.path === FOLLOW_PATH && req.method === 'POST') {
    if (!isPresenterRequest(req, tunnel)) {
      res.status(403).json({ error: 'Presenter access required' });
      return;
    }
    let payload = {};
    try {
      payload = JSON.parse(Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '{}');
    } catch { /* ignore bad json */ }
    if (typeof payload.enabled === 'boolean') {
      tunnel.followEnabled = payload.enabled;
      sendJson(tunnel.ws, { type: 'follow_state', enabled: tunnel.followEnabled });
    }
    if (typeof payload.path === 'string' && payload.path.startsWith(`/t/${parsed.tunnelId}/`) && !payload.path.startsWith('//') && !payload.path.includes('\\')) {
      tunnel.followPath = payload.path.slice(0, 512);
    }
    if (typeof payload.scrollRatio === 'number' && Number.isFinite(payload.scrollRatio)) {
      tunnel.followScrollRatio = Math.min(1, Math.max(0, payload.scrollRatio));
    }
    broadcastFollow(tunnel, {
      enabled: tunnel.followEnabled,
      path: tunnel.followPath,
      scrollRatio: tunnel.followScrollRatio,
    });
    res.json({ ok: true, enabled: tunnel.followEnabled });
    return;
  }

  // Device-frame preview wrapper (?frame=mobile or ?frame=tablet)
  const frameMode = (preParams.get('frame') || '').toLowerCase();
  if ((frameMode === 'mobile' || frameMode === 'tablet') && (req.method === 'GET' || req.method === 'HEAD') && wantsHtml(req)) {
    preParams.delete('frame');
    const rest = preParams.toString();
    const innerUrl = `/t/${parsed.tunnelId}${parsed.path}${rest ? `?${rest}` : ''}`;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).type('html').send(renderDeviceFramePage({
      tunnelId: parsed.tunnelId,
      innerUrl,
      mode: frameMode,
    }));
    return;
  }

  // Check presenter pause switch.
  if (tunnel.paused) {
    res.setHeader('Retry-After', '5');
    sendStatus(req, res, 503, {
      title: 'Showcase paused',
      badge: `/t/${parsed.tunnelId}/`,
      badgeTone: 'warn',
      heading: 'Be right back',
      message: 'The presenter temporarily paused this live preview (for example while restarting their app). This page will refresh automatically.',
      jsonError: 'Tunnel paused',
      extra: { tunnelId: parsed.tunnelId, paused: true },
      retryUrl: `/t/${parsed.tunnelId}${parsed.path}${cleanQuery ? `?${cleanQuery}` : ''}`,
      autoRefreshSeconds: 5,
    });
    return;
  }

  // Enforce read-only mode if enabled by the presenter.
  if (tunnel.readOnly && !SAFE_METHODS.has(req.method)) {
    sendStatus(req, res, 403, {
      title: 'Read-only preview',
      badge: 'READ-ONLY',
      badgeTone: 'warn',
      heading: 'Read-only showcase',
      message: 'The presenter enabled read-only mode, so changes and form submissions are disabled for this preview.',
      jsonError: 'Method not allowed in read-only mode',
      extra: { tunnelId: parsed.tunnelId, method: req.method },
      retryUrl: `/t/${parsed.tunnelId}/`,
    });
    return;
  }

  if (tunnel.pending.size >= MAX_PENDING_PER_TUNNEL || inflight >= MAX_INFLIGHT) {
    sendStatus(req, res, 429, {
      title: 'Tunnel busy',
      badge: `/t/${parsed.tunnelId}/`,
      heading: 'Too many simultaneous requests',
      message: 'This preview is handling several requests at once. Please retry in a second.',
      jsonError: 'Too many in-flight requests',
      retryUrl: `/t/${parsed.tunnelId}${parsed.path}`,
    });
    return;
  }

  trackVisitor(tunnel, req);

  const bodyBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const requestId = crypto.randomUUID();
  const payload = {
    type: 'request',
    requestId,
    method: req.method,
    path: parsed.path,
    query: cleanQuery,
    headers: outgoingHeaders(req),
    body: bodyBuffer.length ? bodyBuffer.toString('base64') : null,
    stream: true,
  };

  let decremented = false;
  const releaseInflight = () => {
    if (decremented) return;
    decremented = true;
    inflight -= 1;
  };

  inflight += 1;
  const started = Date.now();
  const onClientClose = () => {
    if (res.writableEnded) return;
    const waiting = tunnel.pending.get(requestId);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    tunnel.pending.delete(requestId);
    sendJson(tunnel.ws, { type: 'request_abort', requestId });
    releaseInflight();
    if (waiting.streaming) {
      if (waiting.resolve) waiting.resolve({ streamed: true, status: waiting.status || 200 });
    } else if (waiting.reject) {
      waiting.reject(Object.assign(new Error('client closed'), { code: 'CLIENT_CLOSED' }));
    }
  };
  res.once('close', onClientClose);

  try {
    const pending = waitForBufferedOrStream(tunnel, requestId, res);
    try {
      tunnel.ws.send(JSON.stringify(payload), (error) => {
        if (!error) return;
        const waiting = tunnel.pending.get(requestId);
        if (!waiting) return;
        clearTimeout(waiting.timer);
        tunnel.pending.delete(requestId);
        if (waiting.reject) waiting.reject(error);
      });
    } catch (error) {
      const waiting = tunnel.pending.get(requestId);
      if (waiting) {
        clearTimeout(waiting.timer);
        tunnel.pending.delete(requestId);
      }
      throw error;
    }

    const result = await pending;
    if (result && result.streamed) {
      console.log(`${req.method} /t/${parsed.tunnelId}${parsed.path} ${result.status} ${Date.now() - started}ms (stream)`);
      return;
    }
    if (res.headersSent) return;

    const responseMsg = result;
    let body = Buffer.from(responseMsg.body || '', 'base64');
    if (body.length > MAX_BODY) {
      res.status(502).json({ error: 'Upstream response too large' });
      return;
    }

    const headers = { ...(responseMsg.headers || {}) };
    const type = contentTypeOf(headers);
    const encoding = contentEncodingOf(headers);
    const canRewrite = body.length > 0 && body.length <= MAX_REWRITE_BYTES && !encoding && !isGzip(body);

    if (canRewrite) {
      if (type.includes('text/html')) {
        const rawHtml = body.toString('utf8');
        const statusOk = Number(responseMsg.status) >= 200 && Number(responseMsg.status) < 300;
        if (req.method === 'GET' && statusOk && body.length <= MAX_SNAPSHOT_HTML) {
          tunnel.snapshotHtml = rewriteHtml(rawHtml, parsed.tunnelId, { badge: tunnel.label, followCapable: false });
          tunnel.snapshotAt = Date.now();
        }
        body = Buffer.from(rewriteHtml(rawHtml, parsed.tunnelId, {
          badge: tunnel.label,
          followCapable: true,
          followEnabled: tunnel.followEnabled,
          isPresenter: isPresenterRequest(req, tunnel),
        }));
        for (const key of Object.keys(headers)) {
          const lower = key.toLowerCase();
          if (lower === 'content-encoding' || lower === 'content-length') delete headers[key];
        }
      } else if (type.includes('text/css')) {
        const rewrittenCss = rewriteCss(body.toString('utf8'), parsed.tunnelId);
        const cssOk = Number(responseMsg.status) >= 200 && Number(responseMsg.status) < 300;
        if (req.method === 'GET' && cssOk && rewrittenCss.length <= MAX_SNAPSHOT_CSS && tunnel.cssCache.size < MAX_CSS_FILES) {
          tunnel.cssCache.set(`/t/${parsed.tunnelId}${parsed.path}`, rewrittenCss);
        }
        body = Buffer.from(rewrittenCss);
        for (const key of Object.keys(headers)) {
          const lower = key.toLowerCase();
          if (lower === 'content-encoding' || lower === 'content-length') delete headers[key];
        }
      } else if (isJsContentType(type)) {
        body = Buffer.from(rewriteJs(body.toString('utf8'), parsed.tunnelId));
        for (const key of Object.keys(headers)) {
          const lower = key.toLowerCase();
          if (lower === 'content-encoding' || lower === 'content-length') delete headers[key];
        }
      }
    }

    const statusCode = Number(responseMsg.status);
    const status = Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599 ? statusCode : 502;
    res.status(status);
    applyResponseHeaders(res, headers, parsed.tunnelId);
    res.setHeader('content-length', body.length);
    console.log(`${req.method} /t/${parsed.tunnelId}${parsed.path} ${status} ${Date.now() - started}ms`);
    res.end(body);
  } catch (error) {
    if (error.code === 'CLIENT_CLOSED' || res.headersSent) return;
    const isTimeout = error.code === 'TIMEOUT';
    const status = isTimeout ? 504 : 502;
    const message = isTimeout ? 'Gateway Timeout' : 'Bad Gateway';
    console.log(`${req.method} /t/${parsed.tunnelId}${parsed.path} ${status} ${Date.now() - started}ms`);
    sendStatus(req, res, status, {
      title: message,
      badge: `/t/${parsed.tunnelId}/`,
      heading: isTimeout ? 'Local app took too long to respond' : 'Could not reach local app',
      message: isTimeout
        ? 'The presenter’s local server did not respond within 30 seconds.'
        : 'The connection to the presenter’s machine dropped before finishing the response.',
      jsonError: message,
      retryUrl: `/t/${parsed.tunnelId}${parsed.path}`,
    });
  } finally {
    res.removeListener('close', onClientClose);
    releaseInflight();
  }
}

app.use((_req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.status(404).json({ error: 'Not found' });
});

app.use((err, _req, res, _next) => {
  if (res.headersSent) return;
  if (err.type === 'entity.too.large' || err.status === 413) {
    res.status(413).json({ error: 'Payload too large', limit: '10mb' });
    return;
  }
  console.error(err);
  res.status(500).json({ error: 'Internal error' });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 20 * 1024 * 1024 });
const proxyWss = new WebSocketServer({
  noServer: true,
  maxPayload: 10 * 1024 * 1024,
  handleProtocols(protocols) {
    const first = protocols.values().next().value;
    return first || false;
  },
});

function rejectHttpUpgrade(socket, statusLine, body = '') {
  const payload = `${statusLine}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
  try { socket.write(payload); } catch { /* ignore */ }
  socket.destroy();
}

function checkUpgradeAuth(req, tunnel, parsed, ip) {
  if (!tunnel.tokenHash) return { ok: true };
  const cookies = parseCookies(req.headers.cookie);
  if (cookieMatches(cookies[AUTH_COOKIE], tunnel.tokenHashHex)) return { ok: true };
  const lockedMinutes = getAuthLockMinutes(parsed.tunnelId, ip);
  if (lockedMinutes) return { ok: false, status: 'HTTP/1.1 429 Too Many Requests', msg: 'Too many failed passcode attempts' };
  const params = new URLSearchParams(parsed.query);
  const queryToken = params.get('token');
  if (queryToken) {
    if (tokenMatches(queryToken.trim(), tunnel.tokenHash)) {
      clearAuthFailure(parsed.tunnelId, ip);
      return { ok: true };
    }
    recordAuthFailure(parsed.tunnelId, ip);
  }
  return { ok: false, status: 'HTTP/1.1 401 Unauthorized', msg: 'Passcode required' };
}

server.on('upgrade', (req, socket, head) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    socket.destroy();
    return;
  }

  // CLI tunnel registration upgrade
  if (url.pathname === '/register') {
    const ip = peerIp(req);
    if (!wsLimiter(ip)) {
      rejectHttpUpgrade(socket, 'HTTP/1.1 429 Too Many Requests', 'Too many requests');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, url, ip);
    });
    return;
  }

  // Proxied browser WebSocket upgrade: /t/<id>/...
  const parsed = splitTunnelPath(req.url);
  if (!parsed) {
    rejectHttpUpgrade(socket, 'HTTP/1.1 404 Not Found', 'Not found');
    return;
  }

  const tunnel = tunnels.get(parsed.tunnelId);
  if (!tunnel || tunnel.ws.readyState !== WebSocket.OPEN) {
    rejectHttpUpgrade(socket, 'HTTP/1.1 404 Not Found', 'Tunnel not found');
    return;
  }
  if (tunnel.paused) {
    rejectHttpUpgrade(socket, 'HTTP/1.1 503 Service Unavailable', 'Tunnel paused');
    return;
  }
  const wsIp = peerIp(req);
  const auth = checkUpgradeAuth(req, tunnel, parsed, wsIp);
  if (!auth.ok) {
    rejectHttpUpgrade(socket, auth.status, auth.msg);
    return;
  }
  if (tunnel.wsStreams.size >= MAX_WS_PER_TUNNEL) {
    rejectHttpUpgrade(socket, 'HTTP/1.1 429 Too Many Requests', 'Too many WebSocket connections');
    return;
  }

  const params = new URLSearchParams(parsed.query);
  params.delete('token');
  const cleanQuery = params.toString();

  proxyWss.handleUpgrade(req, socket, head, (clientWs) => {
    const streamId = crypto.randomUUID();
    const entry = {
      ws: clientWs,
      opened: false,
      queue: [],
      queuedBytes: 0,
    };
    tunnel.wsStreams.set(streamId, entry);
    trackVisitor(tunnel, req);

    const headers = outgoingHeaders(req);
    if (req.headers['sec-websocket-protocol']) {
      headers['sec-websocket-protocol'] = req.headers['sec-websocket-protocol'];
    }

    const ok = sendJson(tunnel.ws, {
      type: 'ws_open',
      streamId,
      path: parsed.path,
      query: cleanQuery,
      headers,
      protocol: clientWs.protocol || '',
    });
    if (!ok) {
      tunnel.wsStreams.delete(streamId);
      try { clientWs.close(1011, 'relay unavailable'); } catch { /* ignore */ }
      return;
    }

    clientWs.on('message', (data, isBinary) => {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      const msg = {
        type: 'ws_frame',
        streamId,
        data: buf.toString('base64'),
        isBinary: Boolean(isBinary),
      };
      if (!entry.opened) {
        if (entry.queue.length >= MAX_EARLY_WS_FRAMES || entry.queuedBytes + buf.length > MAX_EARLY_WS_BYTES) {
          try { clientWs.close(1009, 'buffer overflow'); } catch { /* ignore */ }
          return;
        }
        entry.queue.push(msg);
        entry.queuedBytes += buf.length;
        return;
      }
      sendJson(tunnel.ws, msg);
    });

    clientWs.on('close', (code, reasonBuf) => {
      if (!tunnel.wsStreams.has(streamId)) return;
      tunnel.wsStreams.delete(streamId);
      sendJson(tunnel.ws, {
        type: 'ws_close',
        streamId,
        code: typeof code === 'number' ? code : 1000,
        reason: reasonBuf ? reasonBuf.toString() : '',
      });
    });

    clientWs.on('error', () => {
      // close handler cleans up
    });
  });
});

wss.on('connection', (ws, req, url, ip) => {
  const requested = (url.searchParams.get('id') || '').trim().toLowerCase();
  let tunnelId = requested;

  if (requested) {
    if (!ID_RE.test(requested)) {
      rejectSocket(
        ws,
        4400,
        'Tunnel id must be 3-40 characters: letters, numbers, and hyphens, and must start and end with a letter or number.',
      );
      return;
    }
    if (tunnels.has(requested)) {
      rejectSocket(
        ws,
        4409,
        `Tunnel id "${requested}" is already in use. Choose another id or disconnect the existing client.`,
      );
      return;
    }
  } else if (tunnels.size >= MAX_TUNNELS) {
    rejectSocket(ws, 4409, 'Relay is at capacity. Try again shortly.');
    return;
  } else {
    tunnelId = allocateId();
    if (!tunnelId) {
      rejectSocket(ws, 4409, 'Could not allocate a tunnel id. Try again.');
      return;
    }
  }

  if (tunnels.size >= MAX_TUNNELS) {
    rejectSocket(ws, 4409, 'Relay is at capacity. Try again shortly.');
    return;
  }
  if (tunnelsForIp(ip) >= MAX_TUNNELS_PER_IP) {
    rejectSocket(ws, 4409, 'Too many tunnels from this address. Close one and try again.');
    return;
  }

  const rawToken = url.searchParams.get('token');
  const trimmedToken = rawToken ? String(rawToken).trim() : '';
  if (trimmedToken.length > MAX_TOKEN_LEN) {
    rejectSocket(ws, 4400, `Passcode must be ${MAX_TOKEN_LEN} characters or fewer.`);
    return;
  }

  const rawExpires = url.searchParams.get('expires');
  let ttlSeconds = 0;
  if (rawExpires) {
    ttlSeconds = Number(rawExpires);
    if (!Number.isFinite(ttlSeconds) || ttlSeconds < 10 || ttlSeconds > MAX_TTL_SECONDS) {
      rejectSocket(ws, 4400, `Expiry duration must be between 10 seconds and ${MAX_TTL_SECONDS} seconds (24h).`);
      return;
    }
    ttlSeconds = Math.floor(ttlSeconds);
  }

  const readOnly = url.searchParams.get('readonly') === '1';
  const followEnabled = url.searchParams.get('follow') === '1';
  const rawLabel = url.searchParams.get('label');
  const label = rawLabel ? String(rawLabel).trim().slice(0, MAX_LABEL_LEN) : '';

  const tokenHash = trimmedToken ? hashToken(trimmedToken) : null;
  const tokenHashHex = tokenHash ? tokenHash.toString('hex') : null;
  const presenterKey = crypto.randomBytes(12).toString('base64url');
  const presenterHash = hashToken(presenterKey);
  const presenterHashHex = presenterHash.toString('hex');
  const expiresAt = ttlSeconds ? Date.now() + ttlSeconds * 1000 : null;

  expiredTunnels.delete(tunnelId);

  const tunnel = {
    ws,
    pending: new Map(),
    wsStreams: new Map(),
    followSubs: new Set(),
    followEnabled,
    followPath: `/t/${tunnelId}/`,
    followScrollRatio: 0,
    snapshotHtml: null,
    snapshotAt: 0,
    cssCache: new Map(),
    visitors: new Map(),
    lastSentVisitors: 0,
    lastVisitorPush: 0,
    createdAt: Date.now(),
    expiresAt,
    expiryTimer: null,
    paused: false,
    readOnly,
    label,
    ip,
    tokenHash,
    tokenHashHex,
    presenterHash,
    presenterHashHex,
  };

  if (ttlSeconds) {
    tunnel.expiryTimer = setTimeout(() => {
      expiredTunnels.set(tunnelId, Date.now() + EXPIRED_MEMORY_MS);
      rejectSocket(ws, 4410, 'Tunnel expired.');
      cleanupTunnel(tunnel, tunnelId, 'tunnel expired', false);
      console.log(`tunnel expired ${tunnelId}`);
    }, ttlSeconds * 1000);
    if (typeof tunnel.expiryTimer.unref === 'function') tunnel.expiryTimer.unref();
  }

  tunnels.set(tunnelId, tunnel);
  startHeartbeat(ws);

  const base = publicBase(req);
  const publicUrl = `${base}/t/${tunnelId}/`;
  const shareUrl = trimmedToken ? `${publicUrl}?token=${encodeURIComponent(trimmedToken)}` : publicUrl;
  const presenterUrl = `${publicUrl}?presenter=${encodeURIComponent(presenterKey)}`;
  const mobileUrl = trimmedToken ? `${publicUrl}?token=${encodeURIComponent(trimmedToken)}&frame=mobile` : `${publicUrl}?frame=mobile`;
  sendJson(ws, {
    type: 'registered',
    tunnelId,
    publicUrl,
    shareUrl,
    presenterUrl,
    mobileUrl,
    protected: Boolean(tokenHash),
    readOnly,
    followEnabled,
    label: label || null,
    expiresAt,
  });

  // Redact presenter secret in tunnel logs; only CLI receives presenterUrl.
  const tags = [];
  if (tokenHash) tags.push('protected');
  if (readOnly) tags.push('read-only');
  if (followEnabled) tags.push('follow');
  if (ttlSeconds) tags.push(`expires ${ttlSeconds}s`);
  console.log(`tunnel open ${tunnelId} ${publicUrl}${tags.length ? ` (${tags.join(', ')})` : ''}`);

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'ping') {
      ws.isAlive = true;
      sendJson(ws, { type: 'pong' });
      return;
    }

    if (msg.type === 'pause') {
      tunnel.paused = Boolean(msg.paused);
      if (tunnel.paused) closeProxiedSockets(tunnel, 1001, 'tunnel paused');
      sendJson(ws, { type: 'paused', paused: tunnel.paused });
      console.log(`tunnel ${tunnel.paused ? 'paused' : 'resumed'} ${tunnelId}`);
      return;
    }

    if (msg.type === 'follow') {
      tunnel.followEnabled = Boolean(msg.enabled);
      broadcastFollow(tunnel, {
        enabled: tunnel.followEnabled,
        path: tunnel.followPath,
        scrollRatio: tunnel.followScrollRatio,
      });
      sendJson(ws, { type: 'follow_state', enabled: tunnel.followEnabled });
      console.log(`tunnel follow ${tunnel.followEnabled ? 'on' : 'off'} ${tunnelId}`);
      return;
    }

    // Proxied WebSocket events from CLI
    if (msg.type === 'ws_opened' && msg.streamId) {
      const entry = tunnel.wsStreams.get(msg.streamId);
      if (!entry) return;
      entry.opened = true;
      while (entry.queue.length) {
        sendJson(tunnel.ws, entry.queue.shift());
      }
      entry.queuedBytes = 0;
      return;
    }
    if (msg.type === 'ws_frame' && msg.streamId) {
      const entry = tunnel.wsStreams.get(msg.streamId);
      if (!entry || entry.ws.readyState !== WebSocket.OPEN) return;
      const buf = Buffer.from(msg.data || '', 'base64');
      try {
        entry.ws.send(buf, { binary: Boolean(msg.isBinary) });
      } catch { /* ignore */ }
      return;
    }
    if (msg.type === 'ws_close' && msg.streamId) {
      const entry = tunnel.wsStreams.get(msg.streamId);
      if (!entry) return;
      tunnel.wsStreams.delete(msg.streamId);
      const code = Number(msg.code);
      const safeCode = Number.isInteger(code) && code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006 ? code : 1000;
      try { entry.ws.close(safeCode, String(msg.reason || '').slice(0, 120)); } catch { /* ignore */ }
      return;
    }

    // Streaming HTTP responses (SSE / NDJSON / chunked)
    if (msg.type === 'response_start' && msg.requestId) {
      const pending = tunnel.pending.get(msg.requestId);
      if (!pending || pending.streaming) return;
      clearTimeout(pending.timer);
      pending.streaming = true;
      const statusCode = Number(msg.status);
      const status = Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599 ? statusCode : 200;
      pending.status = status;
      const res = pending.res;
      if (res.headersSent || res.writableEnded) {
        tunnel.pending.delete(msg.requestId);
        pending.resolve({ streamed: true, status });
        return;
      }
      res.status(status);
      applyResponseHeaders(res, msg.headers || {}, tunnelId);
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
      pending.timer = setTimeout(() => {
        tunnel.pending.delete(msg.requestId);
        try { res.end(); } catch { /* ignore */ }
        sendJson(tunnel.ws, { type: 'request_abort', requestId: msg.requestId });
        pending.resolve({ streamed: true, status });
      }, STREAM_IDLE_TIMEOUT_MS);
      return;
    }

    if (msg.type === 'response_chunk' && msg.requestId) {
      const pending = tunnel.pending.get(msg.requestId);
      if (!pending || !pending.streaming) return;
      clearTimeout(pending.timer);
      const res = pending.res;
      if (res.writableEnded) {
        tunnel.pending.delete(msg.requestId);
        pending.resolve({ streamed: true, status: pending.status || 200 });
        return;
      }
      const chunk = Buffer.from(msg.chunk || '', 'base64');
      try {
        res.write(chunk);
      } catch {
        tunnel.pending.delete(msg.requestId);
        pending.resolve({ streamed: true, status: pending.status || 200 });
        return;
      }
      pending.timer = setTimeout(() => {
        tunnel.pending.delete(msg.requestId);
        try { res.end(); } catch { /* ignore */ }
        sendJson(tunnel.ws, { type: 'request_abort', requestId: msg.requestId });
        pending.resolve({ streamed: true, status: pending.status || 200 });
      }, STREAM_IDLE_TIMEOUT_MS);
      return;
    }

    if (msg.type === 'response_end' && msg.requestId) {
      const pending = tunnel.pending.get(msg.requestId);
      if (!pending || !pending.streaming) return;
      clearTimeout(pending.timer);
      tunnel.pending.delete(msg.requestId);
      try { pending.res.end(); } catch { /* ignore */ }
      pending.resolve({ streamed: true, status: pending.status || 200 });
      return;
    }

    // Standard buffered HTTP response
    if (msg.type !== 'response' || !msg.requestId) return;
    const pending = tunnel.pending.get(msg.requestId);
    if (!pending || pending.streaming) return;
    clearTimeout(pending.timer);
    tunnel.pending.delete(msg.requestId);

    if (typeof msg.body === 'string' && msg.body.length > 14_000_000) {
      pending.resolve({
        status: 502,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: Buffer.from(JSON.stringify({ error: 'Upstream response too large' })).toString('base64'),
      });
      return;
    }
    pending.resolve(msg);
  });

  const remove = () => {
    cleanupTunnel(tunnel, tunnelId, 'tunnel closed');
    console.log(`tunnel close ${tunnelId}`);
  };
  ws.on('close', remove);
  ws.on('error', () => { /* close performs cleanup */ });
});

server.requestTimeout = 60000;
server.headersTimeout = 65000;
server.keepAliveTimeout = 75000;

server.on('error', (error) => {
  console.error(error.message);
  process.exit(1);
});

server.listen(PORT, () => {
  console.log(`BeamPort relay listening on port ${PORT}`);
});

function shutdown() {
  server.close();
  for (const [id, tunnel] of tunnels) {
    try { tunnel.ws.close(1001, 'relay shutting down'); } catch { /* ignore */ }
    cleanupTunnel(tunnel, id, 'relay shutting down');
  }
  setTimeout(() => process.exit(0), 300).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
