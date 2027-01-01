// Roll thumbnails, cheapest first, and never by developing the full RAW in the background:
//  1. <stem>.thumb.jpg: written when you leave the editor or bulk-develop (your look), or made once
//     in the background from the DNG's embedded preview or a quick low-res develop (quickThumb);
//  2. the camera's JPEG of the shot;
//  3. otherwise a plain "RAW" tile.
import { developDngSmall, findPreview, GpuPhoto, TiffReader, type Look } from './core';
import { editAssets, getGpu } from './gpu';
import { encodeRgb8Jpeg } from './jpeg';
import { cameraJpegFile, lookFile, photoFile, readLook, thumbFile } from './library';
import { saveJpeg } from './native';

const THUMB_LONG_EDGE = 420;
const QUICK_LONG_EDGE = 360;
const listeners = new Set<(name: string) => void>();
/** Called with a photo's name whenever its thumbnail is rewritten. Returns an unsubscribe. */
export function onThumb(cb: (name: string) => void): () => void { listeners.add(cb); return () => { listeners.delete(cb); }; }

/** Render the thumbnail with the photo's look from an already-developed photo. */
export async function writeThumb(name: string, photo: GpuPhoto, look: Look): Promise<void> {
  await saveJpeg(await photo.pixels(look, THUMB_LONG_EDGE), thumbFile(name), 85);
  listeners.forEach((l) => l(name));
}

/**
 * A thumbnail for a photo that has none, kept cheap: open the DNG and read only its header and the
 * rows a ~360 px image samples (a few hundred KB, not the whole file), then a plain render. Photos
 * you've edited get their look; the rest are shown neutral ("Not edited").
 */
export async function quickThumb(name: string): Promise<void> {
  if (cameraJpegFile(name).exists) return;
  const handle = photoFile(name).open();
  try {
    const size = handle.size ?? 0;
    const src = { size, read: (o: number, l: number) => { handle.offset = o; return handle.readBytesSync(Math.min(l, size - o)); } };
    const p = findPreview(new TiffReader(src.read(0, Math.min(size, 1 << 20))));
    if (p) {
      thumbFile(name).writeSync(p.kind === 'jpeg' ? p.bytes : encodeRgb8Jpeg(p.data, p.width, p.height));
    } else {
      const photo = GpuPhoto.fromDeveloped(await getGpu(), developDngSmall(src, QUICK_LONG_EDGE), await editAssets());
      try {
        const px = await photo.pixels(lookFile(name).exists ? await readLook(name) : null);
        if (!photoFile(name).exists) return; // deleted meanwhile
        await saveJpeg(px, thumbFile(name), 85);
      } finally {
        photo.destroy();
      }
    }
  } finally {
    handle.close();
  }
  listeners.forEach((l) => l(name));
}
