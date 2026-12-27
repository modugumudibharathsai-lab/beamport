(function () {
  const portInput = document.querySelector('#port');
  const nameInput = document.querySelector('#name');
  const tokenInput = document.querySelector('#token');
  const relayInput = document.querySelector('#relay');
  const expiresInput = document.querySelector('#expires');
  const badgeInput = document.querySelector('#badge');
  const readonlyInput = document.querySelector('#readonly');
  const followInput = document.querySelector('#follow');
  const mobileFrameInput = document.querySelector('#mobile-frame');
  const repoInput = document.querySelector('#repo');
  const hint = document.querySelector('#form-hint');
  const npxOut = document.querySelector('#cmd-npx');
  const nodeOut = document.querySelector('#cmd-node');
  const preview = document.querySelector('#url-preview');
  const zipLink = document.querySelector('#zip-link');
  const statusDot = document.querySelector('#status-dot');
  const statusLabel = document.querySelector('#status-label');
  const ID_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

  const store = {
    get(key, fallback) {
      try {
        return localStorage.getItem(key) || fallback;
      } catch {
        return fallback;
      }
    },
    set(key, value) {
      try { localStorage.setItem(key, value); } catch { /* private mode */ }
    },
  };

  portInput.value = store.get('beamport.port', '3000');
  nameInput.value = store.get('beamport.name', '');
  relayInput.value = store.get('beamport.relay', 'http://localhost:4000');
  expiresInput.value = store.get('beamport.expires', '');
  badgeInput.value = store.get('beamport.badge', '');
  readonlyInput.checked = store.get('beamport.readonly', '0') === '1';
  followInput.checked = store.get('beamport.follow', '0') === '1';
  mobileFrameInput.checked = store.get('beamport.mobileFrame', '0') === '1';
  repoInput.value = store.get('beamport.repo', '');

  function normalizeRelay(value) {
    let trimmed = value.trim();
    if (!trimmed) return { error: 'Enter a relay URL.' };
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) trimmed = `http://${trimmed}`;
    let url;
    try {
      url = new URL(trimmed);
    } catch {
      return { error: 'Relay URL is not valid.' };
    }
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) {
      return { error: 'Use an http, https, ws, or wss URL.' };
    }
    const httpProtocol = url.protocol === 'ws:' ? 'http:' : url.protocol === 'wss:' ? 'https:' : url.protocol;
    const wsProtocol = httpProtocol === 'https:' ? 'wss:' : 'ws:';
    let path = url.pathname.replace(/\/+$/, '');
    path = path.replace(/\/(health|register)$/, '');
    if (path === '/') path = '';
    const base = `${httpProtocol}//${url.host}${path}`;
    const ws = `${wsProtocol}//${url.host}${path}`;
    return { http: base, ws };
  }

  function render() {
    const port = portInput.value.trim();
    const name = nameInput.value.trim().toLowerCase();
    const token = tokenInput.value.trim();
    const expires = expiresInput.value;
    const badge = badgeInput.value.trim();
    const readOnly = readonlyInput.checked;
    const follow = followInput.checked;
    const mobileFrame = mobileFrameInput.checked;
    const relay = normalizeRelay(relayInput.value);
    const portOk = port === '' || (/^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65535);
    const nameOk = name === '' || ID_RE.test(name);
    const tokenOk = token.length <= 128;
    const badgeOk = badge.length <= 80;
    const hints = [];
    if (!portOk) hints.push('Local port must be blank (auto-detect) or an integer from 1 to 65535.');
    if (!nameOk) hints.push('Tunnel name must be 3-40 letters, numbers, or hyphens.');
    if (!tokenOk) hints.push('Passcode must be 128 characters or fewer.');
    if (!badgeOk) hints.push('Demo badge must be 80 characters or fewer.');
    if (relay.error) hints.push(relay.error);
    hint.textContent = hints.join(' ');

    const shellQuote = (v) => (/[\s"'$`\\]/.test(v) ? JSON.stringify(v) : v);
    const flags = [];
    if (portOk && port) flags.push(`--port ${port}`);
    if (nameOk && name) flags.push(`--subdomain ${name}`);
    if (tokenOk && token) flags.push(`--token ${shellQuote(token)}`);
    if (expires) flags.push(`--expires ${expires}`);
    if (readOnly) flags.push('--read-only');
    if (follow) flags.push('--follow');
    if (badgeOk && badge) flags.push(`--badge ${shellQuote(badge)}`);
    if (!relay.error && relay.ws !== 'ws://localhost:4000') flags.push(`--server ${relay.ws}`);
    const flagText = flags.length ? ` ${flags.join(' ')}` : '';
    npxOut.textContent = `npx beamport${flagText}`;
    nodeOut.textContent = `node cli/bin/beamport.js${flagText}`;

    if (!relay.error) {
      const id = nameOk && name ? name : '<id>';
      const qp = [];
      if (tokenOk && token) qp.push(`token=${encodeURIComponent(token)}`);
      if (mobileFrame) qp.push('frame=mobile');
      const suffix = qp.length ? `?${qp.join('&')}` : '';
      preview.textContent = `${relay.http}/t/${id}/${suffix}`;
    } else {
      preview.textContent = 'Set a relay URL to preview the public path.';
    }

    const repo = repoInput.value.trim();
    if (/^[\w.-]+\/[\w.-]+$/.test(repo)) {
      zipLink.href = `https://github.com/${repo}/archive/refs/heads/main.zip`;
      zipLink.textContent = 'Download ZIP';
      zipLink.target = '_blank';
      zipLink.rel = 'noreferrer';
    } else {
      zipLink.href = '#download';
      zipLink.textContent = 'Add owner/repo for a ZIP link';
      zipLink.removeAttribute('target');
    }

    store.set('beamport.port', portInput.value.trim());
    store.set('beamport.name', nameInput.value.trim());
    store.set('beamport.relay', relayInput.value.trim());
    store.set('beamport.expires', expires);
    store.set('beamport.badge', badge);
    store.set('beamport.readonly', readOnly ? '1' : '0');
    store.set('beamport.follow', follow ? '1' : '0');
    store.set('beamport.mobileFrame', mobileFrame ? '1' : '0');
    store.set('beamport.repo', repo);
  }

  let healthTimer = null;
  async function checkHealth() {
    const relay = normalizeRelay(relayInput.value);
    if (relay.error) {
      statusDot.className = 'status-dot offline';
      statusLabel.textContent = 'Offline · check the relay URL';
      return;
    }
    const started = performance.now();
    const controller = new AbortController();
    const kill = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(`${relay.http}/health`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      const data = await response.json();
      if (!response.ok || data.status !== 'ok') throw new Error('bad status');
      const ms = Math.max(0, Math.round(performance.now() - started));
      const count = Number(data.activeTunnels) || 0;
      const noun = count === 1 ? 'tunnel' : 'tunnels';
      statusDot.className = 'status-dot online';
      statusLabel.textContent = `Online · ${count} ${noun} · ${ms} ms`;
    } catch {
      statusDot.className = 'status-dot offline';
      statusLabel.textContent = 'Offline · relay unreachable';
    } finally {
      clearTimeout(kill);
    }
  }

  function scheduleHealth() {
    clearTimeout(healthTimer);
    healthTimer = setTimeout(checkHealth, 300);
  }

  async function copyText(text, button) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.left = '-9999px';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
    const previous = button.textContent;
    button.textContent = 'Copied';
    setTimeout(() => { button.textContent = previous; }, 1200);
  }

  document.querySelector('#copy-npx').addEventListener('click', () => copyText(npxOut.textContent, document.querySelector('#copy-npx')));
  document.querySelector('#copy-node').addEventListener('click', () => copyText(nodeOut.textContent, document.querySelector('#copy-node')));
  document.querySelector('#recheck').addEventListener('click', checkHealth);

  for (const input of [portInput, nameInput, tokenInput, relayInput, expiresInput, badgeInput, readonlyInput, followInput, mobileFrameInput, repoInput]) {
    const evt = input.tagName === 'SELECT' || input.type === 'checkbox' ? 'change' : 'input';
    input.addEventListener(evt, () => {
      render();
      if (input === relayInput) scheduleHealth();
    });
  }

  render();
  checkHealth();
  setInterval(checkHealth, 20000);
})();
