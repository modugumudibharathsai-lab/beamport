'use strict';

const { spawn } = require('child_process');

function runWriter(cmd, args, text) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    let child;
    try {
      child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'] });
    } catch {
      done(false);
      return;
    }
    child.on('error', () => done(false));
    child.on('close', (code) => done(code === 0));
    try {
      child.stdin.write(text);
      child.stdin.end();
    } catch {
      done(false);
    }
  });
}

async function copyToClipboard(text) {
  if (!text) return false;
  if (process.platform === 'darwin') {
    return runWriter('pbcopy', [], text);
  }
  if (process.platform === 'win32') {
    return runWriter('clip', [], text);
  }
  if (await runWriter('wl-copy', [], text)) return true;
  if (await runWriter('xclip', ['-selection', 'clipboard'], text)) return true;
  if (await runWriter('xsel', ['--clipboard', '--input'], text)) return true;
  return false;
}

function openBrowser(url) {
  if (!url) return false;
  try {
    let child;
    if (process.platform === 'darwin') {
      child = spawn('open', [url], { stdio: 'ignore', detached: true });
    } else if (process.platform === 'win32') {
      child = spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', detached: true });
    } else {
      child = spawn('xdg-open', [url], { stdio: 'ignore', detached: true });
    }
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  copyToClipboard,
  openBrowser,
};
