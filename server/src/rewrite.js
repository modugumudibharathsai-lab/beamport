'use strict';

const ATTRS = 'href|src|action|poster|formaction|data-src|data-href|background';
const JS_ASSET_PREFIXES = '(?:assets|static|_next|images|img|fonts|icons|media|build|dist|public)';
const JS_ROOT_FILES = '(?:favicon\\.ico|favicon\\.svg|favicon\\.png|manifest\\.json|manifest\\.webmanifest|robots\\.txt|vite\\.svg)';

function rewriteRootUrl(url, prefix) {
  if (typeof url !== 'string') return url;
  if (!url.startsWith('/') || url.startsWith('//')) return url;
  if (url === prefix || url.startsWith(`${prefix}/`)) return url;
  return `${prefix}${url}`;
}

function rewriteLocation(value, prefix) {
  const mapOne = (item) => {
    if (typeof item !== 'string') return item;
    if (item.startsWith('/') && !item.startsWith('//')) {
      return rewriteRootUrl(item, prefix);
    }
    try {
      const parsed = new URL(item);
      if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]') {
        return rewriteRootUrl(`${parsed.pathname}${parsed.search}${parsed.hash}`, prefix);
      }
    } catch {
      // Leave non-URL values untouched.
    }
    return item;
  };
  return Array.isArray(value) ? value.map(mapOne) : mapOne(value);
}

function rewriteCookie(cookie, prefix) {
  return String(cookie).replace(/\bPath=(\/[^;\s]*)/gi, (_match, rawPath) => {
    if (rawPath === prefix || rawPath.startsWith(`${prefix}/`)) {
      return `Path=${rawPath}`;
    }
    return `Path=${prefix}${rawPath}`;
  });
}

function rewriteCss(css, tunnelId) {
  const prefix = `/t/${tunnelId}`;
  let out = String(css);

  // Rewrite url('/...'), url("/..."), and url(/...)
  out = out.replace(/url\(\s*(['"]?)(\/[^'")\s]+)\1\s*\)/gi, (match, quote, url) => {
    const next = rewriteRootUrl(url, prefix);
    if (next === url) return match;
    return `url(${quote}${next}${quote})`;
  });

  // Rewrite @import '/...' and @import "/..."
  out = out.replace(/@import\s+(['"])(\/[^'"]+)\1/gi, (match, quote, url) => {
    const next = rewriteRootUrl(url, prefix);
    if (next === url) return match;
    return `@import ${quote}${next}${quote}`;
  });

  return out;
}

function rewriteJs(js, tunnelId) {
  const prefix = `/t/${tunnelId}`;
  let out = String(js);

  // Rewrite static ES module imports/exports and dynamic import("/...")
  out = out.replace(/(\b(?:from|import)\s*\(\s*|\bfrom\s+)(['"])(\/[^'"\s]+)\2/g, (match, lead, quote, url) => {
    const next = rewriteRootUrl(url, prefix);
    if (next === url) return match;
    return `${lead}${quote}${next}${quote}`;
  });

  // Rewrite well-known static asset string literals (avoids touching arbitrary "/" strings)
  const assetRe = new RegExp(`(['"\`])(\\/(?:${JS_ASSET_PREFIXES}\\/[^'"\`\\s]*|${JS_ROOT_FILES}))\\1`, 'g');
  out = out.replace(assetRe, (match, quote, url) => {
    const next = rewriteRootUrl(url, prefix);
    if (next === url) return match;
    return `${quote}${next}${quote}`;
  });

  return out;
}

function bridgeScript(prefix) {
  return `<script data-beamport="1">(function(){
    var prefix = ${JSON.stringify(prefix)};
    function map(u) {
      if (typeof u !== "string") return u;
      if (u.charAt(0) === "/" && u.charAt(1) !== "/" && u !== prefix && u.indexOf(prefix + "/") !== 0) return prefix + u;
      try {
        var parsed = new URL(u, window.location.href);
        if (parsed.origin === window.location.origin && parsed.pathname.charAt(0) === "/" && parsed.pathname !== prefix && parsed.pathname.indexOf(prefix + "/") !== 0) {
          return prefix + parsed.pathname + parsed.search + parsed.hash;
        }
      } catch (e) {}
      return u;
    }
    function mapWs(u) {
      if (typeof u !== "string") return u;
      try {
        var parsed = new URL(u, window.location.href);
        var wsOrigin = (window.location.protocol === "https:" ? "wss://" : "ws://") + window.location.host;
        var targetOrigin = parsed.protocol + "//" + parsed.host;
        if (targetOrigin === wsOrigin && parsed.pathname !== prefix && parsed.pathname.indexOf(prefix + "/") !== 0) {
          return wsOrigin + prefix + parsed.pathname + parsed.search;
        }
      } catch (e) {}
      return u;
    }
    if (window.fetch) {
      var origFetch = window.fetch;
      window.fetch = function (input, init) {
        if (typeof input === "string") input = map(input);
        else if (typeof URL !== "undefined" && input instanceof URL) input = map(input.toString());
        else if (input && typeof input.url === "string") {
          var next = map(input.url);
          if (next !== input.url) {
            try { input = new Request(next, input); } catch (e) {}
          }
        }
        return origFetch.call(this, input, init);
      };
    }
    var origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function () {
      var args = Array.prototype.slice.call(arguments);
      args[1] = map(args[1]);
      return origOpen.apply(this, args);
    };
    if (window.EventSource) {
      var OrigES = window.EventSource;
      window.EventSource = function (url, config) {
        return new OrigES(map(String(url)), config);
      };
      window.EventSource.prototype = OrigES.prototype;
    }
    if (window.WebSocket) {
      var OrigWS = window.WebSocket;
      function BeamPortWS(url, protocols) {
        var next = mapWs(String(url));
        return protocols !== undefined ? new OrigWS(next, protocols) : new OrigWS(next);
      }
      BeamPortWS.prototype = OrigWS.prototype;
      BeamPortWS.CONNECTING = OrigWS.CONNECTING;
      BeamPortWS.OPEN = OrigWS.OPEN;
      BeamPortWS.CLOSING = OrigWS.CLOSING;
      BeamPortWS.CLOSED = OrigWS.CLOSED;
      window.WebSocket = BeamPortWS;
    }
    if (window.history) {
      ['pushState', 'replaceState'].forEach(function (method) {
        var orig = window.history[method];
        if (typeof orig !== 'function') return;
        window.history[method] = function (state, unused, url) {
          if (typeof url === 'string') url = map(url);
          return orig.call(this, state, unused, url);
        };
      });
    }
  })();</script>`;
}

function demoBadgeScript(label) {
  if (!label) return '';
  const safeLabel = JSON.stringify(String(label).slice(0, 80));
  return `<script data-beamport-badge="1">(function(){
    function mount() {
      if (document.getElementById('beamport-demo-badge')) return;
      var host = document.createElement('div');
      host.id = 'beamport-demo-badge';
      host.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:2147483647;pointer-events:auto;';
      var shadow = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
      var box = document.createElement('div');
      box.style.cssText = 'display:flex;align-items:center;gap:8px;padding:7px 11px;border-radius:999px;background:rgba(9,11,16,0.9);color:#e8eef7;border:1px solid rgba(255,176,32,0.42);font:500 12px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;box-shadow:0 10px 28px rgba(0,0,0,0.35);backdrop-filter:blur(8px);';
      var dot = document.createElement('span');
      dot.style.cssText = 'width:7px;height:7px;border-radius:999px;background:#c6f25c;box-shadow:0 0 0 3px rgba(198,242,92,0.2);flex:none;';
      var text = document.createElement('span');
      text.textContent = ${safeLabel};
      var close = document.createElement('button');
      close.type = 'button';
      close.setAttribute('aria-label', 'Dismiss demo badge');
      close.textContent = '\\u00d7';
      close.style.cssText = 'margin-left:2px;border:0;background:transparent;color:#93a0b5;font-size:15px;line-height:1;cursor:pointer;padding:0 2px;';
      close.addEventListener('click', function(){ host.remove(); });
      box.appendChild(dot);
      box.appendChild(text);
      box.appendChild(close);
      shadow.appendChild(box);
      (document.body || document.documentElement).appendChild(host);
    }
    if (document.body) mount();
    else document.addEventListener('DOMContentLoaded', mount, { once: true });
  })();</script>`;
}

function followScript(prefix, { enabled, isPresenter }) {
  const cfg = JSON.stringify({
    prefix,
    enabled: Boolean(enabled),
    isPresenter: Boolean(isPresenter),
    postUrl: `${prefix}/.beamport/follow`,
    eventsUrl: `${prefix}/.beamport/follow/events`,
  });
  return `<script data-beamport-follow="1">(function(){
    var cfg = ${cfg};
    var p = cfg.prefix;
    var active = cfg.enabled;
    var following = true;
    try { if (sessionStorage.getItem('bp.unfollow:' + p) === '1') following = false; } catch (e) {}
    var isSyncing = false;
    var pillBtn = null;
    var pillDot = null;
    var pillText = null;
    function renderPill() {
      var host = document.getElementById('beamport-follow-pill');
      if (!cfg.isPresenter && !active) { if (host) host.remove(); return; }
      if (!host) {
        host = document.createElement('div');
        host.id = 'beamport-follow-pill';
        host.style.cssText = 'position:fixed;left:14px;bottom:14px;z-index:2147483647;';
        var sh = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
        var box = document.createElement('div');
        box.style.cssText = 'display:flex;align-items:center;gap:8px;padding:7px 11px;border-radius:999px;background:rgba(9,11,16,0.92);color:#e8eef7;border:1px solid rgba(148,163,184,0.3);font:500 12px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;box-shadow:0 10px 28px rgba(0,0,0,0.35);backdrop-filter:blur(8px);';
        pillDot = document.createElement('span');
        pillDot.style.cssText = 'width:7px;height:7px;border-radius:999px;flex:none;';
        pillText = document.createElement('span');
        pillBtn = document.createElement('button');
        pillBtn.type = 'button';
        pillBtn.style.cssText = 'border:0;border-radius:999px;background:rgba(255,176,32,0.18);color:#ffb020;font:600 11px/1 system-ui,sans-serif;padding:4px 8px;cursor:pointer;';
        box.appendChild(pillDot);
        box.appendChild(pillText);
        box.appendChild(pillBtn);
        sh.appendChild(box);
        (document.body || document.documentElement).appendChild(host);
        pillBtn.addEventListener('click', function () {
          if (cfg.isPresenter) {
            fetch(cfg.postUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: !active }) });
          } else {
            following = !following;
            try { sessionStorage.setItem('bp.unfollow:' + p, following ? '0' : '1'); } catch (e) {}
            renderPill();
          }
        });
      }
      if (cfg.isPresenter) {
        pillDot.style.background = active ? '#c6f25c' : '#93a0b5';
        pillText.textContent = active ? 'Presenting live' : 'Presenter mode';
        pillBtn.textContent = active ? 'Stop follow' : 'Lead viewers';
      } else {
        pillDot.style.background = following ? '#c6f25c' : '#ffb020';
        pillText.textContent = following ? 'Following presenter' : 'Browsing solo';
        pillBtn.textContent = following ? 'Unfollow' : 'Follow';
      }
    }
    if (document.body) renderPill();
    else document.addEventListener('DOMContentLoaded', renderPill, { once: true });

    if (cfg.isPresenter) {
      var lastSent = 0;
      var sendState = function (force) {
        var now = Date.now();
        if (!force && now - lastSent < 220) return;
        lastSent = now;
        var doc = document.documentElement;
        var maxScroll = Math.max(0, (doc.scrollHeight || 0) - window.innerHeight);
        var ratio = maxScroll > 0 ? Math.min(1, Math.max(0, window.scrollY / maxScroll)) : 0;
        var path = window.location.pathname + window.location.search + window.location.hash;
        fetch(cfg.postUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ path: path, scrollRatio: ratio }),
          keepalive: true,
        }).catch(function () {});
      };
      window.addEventListener('scroll', function () { if (active) sendState(false); }, { passive: true });
      window.addEventListener('popstate', function () { if (active) sendState(true); });
      window.addEventListener('hashchange', function () { if (active) sendState(true); });
      if (active) setTimeout(function () { sendState(true); }, 60);
      ['pushState', 'replaceState'].forEach(function (m) {
        var orig = window.history && window.history[m];
        if (typeof orig !== 'function') return;
        window.history[m] = function () {
          var r = orig.apply(this, arguments);
          if (active) setTimeout(function () { sendState(true); }, 0);
          return r;
        };
      });
    }

    if (window.EventSource) {
      var es = new EventSource(cfg.eventsUrl);
      es.addEventListener('follow', function (ev) {
        try {
          var data = JSON.parse(ev.data);
          if (typeof data.enabled === 'boolean') {
            active = data.enabled;
            renderPill();
          }
          if (cfg.isPresenter || !active || !following || isSyncing) return;
          if (typeof data.path === 'string' && data.path.indexOf(p + '/') === 0) {
            var here = window.location.pathname + window.location.search + window.location.hash;
            if (data.path !== here) {
              isSyncing = true;
              window.location.href = data.path;
              return;
            }
          }
          if (typeof data.scrollRatio === 'number') {
            var doc = document.documentElement;
            var maxScroll = Math.max(0, (doc.scrollHeight || 0) - window.innerHeight);
            var targetY = Math.round(data.scrollRatio * maxScroll);
            if (Math.abs(window.scrollY - targetY) > 12) {
              window.scrollTo({ top: targetY, behavior: 'smooth' });
            }
          }
        } catch (e) {}
      });
    }
  })();</script>`;
}

function rewriteHtml(html, tunnelId, options = {}) {
  const prefix = `/t/${tunnelId}`;
  const attrRe = new RegExp(`\\b(${ATTRS})\\s*=\\s*(["'])(\\/[^"']*)\\2`, 'gi');

  let out = String(html).replace(attrRe, (match, attr, quote, url) => {
    const next = rewriteRootUrl(url, prefix);
    if (next === url) return match;
    return `${attr}=${quote}${next}${quote}`;
  });

  out = out.replace(/\bsrcset\s*=\s*(["'])([^"']*)\1/gi, (match, quote, value) => {
    const rewritten = value.split(',').map((part) => {
      const trimmed = part.trim();
      if (!trimmed) return part;
      const pieces = trimmed.split(/\s+/);
      pieces[0] = rewriteRootUrl(pieces[0], prefix);
      return pieces.join(' ');
    }).join(', ');
    return `srcset=${quote}${rewritten}${quote}`;
  });

  out = out.replace(/url\(\s*(['"]?)(\/[^'")]+)\1\s*\)/gi, (match, quote, url) => {
    const next = rewriteRootUrl(url, prefix);
    if (next === url) return match;
    return `url(${quote}${next}${quote})`;
  });

  out = out.replace(/@import\s+(['"])(\/[^'"]+)\1/gi, (match, quote, url) => {
    const next = rewriteRootUrl(url, prefix);
    if (next === url) return match;
    return `@import ${quote}${next}${quote}`;
  });

  const snippet =
    bridgeScript(prefix) +
    (options.badge ? demoBadgeScript(options.badge) : '') +
    (options.followCapable ? followScript(prefix, { enabled: options.followEnabled, isPresenter: options.isPresenter }) : '');
  if (/<head[^>]*>/i.test(out)) {
    out = out.replace(/<head[^>]*>/i, (match) => `${match}${snippet}`);
  } else {
    out = snippet + out;
  }
  return out;
}

module.exports = {
  rewriteRootUrl,
  rewriteLocation,
  rewriteCookie,
  rewriteCss,
  rewriteJs,
  rewriteHtml,
};
