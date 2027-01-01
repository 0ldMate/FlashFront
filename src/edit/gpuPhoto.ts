// One photo developed and rendered entirely on the GPU, for the editor, bulk developing and
// thumbnails. Pixels only come back to JS as finished 8-bit RGBA. EditSession is the CPU equivalent
// and the reference the tests compare against.

import type { Lut3d } from '../color/lut';
import { canDevelop, STRIP_MARGIN, type Frame, type GpuRenderer } from '../gpu/renderer';
import { developDng, type DevelopResult } from '../raw/develop';
import { findCfa, readDngInfo, TiffReader, type CfaImage } from '../raw/tiff';
import { grainTilesAtScale } from '../render/grain';
import { makeImg } from '../render/image';
import { WORKING_LONG_EDGE } from '../color/matrices';
import { gains } from '../render/pipeline';
import { defaultAdjustments, defaultVibe, ORIGINAL_ID, VIBE_PRESETS, vibeFor, type VibeConfig } from '../render/vibes';
import type { EditAssets, Look } from './session';

type Sized = { base: Frame; scale: number; baked: { vibeId: string; frame: Frame } | null; grain: Frame | null };
export type Pixels = { width: number; height: number; data: Uint8Array };

export class GpuPhoto {
  private sizes = new Map<number, Sized>();
  private gone = false;

  private constructor(private readonly gpu: GpuRenderer, private readonly full: Frame,
    private readonly assets: EditAssets, private readonly exposureSeconds?: number,
    private readonly cfa: CfaImage | null = null) {}

  /** Develop a DNG. Layouts the shaders don't read (not the camera's) are developed on the CPU and uploaded. */
  static fromDng(gpu: GpuRenderer, bytes: Uint8Array, assets: EditAssets): GpuPhoto {
    const r = new TiffReader(bytes);
    const cfa = findCfa(r);
    if (!cfa) throw new Error('No CFA image in this DNG');
    if (!canDevelop(cfa)) return GpuPhoto.fromDeveloped(gpu, developDng(bytes), assets);
    try {
      return new GpuPhoto(gpu, gpu.keep(gpu.develop(cfa)), assets, readDngInfo(r).exposureSeconds, cfa);
    } finally {
      gpu.release();
    }
  }

  static fromDeveloped(gpu: GpuRenderer, d: DevelopResult, assets: EditAssets): GpuPhoto {
    return new GpuPhoto(gpu, gpu.keep(gpu.upload(makeImg(d.image.width, d.image.height, 3, d.image.data))), assets, d.exposureSeconds);
  }

  /** The image with its long edge at most `edge` px; cached with its halation and grain. */
  private at(edge: number): Sized {
    if (this.gone) throw new Error('This photo was closed');
    const { width: w, height: h } = this.full, long = Math.max(w, h);
    const key = Math.min(edge, long);
    let s = this.sizes.get(key);
    if (!s) {
      const k = key / long;
      const base = key === long ? this.full : this.gpu.keep(this.gpu.resize(this.full, Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))));
      s = { base, scale: Math.max(base.width, base.height) / WORKING_LONG_EDGE, baked: null, grain: null };
      this.sizes.set(key, s);
    }
    return s;
  }

  /**
   * Render with a look (null = no look and no slider edits) on the GPU, for `gpu.present` or `gpu.readRgba8`.
   * Synchronous, so nothing else can use the renderer half way; call `gpu.release()` when done.
   * `lut` must be what `lutFor` gives for the look.
   */
  frame(look: Look | null, lut: Lut3d | null, edge = Infinity): { frame: Frame; preLutEv: number } {
    const s = this.at(edge), gpu = this.gpu;
    if (!look || !lut) {
      const g = gains({ vibe: noEffects(), adjustments: look?.adjustments ?? defaultAdjustments() });
      return { frame: gpu.neutral(gpu.gain(s.base, g.gain)), preLutEv: g.preLutEv };
    }
    const vibeId = knownVibe(look.vibeId), vibe = vibeFor(vibeId);
    if (s.baked?.vibeId !== vibeId) {
      // Keep only the current vibe per size: these are big.
      if (s.baked && s.baked.frame !== s.base) gpu.destroyFrame(s.baked.frame);
      s.baked = null;
      s.baked = { vibeId, frame: gpu.keep(gpu.bakeHalationFrame(s.base, vibe, s.scale)) };
    }
    if (vibe.enableGrain && !s.grain) {
      const g = gpu.grainLayerFrame(s.base.width, s.base.height, s.scale, (k) => grainTilesAtScale(this.assets.grainTiles, k));
      if (g) s.grain = gpu.keep(g);
    }
    const { gain, preLutEv, grainDriver } = gains({ vibe, adjustments: look.adjustments, exposureSeconds: this.exposureSeconds });
    gpu.setLut(lut);
    return { frame: gpu.renderLutFrame(gpu.gain(s.baked.frame, gain), vibe, s.scale, vibe.enableGrain ? s.grain : null, grainDriver), preLutEv };
  }

  /** The look's LUT; null for Original, which has none. */
  async lutFor(look: Look): Promise<Lut3d | null> {
    return look.vibeId === ORIGINAL_ID ? null : this.assets.loadLut(vibeFor(knownVibe(look.vibeId)).lut);
  }

  /** Finished 8-bit pixels with a look (null = no look). */
  async pixels(look: Look | null, edge = Infinity): Promise<Pixels> {
    const lut = look ? await this.lutFor(look) : null;
    let px: Promise<Uint8Array>, width: number, height: number;
    try {
      const { frame, preLutEv } = this.frame(look, lut, edge);
      ({ width, height } = frame);
      px = this.gpu.readRgba8(frame, preLutEv);
    } finally {
      this.gpu.release();
    }
    return { width, height, data: await px };
  }

  /** The size `fullPixels` renders at, or null when this file's RAW layout only supports the standard size. */
  get fullSize(): { width: number; height: number } | null {
    return this.cfa && { width: this.cfa.width, height: this.cfa.height };
  }

  /**
   * Render at the sensor's full resolution, delivering finished 8-bit RGBA rows from top to bottom. A
   * whole 13 MP frame would not fit in a phone's GPU memory, so the linear effects run at half size and
   * the rest in strips. Other renders may run between strips.
   */
  async fullPixels(look: Look, onRows: (rgba: Uint8Array, y: number, rows: number) => Promise<void>, stripRows = 704): Promise<void> {
    const cfa = this.cfa;
    if (!cfa) throw new Error('This file can only be exported at the standard size');
    if (this.gone) throw new Error('This photo was closed');
    const gpu = this.gpu, lut = await this.lutFor(look);
    const tiles = () => this.assets.grainTiles;
    const vibe = lut ? vibeFor(knownVibe(look.vibeId)) : noEffects();
    const { gain, preLutEv, grainDriver } = gains({ vibe, adjustments: look.adjustments, exposureSeconds: this.exposureSeconds });
    const half = Math.max(this.full.width, this.full.height) / WORKING_LONG_EDGE;
    const scale = half * 2;

    const mine: { destroy(): void }[] = [];
    try {
      let base: Frame, done: Frame, raw: GPUBuffer, grain: ReturnType<GpuRenderer['grainCells']> = null;
      try {
        base = gpu.keep(gpu.gain(this.full, gain));
        mine.push(base.tex);
        done = base;
        if (lut) {
          // Reuse the editor's halation when it's there; otherwise a temporary one.
          const cached = this.sizes.get(Math.max(this.full.width, this.full.height))?.baked;
          const lit = cached?.vibeId === knownVibe(look.vibeId) ? cached.frame : gpu.bakeHalationFrame(this.full, vibe, half);
          done = gpu.keep(gpu.linearStage(gpu.gain(lit, gain), vibe));
          mine.push(done.tex);
          if (vibe.enableGrain) grain = gpu.grainCells(cfa.width, cfa.height, scale, tiles);
          if (grain) mine.push(grain.cells);
        }
        raw = gpu.rawBuffer(cfa);
        mine.push(raw);
      } finally {
        gpu.release();
      }

      for (let y = 0; y < cfa.height; y += stripRows) {
        const rows = Math.min(stripRows, cfa.height - y);
        const y0 = Math.max(0, y - STRIP_MARGIN), y1 = Math.min(cfa.height, y + rows + STRIP_MARGIN);
        let px: Promise<Uint8Array>;
        try {
          const linear = gpu.fullDetail(cfa, raw, base, done, y0, y1 - y0);
          let out: Frame;
          if (lut) {
            gpu.setLut(lut);
            const g = grain && gpu.grainStrip(grain, cfa.width, y1 - y0, y0, scale, tiles);
            out = gpu.lutStage(linear, vibe, scale, g, grainDriver, { y0, height: cfa.height });
          } else out = gpu.neutral(linear);
          px = gpu.readRgba8(out, preLutEv, y - y0, rows);
        } finally {
          gpu.release();
        }
        await onRows(await px, y, rows);
      }
    } finally {
      for (const m of mine) m.destroy();
    }
  }

  /** Free everything cached for one size (not the developed photo itself). */
  private drop(key: number, s: Sized) {
    if (s.baked && s.baked.frame !== s.base) this.gpu.destroyFrame(s.baked.frame);
    if (s.grain) this.gpu.destroyFrame(s.grain);
    if (s.base !== this.full) this.gpu.destroyFrame(s.base);
    this.sizes.delete(key);
  }

  /** Drop the full-size caches after an export. */
  releaseFull() {
    for (const [k, s] of [...this.sizes]) if (s.base === this.full) this.drop(k, s);
  }

  destroy() {
    if (this.gone) return;
    for (const [k, s] of [...this.sizes]) this.drop(k, s);
    this.gpu.destroyFrame(this.full);
    this.gone = true;
  }
}

/** The settings of a photo with no look: every effect off. */
function noEffects(): VibeConfig {
  const v = defaultVibe();
  for (const k of Object.keys(v) as (keyof VibeConfig)[]) if (k.startsWith('enable')) (v as Record<string, unknown>)[k] = false;
  return v;
}

const knownVibe = (id: string) => (id in VIBE_PRESETS ? id : 'disposable') as keyof typeof VIBE_PRESETS;
