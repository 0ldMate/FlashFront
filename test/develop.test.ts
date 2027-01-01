import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { developDng, halfSize, unpackSamples } from '../src/raw/develop';
import { dngIsComplete, findCfa, readDngInfo, TiffReader } from '../src/raw/tiff';

// Fixture made by scripts/make_fixture.py: a synthetic 10-bit RGGB DNG and LibRaw's (rawpy) develop of it.
const dir = new URL('./fixtures/', import.meta.url);
const dng = new Uint8Array(readFileSync(new URL('synthetic.dng', dir)));
const f32 = (name: string) => {
  const b = readFileSync(new URL(name, dir));
  return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
};

function maxAbsDiff(a: Float32Array, b: Float32Array) {
  assert.equal(a.length, b.length);
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

test('reads DNG tags', () => {
  const r = new TiffReader(dng);
  const info = readDngInfo(r);
  assert.equal(info.make, 'Flashback');
  assert.ok(Math.abs((info.exposureSeconds ?? 0) - 1 / 125) < 1e-9);
  const cfa = findCfa(r)!;
  assert.deepEqual([cfa.width, cfa.height, cfa.bitsPerSample], [96, 64, 10]);
});

test('half-size develop matches LibRaw', () => {
  const cfa = findCfa(new TiffReader(dng))!;
  const half = halfSize(cfa, unpackSamples(cfa));
  assert.deepEqual([half.width, half.height], [48, 32]);
  // LibRaw outputs 16-bit, so allow one 16-bit step plus rounding.
  assert.ok(maxAbsDiff(half.data, f32('synthetic.half.f32')) < 3 / 65535);
});

test('ACEScg intermediate matches the reference pipeline', () => {
  const res = developDng(dng);
  assert.equal(res.isFlashback, true);
  assert.ok(maxAbsDiff(res.image.data, f32('synthetic.acescg.f32')) < 1e-3);
});

test('spots a DNG that was cut short', () => {
  assert.equal(dngIsComplete(dng, dng.length), true);
  assert.equal(dngIsComplete(dng, dng.length / 2), false);
  assert.equal(dngIsComplete(dng.subarray(0, 20), dng.length), false);
  assert.equal(dngIsComplete(new Uint8Array(4096), 4096), false);
});
