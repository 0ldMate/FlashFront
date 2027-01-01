// Bulk developing: many DNGs to JPEGs in the gallery. While the GPU renders one photo,
// the next DNG is already being read and the previous JPEG is being encoded and saved.
import { File, Paths } from 'expo-file-system';
import * as MediaLibrary from 'expo-media-library';
import { GpuPhoto, type Look } from './core';
import { editAssets, getGpu } from './gpu';
import { lookFile, photoFile, readLook, writeLook } from './library';
import { holdScreen, renderFullPicture, saveJpeg } from './native';
import { writeThumb } from './thumbs';

/** The photos the Develop screen is about to work on (set just before opening it). */
let selection: string[] = [];
export const setSelection = (names: string[]) => { selection = [...names]; };
export const getSelection = () => selection;

/** Standard = half the sensor's width and height (quick); full = every sensor pixel. */
export type ExportSize = 'standard' | 'full';
export const EXPORT_SIZES: { id: ExportSize; name: string }[] = [
  { id: 'standard', name: 'Standard · 3 MP' },
  { id: 'full', name: 'Full res · 13 MP' },
];

/**
 * Render a photo for export. Returns the function that encodes it, which doesn't need the photo any
 * more. Files whose RAW layout only supports the standard size get that.
 */
export async function renderExport(photo: GpuPhoto, look: Look, size: ExportSize): Promise<(out: File) => Promise<void>> {
  if (size === 'full' && photo.fullSize) return renderFullPicture(photo, look);
  const px = await photo.pixels(look);
  return (out) => saveJpeg(px, out);
}

/** Write a JPEG called `title` with `encode` and put it in the phone's gallery. */
export async function saveToGallery(encode: (out: File) => Promise<void>, title: string): Promise<void> {
  const out = new File(Paths.cache, `${title}.jpg`);
  try {
    await encode(out);
    await MediaLibrary.Asset.create(out.uri);
  } finally {
    if (out.exists) out.delete();
  }
}

export const exportTitle = (name: string, look: Look, full: boolean) => `${name.replace(/\.dng$/i, '')}-${look.vibeId}${full ? '-full' : ''}`;

export type BatchResult = { saved: string[]; failed: { name: string; error: string }[]; /** How many were asked for at full resolution but only support standard. */ standardOnly: number };

/**
 * Develop `names` and save them to the gallery. `vibeId` puts one look on all of them (each keeps its
 * own sliders); null uses each photo's own look. One photo failing doesn't stop the rest.
 */
export async function developBatch(names: string[], vibeId: string | null, size: ExportSize, opts: {
  onProgress: (r: BatchResult) => void;
  cancelled: () => boolean;
}): Promise<BatchResult> {
  const result: BatchResult = { saved: [], failed: [], standardOnly: 0 };
  const report = () => opts.onProgress({ saved: [...result.saved], failed: [...result.failed], standardOnly: result.standardOnly });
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
        const full = size === 'full' && !!photo.fullSize;
        let encode: (out: File) => Promise<void>;
        try {
          if (full) await saving; // two full-resolution pictures at once could run out of memory
          encode = await renderExport(photo, look, size);
          photo.releaseFull();
          if (changed) await writeThumb(name, photo, look).catch(() => {});
        } finally {
          photo.destroy();
        }
        await saving; // at most one finished photo waiting, to keep memory down
        saving = saveToGallery(encode, exportTitle(name, look, full)).then(() => {
          if (changed) writeLook(name, look);
          result.saved.push(name);
          if (size === 'full' && !full) result.standardOnly++;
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
