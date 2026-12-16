// Roll thumbnails, cheapest first, and never by developing the full RAW in the background:
//  1. <stem>.thumb.jpg: written when you leave the editor (your look), or made once in the
//     background from the DNG's embedded preview or a quick low-res develop (quickThumb);
//  2. the camera's JPEG of the shot;
//  3. otherwise a plain "RAW" tile.
import { loadGrainTiles, loadLut } from './assets';
import { developDngSmall, EditSession, findPreview, render, TiffReader, type DevelopResult, type Look } from './core';
import { encodeJpeg, encodeRgb8Jpeg } from './jpeg';
import { cameraJpegFile, lookFile, photoFile, readLook, thumbFile } from './library';

const THUMB_LONG_EDGE = 420;
const QUICK_LONG_EDGE = 360;
const tick = () => new Promise((r) => setTimeout(r, 0));
const listeners = new Set<(name: string) => void>();
/** Called with a photo's name whenever its thumbnail is rewritten. Returns an unsubscribe. */
export function onThumb(cb: (name: string) => void): () => void { listeners.add(cb); return () => { listeners.delete(cb); }; }

/** Render the thumbnail with the photo's look from an already-developed image (the editor has one). */
export async function writeThumb(name: string, developed: DevelopResult, look: Look): Promise<void> {
  const session = new EditSession(developed, { loadLut, grainTiles: await loadGrainTiles() }, THUMB_LONG_EDGE);
  await tick();
  const img = render(await session.input(look, 'preview'));
  await tick();
  thumbFile(name).writeSync(encodeJpeg(img, 85));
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
    const head = src.read(0, Math.min(size, 1 << 20));
    const p = findPreview(new TiffReader(head));
    if (p) {
      thumbFile(name).writeSync(p.kind === 'jpeg' ? p.bytes : encodeRgb8Jpeg(p.data, p.width, p.height));
    } else {
      const small = developDngSmall(src, QUICK_LONG_EDGE);
      await tick();
      const edited = lookFile(name).exists;
      const session = new EditSession(small, { loadLut, grainTiles: edited ? await loadGrainTiles() : [] }, QUICK_LONG_EDGE);
      const img = render(edited ? await session.input(await readLook(name), 'preview') : session.neutralInput('preview'));
      thumbFile(name).writeSync(encodeJpeg(img, 85));
    }
  } finally {
    handle.close();
  }
  listeners.forEach((l) => l(name));
}
