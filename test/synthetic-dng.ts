/** `level` gives the raw value (64..1023) at a pixel instead. A camera-like DNG: packed 10-bit RGGB, gradients plus noise, and a blown-out patch unless clip is false. */
export function syntheticDng(W: number, H: number, { clip = true, seed = 1, level }: { clip?: boolean; seed?: number; level?: (x: number, y: number) => number } = {}): Uint8Array {
  const off = 4096, n = (W * H * 10) / 8;
  const b = new Uint8Array(off + n), dv = new DataView(b.buffer);
  b.set([0x49, 0x49, 42, 0, 8, 0, 0, 0]);
  const tags: [number, number, number, number][] = [
    [256, 4, 1, W], [257, 4, 1, H], [258, 3, 1, 10], [259, 3, 1, 1], [262, 3, 1, 32803],
    [273, 4, 1, off], [279, 4, 1, n], [33422, 1, 4, 0x02010100], [50717, 4, 1, 1023]];
  dv.setUint16(8, tags.length, true);
  tags.forEach(([t, ty, c, v], i) => { const p = 10 + i * 12; dv.setUint16(p, t, true); dv.setUint16(p + 2, ty, true); dv.setUint32(p + 4, c, true); dv.setUint32(p + 8, v, true); });
  let s = seed, o = off;
  const r2 = (W / 12) ** 2;
  const at = (x: number, y: number) => {
    if (level) return Math.max(0, Math.min(1023, Math.round(level(x, y))));
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    const v = 64 + (x / W) * 500 + (y / H) * 200 + ((s >> 16) & 15);
    // Blow out green and blue but leave some red, so highlight recovery has work to do.
    const blob = clip && (x - W * 0.7) ** 2 + (y - H * 0.3) ** 2 < r2;
    return Math.floor(blob ? (x % 2 === 0 && y % 2 === 0 ? 800 : 1023) : v);
  };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x += 4) {
    const q = [at(x, y), at(x + 1, y), at(x + 2, y), at(x + 3, y)];
    b[o++] = q[0] >> 2;
    b[o++] = ((q[0] & 3) << 6) | (q[1] >> 4);
    b[o++] = ((q[1] & 15) << 4) | (q[2] >> 6);
    b[o++] = ((q[2] & 63) << 2) | (q[3] >> 8);
    b[o++] = q[3] & 255;
  }
  return b;
}
