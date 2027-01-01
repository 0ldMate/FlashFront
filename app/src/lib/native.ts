// The app's own native module (modules/flashfront-native).
import { requireNativeModule } from 'expo';
import type { File } from 'expo-file-system';
import type { Pixels } from './core';

const native = requireNativeModule<{
  saveJpeg(rgba: Uint8Array, width: number, height: number, quality: number, uri: string): Promise<void>;
  holdWifi(on: boolean): void;
  keepScreenOn(on: boolean): Promise<void>;
}>('FlashFrontNative');

/** Encode finished pixels to a JPEG file, off the JS thread. */
export async function saveJpeg(px: Pixels, out: File, quality = 95): Promise<void> {
  await native.saveJpeg(px.data, px.width, px.height, quality, out.uri);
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
