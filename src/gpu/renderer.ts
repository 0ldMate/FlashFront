// WebGPU render path. Port of LoFi Logic's core/gpu.py (GPL-3.0) using its WGSL shaders unchanged.
// Takes a GPUDevice, so it runs on react-native-wgpu on the phone and on Dawn (npm `webgpu`) in tests.
/// <reference types="@webgpu/types" />

import type { Lut3d } from '../color/lut';
import { FM1_WB_TO_ACESCG, SENSOR_BLACK, SENSOR_WHITE } from '../color/matrices';
import { ACESCG_TO_PROPHOTO, PROPHOTO_TO_LINSRGB, stopsAboveMidGreyToAcescct, TONE_LUT } from '../color/transfer';
import type { CfaImage } from '../raw/tiff';
import { HALATION_SCALES, cnrSigmaColor, halationScaleTint } from '../render/effects';
import { makeImg, type Img } from '../render/image';
import {
  caPixelsToScale, cnrDespikeThresholds, cnrPctToSigma, grainHighlightBias, pct,
  vignetteColorPctToShift, vignetteCurveToPower, type VibeConfig,
} from '../render/vibes';
import { SHADERS } from './shaders.generated';

/** Raw level (0..1) from which a channel counts as clipped, as in recoverHighlights. */
const HIGHLIGHT_CLIP = 0.95;

const rawScale = (cfa: CfaImage) => 1 / ((cfa.whiteLevel ?? SENSOR_WHITE) - SENSOR_BLACK);

/** ACEScg luminance (AP1 Y) of white-balanced raw RGB, kept positive. */
const RAW_LUMINANCE = [0, 1, 2].map((c) => Math.max(0.02,
  0.2722287 * FM1_WB_TO_ACESCG[c] + 0.6740818 * FM1_WB_TO_ACESCG[3 + c] + 0.0536895 * FM1_WB_TO_ACESCG[6 + c]));

/** Rows at each edge of a strip that `lutStage` can't get right (CA shift, softness and sharpening radii). */
export const STRIP_MARGIN = 32;

/** Whether `develop` can read this strip: the camera's packed 10-bit layout. */
export const canDevelop = (cfa: CfaImage): boolean =>
  cfa.bitsPerSample === 10 && cfa.width % 4 === 0 && cfa.height % 2 === 0
  && cfa.cfaPattern.length === 4 && cfa.data.length >= (cfa.width * cfa.height * 5) / 4;

const FORMAT: GPUTextureFormat = 'rgba32float';

type Spec = string; // one char per binding: R ro-storage, W rw-storage, T texture, S storage texture, U uniform
const TABLE: [string, Spec, [string, string][]][] = [
  ['encode_tex.wgsl', 'TS', [['encode', 'main']]],
  ['lut_tex.wgsl', 'TRSU', [['lut', 'main']]],
  ['gaussian_blur_tex.wgsl', 'TRS', [['blurH', 'main_h'], ['blurV', 'main_v']]],
  ['downsample_tex.wgsl', 'TS', [['downsample', 'main']]],
  ['disc_blur_tex.wgsl', 'TSU', [['disc', 'main']]],
  ['upsample_tex.wgsl', 'TS', [['upsample', 'main']]],
  ['halation_mask.wgsl', 'TSU', [['halMask', 'main']]],
  ['halation_highlights.wgsl', 'TTSU', [['halHi', 'main']]],
  ['halation_combine.wgsl', 'TTTTSU', [['halCombine', 'main']]],
  ['unsharp_tex.wgsl', 'TTSU', [['unsharp', 'main']]],
  ['ca_tex.wgsl', 'TSU', [['ca', 'main']]],
  ['grain_tex.wgsl', 'TTSU', [['grain', 'main']]],
  ['edge_softness_tex.wgsl', 'TTSU', [['edgeSoft', 'main']]],
  ['vignette_tex.wgsl', 'TSU', [['vignette', 'main']]],
  ['bloom_downmask.wgsl', 'TSU', [['bloomDown', 'main']]],
  ['bloom_upadd.wgsl', 'TTSU', [['bloomUp', 'main']]],
  ['cnr.wgsl', 'TS', [['cnrToLab', 'main_to_lab'], ['cnrToAcescg', 'main_to_acescg']]],
  ['cnr.wgsl', 'TSU', [['cnrBilateral', 'main_bilateral'], ['cnrDespike', 'main_despike']]],
  ['raw_bin.wgsl', 'RSU', [['rawBin', 'main']]],
  ['raw_dilate.wgsl', 'TSU', [['rawDilate', 'main']]],
  ['raw_chroma.wgsl', 'TWU', [['rawChromaRows', 'rows'], ['rawChromaTotal', 'total']]],
  ['raw_finish.wgsl', 'TRSU', [['rawFinish', 'main']]],
  ['gain.wgsl', 'TSU', [['gain', 'main']]],
  ['resize_area.wgsl', 'TS', [['resizeArea', 'main']]],
  ['grain_layer.wgsl', 'RRSU', [['grainLayer', 'main']]],
  ['neutral.wgsl', 'TRSU', [['neutral', 'main']]],
  ['pack8.wgsl', 'TWU', [['pack8', 'main']]],
  ['full_detail.wgsl', 'RTTSU', [['fullDetail', 'main']]],
  ['ca_strip.wgsl', 'TSU', [['caStrip', 'main']]],
  ['grain_strip.wgsl', 'RRSU', [['grainStrip', 'main']]],
];

/** Where a strip of rows sits in the whole image. */
export type Strip = { y0: number; height: number };

/** A texture plus its size. */
export type Frame = { tex: GPUTexture; width: number; height: number };

type Res = GPUTexture | GPUBuffer;

export class GpuRenderer {
  private pipes = new Map<string, GPUComputePipeline>();
  private layouts = new Map<string, GPUBindGroupLayout>();
  private lutBuf: GPUBuffer | null = null;
  private lutSize = 0;
  private lutSrc: Lut3d | null = null;
  /** Textures and buffers made during one render, freed by release(). */
  private live: (GPUTexture | GPUBuffer)[] = [];

  constructor(readonly device: GPUDevice) {
    const modules = new Map<string, GPUShaderModule>();
    for (const [file, spec, entries] of TABLE) {
      if (!modules.has(file)) modules.set(file, device.createShaderModule({ code: SHADERS[file] }));
      const layout = device.createBindGroupLayout({
        entries: [...spec].map((ch, i): GPUBindGroupLayoutEntry => {
          const base = { binding: i, visibility: GPUShaderStage.COMPUTE };
          if (ch === 'R') return { ...base, buffer: { type: 'read-only-storage' } };
          if (ch === 'W') return { ...base, buffer: { type: 'storage' } };
          if (ch === 'U') return { ...base, buffer: { type: 'uniform' } };
          if (ch === 'T') return { ...base, texture: { sampleType: 'unfilterable-float' } };
          return { ...base, storageTexture: { access: 'write-only', format: FORMAT } };
        }),
      });
      const pl = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      for (const [name, entryPoint] of entries) {
        this.layouts.set(name, layout);
        this.pipes.set(name, device.createComputePipeline({ layout: pl, compute: { module: modules.get(file)!, entryPoint } }));
      }
    }
  }

  // ---- resources ----
  private tex(width: number, height: number): Frame {
    const tex = this.device.createTexture({
      size: [width, height], format: FORMAT,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
    });
    this.live.push(tex);
    return { tex, width, height };
  }

  private uniform(...vals: number[]): GPUBuffer {
    const n = Math.ceil(vals.length / 4) * 4;
    const buf = this.device.createBuffer({ size: n * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(buf, 0, new Float32Array([...vals, ...new Array(n - vals.length).fill(0)]));
    this.live.push(buf);
    return buf;
  }

  /** Exact size: the blur shader takes its tap count from arrayLength. */
  private storage(data: Float32Array<ArrayBuffer>, persistent = false): GPUBuffer {
    const buf = this.device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(buf, 0, data);
    if (!persistent) this.live.push(buf);
    return buf;
  }

  upload(img: Img): Frame {
    const f = this.tex(img.width, img.height);
    const rgba = new Float32Array(img.width * img.height * 4);
    for (let i = 0, n = img.width * img.height; i < n; i++) {
      rgba[i * 4] = img.data[i * 3]; rgba[i * 4 + 1] = img.data[i * 3 + 1]; rgba[i * 4 + 2] = img.data[i * 3 + 2]; rgba[i * 4 + 3] = 1;
    }
    this.device.queue.writeTexture({ texture: f.tex }, rgba, { bytesPerRow: img.width * 16, rowsPerImage: img.height }, [img.width, img.height]);
    return f;
  }

  async download(f: Frame): Promise<Img> {
    const padded = Math.ceil((f.width * 16) / 256) * 256;
    const buf = this.device.createBuffer({ size: padded * f.height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = this.device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: f.tex }, { buffer: buf, bytesPerRow: padded, rowsPerImage: f.height }, [f.width, f.height]);
    this.device.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const raw = new Float32Array(buf.getMappedRange().slice(0));
    buf.unmap(); buf.destroy();
    const out = makeImg(f.width, f.height);
    const rowF = padded / 4;
    for (let y = 0; y < f.height; y++) for (let x = 0; x < f.width; x++) {
      const s = y * rowF + x * 4, o = (y * f.width + x) * 3;
      out.data[o] = raw[s]; out.data[o + 1] = raw[s + 1]; out.data[o + 2] = raw[s + 2];
    }
    return out;
  }

  /** Upload a LUT; the shader indexes it r-major: ((r*N + g)*N + b)*3. */
  setLut(lut: Lut3d | null) {
    if (lut === this.lutSrc && (this.lutBuf || !lut)) return; // already loaded
    this.lutSrc = lut;
    this.lutBuf?.destroy();
    this.lutBuf = null; this.lutSize = 0;
    if (!lut) return;
    const n = lut.size, t = new Float32Array(n * n * n * 3);
    for (let r = 0; r < n; r++) for (let g = 0; g < n; g++) for (let b = 0; b < n; b++)
      for (let c = 0; c < 3; c++) t[((r * n + g) * n + b) * 3 + c] = lut.table[((b * n + g) * n + r) * 3 + c];
    this.lutBuf = this.storage(t, true);
    this.lutSize = n;
  }

  private run(name: string, resources: Res[], w: number, h: number) {
    this.dispatch(name, resources, Math.ceil(w / 8), Math.ceil(h / 8));
  }

  private dispatch(name: string, resources: Res[], groupsX: number, groupsY = 1) {
    const bg = this.device.createBindGroup({
      layout: this.layouts.get(name)!,
      entries: resources.map((r, i) => ({ binding: i, resource: 'createView' in r ? r.createView() : { buffer: r } })),
    });
    const enc = this.device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(this.pipes.get(name)!);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(groupsX, groupsY);
    pass.end();
    this.device.queue.submit([enc.finish()]);
  }

  private simple(name: string, src: Frame, ...uni: number[]): Frame {
    const dst = this.tex(src.width, src.height);
    this.run(name, uni.length ? [src.tex, dst.tex, this.uniform(...uni)] : [src.tex, dst.tex], src.width, src.height);
    return dst;
  }

  private two(name: string, a: Frame, b: Frame, ...uni: number[]): Frame {
    const dst = this.tex(a.width, a.height);
    this.run(name, [a.tex, b.tex, dst.tex, this.uniform(...uni)], a.width, a.height);
    return dst;
  }

  // ---- blurs ----
  private separable(src: Frame, kernel: Float32Array<ArrayBuffer>): Frame {
    const k = this.storage(kernel);
    const mid = this.tex(src.width, src.height), dst = this.tex(src.width, src.height);
    this.run('blurH', [src.tex, k, mid.tex], src.width, src.height);
    this.run('blurV', [mid.tex, k, dst.tex], src.width, src.height);
    this.free(mid);
    return dst;
  }

  /** Gaussian with radius 3 sigma, clamp-to-edge (gpu._gauss_kernel). */
  blur(src: Frame, sigma: number): Frame {
    if (sigma <= 0) return src;
    const r = Math.max(1, Math.round(sigma * 3));
    const k = new Float32Array(2 * r + 1);
    let s = 0;
    for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-0.5 * (i / sigma) ** 2); s += k[i + r]; }
    return this.separable(src, k.map((v) => v / s) as Float32Array<ArrayBuffer>);
  }

  private expBlur(src: Frame, lam: number): Frame {
    if (lam <= 0) return src;
    const r = Math.max(1, Math.round(lam * 4));
    const k = new Float32Array(2 * r + 1);
    let s = 0;
    for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-Math.abs(i) / lam); s += k[i + r]; }
    return this.separable(src, k.map((v) => v / s) as Float32Array<ArrayBuffer>);
  }

  private discBlur(src: Frame, radius: number): Frame {
    if (radius <= 0) return src;
    const r = Math.round(radius);
    const dst = this.tex(src.width, src.height);
    // struct U { r2: f32, radius: i32, ... }: write the i32 bits directly.
    const data = new ArrayBuffer(16);
    new Float32Array(data, 0, 1)[0] = r * r;
    new Int32Array(data, 4, 1)[0] = r;
    const u = this.device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(u, 0, data);
    this.live.push(u);
    this.run('disc', [src.tex, dst.tex, u], src.width, src.height);
    return dst;
  }

  private downsample(src: Frame, factor: number): Frame {
    const dst = this.tex(Math.max(4, Math.floor(src.width / factor)), Math.max(4, Math.floor(src.height / factor)));
    this.run('downsample', [src.tex, dst.tex], dst.width, dst.height);
    return dst;
  }

  private upsample(src: Frame, w: number, h: number): Frame {
    const dst = this.tex(w, h);
    this.run('upsample', [src.tex, dst.tex], w, h);
    return dst;
  }

  // ---- effects ----
  halation(f: Frame, threshold: number, blurRadius: number, strength: number, warmthPct: number): Frame {
    const glows = HALATION_SCALES.map(([rm, toff, weight, gf, bf, kind]) => {
      const tint = halationScaleTint(gf, bf, weight, warmthPct);
      const mask = this.step(this.simple('halMask', f, Math.min(threshold + toff, 0.98), 20), (m) => this.blur(m, 2));
      const hi = this.two('halHi', f, mask, ...tint, 0);
      this.free(mask);
      const small = this.step(hi, (h) => this.downsample(h, 2));
      const size = blurRadius * rm * 0.5;
      const blurred = this.step(small, (sm) => (kind === 'disc' ? this.discBlur(sm, size) : this.expBlur(sm, size)));
      return this.step(blurred, (b) => this.upsample(b, f.width, f.height));
    });
    const dst = this.tex(f.width, f.height);
    this.run('halCombine', [f.tex, glows[0].tex, glows[1].tex, glows[2].tex, dst.tex, this.uniform(strength)], f.width, f.height);
    this.free(...glows);
    return dst;
  }

  private bloom(f: Frame, strength: number, threshold: number): Frame {
    if (strength <= 0) return f;
    const small = this.tex(Math.max(4, Math.floor(f.width / 4)), Math.max(4, Math.floor(f.height / 4)));
    this.run('bloomDown', [f.tex, small.tex, this.uniform(threshold)], small.width, small.height);
    const blurred = this.step(small, (sm) => this.blur(sm, Math.max(2, Math.floor(Math.max(small.width, small.height) / 5))));
    const out = this.two('bloomUp', f, blurred, strength);
    this.free(blurred);
    return out;
  }

  private cnr(f: Frame, sigma: number, despike: [number, number]): Frame {
    const [tg, to] = despike;
    if (sigma <= 0 && tg <= 0) return f;
    let lab = this.simple('cnrToLab', f);
    if (tg > 0) lab = this.step(lab, (l) => this.simple('cnrDespike', l, 0, 0, 0, tg, to, 0, 0, 0));
    if (sigma > 0) {
      let d = Math.max(5, Math.trunc(sigma) * 2 + 3);
      if (d % 2 === 0) d++;
      lab = this.step(lab, (l) => this.simple('cnrBilateral', l, sigma, cnrSigmaColor(sigma), d >> 1, 0, 0, 0, 0, 0));
    }
    return this.step(lab, (l) => this.simple('cnrToAcescg', l));
  }

  private edgeSoftness(f: Frame, sigma: number, strength: number, start: number): Frame {
    if (strength <= 0 || sigma <= 0) return f;
    const b = this.blur(f, sigma);
    const out = this.two('edgeSoft', f, b, strength, start);
    if (b !== f) this.free(b);
    return out;
  }

  private sharpen(f: Frame, strength: number, radius: number): Frame {
    const b = this.blur(f, radius);
    const out = this.two('unsharp', f, b, strength);
    if (b !== f) this.free(b);
    return out;
  }

  /** Free frames that are no longer needed (safe right after submitting the work that reads them). */
  private free(...frames: Frame[]) {
    for (const f of frames) {
      const i = this.live.indexOf(f.tex);
      if (i >= 0) { this.live.splice(i, 1); f.tex.destroy(); }
    }
  }

  /** `next(f)`, then free `f` if a new frame came back. Keeps only a few full-size textures alive. */
  private step(f: Frame, next: (f: Frame) => Frame): Frame {
    const n = next(f);
    if (n !== f) this.free(f);
    return n;
  }

  /** Free every texture and buffer made since the last call, except the frames in `keep`. */
  release(...keep: Frame[]) {
    const k = new Set<GPUTexture | GPUBuffer>(keep.map((f) => f.tex));
    this.live = this.live.filter((t) => (k.has(t) ? true : (t.destroy(), false)));
  }

  /** Bake halation into an intermediate (once per image load). */
  async bakeHalation(img: Img, v: VibeConfig, spatialScale: number): Promise<Img> {
    if (!(v.enableHalation && v.halationStrengthPct > 0)) return img;
    try {
      const f = this.upload(img);
      return await this.download(this.halation(f, stopsAboveMidGreyToAcescct(v.halationThresholdStops),
        v.halationBlurRadius * spatialScale, pct(v.halationStrengthPct), v.halationWarmthPct));
    } finally {
      this.release();
    }
  }

  /**
   * The LUT render as one GPU chain: vignette -> bloom -> CNR -> ACEScct -> LUT -> CA -> edge softness ->
   * softness -> grain -> sharpen. Input is the gained intermediate; output is display sRGB before the
   * post-gain/clip step (done by the caller, see pipeline.ts, or by `present`).
   * The frame stays on the GPU until the next `release()`. Frames passed in must be kept (`keep`) or
   * disposable: an unkept input is freed as soon as it has been used.
   */
  renderLutFrame(gained: Img | Frame, v: VibeConfig, spatialScale: number, grainLayer: Img | Frame | null, grainDriver: number): Frame {
    return this.lutStage(this.linearStage('tex' in gained ? gained : this.upload(gained), v), v, spatialScale, grainLayer, grainDriver);
  }

  /** The first half of the chain, in linear light: vignette -> bloom -> CNR. Frees `f` if it isn't kept. */
  linearStage(f: Frame, v: VibeConfig): Frame {
    if (v.enableVignette && v.vignetteStrengthPct > 0)
      f = this.step(f, (x) => this.simple('vignette', x, Math.min(1, pct(v.vignetteStrengthPct)), vignetteColorPctToShift(v.vignetteColorPct), vignetteCurveToPower(v.vignetteCurve)));
    if (v.enableBloom && v.bloomStrengthPct > 0)
      f = this.step(f, (x) => this.bloom(x, pct(v.bloomStrengthPct), stopsAboveMidGreyToAcescct(v.bloomThresholdStops)));
    if (v.enableCnr && (v.cnrAmountPct > 0 || v.cnrDespikePct > 0))
      f = this.step(f, (x) => this.cnr(x, v.cnrAmountPct > 0 ? cnrPctToSigma(v.cnrAmountPct) : 0, cnrDespikeThresholds(v.cnrDespikePct, v.cnrDespikeBiasPct)));
    return f;
  }

  /**
   * The second half: ACEScct -> LUT -> the display-referred effects. With `strip`, `f` is that strip of
   * rows of a taller image (give it STRIP_MARGIN extra rows on each side, which come out wrong).
   */
  lutStage(f: Frame, v: VibeConfig, spatialScale: number, grainLayer: Img | Frame | null, grainDriver: number, strip?: Strip): Frame {
    if (!this.lutBuf) throw new Error('No LUT loaded');
    const lutBuf = this.lutBuf;
    f = this.step(f, (x) => this.simple('encode', x));
    f = this.step(f, (x) => {
      const out = this.tex(x.width, x.height);
      // lut_size is a u32 in the shader, so write integer bits, not a float.
      const lu = this.device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.device.queue.writeBuffer(lu, 0, new Uint32Array([this.lutSize, 0, 0, 0]));
      this.live.push(lu);
      this.run('lut', [x.tex, lutBuf, out.tex, lu], x.width, x.height);
      return out;
    });
    if (v.enableChromaticAberration && v.caPixels > 0)
      f = this.step(f, (x) => {
        const scale = caPixelsToScale(v.caPixels * spatialScale, Math.max(x.width, strip?.height ?? x.height));
        return strip ? this.simple('caStrip', x, scale, 16, strip.y0, strip.height) : this.simple('ca', x, scale, 16);
      });
    // Edge softness needs the distance from the image centre; no preset uses it, so strips don't support it.
    if (strip && v.enableEdgeSoftness) throw new Error('Edge softness is not supported at full resolution');
    if (v.enableEdgeSoftness && v.edgeSoftnessStrengthPct > 0 && v.edgeSoftnessSigma > 0)
      f = this.step(f, (x) => this.edgeSoftness(x, v.edgeSoftnessSigma * spatialScale, pct(v.edgeSoftnessStrengthPct), pct(v.edgeSoftnessStartPct)));
    if (v.enableSoftness && v.softnessSigma > 0) f = this.step(f, (x) => this.blur(x, v.softnessSigma * spatialScale));
    if (v.enableGrain && v.grainStrengthPct > 0 && grainLayer) {
      const g = 'tex' in grainLayer ? grainLayer : this.upload(grainLayer);
      f = this.step(f, (x) => this.two('grain', x, g, pct(v.grainStrengthPct), 0.2, grainHighlightBias(grainDriver)));
      this.free(g);
    }
    if (v.enableSharpen && v.sharpenStrengthPct > 0) f = this.step(f, (x) => this.sharpen(x, pct(v.sharpenStrengthPct), v.sharpenRadius * spatialScale));
    return f;
  }

  async renderLut(gained: Img, v: VibeConfig, spatialScale: number, grainLayer: Img | null, grainDriver: number): Promise<Img> {
    try {
      return await this.download(this.renderLutFrame(gained, v, spatialScale, grainLayer, grainDriver));
    } finally {
      this.release();
    }
  }

  // ---- developing and export, without leaving the GPU ----

  /** Take a frame out of `release()`'s hands; the caller destroys it with `destroyFrame`. */
  keep(f: Frame): Frame {
    const i = this.live.indexOf(f.tex);
    if (i >= 0) this.live.splice(i, 1);
    return f;
  }

  destroyFrame(f: Frame) { f.tex.destroy(); }

  /**
   * A packed 10-bit CFA strip -> half-size linear ACEScg: developDng's pipeline in compute shaders.
   * Check `canDevelop` first.
   */
  develop(cfa: CfaImage): Frame {
    const w = cfa.width >> 1, h = cfa.height >> 1;
    const raw = this.rawBuffer(cfa);
    this.live.push(raw);
    const clip = HIGHLIGHT_CLIP;
    const binned = this.tex(w, h);
    this.run('rawBin', [raw, binned.tex, this.uniform(cfa.width, SENSOR_BLACK, rawScale(cfa), clip, ...cfa.cfaPattern)], w, h);
    const near = this.step(this.simple('rawDilate', binned, 1, 0), (f) => this.simple('rawDilate', f, 0, 1));
    const parts = this.device.createBuffer({ size: (h + 1) * 32, usage: GPUBufferUsage.STORAGE });
    this.live.push(parts);
    const u = this.uniform(clip);
    this.dispatch('rawChromaRows', [near.tex, parts, u], Math.ceil(h / 64));
    this.dispatch('rawChromaTotal', [near.tex, parts, u], 1);
    this.free(near);
    const m = FM1_WB_TO_ACESCG;
    const out = this.tex(w, h);
    this.run('rawFinish', [binned.tex, parts, out.tex, this.uniform(m[0], m[1], m[2], 0, m[3], m[4], m[5], 0, m[6], m[7], m[8], 0, clip)], w, h);
    this.free(binned);
    return out;
  }

  /** The packed CFA strip on the GPU. The caller destroys it. */
  rawBuffer(cfa: CfaImage): GPUBuffer {
    const bytes = (cfa.width * cfa.height * 5) / 4;
    const size = Math.ceil(bytes / 4) * 4;
    const raw = this.device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    let src = cfa.data.subarray(0, bytes);
    if (size !== bytes) { const p = new Uint8Array(size); p.set(src); src = p; }
    this.device.queue.writeBuffer(raw, 0, src as Uint8Array<ArrayBuffer>);
    return raw;
  }

  /**
   * Rows [y0, y0 + rows) of the full-resolution linear image: `done` (half size, effects applied) plus
   * the RAW's fine detail on top of `base` (half size, before the effects).
   */
  fullDetail(cfa: CfaImage, raw: GPUBuffer, base: Frame, done: Frame, y0: number, rows: number): Frame {
    const dst = this.tex(cfa.width, rows);
    this.run('fullDetail', [raw, base.tex, done.tex, dst.tex,
      this.uniform(cfa.width, SENSOR_BLACK, rawScale(cfa), y0, ...cfa.cfaPattern, ...RAW_LUMINANCE)], dst.width, rows);
    return dst;
  }

  /** Area-weighted downscale. */
  resize(src: Frame, width: number, height: number): Frame {
    const dst = this.tex(width, height);
    this.run('resizeArea', [src.tex, dst.tex], width, height);
    return dst;
  }

  gain(src: Frame, gain: number[]): Frame { return this.simple('gain', src, gain[0], gain[1], gain[2]); }

  /** Halation baked into a frame; returns `f` itself when the vibe has none. */
  bakeHalationFrame(f: Frame, v: VibeConfig, spatialScale: number): Frame {
    if (!(v.enableHalation && v.halationStrengthPct > 0)) return f;
    return this.halation(f, stopsAboveMidGreyToAcescct(v.halationThresholdStops),
      v.halationBlurRadius * spatialScale, pct(v.halationStrengthPct), v.halationWarmthPct);
  }

  private tileBufs = new Map<number, { buf: GPUBuffer; tw: number; th: number; n: number }>();

  /** A random grain layer. `tiles(scale)` is only called the first time a scale is used. */
  grainLayerFrame(width: number, height: number, spatialScale: number, tiles: (scale: number) => Img[], random: () => number = Math.random): Frame | null {
    const t = this.grainTiles(spatialScale, () => tiles(spatialScale));
    if (!t) return null;
    const cols = Math.ceil(width / t.tw), rows = Math.ceil(height / t.th);
    const cb = this.cells(cols * rows, t.n, random);
    this.live.push(cb);
    const dst = this.tex(width, height);
    this.run('grainLayer', [t.buf, cb, dst.tex, this.uniform(t.tw, t.th, cols)], width, height);
    return dst;
  }

  private grainTiles(spatialScale: number, tiles: () => Img[]) {
    let t = this.tileBufs.get(spatialScale);
    if (!t) {
      const imgs = tiles();
      if (!imgs.length) return null;
      const len = imgs[0].data.length, all = new Float32Array(len * imgs.length);
      imgs.forEach((im, i) => all.set(im.data, i * len));
      t = { buf: this.storage(all, true), tw: imgs[0].width, th: imgs[0].height, n: imgs.length };
      this.tileBufs.set(spatialScale, t);
    }
    return t;
  }

  /** Random tile choices for a whole enlarged image's grain; the caller destroys the buffer. */
  grainCells(width: number, height: number, zoom: number, tiles: () => Img[], random: () => number = Math.random): { cells: GPUBuffer; columns: number } | null {
    const t = this.grainTiles(1, tiles);
    if (!t) return null;
    const columns = Math.ceil(width / Math.round(t.tw * zoom)), rows = Math.ceil(height / Math.round(t.th * zoom));
    return { cells: this.cells(columns * rows, t.n, random), columns };
  }

  grainStrip(g: { cells: GPUBuffer; columns: number }, width: number, rows: number, y0: number, zoom: number, tiles: () => Img[]): Frame {
    const t = this.grainTiles(1, tiles)!;
    const dst = this.tex(width, rows);
    this.run('grainStrip', [t.buf, g.cells, dst.tex, this.uniform(t.tw, t.th, g.columns, y0, zoom)], width, rows);
    return dst;
  }

  private cells(count: number, tiles: number, random: () => number): GPUBuffer {
    const cells = new Uint32Array(count);
    for (let i = 0; i < count; i++) cells[i] = Math.floor(random() * tiles) | (random() > 0.5 ? 256 : 0) | (random() > 0.5 ? 512 : 0);
    const buf = this.device.createBuffer({ size: cells.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(buf, 0, cells);
    return buf;
  }

  private curveBuf: GPUBuffer | null = null;

  /** Display sRGB with no look (the profile tone curve instead of a LUT). */
  neutral(src: Frame): Frame {
    this.curveBuf ??= this.storage(TONE_LUT as Float32Array<ArrayBuffer>, true);
    const a = ACESCG_TO_PROPHOTO, b = PROPHOTO_TO_LINSRGB;
    const cols = (m: readonly number[]) => [m[0], m[3], m[6], 0, m[1], m[4], m[7], 0, m[2], m[5], m[8], 0];
    const dst = this.tex(src.width, src.height);
    this.run('neutral', [src.tex, this.curveBuf, dst.tex, this.uniform(...cols(a), ...cols(b))], src.width, src.height);
    return dst;
  }

  /**
   * A rendered frame (or `rows` of it after the first `skip`) as 8-bit RGBA, with the post-gain and clip applied. All GPU work is submitted
   * before this returns its promise, so the caller may `release()` straight away.
   */
  readRgba8(f: Frame, preLutEv = 0, skip = 0, rows = f.height - skip): Promise<Uint8Array> {
    const size = f.width * rows * 4;
    const packed = this.device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    this.live.push(packed);
    this.run('pack8', [f.tex, packed, this.uniform(2 ** -preLutEv, skip, rows)], f.width, rows);
    const out = this.device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(packed, 0, out, 0, size);
    this.device.queue.submit([enc.finish()]);
    return out.mapAsync(GPUMapMode.READ).then(() => {
      const px = new Uint8Array(out.getMappedRange().slice(0));
      out.unmap();
      return px;
    }).finally(() => out.destroy());
  }

  // ---- on-screen preview ----
  private presentPipes = new Map<GPUTextureFormat, GPURenderPipeline>();

  private presentPipe(format: GPUTextureFormat): GPURenderPipeline {
    let p = this.presentPipes.get(format);
    if (!p) {
      const module = this.device.createShaderModule({ code: SHADERS['present.wgsl'] });
      const layout = this.device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        ],
      });
      p = this.device.createRenderPipeline({
        layout: this.device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
      });
      this.presentPipes.set(format, p);
    }
    return p;
  }

  /**
   * Draw `frame` (display sRGB) into a canvas texture, fitted and centred, applying the post-gain
   * 2^-preLutEv and the clip. `target` is e.g. `context.getCurrentTexture()`; the caller presents.
   */
  present(frame: Frame, target: GPUTexture, preLutEv = 0) {
    const pipe = this.presentPipe(target.format);
    const fit = Math.min(target.width / frame.width, target.height / frame.height);
    const ox = (target.width - frame.width * fit) / 2, oy = (target.height - frame.height * fit) / 2;
    const bg = this.device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: frame.tex.createView() },
        { binding: 1, resource: { buffer: this.uniform(2 ** -preLutEv, 1 / fit, ox, oy) } },
      ],
    });
    const enc = this.device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0.067, 0.067, 0.067, 1] }],
    });
    pass.setPipeline(pipe);
    pass.setBindGroup(0, bg);
    pass.draw(3);
    pass.end();
    this.device.queue.submit([enc.finish()]);
  }
}
