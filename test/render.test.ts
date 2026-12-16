import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCube } from '../src/color/lut';
import { applyGrain, applyHalation } from '../src/render/effects';
import { makeImg, type Img } from '../src/render/image';
import { render } from '../src/render/pipeline';
import { defaultVibe, type VibeConfig } from '../src/render/vibes';
import { stopsAboveMidGreyToAcescct } from '../src/color/transfer';

// Fixtures from test/fixtures/render_ref.py, which runs LoFi Logic's own CPU code.
const dir = new URL('./fixtures/', import.meta.url);
const W = 120, H = 80;
const load = (name: string): Img => {
  const b = readFileSync(new URL(name, dir));
  return makeImg(W, H, 3, new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
};
const meta = JSON.parse(readFileSync(new URL('render_meta.json', dir), 'utf8'));

function stats(a: Img, b: Img) {
  let max = 0, sum = 0;
  for (let i = 0; i < a.data.length; i++) { const d = Math.abs(a.data[i] - b.data[i]); max = Math.max(max, d); sum += d; }
  return { max, mean: sum / a.data.length };
}

const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
function vibeFrom(py: Record<string, unknown>): VibeConfig {
  const v: Record<string, unknown> = { ...defaultVibe() };
  for (const [k, val] of Object.entries(py)) {
    if (k === 'lut_ref') v.lut = val ? 'test' : '';
    else v[camel(k).replace(/^caPixels$/, 'caPixels')] = val;
  }
  return v as VibeConfig;
}
const adjFrom = (py: Record<string, number>) => ({
  exposureEv: py.exposure_ev ?? 0, wbTemp: py.wb_temp ?? 0, tint: py.tint ?? 0, pushPullEv: py.push_pull_ev ?? 0,
});

const input = load('render_in.f32');
const lut = parseCube(readFileSync(new URL('test.cube', dir), 'utf8'));

for (const name of ['nolut', 'lut']) {
  test(`render (${name}) matches LoFi Logic`, () => {
    const out = render({
      intermediate: input, vibe: vibeFrom(meta[name].vibe), adjustments: adjFrom(meta[name].adj),
      lut, lutInterpolation: 'trilinear',
    });
    const s = stats(out, load(`render_${name}.f32`));
    // Display values in 0..1: allow under one 8-bit code value on average, a few at worst.
    assert.ok(s.mean < 1 / 255, `mean diff ${s.mean}`);
    assert.ok(s.max < 6 / 255, `max diff ${s.max}`);
  });
}

test('halation matches LoFi Logic', () => {
  const out = applyHalation(input, stopsAboveMidGreyToAcescct(4.5), 8 * Math.max(W, H) / 2072, 0.75, 120);
  const s = stats(out, load('halation.f32'));
  assert.ok(s.max < 1e-3, `max diff ${s.max}`);
});

test('grain blend matches LoFi Logic', () => {
  const out = applyGrain(load('grain_disp.f32'), load('grain_layer.f32'), 0.8, 0.3);
  assert.ok(stats(out, load('grain_out.f32')).max < 1e-6);
});
