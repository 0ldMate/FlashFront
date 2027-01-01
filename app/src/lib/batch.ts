// Bulk developing: many photos to full-size JPEGs in the gallery. While the GPU renders one photo,
// the next DNG is already being read and the previous JPEG is being encoded and saved.
import { File, Paths } from 'expo-file-system';
import * as MediaLibrary from 'expo-media-library';
import { GpuPhoto, type Look, type Pixels } from './core';
import { editAssets, getGpu } from './gpu';
import { lookFile, photoFile, readLook, writeLook } from './library';
import { holdScreen, saveJpeg } from './native';
import { writeThumb } from './thumbs';

/** The photos the Develop screen is about to work on (set just before opening it). */
let selection: string[] = [];
export const setSelection = (names: string[]) => { selection = [...names]; };
export const getSelection = () => selection;

/** Save finished pixels to the phone's gallery as a JPEG called `title`. */
export async function saveToGallery(px: Pixels, title: string): Promise<void> {
  const out = new File(Paths.cache, `${title}.jpg`);
  try {
    await saveJpeg(px, out);
    await MediaLibrary.Asset.create(out.uri);
  } finally {
    if (out.exists) out.delete();
  }
}

export const exportTitle = (name: string, look: Look) => `${name.replace(/\.dng$/i, '')}-${look.vibeId}`;

export type BatchResult = { saved: string[]; failed: { name: string; error: string }[] };

/**
 * Develop `names` and save them to the gallery. `vibeId` puts one look on all of them (each keeps its
 * own sliders); null uses each photo's own look. One photo failing doesn't stop the rest.
 */
export async function developBatch(names: string[], vibeId: string | null, opts: {
  onProgress: (r: BatchResult) => void;
  cancelled: () => boolean;
}): Promise<BatchResult> {
  const result: BatchResult = { saved: [], failed: [] };
  const report = () => opts.onProgress({ saved: [...result.saved], failed: [...result.failed] });
  const fail = (name: string, e: unknown) => { result.failed.push({ name, error: String((e as Error)?.message ?? e) }); report(); };
  // Errors surface where the promise is awaited, not as unhandled rejections.
  const read = (name: string | undefined) => { const p = name ? photoFile(name).bytes() : null; p?.catch(() => {}); return p; };
  const release = holdScreen();
  let saving: Promise<void> = Promise.resolve();
  try {
    const [gpu, assets] = await Promise.all([getGpu(), editAssets()]);
    let next = read(names[0]);
    for (let i = 0; i < names.length && !opts.cancelled(); i++) {
      const name = names[i], bytes = next!;
      next = null;
      try {
        const dng = await bytes;
        next = read(names[i + 1]);
        const own = await readLook(name);
        const look: Look = vibeId ? { ...own, vibeId } : own;
        const changed = own.vibeId !== look.vibeId || !lookFile(name).exists;
        const photo = GpuPhoto.fromDng(gpu, dng, assets);
        let px: Pixels;
        try {
          px = await photo.pixels(look);
          photo.releaseFull();
          if (changed) await writeThumb(name, photo, look).catch(() => {});
        } finally {
          photo.destroy();
        }
        await saving; // at most one finished photo waiting, to keep memory down
        saving = saveToGallery(px, exportTitle(name, look)).then(() => {
          if (changed) writeLook(name, look);
          result.saved.push(name);
          report();
        }).catch((e) => fail(name, e));
      } catch (e) {
        fail(name, e);
        next ??= read(names[i + 1]);
      }
    }
    await saving;
  } finally {
    release();
  }
  return result;
}
