// A small QR code encoder with no dependency: byte mode, error correction level M, versions 1 to 10 (up to 213 bytes).
// Enough for `http://<name>.local:4600/pair?t=<43 characters>` (about 85 bytes, version 5 to 6) and a long computer name.
// Written from the standard (ISO/IEC 18004): data and Reed-Solomon codewords per block, interleaving, the function
// patterns, the eight masks with the four penalty rules, the format information and, from version 7, the version information.
// test/qr.test.ts compares it with matrices made by the `qrcode` package (1.5.4) and decoded by macOS's own reader.

export type Matrix = boolean[][];

interface Spec {
  /** Error correction codewords per block. */
  ecc: number;
  /** Blocks as [count, data codewords per block]. */
  groups: [number, number][];
  align: number[];
}

// Level M, versions 1 to 10 (ISO/IEC 18004 table 9).
const SPECS: Spec[] = [
  { ecc: 10, groups: [[1, 16]], align: [] },
  { ecc: 16, groups: [[1, 28]], align: [6, 18] },
  { ecc: 26, groups: [[1, 44]], align: [6, 22] },
  { ecc: 18, groups: [[2, 32]], align: [6, 26] },
  { ecc: 24, groups: [[2, 43]], align: [6, 30] },
  { ecc: 16, groups: [[4, 27]], align: [6, 34] },
  { ecc: 18, groups: [[4, 31]], align: [6, 22, 38] },
  { ecc: 22, groups: [[2, 38], [2, 39]], align: [6, 24, 42] },
  { ecc: 22, groups: [[3, 36], [2, 37]], align: [6, 26, 46] },
  { ecc: 26, groups: [[4, 43], [1, 44]], align: [6, 28, 50] },
];

const dataCodewords = (s: Spec): number => s.groups.reduce((a, [n, d]) => a + n * d, 0);
/** Remainder bits after the last codeword: 7 for versions 2 to 6, else 0. */
const remainderBits = (version: number): number => (version >= 2 && version <= 6 ? 7 : 0);

/** The most bytes a version holds in byte mode at level M. */
export function capacity(version: number): number {
  const s = SPECS[version - 1];
  if (!s) throw new Error('version out of range');
  const countBits = version <= 9 ? 8 : 16;
  return Math.floor((dataCodewords(s) * 8 - 4 - countBits) / 8);
}
export const MAX_BYTES = capacity(SPECS.length);

// ---- Reed-Solomon over GF(256), polynomial 0x11d ----
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]!;
}
const mul = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : EXP[LOG[a]! + LOG[b]!]!);

function generator(degree: number): number[] {
  let g = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) {
      next[j] = next[j]! ^ g[j]!;
      next[j + 1] = next[j + 1]! ^ mul(g[j]!, EXP[i]!);
    }
    g = next;
  }
  return g; // highest degree first, leading 1
}

function remainder(data: number[], degree: number): number[] {
  const g = generator(degree);
  const rem = new Array<number>(degree).fill(0);
  for (const b of data) {
    const factor = b ^ rem.shift()!;
    rem.push(0);
    for (let i = 0; i < degree; i++) rem[i] = rem[i]! ^ mul(g[i + 1]!, factor);
  }
  return rem;
}

// ---- the bit stream ----
function dataBits(bytes: Uint8Array, version: number): number[] {
  const bits: number[] = [];
  const put = (value: number, n: number): void => {
    for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  put(0b0100, 4); // byte mode
  put(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  const total = dataCodewords(SPECS[version - 1]!) * 8;
  put(0, Math.min(4, total - bits.length)); // terminator
  while (bits.length % 8 !== 0) bits.push(0);
  for (let pad = 0xec; bits.length < total; pad ^= 0xec ^ 0x11) put(pad, 8);
  return bits;
}

function codewords(bytes: Uint8Array, version: number): number[] {
  const bits = dataBits(bytes, version);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  const spec = SPECS[version - 1]!;
  const blocks: { data: number[]; ecc: number[] }[] = [];
  let at = 0;
  for (const [count, size] of spec.groups) {
    for (let i = 0; i < count; i++) {
      const d = data.slice(at, at + size);
      at += size;
      blocks.push({ data: d, ecc: remainder(d, spec.ecc) });
    }
  }
  const out: number[] = [];
  const longest = Math.max(...blocks.map((b) => b.data.length));
  for (let i = 0; i < longest; i++) for (const b of blocks) if (i < b.data.length) out.push(b.data[i]!);
  for (let i = 0; i < spec.ecc; i++) for (const b of blocks) out.push(b.ecc[i]!);
  return out;
}

// ---- the matrix ----
/** 15 format bits: level M is 00, then the mask (5 data bits), BCH(15,5) with 0x537, xor 0x5412. */
export const formatBits = (mask: number): number => {
  const data = (0b00 << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
};
/** 18 version bits (versions 7 and up): the version, then BCH(18,6) with 0x1f25. */
export const versionBits = (version: number): number => {
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (version << 12) | rem;
};

const MASKS: ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

interface Grid {
  size: number;
  m: Matrix;
  fn: boolean[][]; // function modules: not data, not masked
}

function drawFunctions(version: number): Grid {
  const size = version * 4 + 17;
  const m: Matrix = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fn: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (r: number, c: number, v: boolean): void => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    m[r]![c] = v;
    fn[r]![c] = true;
  };
  // finder patterns with their separators
  for (const [r0, c0] of [[0, 0], [0, size - 7], [size - 7, 0]] as const) {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark = inside && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        set(r0 + dr, c0 + dc, dark);
      }
    }
  }
  // timing patterns
  for (let i = 8; i < size - 8; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  // alignment patterns (not where a finder pattern is)
  const a = SPECS[version - 1]!.align;
  for (const r of a) {
    for (const c of a) {
      if ((r === 6 && c === 6) || (r === 6 && c === a[a.length - 1]) || (r === a[a.length - 1] && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
    }
  }
  // the dark module and the places for the format and version information (drawn later)
  set(size - 8, 8, true);
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      set(8, i, false);
      set(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) {
    set(8, size - 1 - i, false);
    set(size - 1 - i, 8, false);
  }
  if (version >= 7) {
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        set(i, size - 11 + j, false);
        set(size - 11 + j, i, false);
      }
    }
  }
  return { size, m, fn };
}

function drawCodewords(g: Grid, words: number[], version: number): void {
  const bits: boolean[] = [];
  for (const w of words) for (let i = 7; i >= 0; i--) bits.push(((w >>> i) & 1) === 1);
  for (let i = 0; i < remainderBits(version); i++) bits.push(false);
  let i = 0;
  for (let right = g.size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < g.size; vert++) {
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        const upward = ((right + 1) & 2) === 0;
        const r = upward ? g.size - 1 - vert : vert;
        if (!g.fn[r]![c] && i < bits.length) g.m[r]![c] = bits[i++]!;
      }
    }
  }
  if (i !== bits.length) throw new Error('qr: codewords do not fit the matrix');
}

function drawFormat(m: Matrix, size: number, mask: number): void {
  const bits = formatBits(mask);
  const bit = (i: number): boolean => ((bits >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) m[i]![8] = bit(i);
  m[7]![8] = bit(6);
  m[8]![8] = bit(7);
  m[8]![7] = bit(8);
  for (let i = 9; i < 15; i++) m[8]![14 - i] = bit(i);
  for (let i = 0; i < 8; i++) m[8]![size - 1 - i] = bit(i);
  for (let i = 8; i < 15; i++) m[size - 15 + i]![8] = bit(i);
  m[size - 8]![8] = true;
}

function drawVersion(m: Matrix, size: number, version: number): void {
  if (version < 7) return;
  const bits = versionBits(version);
  for (let i = 0; i < 18; i++) {
    const v = ((bits >>> i) & 1) === 1;
    const a = size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    m[b]![a] = v;
    m[a]![b] = v;
  }
}

/** The four penalty rules of the standard (N1 to N4). */
export function penalty(m: Matrix): number {
  const n = m.length;
  let score = 0;
  const runs = (line: boolean[]): number => {
    let s = 0;
    let run = 1;
    for (let i = 1; i < n; i++) {
      if (line[i] === line[i - 1]) run++;
      else {
        if (run >= 5) s += run - 2;
        run = 1;
      }
    }
    if (run >= 5) s += run - 2;
    return s;
  };
  // 1011101 with four light modules on one side, both inside the line (a window of 11 modules)
  const finder = (line: boolean[]): number => {
    let s = 0;
    for (let i = 0; i + 11 <= n; i++) {
      const w = line.slice(i, i + 11).map((d) => (d ? '1' : '0')).join('');
      if (w === '10111010000' || w === '00001011101') s += 40;
    }
    return s;
  };
  for (let r = 0; r < n; r++) {
    score += runs(m[r]!) + finder(m[r]!);
    const col = m.map((row) => row[r]!);
    score += runs(col) + finder(col);
  }
  for (let r = 0; r + 1 < n; r++) {
    for (let c = 0; c + 1 < n; c++) {
      const v = m[r]![c];
      if (v === m[r]![c + 1] && v === m[r + 1]![c] && v === m[r + 1]![c + 1]) score += 3;
    }
  }
  const dark = m.reduce((a, row) => a + row.filter(Boolean).length, 0);
  score += Math.abs(Math.ceil((dark * 100) / (n * n) / 5) - 10) * 10;
  return score;
}

/** The QR code of a text (UTF-8, byte mode, level M) as a matrix, true = dark. Throws when the text is longer than 213 bytes. */
export function qrMatrix(text: string): Matrix {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= SPECS.length && bytes.length > capacity(version)) version++;
  if (version > SPECS.length) throw new Error(`qr: ${bytes.length} bytes do not fit (the most is ${MAX_BYTES})`);
  const words = codewords(bytes, version);
  const base = drawFunctions(version);
  drawCodewords(base, words, version);
  let best: Matrix | null = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const m = base.m.map((row) => row.slice());
    for (let r = 0; r < base.size; r++) for (let c = 0; c < base.size; c++) if (!base.fn[r]![c] && MASKS[mask]!(r, c)) m[r]![c] = !m[r]![c];
    drawFormat(m, base.size, mask);
    drawVersion(m, base.size, version);
    const s = penalty(m);
    if (s < bestScore) {
      bestScore = s;
      best = m;
    }
  }
  return best!;
}

/** One string of 0 and 1 per row: the plain form the page and the tests use. */
export const matrixRows = (m: Matrix): string[] => m.map((row) => row.map((d) => (d ? '1' : '0')).join(''));

/** An SVG of the code with a quiet zone of 4 modules (the standard's minimum), black on white. */
export function qrSvg(m: Matrix, pixelsPerModule = 6): string {
  const n = m.length;
  const total = n + 8;
  const path: string[] = [];
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!m[r]![c]) {
        c++;
        continue;
      }
      let end = c;
      while (end < n && m[r]![end]) end++;
      path.push(`M${c + 4} ${r + 4}h${end - c}v1h${c - end}z`);
      c = end;
    }
  }
  const px = total * pixelsPerModule;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${px}" height="${px}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="${total}" height="${total}" fill="#fff"/><path d="${path.join('')}" fill="#000"/></svg>`;
}

/** The code for a terminal: black on white (so a scanner reads it on a dark terminal too), two rows per text line, quiet zone of 2. */
export function qrTerminal(m: Matrix): string {
  const n = m.length;
  const q = 2;
  const at = (r: number, c: number): boolean => r >= q && c >= q && r < n + q && c < n + q && m[r - q]![c - q]!;
  const lines: string[] = [];
  for (let r = 0; r < n + 2 * q; r += 2) {
    let line = '\x1b[30;47m';
    for (let c = 0; c < n + 2 * q; c++) {
      const top = at(r, c);
      const bottom = at(r + 1, c);
      line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' ';
    }
    lines.push(`${line}\x1b[0m`);
  }
  return lines.join('\n');
}
