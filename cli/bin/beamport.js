#!/usr/bin/env node
'use strict';

const http = require('http');
const crypto = require('crypto');
const { WebSocket } = require('ws');
const { parseDuration, formatDuration } = require('../lib/duration');
const { probePort, detectOpenPorts, promptPortChoice } = require('../lib/ports');
const { copyToClipboard, openBrowser } = require('../lib/clipboard');
const { renderQrTerminal } = require('../lib/qr');
const { createInspector, previewBody } = require('../lib/inspector');

const DEFAULT_SERVER = process.env.BEAMPORT_SERVER || 'ws://localhost:4000';
const ID_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const HEARTBEAT_MS = 25000;
const MAX_TOKEN_LEN = 128;
const MAX_LABEL_LEN = 80;
const MAX_BUF = 10 * 1024 * 1024;
const CHUNK = 64 * 1024;
const SKIP_HTTP = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'accept-encoding']);
const SKIP_WS = new Set(['host', 'connection', 'upgrade', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-extensions', 'sec-websocket-protocol']);

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const c = tty
  ? { x: '\x1b[0m', b: '\x1b[1m', d: '\x1b[2m', cy: '\x1b[36m', g: '\x1b[32m', y: '\x1b[33m', r: '\x1b[31m', gr: '\x1b[90m' }
  : { x: '', b: '', d: '', cy: '', g: '', y: '', r: '', gr: '' };

const VALUE_FLAGS = {
  '--port': 'port', '-p': 'port',
  '--server': 'server', '-s': 'server',
  '--subdomain': 'subdomain',
  '--token': 'token', '-t': 'token',
  '--expires': 'expires', '-e': 'expires',
  '--badge': 'badge',
  '--inspect-port': 'inspectPort',
};
const BOOL_FLAGS = {
  '--help': 'help', '-h': 'help',
  '--read-only': 'readOnly',
  '--open': 'open',
  '--no-qr': 'noQr',
  '--no-copy': 'noCopy',
  '--no-inspect': 'noInspect',
  '--follow': 'follow',
};

function usage() {
  console.log(`
${c.b}beamport${c.x} — localhost tunnel for live showcases

${c.b}Usage${c.x}
  beamport [--port <n>] [options]

${c.b}Options${c.x}
  --port, -p <n>       Local port (auto-detected if omitted)
  --server, -s <url>   Relay URL (http/https/ws/wss, default: ${DEFAULT_SERVER})
  --subdomain <id>     Custom tunnel id (3-40 chars: a-z, 0-9, -)
  --token, -t <secret> Optional passcode for judges/reviewers
  --expires, -e <dur>  Auto-close timer (30s, 15m, 2h, 1h30m, 1d)
  --read-only          Allow only GET/HEAD/OPTIONS
  --follow             Start with Follow Presenter co-browsing enabled
  --badge <text>       Dismissible corner Demo badge on HTML pages
  --open               Open share link in browser on connect
  --inspect-port <n>   Local inspector port (default: 4040)
  --no-inspect         Disable local inspector
  --no-qr              Skip terminal QR code
  --no-copy            Skip clipboard copy
  --help, -h           Show help

${c.b}Keys${c.x}  [p] pause  [f] follow  [c] copy  [q] QR  [o] open  [i] inspector  [Ctrl+C] quit
${c.b}Env${c.x}   BEAMPORT_SERVER, BEAMPORT_TOKEN
`);
}

function parseArgs(argv) {
  const opts = {
    port: null, server: DEFAULT_SERVER, subdomain: null, token: process.env.BEAMPORT_TOKEN || null,
    expires: null, readOnly: false, follow: false, badge: null, open: false, noQr: false, noCopy: false,
    noInspect: false, inspectPort: 4040, help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (BOOL_FLAGS[arg]) { opts[BOOL_FLAGS[arg]] = true; continue; }
    const eq = arg.indexOf('=');
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    const key = VALUE_FLAGS[flag];
    if (!key) throw new Error(`Unknown argument: ${arg}`);
    if (eq > 0) opts[key] = arg.slice(eq + 1);
    else if (i + 1 >= argv.length) throw new Error(`Missing value for ${flag}`);
    else opts[key] = argv[(i += 1)];
  }
  opts.inspectPort = Number(opts.inspectPort);
  return opts;
}

function registerUrl(server, { subdomain, token, expiresSeconds, readOnly, follow, badge }) {
  let raw = String(server || '').trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    raw = `${/^(localhost|127\.0\.0\.1|\[\:\:1\])(:|\/|$)/i.test(raw) ? 'ws' : 'wss'}://${raw}`;
  }
  let url;
  try { url = new URL(raw); } catch { throw new Error(`Invalid --server URL: ${server}`); }
  if (url.protocol === 'http:') url.protocol = 'ws:';
  else if (url.protocol === 'https:') url.protocol = 'wss:';
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') throw new Error('--server must use http/https/ws/wss');
  if (!url.pathname || url.pathname === '/') url.pathname = '/register';
  if (subdomain) url.searchParams.set('id', subdomain);
  if (token) url.searchParams.set('token', token);
  if (expiresSeconds) url.searchParams.set('expires', String(expiresSeconds));
  if (readOnly) url.searchParams.set('readonly', '1');
  if (follow) url.searchParams.set('follow', '1');
  if (badge) url.searchParams.set('label', badge);
  return url.toString();
}

const redact = (s) => {
  try { const u = new URL(s); if (u.searchParams.has('token')) u.searchParams.set('token', '***'); return u.toString(); }
  catch { return s; }
};
const stColor = (s) => (s >= 500 ? c.r : s >= 400 ? c.y : s >= 300 ? c.cy : c.g);
const sendJson = (ws, obj) => { if (ws?.readyState === WebSocket.OPEN) try { ws.send(JSON.stringify(obj)); } catch {} };
const isStream = (h) => /text\/event-stream|application\/x-ndjson/i.test(h['content-type'] || '') || String(h['x-accel-buffering'] || '').toLowerCase() === 'no';
const filterHeaders = (src, skip) => {
  const out = {};
  for (const [k, v] of Object.entries(src || {})) if (!skip.has(k.toLowerCase())) out[k.toLowerCase()] = v;
  return out;
};
const safeCloseCode = (code) => (Number.isInteger(code) && code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006 ? code : 1000);

function offlineBody(port, msg, err) {
  if (String(msg.headers?.accept || '').toLowerCase().includes('text/html')) {
    return {
      status: 502,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
      bodyBuf: Buffer.from(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Local app unavailable</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#090b10;color:#e8eef7;font-family:system-ui,sans-serif}.c{max-width:420px;background:#10141d;border:1px solid #334155;border-radius:18px;padding:26px}h1{margin:8px 0;font-size:20px}p{margin:0;color:#93a0b5}</style><div class="c"><b>Beam<span style="color:#ffb020">Port</span></b><h1>Local app is not responding</h1><p>Nothing answered on <code>127.0.0.1:${port}</code>. Start the app and refresh.</p></div>`),
    };
  }
  return {
    status: 502,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    bodyBuf: Buffer.from(JSON.stringify({ error: 'Local service unavailable', message: err.message })),
  };
}

function forwardHttp({ port, msg, ws, active, inspector, isReplay = false }) {
  const started = Date.now();
  const method = msg.method || 'GET';
  const shown = msg.query ? `${msg.path}?${msg.query}` : (msg.path || '/');
  const reqBody = msg.body ? Buffer.from(msg.body, 'base64') : null;
  const headers = filterHeaders(msg.headers, SKIP_HTTP);
  headers.host = `127.0.0.1:${port}`;
  if (reqBody) headers['content-length'] = reqBody.length;
  const id = msg.requestId || crypto.randomUUID();
  const replay = { method, path: msg.path || '/', query: msg.query || '', headers: msg.headers || {}, body: msg.body || null };
  let settled = false, streaming = false;

  const log = (kind, status, ms, resHeaders, resBody, resSize, tag = '') => {
    const pfx = isReplay ? `${c.cy}[replay]${c.x} ` : '';
    if (ms != null) console.log(`  ${pfx}${c.b}${method}${c.x} ${shown}  ${stColor(status)}${status}${c.x} ${c.gr}${ms}ms${tag}${c.x}`);
    inspector?.record({ id, time: started, kind, replayed: isReplay, method, path: shown, status, ms, reqHeaders: msg.headers || {}, reqBody: previewBody(reqBody, msg.headers || {}), resHeaders, resBody, resSize }, replay);
  };

  const req = http.request({ protocol: 'http:', hostname: '127.0.0.1', port, method, path: shown, headers }, (res) => {
    const status = res.statusCode || 502;
    if (msg.stream && !isReplay && isStream(res.headers)) {
      streaming = true;
      req.setTimeout(0);
      sendJson(ws, { type: 'response_start', requestId: id, status, headers: res.headers });
      let total = 0, sBytes = 0;
      const sample = [];
      log('stream', status, null, res.headers, '(streaming…)', 0);

      res.on('data', (chunk) => {
        total += chunk.length;
        if (sBytes < 4096) { const t = chunk.subarray(0, 4096 - sBytes); sample.push(t); sBytes += t.length; }
        for (let i = 0; i < chunk.length; i += CHUNK) {
          sendJson(ws, { type: 'response_chunk', requestId: id, chunk: chunk.subarray(i, i + CHUNK).toString('base64') });
        }
      });
      const finish = () => {
        if (settled) return;
        settled = true; active.delete(id);
        sendJson(ws, { type: 'response_end', requestId: id });
        log('stream', status, Date.now() - started, res.headers, previewBody(Buffer.concat(sample), res.headers), total, ' stream');
      };
      res.on('end', finish);
      res.on('error', finish);
      return;
    }

    const chunks = [];
    let total = 0, over = false;
    res.on('data', (ch) => {
      if ((total += ch.length) > MAX_BUF) { over = true; req.destroy(new Error('response exceeded 10 MB limit')); return; }
      chunks.push(ch);
    });
    res.on('end', () => {
      if (settled || over) return;
      settled = true; active.delete(id);
      const buf = Buffer.concat(chunks);
      if (!isReplay) sendJson(ws, { type: 'response', requestId: id, status, headers: res.headers, body: buf.toString('base64') });
      log('http', status, Date.now() - started, res.headers, previewBody(buf, res.headers), buf.length);
    });
  });

  req.setTimeout(25000, () => { if (!streaming) req.destroy(new Error('local request timed out')); });
  req.on('error', (err) => {
    if (settled) return;
    settled = true; active.delete(id);
    if (streaming) { sendJson(ws, { type: 'response_end', requestId: id }); return; }
    const fb = offlineBody(port, msg, err);
    if (!isReplay) sendJson(ws, { type: 'response', requestId: id, status: fb.status, headers: fb.headers, body: fb.bodyBuf.toString('base64') });
    log('http', fb.status, Date.now() - started, fb.headers, err.message, fb.bodyBuf.length);
  });

  active.set(id, req);
  if (reqBody) req.write(reqBody);
  req.end();
}

function openLocalWs({ port, msg, relayWs, localSockets, inspector }) {
  const { streamId } = msg;
  const shown = msg.query ? `${msg.path}?${msg.query}` : (msg.path || '/');
  const headers = filterHeaders(msg.headers, SKIP_WS);
  headers.host = `127.0.0.1:${port}`;
  const wsOpts = { headers, handshakeTimeout: 10000, maxPayload: MAX_BUF };
  const lws = msg.protocol ? new WebSocket(`ws://127.0.0.1:${port}${shown}`, [msg.protocol], wsOpts) : new WebSocket(`ws://127.0.0.1:${port}${shown}`, wsOpts);
  const started = Date.now();
  localSockets.set(streamId, lws);

  lws.on('open', () => {
    console.log(`  ${c.cy}WS${c.x} ${shown}  ${c.g}open${c.x}`);
    sendJson(relayWs, { type: 'ws_opened', streamId, protocol: lws.protocol || '' });
    inspector?.record({ id: streamId, time: started, kind: 'ws', method: 'WS', path: shown, status: 101, ms: Date.now() - started, reqHeaders: msg.headers || {}, resHeaders: { protocol: lws.protocol || 'none' } });
  });
  lws.on('message', (data, isBinary) => sendJson(relayWs, { type: 'ws_frame', streamId, data: (Buffer.isBuffer(data) ? data : Buffer.from(data)).toString('base64'), isBinary: Boolean(isBinary) }));
  lws.on('close', (code, reason) => {
    if (!localSockets.delete(streamId)) return;
    console.log(`  ${c.cy}WS${c.x} ${shown}  ${c.gr}closed (${code || 1000})${c.x}`);
    sendJson(relayWs, { type: 'ws_close', streamId, code: code || 1000, reason: reason ? reason.toString() : '' });
  });
  lws.on('error', () => {});
}

async function resolvePort(raw) {
  if (raw != null && raw !== '') {
    const p = Number(raw);
    if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error('--port must be 1-65535.');
    return p;
  }
  const found = await detectOpenPorts();
  if (found.length === 1) {
    console.log(`  ${c.g}auto-detected${c.x} local app on port ${c.b}${found[0].port}${c.x} (${found[0].hint})`);
    return found[0].port;
  }
  if (found.length > 1 && process.stdin.isTTY) {
    console.log(`\n  ${c.b}Found multiple local servers:${c.x}`);
    found.forEach((f, i) => console.log(`    ${c.y}${i + 1})${c.x} http://127.0.0.1:${f.port}  ${c.d}${f.hint}${c.x}`));
    const chosen = await promptPortChoice(found);
    if (chosen) return chosen;
    throw new Error('No valid port selected.');
  }
  throw new Error('No running dev server detected. Start your app or pass --port <n>.');
}

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); }
  catch (err) { console.error(`${c.r}${err.message}${c.x}`); usage(); process.exit(1); }
  if (opts.help) { usage(); process.exit(0); }

  let port;
  try { port = await resolvePort(opts.port); }
  catch (err) { console.error(`${c.r}${err.message}${c.x}`); usage(); process.exit(1); }

  const subdomain = opts.subdomain ? opts.subdomain.trim().toLowerCase() : null;
  if (subdomain && !ID_RE.test(subdomain)) { console.error(`${c.r}--subdomain must be 3-40 chars (a-z, 0-9, -).${c.x}`); process.exit(1); }
  const token = opts.token ? opts.token.trim() : null;
  if (token && token.length > MAX_TOKEN_LEN) { console.error(`${c.r}--token max ${MAX_TOKEN_LEN} chars.${c.x}`); process.exit(1); }
  let expiresSeconds = 0;
  if (opts.expires) {
    try { expiresSeconds = parseDuration(opts.expires); }
    catch (err) { console.error(`${c.r}${err.message}${c.x}`); process.exit(1); }
  }
  const badge = opts.badge ? opts.badge.trim().slice(0, MAX_LABEL_LEN) : null;
  if (!Number.isInteger(opts.inspectPort) || opts.inspectPort < 1 || opts.inspectPort > 65535) {
    console.error(`${c.r}--inspect-port must be 1-65535.${c.x}`); process.exit(1);
  }
  let endpoint;
  try { endpoint = registerUrl(opts.server, { subdomain, token, expiresSeconds, readOnly: opts.readOnly, follow: opts.follow, badge }); }
  catch (err) { console.error(`${c.r}${err.message}${c.x}`); process.exit(1); }

  const modes = [token && 'passcode protected', opts.readOnly && 'read-only', opts.follow && 'follow live', expiresSeconds && `expires in ${formatDuration(expiresSeconds)}`, badge && `badge "${badge}"`].filter(Boolean);
  console.log(`\n  ${c.b}BeamPort${c.x}\n  ${c.d}forwarding${c.x}  http://127.0.0.1:${port}\n  ${c.d}relay${c.x}       ${redact(endpoint)}`);
  if (modes.length) console.log(`  ${c.d}options${c.x}     ${c.g}${modes.join(' · ')}${c.x}`);
  console.log('');

  probePort(port, 800).then((ok) => {
    if (!ok) console.log(`  ${c.y}note: nothing listening on 127.0.0.1:${port} yet${c.x}`);
  });

  let socket = null, shuttingDown = false, explained = false, connected = false, paused = false, follow = Boolean(opts.follow);
  let shareUrl = '', publicUrl = '', presenterUrl = '', mobileUrl = '', attempt = 0, reconnectTimer = null, heartbeatTimer = null;
  const active = new Map();
  const localSockets = new Map();

  const setPaused = (next) => {
    paused = Boolean(next);
    sendJson(socket, { type: 'pause', paused });
    inspector?.setInfo({ paused });
    console.log(`  ${paused ? `${c.y}paused — visitors see "Be right back"${c.x}` : `${c.g}resumed — showcase is live${c.x}`}`);
  };
  const setFollow = (next) => {
    follow = Boolean(next);
    sendJson(socket, { type: 'follow', enabled: follow });
    inspector?.setInfo({ followEnabled: follow });
    console.log(`  ${follow ? `${c.g}follow ON — judges mirror presenter${c.x}` : `${c.d}follow OFF — judges browse solo${c.x}`}`);
  };

  let inspector = null;
  if (!opts.noInspect) {
    inspector = createInspector({
      preferredPort: opts.inspectPort,
      onTogglePause: setPaused,
      onToggleFollow: setFollow,
      onReplay: (d) => forwardHttp({ port, msg: { ...d, requestId: crypto.randomUUID(), stream: false }, ws: socket, active, inspector, isReplay: true }),
    });
    const inspUrl = await inspector.start();
    if (inspUrl) {
      inspector.setInfo({ port, protected: Boolean(token), readOnly: opts.readOnly });
      console.log(`  ${c.d}inspector${c.x}   ${inspUrl}`);
    }
  }

  const printQr = () => {
    const qr = renderQrTerminal(shareUrl || publicUrl, 2);
    if (qr) console.log(`\n${qr}\n  ${c.d}scan to open on mobile${c.x}\n`);
  };
  const closeLocals = () => {
    for (const r of active.values()) try { r.destroy(); } catch {}
    active.clear();
    for (const s of localSockets.values()) try { s.close(1001, 'tunnel closed'); } catch {}
    localSockets.clear();
  };
  const exit = (code = 0) => {
    if (process.stdin.isTTY && process.stdin.isRaw) try { process.stdin.setRawMode(false); } catch {}
    clearTimeout(reconnectTimer);
    clearInterval(heartbeatTimer);
    closeLocals();
    inspector?.close();
    setTimeout(() => process.exit(code), 150);
  };
  const fail = (msg) => {
    if (!explained && msg) console.error(`  ${c.r}${msg}${c.x}`);
    explained = true;
    exit(1);
  };

  function connect() {
    const ws = new WebSocket(endpoint, { maxPayload: 20 * 1024 * 1024, handshakeTimeout: 15000 });
    socket = ws;
    ws.on('open', () => { attempt = 0; });
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (msg.type === 'pong') return;
      if (msg.type === 'registered') {
        const re = connected;
        connected = true;
        publicUrl = msg.publicUrl;
        shareUrl = msg.shareUrl || msg.publicUrl;
        presenterUrl = msg.presenterUrl || '';
        mobileUrl = msg.mobileUrl || '';
        follow = Boolean(msg.followEnabled);
        inspector?.setInfo({ connected: true, paused, followEnabled: follow, publicUrl, shareUrl, presenterUrl, mobileUrl, protected: Boolean(msg.protected), readOnly: Boolean(msg.readOnly), expiresAt: msg.expiresAt || null });
        if (re) { console.log(`  ${c.g}reconnected${c.x}`); if (paused) sendJson(ws, { type: 'pause', paused: true }); }
        console.log(`  ${c.d}public${c.x}      ${c.b}${c.cy}${publicUrl}${c.x}`);
        if (msg.protected && shareUrl !== publicUrl) console.log(`  ${c.d}share link${c.x}  ${c.b}${c.g}${shareUrl}${c.x}`);
        if (mobileUrl) console.log(`  ${c.d}mobile view${c.x} ${mobileUrl}`);
        if (presenterUrl) console.log(`  ${c.d}presenter${c.x}   ${presenterUrl}`);
        if (msg.expiresAt) console.log(`  ${c.d}expires${c.x}     in ${formatDuration(Math.max(0, Math.round((msg.expiresAt - Date.now()) / 1000)))} (${new Date(msg.expiresAt).toLocaleTimeString()})`);
        if (!re) {
          if (!opts.noCopy) copyToClipboard(shareUrl).then((ok) => ok && console.log(`  ${c.d}clipboard${c.x}   share link copied`));
          if (!opts.noQr) printQr();
          if (opts.open) openBrowser(shareUrl);
        }
        console.log(`  ${c.d}${process.stdin.isTTY ? 'keys: [p] pause  [f] follow  [c] copy  [q] QR  [o] open  [i] inspector  [Ctrl+C] quit' : 'press Ctrl+C to close'}${c.x}\n`);
        return;
      }
      if (msg.type === 'visitor_stats') return inspector?.setInfo({ activeVisitors: Number(msg.activeVisitors) || 0 });
      if (msg.type === 'paused') { paused = Boolean(msg.paused); return inspector?.setInfo({ paused }); }
      if (msg.type === 'follow_state') { follow = Boolean(msg.enabled); return inspector?.setInfo({ followEnabled: follow }); }
      if (msg.type === 'error') { explained = true; return console.error(`  ${c.r}${msg.message}${c.x}`); }
      if (msg.type === 'request_abort') {
        const r = active.get(msg.requestId);
        if (r) { active.delete(msg.requestId); try { r.destroy(); } catch {} }
        return;
      }
      if (msg.type === 'ws_open') return openLocalWs({ port, msg, relayWs: ws, localSockets, inspector });
      if (msg.type === 'ws_frame') {
        const lws = localSockets.get(msg.streamId);
        if (lws?.readyState === WebSocket.OPEN) try { lws.send(Buffer.from(msg.data || '', 'base64'), { binary: Boolean(msg.isBinary) }); } catch {}
        return;
      }
      if (msg.type === 'ws_close') {
        const lws = localSockets.get(msg.streamId);
        if (lws) { localSockets.delete(msg.streamId); try { lws.close(safeCloseCode(Number(msg.code)), String(msg.reason || '').slice(0, 120)); } catch {} }
        return;
      }
      if (msg.type === 'request') forwardHttp({ port, msg, ws, active, inspector });
    });
    ws.on('close', (code, reason) => {
      clearInterval(heartbeatTimer);
      closeLocals();
      inspector?.setInfo({ connected: false });
      if (shuttingDown) return;
      if (code === 4400 || code === 4409 || code === 4410) return fail(reason ? reason.toString() : '');
      const delay = Math.min(15000, 1000 * 2 ** (attempt += 1) / 2);
      console.log(`  ${c.y}connection lost, retrying in ${Math.round(delay / 1000)}s${c.x}`);
      reconnectTimer = setTimeout(connect, delay);
    });
    ws.on('error', () => {});
    clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => sendJson(ws, { type: 'ping' }), HEARTBEAT_MS);
  }

  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n  ${c.d}closing tunnel${c.x}`);
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
      try { socket.close(1000, 'client shutdown'); } catch {}
    }
    exit(0);
  };

  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (k) => {
      if (k === '\u0003') return shutdown();
      const l = k.toLowerCase();
      if (l === 'p') setPaused(!paused);
      else if (l === 'f') setFollow(!follow);
      else if (l === 'c' && shareUrl) copyToClipboard(shareUrl).then((ok) => console.log(`  ${ok ? `${c.g}copied${c.x}` : `${c.y}clipboard unavailable${c.x}`}`));
      else if (l === 'q') printQr();
      else if (l === 'o' && shareUrl) { openBrowser(shareUrl); console.log(`  ${c.d}opened ${shareUrl}${c.x}`); }
      else if (l === 'i' && inspector?.getUrl()) console.log(`  ${c.d}inspector${c.x}   ${inspector.getUrl()}`);
    });
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  connect();
}

main();
