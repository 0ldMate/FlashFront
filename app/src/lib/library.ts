// The photo library: downloaded and imported DNGs in the app's own documents folder, each with an
// optional `<name>.look.json` holding its vibe and sliders. Nothing leaves the phone.
import { Directory, File, Paths } from 'expo-file-system';
import { defaultLook, dngIsComplete, type Look } from './core';

export type Photo = { name: string; uri: string; size: number; modified: number };

function rollDir(): Directory {
  const d = new Directory(Paths.document, 'roll');
  if (!d.exists) d.create({ intermediates: true });
  return d;
}

export const photoFile = (name: string) => new File(rollDir(), name);
export const lookFile = (name: string) => new File(rollDir(), `${name}.look.json`);

/** The camera's own JPEG of a photo, downloaded next to its DNG, for comparing. */
export const cameraJpegFile = (name: string) => new File(rollDir(), `${name.replace(/\.dng$/i, '')}.camera.jpg`);

/** The Roll grid's thumbnail of a photo with its look (lib/thumbs). */
export const thumbFile = (name: string) => new File(rollDir(), `${name.replace(/\.dng$/i, '')}.thumb.jpg`);

/** Marks a DNG whose thumbnail failed, so it is not retried. */
export const noPreviewFile = (name: string) => new File(rollDir(), `${name}.nothumb`);

export function listPhotos(): Photo[] {
  return rollDir().list()
    .filter((e): e is File => e instanceof File && e.name.toLowerCase().endsWith('.dng'))
    .map((f) => {
      const info = f.info();
      return { name: f.name, uri: f.uri, size: info.size ?? 0, modified: info.modificationTime ?? 0 };
    })
    .sort((a, b) => b.modified - a.modified || a.name.localeCompare(b.name));
}

/** A name that isn't taken yet (on disk or in `reserved`): IMG.dng, IMG-2.dng, ... */
export function freeName(name: string, reserved?: Set<string>): string {
  const safe = name.replace(/[^A-Za-z0-9._-]/g, '_') || 'photo.dng';
  const dot = safe.lastIndexOf('.');
  const stem = dot > 0 ? safe.slice(0, dot) : safe, ext = dot > 0 ? safe.slice(dot) : '.dng';
  let n = safe;
  for (let i = 2; photoFile(n).exists || reserved?.has(n); i++) n = `${stem}-${i}${ext}`;
  return n;
}

export async function importPicked(files: File[]): Promise<number> {
  let n = 0;
  for (const f of files) {
    if (!f.name.toLowerCase().endsWith('.dng')) continue;
    await f.copy(photoFile(freeName(f.name)));
    n++;
  }
  return n;
}

export function deletePhoto(name: string) {
  const f = photoFile(name);
  if (f.exists) f.delete();
  for (const extra of [lookFile(name), cameraJpegFile(name), thumbFile(name), noPreviewFile(name)]) if (extra.exists) extra.delete();
}

export async function readLook(name: string): Promise<Look> {
  const f = lookFile(name);
  if (!f.exists) return defaultLook();
  try {
    const j = JSON.parse(await f.text());
    const d = defaultLook();
    return { vibeId: typeof j.vibeId === 'string' ? j.vibeId : d.vibeId, adjustments: { ...d.adjustments, ...j.adjustments } };
  } catch {
    return defaultLook();
  }
}

export function writeLook(name: string, look: Look) {
  lookFile(name).writeSync(JSON.stringify(look));
}

// Which camera files we already have and under what name, so the camera screen can offer just the new ones.
const downloadedFile = () => new File(rollDir(), '.downloaded.json');

/** Camera path -> local photo name. Version 0.1.0 saved only the paths; those photos kept their camera name. */
export async function downloadedMap(): Promise<Map<string, string>> {
  const f = downloadedFile();
  if (!f.exists) return new Map();
  try {
    const j = JSON.parse(await f.text());
    return new Map(Array.isArray(j) ? j.map((p: string) => [p, p.split('/').pop()!]) : Object.entries(j as Record<string, string>));
  } catch { return new Map(); }
}

export function markDownloaded(map: Map<string, string>) {
  downloadedFile().writeSync(JSON.stringify(Object.fromEntries(map)));
}

/** Whether a photo's DNG is all there, before its copy on the camera is deleted. */
export function photoIsComplete(name: string): boolean {
  const f = photoFile(name);
  if (!f.exists) return false;
  const h = f.open();
  try {
    const size = h.size ?? 0;
    h.offset = 0;
    return dngIsComplete(h.readBytesSync(Math.min(size, 1 << 20)), size);
  } finally { h.close(); }
}

// How many downloads at once this camera handles best (see transferAll), measured again every two weeks.
const lanesFile = () => new File(rollDir(), '.transfer.json');
export function savedLanes(): number | undefined {
  try {
    const j = JSON.parse(lanesFile().textSync());
    return Date.now() - j.at < 14 * 86400e3 && (j.lanes === 1 || j.lanes === 2) ? j.lanes : undefined;
  } catch { return undefined; }
}
export function saveLanes(lanes: number) { lanesFile().writeSync(JSON.stringify({ lanes, at: Date.now() })); }

/** The saved vibe of a photo, without parsing the rest; null if it has never been edited. */
export function peekVibe(name: string): string | null {
  const f = lookFile(name);
  if (!f.exists) return null;
  try { const j = JSON.parse(f.textSync()); return typeof j.vibeId === 'string' ? j.vibeId : null; } catch { return null; }
}

/** The frame number in a camera file name (the last run of digits), for display. */
export function frameLabel(name: string): string | null {
  const m = name.replace(/\.dng$/i, '').match(/(\d+)(?!.*\d)/);
  return m ? String(Number(m[1])).padStart(2, '0') : null;
}
