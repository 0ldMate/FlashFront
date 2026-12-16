// .cube 3D LUTs: parse, and apply trilinearly (LoFi Logic's CPU path) or tetrahedrally (its GPU path).

export type Lut3d = { size: number; table: Float32Array; domainMin: number[]; domainMax: number[] };

/** Parse an Adobe/Resolve .cube file. Table index is r + g*N + b*N*N (red fastest), RGB interleaved. */
export function parseCube(text: string): Lut3d {
  let size = 0;
  let domainMin = [0, 0, 0], domainMax = [1, 1, 1];
  const vals: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    const key = parts[0].toUpperCase();
    if (key === 'LUT_3D_SIZE') size = parseInt(parts[1], 10);
    else if (key === 'DOMAIN_MIN') domainMin = parts.slice(1, 4).map(Number);
    else if (key === 'DOMAIN_MAX') domainMax = parts.slice(1, 4).map(Number);
    else if (key === 'TITLE' || key === 'LUT_1D_SIZE' || /^[A-Z_]+$/.test(key)) {
      if (key === 'LUT_1D_SIZE') throw new Error('1D LUTs are not supported');
    } else vals.push(Number(parts[0]), Number(parts[1]), Number(parts[2]));
  }
  if (!size) throw new Error('No LUT_3D_SIZE in .cube file');
  if (vals.length !== size ** 3 * 3) throw new Error(`Expected ${size ** 3} entries, got ${vals.length / 3}`);
  return { size, table: Float32Array.from(vals), domainMin, domainMax };
}

/**
 * Compact binary form for the app (tools/gen-luts.ts): parsing 7 MB of .cube text on a phone is slow.
 * Little-endian: 'LUT3', u32 size, f32 domainMin[3], f32 domainMax[3], then the table as parseCube makes it.
 */
export function encodeLutBinary(l: Lut3d): Uint8Array {
  const out = new Uint8Array(32 + l.table.byteLength);
  const dv = new DataView(out.buffer);
  out.set([0x4c, 0x55, 0x54, 0x33]);
  dv.setUint32(4, l.size, true);
  for (let i = 0; i < 3; i++) { dv.setFloat32(8 + i * 4, l.domainMin[i], true); dv.setFloat32(20 + i * 4, l.domainMax[i], true); }
  new Float32Array(out.buffer, 32).set(l.table);
  return out;
}

export function decodeLutBinary(b: Uint8Array): Lut3d {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 32 || dv.getUint32(0, false) !== 0x4c555433) throw new Error('Not a binary LUT');
  const size = dv.getUint32(4, true);
  const n = size ** 3 * 3;
  if (b.length !== 32 + n * 4) throw new Error(`Binary LUT is ${b.length} bytes, expected ${32 + n * 4}`);
  const domainMin = [0, 1, 2].map((i) => dv.getFloat32(8 + i * 4, true));
  const domainMax = [0, 1, 2].map((i) => dv.getFloat32(20 + i * 4, true));
  const table = new Float32Array(n);
  for (let i = 0; i < n; i++) table[i] = dv.getFloat32(32 + i * 4, true); // works at any byte offset
  return { size, table, domainMin, domainMax };
}

const at = (l: Lut3d, r: number, g: number, b: number, c: number) => l.table[((b * l.size + g) * l.size + r) * 3 + c];

const norm = (l: Lut3d, v: number, c: number) => {
  const x = (v - l.domainMin[c]) / (l.domainMax[c] - l.domainMin[c]);
  return (x < 0 ? 0 : x > 1 ? 1 : x) * (l.size - 1);
};

/** Trilinear, matching kernels.apply_lut_cpu. */
export function lutTrilinear(l: Lut3d, rgb: [number, number, number], out: Float32Array, o: number) {
  const n = l.size;
  const p = [norm(l, rgb[0], 0), norm(l, rgb[1], 1), norm(l, rgb[2], 2)];
  const i = p.map((v) => Math.min(Math.trunc(v), n - 2));
  // Like the reference, the fraction is taken before the index is clamped to n-2.
  const f = p.map((v) => v - Math.trunc(v));
  for (let c = 0; c < 3; c++) {
    const c000 = at(l, i[0], i[1], i[2], c), c001 = at(l, i[0], i[1], i[2] + 1, c);
    const c010 = at(l, i[0], i[1] + 1, i[2], c), c011 = at(l, i[0], i[1] + 1, i[2] + 1, c);
    const c100 = at(l, i[0] + 1, i[1], i[2], c), c101 = at(l, i[0] + 1, i[1], i[2] + 1, c);
    const c110 = at(l, i[0] + 1, i[1] + 1, i[2], c), c111 = at(l, i[0] + 1, i[1] + 1, i[2] + 1, c);
    const c00 = c000 + (c001 - c000) * f[2], c01 = c010 + (c011 - c010) * f[2];
    const c10 = c100 + (c101 - c100) * f[2], c11 = c110 + (c111 - c110) * f[2];
    const c0 = c00 + (c01 - c00) * f[1], c1 = c10 + (c11 - c10) * f[1];
    out[o + c] = c0 + (c1 - c0) * f[0];
  }
}

/** Tetrahedral, like the GPU shader (lut.wgsl). */
export function lutTetrahedral(l: Lut3d, rgb: [number, number, number], out: Float32Array, o: number) {
  const n = l.size;
  const p = [norm(l, rgb[0], 0), norm(l, rgb[1], 1), norm(l, rgb[2], 2)];
  const i0 = p.map((v) => Math.min(Math.floor(v), n - 2));
  const [fr, fg, fb] = p.map((v, k) => v - i0[k]);
  const [r, g, b] = i0;
  for (let c = 0; c < 3; c++) {
    const c000 = at(l, r, g, b, c), c111 = at(l, r + 1, g + 1, b + 1, c);
    let v: number;
    if (fr > fg) {
      if (fg > fb) v = (1 - fr) * c000 + (fr - fg) * at(l, r + 1, g, b, c) + (fg - fb) * at(l, r + 1, g + 1, b, c) + fb * c111;
      else if (fr > fb) v = (1 - fr) * c000 + (fr - fb) * at(l, r + 1, g, b, c) + (fb - fg) * at(l, r + 1, g, b + 1, c) + fg * c111;
      else v = (1 - fb) * c000 + (fb - fr) * at(l, r, g, b + 1, c) + (fr - fg) * at(l, r + 1, g, b + 1, c) + fg * c111;
    } else {
      if (fb > fg) v = (1 - fb) * c000 + (fb - fg) * at(l, r, g, b + 1, c) + (fg - fr) * at(l, r, g + 1, b + 1, c) + fr * c111;
      else if (fb > fr) v = (1 - fg) * c000 + (fg - fb) * at(l, r, g + 1, b, c) + (fb - fr) * at(l, r, g + 1, b + 1, c) + fr * c111;
      else v = (1 - fg) * c000 + (fg - fr) * at(l, r, g + 1, b, c) + (fr - fb) * at(l, r + 1, g + 1, b, c) + fb * c111;
    }
    out[o + c] = v;
  }
}
