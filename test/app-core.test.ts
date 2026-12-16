import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCube } from '../src/color/lut';
import { defaultLook, EditSession } from '../src/edit/session';
import { developDng } from '../src/raw/develop';
import { grainTilesFromRgb8 } from '../src/render/grain';
import { render } from '../src/render/pipeline';
import { FACTORY_LUTS } from '../src/render/vibes';
import { fromBase64, toBase64, toRgba8 } from '../src/util/bytes';

test('base64 round-trips and matches Node', () => {
  for (const n of [0, 1, 2, 3, 4, 16, 255]) {
    const b = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 255);
    const s = toBase64(b);
    assert.equal(s, Buffer.from(b).toString('base64'));
    assert.deepEqual(fromBase64(s), b);
  }
});

test('toRgba8 rounds and clips', () => {
  const out = toRgba8({ width: 2, height: 1, data: Float32Array.of(-1, 0.5, 2, 0, 1 / 255, 1) });
  assert.deepEqual([...out], [0, 128, 255, 255, 0, 1, 255, 255]);
});

test('grain tiles load from raw RGB at the editor tile scale', () => {
  const raw = readFileSync(new URL('../assets/grain/grain_01.rgb', import.meta.url));
  const [t] = grainTilesFromRgb8([new Uint8Array(raw)]);
  assert.equal(t.width, 410);
  let mean = 0;
  for (const v of t.data) mean += v;
  mean /= t.data.length;
  assert.ok(mean > 0.3 && mean < 0.7, `grain mean ${mean}`);
});

test('edit session renders a downloaded DNG at preview and full size', async () => {
  const dng = new Uint8Array(readFileSync(new URL('./fixtures/synthetic.dng', import.meta.url)));
  const tiles = grainTilesFromRgb8([new Uint8Array(readFileSync(new URL('../assets/grain/grain_01.rgb', import.meta.url)))]);
  let loads = 0;
  const s = new EditSession(developDng(dng), {
    grainTiles: tiles,
    loadLut: async (id) => { loads++; return parseCube(readFileSync(new URL(`../assets/luts/${FACTORY_LUTS[id]}`, import.meta.url), 'utf8')); },
  }, 32);
  assert.equal(Math.max(s.preview.width, s.preview.height), 32);
  const look = defaultLook();
  const p1 = render(await s.input(look, 'preview'));
  const p2 = render(await s.input({ ...look, adjustments: { ...look.adjustments, exposureEv: 1 } }, 'preview'));
  assert.equal(loads, 1, 'LUT is cached');
  assert.equal(p1.width, s.preview.width);
  const mean = (d: Float32Array) => d.reduce((a, b) => a + b, 0) / d.length;
  assert.ok(mean(p2.data) > mean(p1.data), 'brighter with +1 EV');
  const full = render(await s.input(look, 'full'));
  assert.equal(full.width, s.full.width);
});

test('binary LUTs for the app match the .cube files', async () => {
  const { decodeLutBinary } = await import('../src/color/lut');
  for (const id of Object.keys(FACTORY_LUTS)) {
    const f = FACTORY_LUTS[id];
    const cube = parseCube(readFileSync(new URL(`../assets/luts/${f}`, import.meta.url), 'utf8'));
    const bin = decodeLutBinary(new Uint8Array(readFileSync(new URL(`../assets/luts/${f.replace(/\.cube$/, '.lut')}`, import.meta.url))));
    assert.equal(bin.size, cube.size);
    assert.deepEqual(bin.domainMin, cube.domainMin);
    assert.deepEqual(bin.table, cube.table);
  }
});

test('neutral render is the plain develop with the tone curve', async () => {
  const dng = new Uint8Array(readFileSync(new URL('./fixtures/synthetic.dng', import.meta.url)));
  const s = new EditSession(developDng(dng), { grainTiles: [], loadLut: async () => { throw new Error('no LUT expected'); } }, 32);
  const img = render(s.neutralInput('preview'));
  assert.equal(img.width, s.preview.width);
  assert.ok(img.data.every((v) => v >= 0 && v <= 1));
});
