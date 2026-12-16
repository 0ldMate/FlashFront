import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { findPreview, TiffReader } from '../src/raw/tiff';

// A little-endian TIFF: IFD0 = 2x1 uncompressed RGB; next IFD = a fake JPEG strip claiming 4x4.
function tiny(): Uint8Array {
  const b = new Uint8Array(512); const v = new DataView(b.buffer);
  b.set([0x49, 0x49]); v.setUint16(2, 42, true); v.setUint32(4, 8, true);
  const ifd = (at: number, entries: [number, number, number][], next: number) => {
    v.setUint16(at, entries.length, true);
    entries.forEach(([tag, type, val], i) => { const p = at + 2 + i * 12; v.setUint16(p, tag, true); v.setUint16(p + 2, type, true); v.setUint32(p + 4, 1, true); if (type === 3) v.setUint16(p + 8, val, true); else v.setUint32(p + 8, val, true); });
    v.setUint32(at + 2 + entries.length * 12, next, true);
  };
  ifd(8, [[256, 3, 2], [257, 3, 1], [258, 3, 8], [259, 3, 1], [262, 3, 2], [273, 4, 300], [277, 3, 3], [279, 4, 6]], 120);
  b.set([255, 0, 0, 0, 255, 0], 300);
  ifd(120, [[256, 3, 4], [257, 3, 4], [259, 3, 7], [262, 3, 6], [273, 4, 400], [279, 4, 4]], 0);
  b.set([0xff, 0xd8, 0xff, 0xd9], 400);
  return b;
}

test('findPreview picks the largest embedded preview', () => {
  const p = findPreview(new TiffReader(tiny()));
  assert.equal(p?.kind, 'jpeg');
  assert.equal(p?.width, 4);
});

test('findPreview reads RGB thumbnails and ignores the CFA', () => {
  const b = tiny(); new DataView(b.buffer).setUint32(8 + 2 + 8 * 12, 0, true); // drop the JPEG IFD
  const p = findPreview(new TiffReader(b));
  assert.equal(p?.kind, 'rgb');
  if (p?.kind === 'rgb') assert.deepEqual([...p.data], [255, 0, 0, 0, 255, 0]);
  const syn = findPreview(new TiffReader(new Uint8Array(readFileSync('test/fixtures/synthetic.dng'))));
  assert.equal(syn, undefined);
});

test('developDngSmall matches the full develop, subsampled', async () => {
  const { developDng, developDngSmall } = await import('../src/raw/develop');
  const bytes = new Uint8Array(readFileSync('test/fixtures/synthetic.dng'));
  const full = developDng(bytes), small = developDngSmall(bytes, 16);
  const step = Math.floor(Math.max(full.image.width, full.image.height) / 16) || 1;
  assert.ok(small.image.width <= 16 && small.image.width > 0);
  // Without clipping, a small pixel equals the full-size pixel at the same quad.
  let maxDiff = 0;
  for (let y = 0; y < small.image.height; y++) for (let x = 0; x < small.image.width; x++) for (let c = 0; c < 3; c++) {
    const a = small.image.data[(y * small.image.width + x) * 3 + c];
    const b = full.image.data[(y * step * full.image.width + x * step) * 3 + c];
    maxDiff = Math.max(maxDiff, Math.abs(a - b));
  }
  assert.ok(maxDiff < 0.05, `max diff ${maxDiff}`);
});

test('developDngSmall from a ranged source reads only sampled rows and matches', async () => {
  const { developDngSmall } = await import('../src/raw/develop');
  const bytes = new Uint8Array(readFileSync('test/fixtures/synthetic.dng'));
  let read = 0, calls = 0;
  const src = { size: bytes.length, read: (o: number, l: number) => { if (calls++) read += l; return bytes.slice(o, o + l); } };
  const a = developDngSmall(bytes, 16), b = developDngSmall(src, 16);
  assert.deepEqual([...b.image.data], [...a.image.data]);
  assert.ok(read < bytes.length / 2, `read ${read} of ${bytes.length} after the header`);
});
