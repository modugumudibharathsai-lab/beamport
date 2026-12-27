'use strict';

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function layout(title, bodyHtml, extraHead = '') {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${extraHead}
  <title>${escapeHtml(title)} — BeamPort</title>
  <style>
    :root {
      color-scheme: dark;
      --ink: #090b10;
      --panel: rgba(16, 20, 29, 0.92);
      --line: rgba(148, 163, 184, 0.22);
      --text: #e8eef7;
      --muted: #93a0b5;
      --amber: #ffb020;
      --lime: #c6f25c;
      --danger: #ff6b81;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 1.5rem;
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background-color: var(--ink);
      background-image:
        radial-gradient(700px 360px at 85% -5%, rgba(255, 176, 32, 0.16), transparent 60%),
        radial-gradient(600px 340px at 10% 100%, rgba(198, 242, 92, 0.08), transparent 55%);
    }
    .card {
      width: min(440px, 100%);
      background: var(--panel);
      border: 1px solid var(--line);
      border-radius: 1.25rem;
      padding: 1.75rem;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.35);
    }
    .brand {
      font-weight: 700;
      font-size: 0.95rem;
      letter-spacing: 0.02em;
      margin-bottom: 1.25rem;
    }
    .brand span { color: var(--amber); }
    h1 {
      margin: 0 0 0.5rem;
      font-size: 1.4rem;
      line-height: 1.25;
    }
    p {
      margin: 0 0 1rem;
      color: var(--muted);
      font-size: 0.95rem;
      line-height: 1.55;
    }
    .pill {
      display: inline-block;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.85rem;
      color: var(--lime);
      background: rgba(198, 242, 92, 0.08);
      border: 1px solid rgba(198, 242, 92, 0.25);
      border-radius: 999px;
      padding: 0.2rem 0.65rem;
      margin-bottom: 1rem;
    }
    .pill.warn {
      color: var(--amber);
      background: rgba(255, 176, 32, 0.1);
      border-color: rgba(255, 176, 32, 0.3);
    }
    .error {
      color: var(--danger);
      background: rgba(255, 107, 129, 0.08);
      border: 1px solid rgba(255, 107, 129, 0.28);
      border-radius: 0.75rem;
      padding: 0.65rem 0.85rem;
      font-size: 0.9rem;
      margin-bottom: 1rem;
    }
    label {
      display: block;
      font-size: 0.85rem;
      color: var(--muted);
      margin-bottom: 0.4rem;
    }
    input[type="password"] {
      width: 100%;
      border-radius: 0.8rem;
      border: 1px solid var(--line);
      background: rgba(5, 7, 12, 0.7);
      color: var(--text);
      padding: 0.75rem 0.9rem;
      font: inherit;
      margin-bottom: 0.9rem;
    }
    input[type="password"]:focus {
      outline: 2px solid var(--amber);
      outline-offset: 2px;
    }
    button, a.btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      border: 0;
      border-radius: 0.8rem;
      padding: 0.75rem 1rem;
      background: var(--amber);
      color: #1a1203;
      font: inherit;
      font-weight: 700;
      text-decoration: none;
      cursor: pointer;
    }
    .meta {
      margin-top: 1.1rem;
      font-size: 0.8rem;
      color: var(--muted);
      text-align: center;
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="brand">Beam<span>Port</span></div>
    ${bodyHtml}
  </main>
</body>
</html>`;
}

function renderStatusPage({ title, heading, message, badge, badgeTone, retryUrl, autoRefreshSeconds }) {
  const pillClass = badgeTone === 'warn' ? 'pill warn' : 'pill';
  const badgeHtml = badge ? `<div class="${pillClass}">${escapeHtml(badge)}</div>` : '';
  const retryHtml = retryUrl ? `<a class="btn" href="${escapeHtml(retryUrl)}">Try again</a>` : '';
  const refreshTag = autoRefreshSeconds ? `<meta http-equiv="refresh" content="${Number(autoRefreshSeconds)}">` : '';
  return layout(
    title,
    `${badgeHtml}<h1>${escapeHtml(heading)}</h1><p>${escapeHtml(message)}</p>${retryHtml}<div class="meta">Secure localhost showcase via BeamPort</div>`,
    refreshTag,
  );
}

function renderGatePage({ tunnelId, unlockUrl, nextUrl, invalid, lockedMinutes }) {
  let errHtml = '';
  if (lockedMinutes) {
    errHtml = `<div class="error">Too many incorrect attempts. Please wait ${escapeHtml(lockedMinutes)} minute${Number(lockedMinutes) === 1 ? '' : 's'} and try again.</div>`;
  } else if (invalid) {
    errHtml = `<div class="error">Incorrect passcode. Please check the link or ask the presenter.</div>`;
  }
  const disabledAttr = lockedMinutes ? ' disabled' : '';
  return layout(
    'Passcode required',
    `<div class="pill">/t/${escapeHtml(tunnelId)}/</div>
     <h1>Enter showcase passcode</h1>
     <p>This live preview is protected by the presenter. Enter the passcode to open the app.</p>
     ${errHtml}
     <form method="POST" action="${escapeHtml(unlockUrl)}">
       <input type="hidden" name="next" value="${escapeHtml(nextUrl)}">
       <label for="token">Passcode</label>
       <input id="token" name="token" type="password" autocomplete="current-password" placeholder="Enter passcode" required autofocus${disabledAttr}>
       <button type="submit"${disabledAttr}>Open preview</button>
     </form>
     <div class="meta">Your browser will remember access for this tunnel session.</div>`,
  );
}

function renderDeviceFramePage({ tunnelId, innerUrl, mode }) {
  const initialMode = mode === 'tablet' ? 'tablet' : 'mobile';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Device preview — BeamPort</title>
  <style>
    :root { color-scheme: dark; --ink:#090b10; --panel:rgba(16,20,29,.94); --line:rgba(148,163,184,.22); --text:#e8eef7; --muted:#93a0b5; --amber:#ffb020; --lime:#c6f25c; }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; display: flex; flex-direction: column;
      background-color: var(--ink);
      background-image:
        radial-gradient(800px 380px at 85% -10%, rgba(255,176,32,.14), transparent 55%),
        radial-gradient(700px 360px at 10% 100%, rgba(198,242,92,.08), transparent 55%);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    header {
      display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between;
      padding: 10px 18px; background: var(--panel); border-bottom: 1px solid var(--line);
    }
    .brand { font-weight: 700; font-size: 15px; display: flex; align-items: center; gap: 10px; }
    .brand span { color: var(--amber); }
    .pill { font-family: ui-monospace, Menlo, monospace; font-size: 12px; color: var(--lime); padding: 2px 8px; border-radius: 999px; border: 1px solid rgba(198,242,92,.25); background: rgba(198,242,92,.07); }
    .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    button, a.btn {
      border: 1px solid var(--line); background: rgba(5,7,12,.7); color: var(--text);
      padding: 6px 11px; border-radius: 9px; font: inherit; font-size: 12.5px; font-weight: 600;
      cursor: pointer; text-decoration: none;
    }
    button.active { background: var(--amber); color: #1a1203; border-color: transparent; }
    .stage {
      flex: 1; display: grid; place-items: center; padding: 24px 16px; overflow: auto;
    }
    .device {
      position: relative; background: #0c0f16; border: 10px solid #1e2533;
      box-shadow: 0 32px 80px rgba(0,0,0,.55), 0 0 0 1px rgba(255,255,255,.08);
      transition: width .22s ease, height .22s ease, border-radius .22s ease;
      display: flex; flex-direction: column; overflow: hidden;
    }
    .device.mobile { width: 390px; height: 844px; border-radius: 44px; }
    .device.mobile.land { width: 844px; height: 390px; border-radius: 36px; }
    .device.tablet { width: 820px; height: 1120px; border-radius: 28px; }
    .device.tablet.land { width: 1120px; height: 820px; border-radius: 28px; }
    .notch {
      position: absolute; top: 10px; left: 50%; transform: translateX(-50%);
      width: 96px; height: 22px; border-radius: 999px; background: #05070c; z-index: 2; pointer-events: none;
    }
    .device.tablet .notch, .device.land .notch { display: none; }
    iframe { width: 100%; height: 100%; border: 0; background: #fff; }
    .dims { text-align: center; font-size: 12px; color: var(--muted); padding: 0 12px 14px; font-family: ui-monospace, Menlo, monospace; }
  </style>
</head>
<body>
  <header>
    <div class="brand">Beam<span>Port</span><span class="pill">/t/${escapeHtml(tunnelId)}/</span></div>
    <div class="controls">
      <button type="button" data-mode="mobile" class="${initialMode === 'mobile' ? 'active' : ''}">Mobile</button>
      <button type="button" data-mode="tablet" class="${initialMode === 'tablet' ? 'active' : ''}">Tablet</button>
      <button type="button" id="rotate">Rotate</button>
      <button type="button" id="copy">Copy link</button>
      <a class="btn" href="${escapeHtml(innerUrl)}">Open full screen</a>
    </div>
  </header>
  <main class="stage">
    <div id="device" class="device ${initialMode}">
      <div class="notch" aria-hidden="true"></div>
      <iframe src="${escapeHtml(innerUrl)}" title="BeamPort live preview" allow="clipboard-read; clipboard-write; fullscreen"></iframe>
    </div>
  </main>
  <div class="dims" id="dims"></div>
  <script>
    (function () {
      var device = document.getElementById('device');
      var dims = document.getElementById('dims');
      var mode = ${JSON.stringify(initialMode)};
      var land = false;
      function update() {
        device.className = 'device ' + mode + (land ? ' land' : '');
        var w = mode === 'mobile' ? (land ? 844 : 390) : (land ? 1120 : 820);
        var h = mode === 'mobile' ? (land ? 390 : 844) : (land ? 820 : 1120);
        dims.textContent = mode + ' · ' + w + ' × ' + h + (land ? ' (landscape)' : ' (portrait)');
        document.querySelectorAll('[data-mode]').forEach(function (b) {
          b.classList.toggle('active', b.getAttribute('data-mode') === mode);
        });
      }
      document.querySelectorAll('[data-mode]').forEach(function (b) {
        b.addEventListener('click', function () { mode = b.getAttribute('data-mode'); update(); });
      });
      document.getElementById('rotate').addEventListener('click', function () { land = !land; update(); });
      var copyBtn = document.getElementById('copy');
      copyBtn.addEventListener('click', function () {
        if (navigator.clipboard) navigator.clipboard.writeText(window.location.href).then(function () {
          copyBtn.textContent = 'Copied!';
          setTimeout(function () { copyBtn.textContent = 'Copy link'; }, 1200);
        });
      });
      update();
    })();
  </script>
</body>
</html>`;
}

function renderSnapshotPage({ tunnelId, snapshotHtml, savedAt, statusUrl, retryUrl }) {
  const safeSrcdoc = escapeHtml(snapshotHtml);
  const agoSec = Math.max(1, Math.round((Date.now() - savedAt) / 1000));
  const agoLabel = agoSec < 60 ? `${agoSec}s ago` : `${Math.round(agoSec / 60)}m ago`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Reconnecting snapshot — BeamPort</title>
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; height: 100%; overflow: hidden; background: #090b10; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    .bar {
      display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between;
      padding: 9px 14px; background: rgba(16,20,29,.97); color: #e8eef7;
      border-bottom: 1px solid rgba(255,176,32,.38); font-size: 13px;
    }
    .left { display: flex; align-items: center; gap: 9px; }
    .dot { width: 8px; height: 8px; border-radius: 999px; background: #ffb020; box-shadow: 0 0 0 4px rgba(255,176,32,.2); }
    .muted { color: #93a0b5; }
    a.btn {
      padding: 5px 11px; border-radius: 8px; background: #ffb020; color: #1a1203;
      text-decoration: none; font-weight: 700; font-size: 12px;
    }
    iframe { display: block; width: 100%; height: calc(100% - 44px); border: 0; background: #fff; }
  </style>
</head>
<body>
  <div class="bar">
    <div class="left">
      <span class="dot"></span>
      <strong>Presenter reconnecting…</strong>
      <span class="muted">Showing cached snapshot of /t/${escapeHtml(tunnelId)}/ (${escapeHtml(agoLabel)})</span>
    </div>
    <a class="btn" href="${escapeHtml(retryUrl)}">Retry now</a>
  </div>
  <iframe sandbox="" srcdoc="${safeSrcdoc}" title="Cached offline snapshot"></iframe>
  <script>
    (function () {
      var statusUrl = ${JSON.stringify(statusUrl)};
      var retryUrl = ${JSON.stringify(retryUrl)};
      var timer = setInterval(function () {
        fetch(statusUrl, { cache: 'no-store' })
          .then(function (r) { return r.json(); })
          .then(function (d) {
            if (d && d.online && !d.paused) {
              clearInterval(timer);
              window.location.href = retryUrl;
            }
          })
          .catch(function () {});
      }, 4000);
    })();
  </script>
</body>
</html>`;
}

module.exports = {
  escapeHtml,
  renderStatusPage,
  renderGatePage,
  renderDeviceFramePage,
  renderSnapshotPage,
};
