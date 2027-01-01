// One photo being edited: the developed intermediate at full and preview size, halation baked per
// vibe, and a fixed grain layer per size (so the grain doesn't change while you move a slider).

import type { Lut3d } from '../color/lut';
import type { GpuRenderer } from '../gpu/renderer';
import type { DevelopResult } from '../raw/develop';
import { makeGrainLayer } from '../render/effects';
import { grainTilesAtScale } from '../render/grain';
import { makeImg, resizeArea, type Img } from '../render/image';
import { bakeHalation, spatialScale, type RenderInput } from '../render/pipeline';
import { defaultAdjustments, defaultVibe, ORIGINAL_ID, VIBE_PRESETS, vibeFor, type ImageAdjustments, type VibeConfig } from '../render/vibes';

/** What gets saved per photo: the vibe and the sliders. */
export type Look = { vibeId: string; adjustments: ImageAdjustments };
export const defaultLook = (): Look => ({ vibeId: 'disposable', adjustments: defaultAdjustments() });

export type EditAssets = {
  /** Loads a LUT by id (see FACTORY_LUTS); cached by the session. */
  loadLut: (id: string) => Promise<Lut3d>;
  /** Grain tiles at GRAIN_TILE_SCALE (grainTilesFromRgb8). */
  grainTiles: Img[];
};

export type Size = 'preview' | 'full';

export class EditSession {
  readonly full: Img;
  readonly preview: Img;
  private luts = new Map<string, Lut3d>();
  private baked = new Map<string, Img>();
  private grain = new Map<Size, Img>();

  constructor(readonly developed: DevelopResult, private readonly assets: EditAssets, previewLongEdge = 1200) {
    const im = developed.image;
    this.full = makeImg(im.width, im.height, 3, im.data);
    const long = Math.max(im.width, im.height);
    if (long <= previewLongEdge) this.preview = this.full;
    else {
      const s = previewLongEdge / long;
      this.preview = resizeArea(this.full, Math.max(1, Math.round(im.width * s)), Math.max(1, Math.round(im.height * s)));
    }
  }

  vibe(id: string): VibeConfig {
    return vibeFor((id in VIBE_PRESETS ? id : 'disposable') as keyof typeof VIBE_PRESETS);
  }

  private async lut(id: string): Promise<Lut3d | null> {
    if (!id) return null;
    let l = this.luts.get(id);
    if (!l) { l = await this.assets.loadLut(id); this.luts.set(id, l); }
    return l;
  }

  private grainLayer(size: Size, img: Img): Img {
    let g = this.grain.get(size);
    if (!g) {
      g = makeGrainLayer(img.width, img.height, grainTilesAtScale(this.assets.grainTiles, spatialScale(img)));
      this.grain.set(size, g);
    }
    return g;
  }

  /** Everything render()/renderGpu() needs for this look at this size. Halation runs on the GPU when given one. */
  async input(look: Look, size: Size, gpu?: GpuRenderer | null): Promise<RenderInput> {
    if (look.vibeId === ORIGINAL_ID) return { ...this.neutralInput(size), adjustments: look.adjustments };
    const vibe = this.vibe(look.vibeId);
    const base = size === 'full' ? this.full : this.preview;
    const key = `${size}:${look.vibeId}`;
    let intermediate = this.baked.get(key);
    if (!intermediate) {
      intermediate = gpu ? await gpu.bakeHalation(base, vibe, spatialScale(base)) : bakeHalation(base, vibe);
      // Keep only the current vibe per size: these are big.
      for (const k of [...this.baked.keys()]) if (k.startsWith(`${size}:`)) this.baked.delete(k);
      this.baked.set(key, intermediate);
    }
    return {
      intermediate, vibe, adjustments: look.adjustments,
      lut: await this.lut(vibe.lut),
      grainLayer: vibe.enableGrain ? this.grainLayer(size, base) : null,
      exposureSeconds: this.developed.exposureSeconds,
    };
  }

  /** The photo with no look at all (no LUT, no effects, default sliders): the "original" to compare against. */
  neutralInput(size: Size): RenderInput {
    const v = defaultVibe();
    for (const k of Object.keys(v) as (keyof VibeConfig)[]) if (k.startsWith('enable')) (v as Record<string, unknown>)[k] = false;
    v.lut = '';
    return { intermediate: size === 'full' ? this.full : this.preview, vibe: v, adjustments: defaultAdjustments() };
  }

  /** Drop the full-size caches after an export. */
  releaseFull() {
    for (const k of [...this.baked.keys()]) if (k.startsWith('full:')) this.baked.delete(k);
    this.grain.delete('full');
  }
}
