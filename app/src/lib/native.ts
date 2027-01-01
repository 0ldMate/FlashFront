// The app's own native module (modules/flashfront-native).
import { requireNativeModule } from 'expo';
import type { File } from 'expo-file-system';
import type { GpuPhoto, Look, Pixels } from './core';

const native = requireNativeModule<{
  saveJpeg(rgba: Uint8Array, width: number, height: number, quality: number, uri: string): Promise<void>;
  beginPicture(width: number, height: number): Promise<number>;
  addRows(id: number, rgba: Uint8Array, y: number, rows: number): Promise<void>;
  finishPicture(id: number, quality: number, uri: string): Promise<void>;
  cancelPicture(id: number): Promise<void>;
  holdWifi(on: boolean): void;
  keepScreenOn(on: boolean): Promise<void>;
}>('FlashFrontNative');

/** Encode finished pixels to a JPEG file, off the JS thread. */
export async function saveJpeg(px: Pixels, out: File, quality = 95): Promise<void> {
  await native.saveJpeg(px.data, px.width, px.height, quality, out.uri);
}

/**
 * Render a photo at full sensor resolution, strip by strip. Returns the function that encodes it to a
 * file, which no longer needs the photo or the GPU.
 */
export async function renderFullPicture(photo: GpuPhoto, look: Look): Promise<(out: File) => Promise<void>> {
  const size = photo.fullSize;
  if (!size) throw new Error('This file can only be exported at the standard size');
  const id = await native.beginPicture(size.width, size.height);
  try {
    await photo.fullPixels(look, (px, y, rows) => native.addRows(id, px, y, rows));
  } catch (e) {
    await native.cancelPicture(id).catch(() => {});
    throw e;
  }
  return (out) => native.finishPicture(id, 95, out.uri);
}

// Long jobs can overlap (developing while the camera screen downloads underneath), so count holders.
let screenHolders = 0;
/** Keep the screen on during a long job. Returns the release function. */
export function holdScreen(): () => void {
  if (screenHolders++ === 0) native.keepScreenOn(true).catch(() => {});
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    if (--screenHolders === 0) native.keepScreenOn(false).catch(() => {});
  };
}

export const holdWifi = (on: boolean) => { try { native.holdWifi(on); } catch { /* only an optimisation */ } };
