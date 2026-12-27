'use strict';

const MAX_TTL_SECONDS = 24 * 60 * 60;

/**
 * Parse strings like "30s", "15m", "2h", "1h30m", "1d", or plain minutes "30".
 * Returns seconds (integer), or throws Error on invalid input.
 */
function parseDuration(input) {
  const raw = String(input || '').trim().toLowerCase();
  if (!raw) throw new Error('Duration cannot be empty.');

  // Plain integer means minutes for convenience (e.g. --expires 30)
  if (/^\d+$/.test(raw)) {
    const seconds = Number(raw) * 60;
    return validateSeconds(seconds);
  }

  const re = /(\d+)\s*(d|h|m|s)/g;
  let total = 0;
  let matched = '';
  let match;
  while ((match = re.exec(raw)) !== null) {
    matched += match[0];
    const value = Number(match[1]);
    const unit = match[2];
    if (unit === 'd') total += value * 86400;
    else if (unit === 'h') total += value * 3600;
    else if (unit === 'm') total += value * 60;
    else total += value;
  }

  if (!matched || matched.replace(/\s+/g, '') !== raw.replace(/\s+/g, '')) {
    throw new Error(`Invalid duration "${input}". Use formats like 30s, 15m, 2h, 1h30m, or 1d.`);
  }
  return validateSeconds(total);
}

function validateSeconds(seconds) {
  if (!Number.isFinite(seconds) || seconds < 10) {
    throw new Error('Expiry duration must be at least 10 seconds.');
  }
  if (seconds > MAX_TTL_SECONDS) {
    throw new Error('Expiry duration cannot exceed 24 hours.');
  }
  return Math.floor(seconds);
}

function formatDuration(totalSeconds) {
  const s = Math.max(0, Math.round(totalSeconds));
  if (s < 60) return `${s}s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const remS = s % 60;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  return remS > 0 && s < 600 ? `${m}m ${remS}s` : `${m}m`;
}

module.exports = {
  MAX_TTL_SECONDS,
  parseDuration,
  formatDuration,
};
