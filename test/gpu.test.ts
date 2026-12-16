import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { create, globals } from 'webgpu';
import { parseCube } from '../src/color/lut';
import { stopsAboveMidGreyToAcescct } from '../src/color/transfer';
import { GpuRenderer } from '../src/gpu/renderer';
import { applyHalation } from '../src/render/effects';
import { makeImg, type Img } from '../src/render/image';
import { render, renderGpu, renderGpuFrame } from '../src/render/pipeline';
import { FACTORY_LUTS, VIBE_PRESETS, vibeFor } from '../src/render/vibes';

// Runs the WebGPU path on Dawn (software Vulkan here) and checks it against the CPU path.
// The GPU blurs use a 3-sigma kernel with clamp-to-edge and the LUT is tetrahedral, as in
// LoFi Logic's GPU code, so small differences are expected.
Object.assign(globalThis, globals);
let gpu: GpuRenderer | null = null;
let device: GPUDevice | null = null;
// Dawn's GPU object must stay referenced, or it is collected and the device crashes.
let navGpu: GPU | null = null;

before(async () => {
  navGpu = create([]);
  const adapter = await navGpu.requestAdapter();
  if (!adapter) return;
  device = await adapter.requestDevice();
  gpu = new GpuRenderer(device);
});
after(() => { device?.destroy(); navGpu = null; });

const fx = new URL('./fixtures/', import.meta.url);
const input = (() => {
  const b = readFileSync(new URL('render_in.f32', fx));
  return makeImg(120, 80, 3, new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
})();
function diff(a: Img, b: Img) {
  let max = 0, sum = 0;
  for (let i = 0; i < a.data.length; i++) { const d = Math.abs(a.data[i] - b.data[i]); max = Math.max(max, d); sum += d; }
  return { max, mean: sum / a.data.length };
}

for (const id of Object.keys(VIBE_PRESETS)) {
  test(`GPU render ${id} matches the CPU render`, async (t) => {
    if (!gpu) return t.skip('no WebGPU adapter');
    const vibe = { ...vibeFor(id), enableGrain: false };
    const lut = parseCube(readFileSync(new URL(`../assets/luts/${FACTORY_LUTS[vibe.lut]}`, import.meta.url), 'utf8'));
    const inp = { intermediate: input, vibe, adjustments: { exposureEv: 0.2, wbTemp: 300, tint: 0, pushPullEv: 0.5 }, lut };
    const d = diff(await renderGpu(inp, gpu), render(inp));
    assert.ok(d.mean < 2 / 255 && d.max < 24 / 255, `mean ${d.mean * 255} max ${d.max * 255} (8-bit steps)`);
  });
}

test('GPU halation matches the CPU halation', async (t) => {
  if (!gpu) return t.skip('no WebGPU adapter');
  const vibe = vibeFor('disposable');
  // Full-size radii: at a 120 px scale the disc radius rounds to 0 on the GPU (as in LoFi Logic) but 1 on the CPU.
  const scale = 1;
  const g = await gpu.bakeHalation(input, vibe, scale);
  const c = applyHalation(input, stopsAboveMidGreyToAcescct(4.5), 8 * scale, 0.75, 120);
  const d = diff(g, c);
  assert.ok(d.max < 0.02, `max ${d.max}`);
});

test('preview drawn to a canvas texture matches the downloaded render', async (t) => {
  if (!gpu || !device) return t.skip('no WebGPU adapter');
  const vibe = { ...vibeFor('point_shoot'), enableGrain: false };
  const lut = parseCube(readFileSync(new URL(`../assets/luts/${FACTORY_LUTS[vibe.lut]}`, import.meta.url), 'utf8'));
  const inp = { intermediate: input, vibe, adjustments: { exposureEv: 0, wbTemp: 0, tint: 0, pushPullEv: 0.8 }, lut };
  const ref = await renderGpu(inp, gpu);
  // A canvas the same size as the image, so the fit is 1:1 and pixel centres line up.
  const target = device.createTexture({ size: [input.width, input.height], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
  const { frame, preLutEv } = renderGpuFrame(inp, gpu);
  gpu.present(frame, target, preLutEv);
  gpu.release();
  const row = Math.ceil((input.width * 4) / 256) * 256;
  const buf = device.createBuffer({ size: row * input.height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer({ texture: target }, { buffer: buf, bytesPerRow: row }, [input.width, input.height]);
  device.queue.submit([enc.finish()]);
  await buf.mapAsync(GPUMapMode.READ);
  const px = new Uint8Array(buf.getMappedRange());
  let max = 0;
  for (let y = 0; y < input.height; y++) for (let x = 0; x < input.width; x++) for (let c = 0; c < 3; c++)
    max = Math.max(max, Math.abs(px[y * row + x * 4 + c] - ref.data[(y * input.width + x) * 3 + c] * 255));
  buf.unmap(); target.destroy();
  assert.ok(max <= 1.5, `max ${max} (8-bit steps)`);
});
