import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { create, globals } from 'webgpu';
import { decodeLutBinary } from '../src/color/lut';
import { GpuPhoto } from '../src/edit/gpuPhoto';
import type { EditAssets, Look } from '../src/edit/session';
import { GpuRenderer } from '../src/gpu/renderer';
import { grainTilesFromRgb8 } from '../src/render/grain';
import { syntheticDng } from './synthetic-dng';

Object.assign(globalThis, globals);
let gpu: GpuRenderer | null = null;
let device: GPUDevice | null = null;
let navGpu: GPU | null = null;
const gpuErrors: string[] = [];
before(async () => {
  navGpu = create([]);
  const adapter = await navGpu.requestAdapter();
  if (!adapter) return;
  device = await adapter.requestDevice();
  device.addEventListener('uncapturederror', (e) => gpuErrors.push((e as GPUUncapturedErrorEvent).error.message));
  gpu = new GpuRenderer(device);
});
after(() => { device?.destroy(); navGpu = null; });

const root = new URL('../', import.meta.url);
const LUT: Record<string, string> = { disposable: 'disposable', point_shoot: 'pointandshoot', rangefinder: 'rangefinder', monochrome: 'monochrome', flashback_classic_v1: 'V1' };
const assets = (grain: boolean): EditAssets => ({
  loadLut: async (id) => decodeLutBinary(new Uint8Array(readFileSync(new URL(`assets/luts/${LUT[id]}.lut`, root)))),
  grainTiles: grain ? grainTilesFromRgb8([1, 2, 3, 4].map((i) => new Uint8Array(readFileSync(new URL(`assets/grain/grain_0${i}.rgb`, root))))) : [],
});
const look = (vibeId: string, exposureEv = -1.5): Look => ({ vibeId, adjustments: { exposureEv, wbTemp: 0, tint: 0, pushPullEv: 0 } });
async function full(photo: GpuPhoto, l: Look, strip?: number) {
  const { width, height } = photo.fullSize!;
  const out = new Uint8Array(width * height * 4);
  let next = 0;
  await photo.fullPixels(l, async (px, y, rows) => {
    assert.equal(y, next); next += rows;
    assert.equal(px.length, width * rows * 4);
    out.set(px, y * width * 4);
  }, strip);
  assert.equal(next, height);
  return { width, height, data: out };
}
/** Mean of each 2x2 block, to compare with the standard size. */
function halve(p: { width: number; height: number; data: Uint8Array }) {
  const w = p.width / 2, h = p.height / 2, out = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) {
    const at = (i: number, j: number) => p.data[((2 * y + j) * p.width + 2 * x + i) * 4 + c];
    out[(y * w + x) * 4 + c] = (at(0, 0) + at(1, 0) + at(0, 1) + at(1, 1)) / 4;
  }
  return out;
}
function diff(a: ArrayLike<number>, b: ArrayLike<number>) {
  assert.equal(a.length, b.length);
  let max = 0, sum = 0;
  for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); max = Math.max(max, d); sum += d; }
  return { max, mean: sum / a.length };
}

test('full resolution is twice the size and keeps the colour and brightness of the standard export', async (t) => {
  if (!gpu) return t.skip('no WebGPU adapter');
  for (const id of ['original', ...Object.keys(LUT)]) {
    const photo = GpuPhoto.fromDng(gpu, syntheticDng(480, 320), assets(false));
    const big = await full(photo, look(id)), std = await photo.pixels(look(id));
    photo.destroy();
    assert.deepEqual([big.width, big.height], [480, 320]);
    const d = diff(halve(big), std.data);
    assert.ok(d.mean < 2, `${id}: mean ${d.mean} max ${d.max}`);
  }
});

test('strips join without seams, whatever their height', async (t) => {
  if (!gpu) return t.skip('no WebGPU adapter');
  for (const id of ['original', 'disposable', 'flashback_classic_v1']) {
    const photo = GpuPhoto.fromDng(gpu, syntheticDng(480, 320), assets(false));
    const whole = await full(photo, look(id), 320), strips = await full(photo, look(id), 72);
    photo.destroy();
    const d = diff(whole.data, strips.data);
    assert.ok(d.max <= 1, `${id}: max ${d.max}`);
  }
});

test('shows detail finer than the standard size can hold', async (t) => {
  if (!gpu) return t.skip('no WebGPU adapter');
  // Grey stripes 1.5 px wide (3 px period): under 2x2 binning they mostly blur away.
  const grey = [0.541, 1, 0.597]; // neutral in raw
  const scene = (x: number) => (x % 3 === 0 ? 0.1 : 0.3);
  const dng = syntheticDng(240, 160, { level: (x, y) => 64 + 959 * scene(x) * grey[(x & 1) + (y & 1)] });
  const photo = GpuPhoto.fromDng(gpu, dng, assets(false));
  const big = await full(photo, look('original')), std = await photo.pixels(look('original'));
  photo.destroy();
  const contrast = (p: { width: number; data: Uint8Array }, from: number, n: number) => {
    const row = Array.from({ length: n }, (_, i) => p.data[((from * p.width) + from + i) * 4 + 1]);
    return Math.max(...row) - Math.min(...row);
  };
  // Every dark stripe lands on the right column.
  let right = 0, n = 0;
  for (let x = 60; x < 180; x += 3) { n++; const g = (k: number) => big.data[(80 * 240 + x + k) * 4 + 1]; if (g(0) < g(1) - 15 && g(0) < g(2) - 15) right++; }
  assert.equal(right, n, `${right} of ${n} stripes`);
  assert.ok(contrast(big, 40, 60) > 1.3 * contrast(std, 20, 30), `full ${contrast(big, 40, 60)} standard ${contrast(std, 20, 30)}`);
});

test('full resolution with grain runs next to other renders, without GPU errors', async (t) => {
  if (!gpu) return t.skip('no WebGPU adapter');
  const photo = GpuPhoto.fromDng(gpu, syntheticDng(480, 320), assets(true));
  const other = GpuPhoto.fromDng(gpu, syntheticDng(480, 320, { seed: 5 }), assets(true));
  const plain = GpuPhoto.fromDng(gpu, syntheticDng(480, 320), assets(false));
  const clean = await full(plain, look('disposable'));
  const [a] = await Promise.all([full(photo, look('disposable'), 64), other.pixels(look('monochrome')), other.pixels(look('rangefinder'), 100)]);
  const d = diff(a.data, clean.data);
  assert.ok(d.mean > 0.5 && d.mean < 30, `grain changes the picture a little: ${d.mean}`);
  for (const p of [photo, other, plain]) p.destroy();
  await device!.queue.onSubmittedWorkDone();
  assert.deepEqual(gpuErrors, []);
});
