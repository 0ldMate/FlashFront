import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCube } from '../src/color/lut';
import { makeImg, type Img } from '../src/render/image';
import { render } from '../src/render/pipeline';
import { FACTORY_LUTS, VIBE_PRESETS, vibeFor } from '../src/render/vibes';

// References from test/fixtures/vibe_ref.py (LoFi Logic's CPU code with its factory LUTs).
const fx = new URL('./fixtures/', import.meta.url);
const luts = new URL('../assets/luts/', import.meta.url);
const load = (name: string): Img => {
  const b = readFileSync(new URL(name, fx));
  return makeImg(120, 80, 3, new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
};
const input = load('render_in.f32');

for (const id of Object.keys(VIBE_PRESETS)) {
  test(`vibe ${id} matches LoFi Logic`, () => {
    const vibe = { ...vibeFor(id), enableGrain: false };
    const lut = parseCube(readFileSync(new URL(FACTORY_LUTS[vibe.lut], luts), 'utf8'));
    assert.equal(lut.size, 65);
    const out = render({ intermediate: input, vibe, adjustments: { exposureEv: 0.2, wbTemp: 300, tint: 0, pushPullEv: 0 }, lut, lutInterpolation: 'trilinear' });
    const ref = load(`vibe_${id}.f32`);
    let max = 0, sum = 0;
    for (let i = 0; i < out.data.length; i++) { const d = Math.abs(out.data[i] - ref.data[i]); max = Math.max(max, d); sum += d; }
    assert.ok(sum / out.data.length < 1 / 255 && max < 6 / 255, `mean ${sum / out.data.length} max ${max}`);
  });
}
