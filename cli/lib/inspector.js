'use strict';

const http = require('http');

const MAX_ENTRIES = 100;
const MAX_PREVIEW = 16 * 1024;
const TEXT_RE = /^(text\/)|json|javascript|xml|x-www-form-urlencoded|svg/;

function previewBody(buf, headers) {
  if (!buf || !buf.length) return '';
  const raw = headers && (headers['content-type'] || headers['Content-Type']);
  const ct = String(Array.isArray(raw) ? raw[0] : raw || '').toLowerCase();
  if (!TEXT_RE.test(ct)) return `[binary · ${buf.length} B]`;
  return buf.subarray(0, MAX_PREVIEW).toString('utf8') + (buf.length > MAX_PREVIEW ? `\n… (${buf.length} B total)` : '');
}

function sanitizeHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    const l = k.toLowerCase();
    out[k] = l === 'cookie' || l === 'authorization' ? '[redacted]' : v;
  }
  return out;
}

const DASHBOARD_HTML = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BeamPort Inspector</title><style>
:root{color-scheme:dark;--bg:#090b10;--p:#10141d;--p2:#0c0f16;--ln:rgba(148,163,184,.2);--tx:#e8eef7;--mu:#93a0b5;--am:#ffb020;--lm:#c6f25c;--cy:#5ce1e6;--dg:#ff6b81}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--tx);font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
code,pre,.m{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
header{position:sticky;top:0;z-index:5;display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;padding:12px 18px;background:rgba(9,11,16,.92);border-bottom:1px solid var(--ln)}
.br{font-weight:700;font-size:15px}.br span{color:var(--am)}.br small{color:var(--mu);font-weight:400;margin-left:6px;font-size:12px}
.rowx{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.bg{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:999px;border:1px solid var(--ln);background:var(--p);font-size:12px;color:var(--mu)}
.bg.live{color:var(--lm);border-color:rgba(198,242,92,.35)}.bg.warn{color:var(--am);border-color:rgba(255,176,32,.35)}.dt{width:7px;height:7px;border-radius:999px;background:currentColor}
button{border:1px solid var(--ln);background:var(--p);color:var(--tx);padding:6px 11px;border-radius:8px;cursor:pointer;font:inherit;font-weight:600;font-size:12px}
button.pr{background:var(--am);color:#1a1203;border-color:transparent}
.sum{display:flex;flex-wrap:wrap;gap:14px;align-items:center;padding:9px 18px;border-bottom:1px solid var(--ln);background:var(--p2);font-size:13px}.sum a{color:var(--lm);text-decoration:none}
.grid{display:grid;grid-template-columns:minmax(300px,1fr) minmax(340px,1.15fr);min-height:calc(100vh - 96px)}@media(max-width:820px){.grid{grid-template-columns:1fr}}
.list{border-right:1px solid var(--ln);overflow:auto;max-height:calc(100vh - 96px)}
.r{display:grid;grid-template-columns:54px 1fr 44px 56px;gap:8px;align-items:center;padding:9px 13px;border-bottom:1px solid rgba(148,163,184,.1);cursor:pointer}
.r:hover{background:rgba(255,255,255,.03)}.r.on{background:rgba(255,176,32,.1);border-left:3px solid var(--am);padding-left:10px}
.p{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px}.sub{color:var(--mu);font-size:11px;margin-top:2px}
.st{font-weight:700;font-size:12px;text-align:right}.s2{color:var(--lm)}.s3{color:var(--cy)}.s4{color:var(--am)}.s5{color:var(--dg)}.ms{color:var(--mu);font-size:12px;text-align:right}
.det{padding:16px 18px;overflow:auto;max-height:calc(100vh - 96px)}.em{color:var(--mu);padding:34px 18px;text-align:center}
h2{margin:0 0 8px;font-size:15px;display:flex;flex-wrap:wrap;gap:10px;align-items:center}h3{margin:14px 0 6px;font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:var(--mu)}
pre{margin:0;padding:11px;border-radius:9px;border:1px solid var(--ln);background:#06080d;overflow:auto;max-height:260px;font-size:12px;white-space:pre-wrap;word-break:break-word}
.tg{font-size:10px;padding:1px 5px;border-radius:4px;background:rgba(92,225,230,.12);color:var(--cy);margin-left:6px}
</style></head><body>
<header><div class="br">Beam<span>Port</span><small>Inspector</small></div><div class="rowx" id="b"></div><div class="rowx"><button id="fl">Follow: off</button><button id="cp">Copy link</button><button id="ps" class="pr">Pause</button><button id="cl">Clear</button></div></header>
<div class="sum" id="s"></div>
<div class="grid"><div class="list" id="l"><div class="em">Waiting for requests…</div></div><div class="det" id="d"><div class="em">Select a request to inspect or replay.</div></div></div>
<script>(function(){
var st={info:{},entries:[],sel:null},$=function(i){return document.getElementById(i)},B=$('b'),S=$('s'),L=$('l'),D=$('d'),P=$('ps'),F=$('fl'),C=$('cp');
var esc=function(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')};
var sc=function(c){return c>=500?'s5':c>=400?'s4':c>=300?'s3':'s2'};
function exp(ms){var d=Math.max(0,Math.round((ms-Date.now())/1000));if(!d)return'expired';if(d<60)return d+'s left';var h=Math.floor(d/3600),m=Math.floor(d%3600/60);return h?h+'h '+m+'m left':m+'m left'}
function rH(){var i=st.info,x=[];
x.push(i.paused?'<span class="bg warn"><span class="dt"></span>Paused</span>':i.connected?'<span class="bg live"><span class="dt"></span>Live</span>':'<span class="bg"><span class="dt"></span>Connecting</span>');
var v=i.activeVisitors||0;x.push('<span class="bg">'+v+' visitor'+(v===1?'':'s')+'</span>');
if(i.protected)x.push('<span class="bg warn">Passcode</span>');if(i.readOnly)x.push('<span class="bg warn">Read-only</span>');
if(i.expiresAt)x.push('<span class="bg warn">'+esc(exp(i.expiresAt))+'</span>');
B.innerHTML=x.join('');P.textContent=i.paused?'Resume':'Pause';F.textContent=i.followEnabled?'Follow: ON':'Follow: off';var u=i.shareUrl||i.publicUrl||'';
S.innerHTML='<span>Local <code>127.0.0.1:'+esc(i.port||'')+'</code></span>'+(u?'<span>Public <a class="m" href="'+esc(u)+'" target="_blank" rel="noreferrer">'+esc(u)+'</a></span>':'')+(i.mobileUrl?'<span><a class="m" href="'+esc(i.mobileUrl)+'" target="_blank" rel="noreferrer">Mobile frame</a></span>':'')+(i.presenterUrl?'<span><a class="m" href="'+esc(i.presenterUrl)+'" target="_blank" rel="noreferrer">Presenter link</a></span>':'')+'<span>Hits <b>'+st.entries.length+'</b></span>'}
function rL(){if(!st.entries.length){L.innerHTML='<div class="em">Waiting for requests…</div>';return}
L.innerHTML=st.entries.map(function(e){var tg=e.kind==='ws'?'WS':e.kind==='stream'?'SSE':e.replayed?'REPLAY':'';
return'<div class="r'+(e.id===st.sel?' on':'')+'" data-id="'+esc(e.id)+'"><b class="m" style="font-size:12px">'+esc(e.method)+'</b><div class="p m">'+esc(e.path)+(tg?'<span class="tg">'+tg+'</span>':'')+'<div class="sub">'+esc(new Date(e.time).toLocaleTimeString())+(e.resSize?' · '+e.resSize+' B':'')+'</div></div><span class="st m '+sc(e.status)+'">'+esc(e.status||'…')+'</span><span class="ms m">'+(e.ms!=null?e.ms+'ms':'')+'</span></div>'}).join('');
L.querySelectorAll('.r').forEach(function(el){el.onclick=function(){st.sel=el.dataset.id;rL();rD()}})}
function rD(){var e=st.entries.find(function(x){return x.id===st.sel});if(!e){D.innerHTML='<div class="em">Select a request to inspect or replay.</div>';return}
D.innerHTML='<h2><span class="m">'+esc(e.method)+' '+esc(e.path)+'</span><span class="st m '+sc(e.status)+'">'+esc(e.status)+'</span>'+(e.kind!=='ws'?'<button id="rp" class="pr" style="margin-left:auto">Replay</button>':'')+'</h2><h3>Request Headers</h3><pre>'+esc(JSON.stringify(e.reqHeaders||{},null,2))+'</pre>'+(e.reqBody?'<h3>Request Body</h3><pre>'+esc(e.reqBody)+'</pre>':'')+'<h3>Response Headers</h3><pre>'+esc(JSON.stringify(e.resHeaders||{},null,2))+'</pre>'+(e.resBody?'<h3>Response Body</h3><pre>'+esc(e.resBody)+'</pre>':'');
var r=$('rp');if(r)r.onclick=function(){fetch('/api/replay/'+encodeURIComponent(e.id),{method:'POST'})}}
var all=function(){rH();rL();rD()};
fetch('/api/state').then(function(r){return r.json()}).then(function(d){st.info=d.info||{};st.entries=d.entries||[];all()});
var es=new EventSource('/events');
es.addEventListener('state',function(ev){st.info=JSON.parse(ev.data);rH()});
es.addEventListener('entry',function(ev){var e=JSON.parse(ev.data),i=st.entries.findIndex(function(x){return x.id===e.id});if(i>=0)st.entries[i]=e;else st.entries.unshift(e);if(st.entries.length>100)st.entries.length=100;rL();rH();if(st.sel===e.id)rD()});
es.addEventListener('clear',function(){st.entries=[];st.sel=null;all()});
P.onclick=function(){fetch('/api/pause',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({paused:!st.info.paused})})};
F.onclick=function(){fetch('/api/follow',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({enabled:!st.info.followEnabled})})};
$('cl').onclick=function(){fetch('/api/clear',{method:'POST'})};
C.onclick=function(){var u=st.info.shareUrl||st.info.publicUrl||'';if(u&&navigator.clipboard)navigator.clipboard.writeText(u).then(function(){C.textContent='Copied!';setTimeout(function(){C.textContent='Copy link'},1200)})};
setInterval(rH,15000)})();</script></body></html>`;

function createInspector({ preferredPort = 4040, onTogglePause, onToggleFollow, onReplay }) {
  const entries = [];
  const rawRequests = new Map();
  const clients = new Set();
  let info = { connected: false, paused: false, followEnabled: false, port: null, publicUrl: '', shareUrl: '', presenterUrl: '', mobileUrl: '', protected: false, readOnly: false, expiresAt: null, activeVisitors: 0 };
  let server = null;
  let actualPort = null;

  const broadcast = (event, data) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) {
      try { res.write(payload); } catch { clients.delete(res); }
    }
  };
  const setInfo = (patch) => { info = { ...info, ...patch }; broadcast('state', info); };
  const record = (entry, replayData = null) => {
    const clean = { ...entry, reqHeaders: sanitizeHeaders(entry.reqHeaders), resHeaders: sanitizeHeaders(entry.resHeaders) };
    const idx = entries.findIndex((i) => i.id === clean.id);
    if (idx >= 0) entries[idx] = clean;
    else entries.unshift(clean);
    if (entries.length > MAX_ENTRIES) {
      const removed = entries.pop();
      if (removed) rawRequests.delete(removed.id);
    }
    if (replayData) rawRequests.set(clean.id, replayData);
    broadcast('entry', clean);
  };
  const sendJson = (res, status, obj) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(obj));
  };

  function handle(req, res) {
    const host = String(req.headers.host || '').split(':')[0].toLowerCase();
    if (host && host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') {
      res.writeHead(403, { 'content-type': 'text/plain' });
      return res.end('Forbidden');
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const { pathname } = new URL(req.url, 'http://127.0.0.1');

    if (pathname === '/' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(DASHBOARD_HTML);
    }
    if (pathname === '/api/state' && req.method === 'GET') return sendJson(res, 200, { info, entries });
    if (pathname === '/events' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(`event: state\ndata: ${JSON.stringify(info)}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (pathname === '/api/pause' && req.method === 'POST') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        let next = !info.paused;
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (typeof parsed.paused === 'boolean') next = parsed.paused;
        } catch { /* toggle */ }
        if (onTogglePause) onTogglePause(next);
        sendJson(res, 200, { ok: true, paused: next });
      });
      return;
    }
    if (pathname === '/api/follow' && req.method === 'POST') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        let next = !info.followEnabled;
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (typeof parsed.enabled === 'boolean') next = parsed.enabled;
        } catch { /* toggle */ }
        if (onToggleFollow) onToggleFollow(next);
        sendJson(res, 200, { ok: true, enabled: next });
      });
      return;
    }
    if (pathname === '/api/clear' && req.method === 'POST') {
      entries.length = 0;
      rawRequests.clear();
      broadcast('clear', {});
      return sendJson(res, 200, { ok: true });
    }
    if (pathname.startsWith('/api/replay/') && req.method === 'POST') {
      const data = rawRequests.get(decodeURIComponent(pathname.slice(12)));
      if (!data || !onReplay) return sendJson(res, 404, { error: 'Not found' });
      onReplay(data);
      return sendJson(res, 200, { ok: true });
    }
    sendJson(res, 404, { error: 'Not found' });
  }

  const listen = (port, left) => new Promise((resolve) => {
    const srv = http.createServer(handle);
    srv.once('error', (err) => resolve(err.code === 'EADDRINUSE' && left > 0 ? listen(port + 1, left - 1) : null));
    srv.listen(port, '127.0.0.1', () => { server = srv; actualPort = port; resolve(`http://127.0.0.1:${port}`); });
  });

  return {
    start: () => listen(preferredPort, 10),
    close: () => {
      for (const res of clients) { try { res.end(); } catch { /* ignore */ } }
      clients.clear();
      if (server) { try { server.close(); } catch { /* ignore */ } server = null; }
    },
    setInfo,
    record,
    getUrl: () => (actualPort ? `http://127.0.0.1:${actualPort}` : null),
    previewBody,
  };
}

module.exports = { createInspector, previewBody };
