// Grain tiles: LoFi Logic's processor._load_grain_tiles / _grain_tiles_at_scale (GPL-3.0).
// The app ships the tiles as raw 8-bit RGB (tools/gen-grain.py), so no PNG decoder is needed on the phone.

import { makeImg, resizeArea, resizeLinear, type Img } from './image';

/** <1 makes grain finer (config.GRAIN_TILE_SCALE). */
export const GRAIN_TILE_SCALE: number = 0.8;

/** Raw 8-bit RGB tile bytes -> float tiles at GRAIN_TILE_SCALE (INTER_AREA, as the editor does). */
export function grainTilesFromRgb8(raw: Uint8Array[], size = 512): Img[] {
  return raw.map((bytes) => {
    if (bytes.length !== size * size * 3) throw new Error(`grain tile is ${bytes.length} bytes, expected ${size * size * 3}`);
    const t = makeImg(size, size);
    for (let i = 0; i < bytes.length; i++) t.data[i] = bytes[i] / 255;
    if (GRAIN_TILE_SCALE === 1) return t;
    const n = Math.max(1, Math.round(size * GRAIN_TILE_SCALE));
    return resizeArea(t, n, n);
  });
}

/** Tiles resized for the image's spatial scale (INTER_LINEAR), as _grain_tiles_at_scale. */
export function grainTilesAtScale(tiles: Img[], spatialScale: number): Img[] {
  if (spatialScale === 1) return tiles;
  return tiles.map((t) => resizeLinear(t, Math.max(1, Math.round(t.width * spatialScale)), Math.max(1, Math.round(t.height * spatialScale))));
}
