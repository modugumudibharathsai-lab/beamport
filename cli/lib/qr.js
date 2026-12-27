'use strict';

// Pure-JS ISO/IEC 18004 QR generator (Byte mode, EC Level L, Versions 1-10, max 271 bytes).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i += 1) {
  GF_EXP[i] = x;
  GF_LOG[x] = i;
  x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
}
GF_EXP.copyWithin(255, 0, 255);

const gfMul = (a, b) => (a && b ? GF_EXP[GF_LOG[a] + GF_LOG[b]] : 0);

function rsComputeEc(data, ecCount) {
  let gen = [1];
  for (let i = 0; i < ecCount; i += 1) {
    const next = new Array(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j += 1) {
      next[j] ^= gen[j];
      next[j + 1] ^= gfMul(gen[j], GF_EXP[i]);
    }
    gen = next;
  }
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const f = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (f) for (let j = 0; j < ecCount; j += 1) rem[j] ^= gfMul(gen[j + 1], f);
  }
  return rem;
}

// [version, dataCodewords, ecPerBlock, [[blocks, dataPerBlock], ...], alignCoords]
const SPECS = [
  null,
  [1, 19, 7, [[1, 19]], []],
  [2, 34, 10, [[1, 34]], [6, 18]],
  [3, 55, 15, [[1, 55]], [6, 22]],
  [4, 80, 20, [[1, 80]], [6, 26]],
  [5, 108, 26, [[1, 108]], [6, 30]],
  [6, 136, 18, [[2, 68]], [6, 34]],
  [7, 156, 20, [[2, 78]], [6, 22, 38]],
  [8, 194, 24, [[2, 97]], [6, 24, 42]],
  [9, 232, 30, [[2, 116]], [6, 26, 46]],
  [10, 274, 18, [[2, 68], [2, 69]], [6, 28, 50]],
];

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => ((r >> 1) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function buildCodewords(bytes, [version, totalData, ecPerBlock, groups]) {
  const bits = [];
  const push = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((val >>> i) & 1);
  };
  push(4, 4);
  push(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  const maxBits = totalData * 8;
  for (let i = 0; i < Math.min(4, maxBits - bits.length); i += 1) bits.push(0);
  while (bits.length & 7) bits.push(0);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
    data.push(byte);
  }
  for (let i = 0; data.length < totalData; i += 1) data.push(i & 1 ? 0x11 : 0xec);

  const dBlocks = [];
  const eBlocks = [];
  let off = 0;
  for (const [count, size] of groups) {
    for (let b = 0; b < count; b += 1) {
      const slice = Uint8Array.from(data.slice(off, off + size));
      off += size;
      dBlocks.push(slice);
      eBlocks.push(rsComputeEc(slice, ecPerBlock));
    }
  }
  const out = [];
  const maxLen = Math.max(...dBlocks.map((b) => b.length));
  for (let i = 0; i < maxLen; i += 1) for (const b of dBlocks) if (i < b.length) out.push(b[i]);
  for (let i = 0; i < ecPerBlock; i += 1) for (const b of eBlocks) out.push(b[i]);
  return out;
}

function drawFormat(m, mask) {
  const data = 8 | mask; // EC L (01) << 3 | mask
  let rem = data;
  for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const bits = ((data << 10) | rem) ^ 0x5412;
  const sz = m.length;
  for (let i = 0; i <= 5; i += 1) m[i][8] = (bits >>> i) & 1;
  m[7][8] = (bits >>> 6) & 1;
  m[8][8] = (bits >>> 7) & 1;
  m[8][7] = (bits >>> 8) & 1;
  for (let i = 9; i < 15; i += 1) m[8][14 - i] = (bits >>> i) & 1;
  for (let i = 0; i < 8; i += 1) m[8][sz - 1 - i] = (bits >>> i) & 1;
  for (let i = 8; i < 15; i += 1) m[sz - 15 + i][8] = (bits >>> i) & 1;
}

function penalty(m) {
  const sz = m.length;
  const p1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const p2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  let score = 0;
  let dark = 0;

  for (let a = 0; a < sz; a += 1) {
    let rRun = 1;
    let cRun = 1;
    for (let b = 0; b < sz; b += 1) {
      dark += m[a][b];
      if (b > 0) {
        rRun = m[a][b] === m[a][b - 1] ? rRun + 1 : 1;
        cRun = m[b][a] === m[b - 1][a] ? cRun + 1 : 1;
        if (rRun === 5) score += 3; else if (rRun > 5) score += 1;
        if (cRun === 5) score += 3; else if (cRun > 5) score += 1;
      }
      if (a < sz - 1 && b < sz - 1) {
        const v = m[a][b];
        if (v === m[a][b + 1] && v === m[a + 1][b] && v === m[a + 1][b + 1]) score += 3;
      }
      if (b <= sz - 11) {
        let rm1 = 1, rm2 = 1, cm1 = 1, cm2 = 1;
        for (let k = 0; k < 11; k += 1) {
          if (m[a][b + k] !== p1[k]) rm1 = 0;
          if (m[a][b + k] !== p2[k]) rm2 = 0;
          if (m[b + k][a] !== p1[k]) cm1 = 0;
          if (m[b + k][a] !== p2[k]) cm2 = 0;
        }
        if (rm1 || rm2) score += 40;
        if (cm1 || cm2) score += 40;
      }
    }
  }
  return score + Math.floor(Math.abs((dark * 100) / (sz * sz) - 50) / 5) * 10;
}

function generateQrMatrix(text) {
  const bytes = Buffer.from(String(text), 'utf8');
  const spec = SPECS.slice(1).find((s) => 4 + (s[0] <= 9 ? 8 : 16) + bytes.length * 8 <= s[1] * 8);
  if (!spec) return null;
  const [version, , , , align] = spec;
  const sz = version * 4 + 17;
  const base = Array.from({ length: sz }, () => new Uint8Array(sz));
  const fn = Array.from({ length: sz }, () => new Uint8Array(sz));
  const set = (r, c, d) => { base[r][c] = d ? 1 : 0; fn[r][c] = 1; };

  for (let i = 0; i < sz; i += 1) { set(6, i, !(i & 1)); set(i, 6, !(i & 1)); }
  for (const [r0, c0] of [[0, 0], [0, sz - 7], [sz - 7, 0]]) {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = r0 + dr, c = c0 + dc;
        if (r < 0 || c < 0 || r >= sz || c >= sz) continue;
        const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        set(r, c, inBox && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)));
      }
    }
  }
  const n = align.length;
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < n; j += 1) {
      if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) set(align[i] + dr, align[j] + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
      }
    }
  }
  for (let i = 0; i <= 8; i += 1) { if (!fn[8][i]) set(8, i, 0); if (!fn[i][8]) set(i, 8, 0); }
  for (let i = 0; i < 8; i += 1) { set(8, sz - 1 - i, 0); set(sz - 1 - i, 8, 0); }
  set(sz - 8, 8, 1);

  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i += 1) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (version << 12) | rem;
    for (let i = 0; i < 18; i += 1) {
      const d = (bits >>> i) & 1, a = sz - 11 + (i % 3), b = Math.floor(i / 3);
      set(b, a, d); set(a, b, d);
    }
  }

  const cw = buildCodewords(bytes, spec);
  let bit = 0, up = true;
  for (let right = sz - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let s = 0; s < sz; s += 1) {
      const r = up ? sz - 1 - s : s;
      for (let j = 0; j < 2; j += 1) {
        const c = right - j;
        if (fn[r][c]) continue;
        base[r][c] = bit < cw.length * 8 ? (cw[bit >>> 3] >>> (7 - (bit & 7))) & 1 : 0;
        if (bit < cw.length * 8) bit += 1;
      }
    }
    up = !up;
  }

  let best = base, bestScore = Infinity;
  for (let mask = 0; mask < 8; mask += 1) {
    const m = base.map((row) => Uint8Array.from(row));
    for (let r = 0; r < sz; r += 1) {
      for (let c = 0; c < sz; c += 1) if (!fn[r][c] && MASKS[mask](r, c)) m[r][c] ^= 1;
    }
    drawFormat(m, mask);
    const sc = penalty(m);
    if (sc < bestScore) { bestScore = sc; best = m; }
  }
  return best;
}

function renderQrTerminal(text, quiet = 2) {
  const m = generateQrMatrix(text);
  if (!m) return '';
  const sz = m.length, total = sz + quiet * 2;
  const white = (r, c) => {
    const mr = r - quiet, mc = c - quiet;
    return mr < 0 || mc < 0 || mr >= sz || mc >= sz || m[mr][mc] === 0;
  };
  const lines = [];
  for (let r = 0; r < total; r += 2) {
    let line = '  ';
    for (let c = 0; c < total; c += 1) {
      const t = white(r, c), b = r + 1 >= total || white(r + 1, c);
      line += t && b ? '\u2588' : t ? '\u2580' : b ? '\u2584' : ' ';
    }
    lines.push(line);
  }
  return lines.join('\n');
}

module.exports = { generateQrMatrix, renderQrTerminal };
