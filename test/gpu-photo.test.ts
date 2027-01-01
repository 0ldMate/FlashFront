import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { create, globals } from 'webgpu';
import { decodeLutBinary } from '../src/color/lut';
import { GpuPhoto } from '../src/edit/gpuPhoto';
import { defaultLook, EditSession, type EditAssets } from '../src/edit/session';
import { GpuRenderer } from '../src/gpu/renderer';
import { developDng } from '../src/raw/develop';
import { findCfa, TiffReader } from '../src/raw/tiff';
import { makeGrainLayer } from '../src/render/effects';
import { grainTilesAtScale, grainTilesFromRgb8 } from '../src/render/grain';
import { resizeArea } from '../src/render/image';
import { render } from '../src/render/pipeline';
import { toRgba8 } from '../src/util/bytes';
import { syntheticDng } from './synthetic-dng';

// The all-GPU path the app uses, against the CPU reference.
Object.assign(globalThis, globals);
let gpu: GpuRenderer | null = null;
let device: GPUDevice | null = null;
let navGpu: GPU | null = null; // must stay referenced, see gpu.test.ts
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
function diff(a: ArrayLike<number>, b: ArrayLike<number>) {
  assert.equal(a.length, b.length);
  let max = 0, sum = 0;
  for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); max = Math.max(max, d); sum += d; }
  return { max, mean: sum / a.length };
}

for (const [label, dng] of [
  ['LibRaw fixture', new Uint8Array(readFileSync(new URL('test/fixtures/synthetic.dng', root)))],
  ['clipped highlights', syntheticDng(480, 320)],
  ['no clipping', syntheticDng(480, 320, { clip: false })],
] as const) {
  test(`GPU develop matches developDng: ${label}`, async (t) => {
    if (!gpu) return t.skip('no WebGPU adapter');
    const g = await gpu.download(gpu.develop(findCfa(new TiffReader(dng))!));
    gpu.release();
    const d = diff(g.data, developDng(dng).image.data);
    assert.ok(d.max < 1e-3, `max ${d.max}`);
  });
}

test('GPU resize and grain layer match the CPU', async (t) => {
  if (!gpu) return t.skip('no WebGPU adapter');
  const img = { ...developDng(syntheticDng(480, 320)).image, channels: 3 };
  const small = await gpu.download(gpu.resize(gpu.upload(img), 139, 93));
  assert.ok(diff(small.data, resizeArea(img, 139, 93).data).max < 1e-4);
  const rng = () => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; };
  const tiles = assets(true).grainTiles;
  const layer = await gpu.download(gpu.grainLayerFrame(240, 160, 0.2, (k) => grainTilesAtScale(tiles, k), rng())!);
  gpu.release();
  assert.ok(diff(layer.data, makeGrainLayer(240, 160, grainTilesAtScale(tiles, 0.2), rng()).data).max < 1e-6);
});

for (const vibeId of Object.keys(LUT)) {
  test(`GPU photo ${vibeId} matches the CPU session`, async (t) => {
    if (!gpu) return t.skip('no WebGPU adapter');
    const dng = syntheticDng(480, 320);
    const look = { vibeId, adjustments: { exposureEv: 0.2, wbTemp: 300, tint: 5, pushPullEv: 0.5 } };
    const photo = GpuPhoto.fromDng(gpu, dng, assets(false));
    const px = await photo.pixels(look);
    photo.destroy();
    const inp = await new EditSession(developDng(dng), assets(false)).input(look, 'full');
    const d = diff(px.data, toRgba8(render({ ...inp, grainLayer: null })));
    assert.deepEqual([px.width, px.height], [240, 160]);
    // Same tolerance as the GPU-vs-CPU render tests (the GPU blurs differ slightly by design).
    assert.ok(d.mean < 2 && d.max <= 24, `mean ${d.mean} max ${d.max}`);
  });
}

test('no look matches the CPU neutral render', async (t) => {
  if (!gpu) return t.skip('no WebGPU adapter');
  const dng = syntheticDng(480, 320);
  const photo = GpuPhoto.fromDng(gpu, dng, assets(false));
  const px = await photo.pixels(null);
  photo.destroy();
  const d = diff(px.data, toRgba8(render(new EditSession(developDng(dng), assets(false)).neutralInput('full'))));
  assert.ok(d.max <= 2, `max ${d.max}`);
});

test('Original applies the sliders and no film look, and matches the CPU', async (t) => {
  if (!gpu) return t.skip('no WebGPU adapter');
  const dng = syntheticDng(480, 320);
  const session = new EditSession(developDng(dng), assets(true));
  const photo = GpuPhoto.fromDng(gpu, dng, assets(true));
  const plain = { vibeId: 'original', adjustments: { exposureEv: 0, wbTemp: 0, tint: 0, pushPullEv: 0 } };
  const unedited = (await photo.pixels(null)).data;
  assert.deepEqual((await photo.pixels(plain)).data, unedited);
  // The test picture is bright enough to clip, which hides colour shifts, so darken it first.
  const dark = { ...plain.adjustments, exposureEv: -2 };
  const base = (await photo.pixels({ ...plain, adjustments: dark })).data;
  for (const adj of [{ exposureEv: -0.7 }, { wbTemp: 1500 }, { tint: 30 }, { pushPullEv: 1 }, { exposureEv: -1.4, wbTemp: -800, tint: -10, pushPullEv: -0.5 }]) {
    const look = { ...plain, adjustments: { ...dark, ...adj } };
    const px = (await photo.pixels(look)).data;
    assert.ok(diff(px, base).mean > 0.5, `${JSON.stringify(adj)} changes the photo (${diff(px, base).mean})`);
    const d = diff(px, toRgba8(render(await session.input(look, 'full'))));
    assert.ok(d.max <= 2, `${JSON.stringify(adj)}: max ${d.max}`);
  }
  photo.destroy();
});

test('a batch of photos renders with grain, at several sizes, without GPU errors', async (t) => {
  if (!gpu) return t.skip('no WebGPU adapter');
  const a = assets(true);
  for (let i = 0; i < 3; i++) {
    const photo = GpuPhoto.fromDng(gpu, syntheticDng(480, 320, { seed: i + 1 }), a);
    const full = await photo.pixels(defaultLook());
    const again = await photo.pixels(defaultLook());
    assert.deepEqual(full.data, again.data); // the grain stays put between renders
    const other = await photo.pixels({ ...defaultLook(), vibeId: 'monochrome' });
    assert.ok(diff(full.data, other.data).mean > 1);
    const thumb = await photo.pixels(defaultLook(), 60);
    assert.deepEqual([thumb.width, thumb.height], [60, 40]);
    photo.releaseFull();
    assert.equal((await photo.pixels(null, 60)).width, 60);
    photo.destroy();
    await assert.rejects(photo.pixels(defaultLook()));
  }
  await device!.queue.onSubmittedWorkDone();
  assert.deepEqual(gpuErrors, []);
});
