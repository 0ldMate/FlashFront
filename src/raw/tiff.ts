// Minimal TIFF/DNG reader: just enough to find the CFA strip and a few tags.
// Port of the IFD walking in LoFi Logic's core/dng_export.py (GPL-3.0).

export type IfdEntry = { type: number; count: number; valueOffset: number };
export type Ifd = Map<number, IfdEntry>;

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

export const TAG = {
  Make: 271,
  StripOffsets: 273,
  StripByteCounts: 279,
  ImageWidth: 256,
  ImageLength: 257,
  BitsPerSample: 258,
  Compression: 259,
  Photometric: 262,
  SubIFDs: 330,
  ExifIFD: 34665,
  ExposureTime: 33434,
  CFAPattern: 33422,
  BlackLevel: 50714,
  WhiteLevel: 50717,
} as const;

export const PHOTOMETRIC_CFA = 32803;

export class TiffReader {
  readonly view: DataView;
  readonly le: boolean;
  readonly ifd0: Ifd;

  constructor(readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const bo = String.fromCharCode(bytes[0], bytes[1]);
    if (bo !== 'II' && bo !== 'MM') throw new Error('Not a TIFF/DNG file');
    this.le = bo === 'II';
    if (this.view.getUint16(2, this.le) !== 42) throw new Error('Bad TIFF magic');
    this.ifd0 = this.readIfd(this.view.getUint32(4, this.le));
  }

  readIfd(offset: number): Ifd {
    const n = this.view.getUint16(offset, this.le);
    const ifd: Ifd = new Map();
    for (let i = 0; i < n; i++) {
      const p = offset + 2 + i * 12;
      const tag = this.view.getUint16(p, this.le);
      const type = this.view.getUint16(p + 2, this.le);
      const count = this.view.getUint32(p + 4, this.le);
      const size = (TYPE_SIZE[type] ?? 1) * count;
      // Values of 4 bytes or less sit inline in the entry.
      const valueOffset = size <= 4 ? p + 8 : this.view.getUint32(p + 8, this.le);
      ifd.set(tag, { type, count, valueOffset });
    }
    return ifd;
  }

  /** All numeric values of a tag, as numbers (rationals divided out). */
  values(ifd: Ifd, tag: number): number[] | undefined {
    const e = ifd.get(tag);
    if (!e) return undefined;
    const out: number[] = [];
    const v = this.view, le = this.le;
    for (let i = 0; i < e.count; i++) {
      const o = e.valueOffset + i * (TYPE_SIZE[e.type] ?? 1);
      switch (e.type) {
        case 1: case 7: out.push(v.getUint8(o)); break;
        case 6: out.push(v.getInt8(o)); break;
        case 3: out.push(v.getUint16(o, le)); break;
        case 8: out.push(v.getInt16(o, le)); break;
        case 4: out.push(v.getUint32(o, le)); break;
        case 9: out.push(v.getInt32(o, le)); break;
        case 5: out.push(v.getUint32(o, le) / v.getUint32(o + 4, le)); break;
        case 10: out.push(v.getInt32(o, le) / v.getInt32(o + 4, le)); break;
        case 11: out.push(v.getFloat32(o, le)); break;
        case 12: out.push(v.getFloat64(o, le)); break;
        default: return undefined;
      }
    }
    return out;
  }

  value(ifd: Ifd, tag: number): number | undefined {
    return this.values(ifd, tag)?.[0];
  }

  string(ifd: Ifd, tag: number): string | undefined {
    const e = ifd.get(tag);
    if (!e || e.type !== 2) return undefined;
    let s = '';
    for (let i = 0; i < e.count; i++) {
      const c = this.bytes[e.valueOffset + i];
      if (c === 0) break;
      s += String.fromCharCode(c);
    }
    return s.trim();
  }

  subIfds(): Ifd[] {
    const offs = this.values(this.ifd0, TAG.SubIFDs) ?? [];
    return offs.map((o) => this.readIfd(o));
  }

  exifIfd(): Ifd | undefined {
    const o = this.value(this.ifd0, TAG.ExifIFD);
    return o === undefined ? undefined : this.readIfd(o);
  }
}

export type CfaImage = {
  width: number;
  height: number;
  bitsPerSample: number;
  data: Uint8Array; // the raw strip, still packed
  cfaPattern: number[]; // 2x2, 0=R 1=G 2=B
  whiteLevel?: number;
};

/** Where the CFA strip is, without touching its bytes (they may not be loaded). */
export function findCfaLayout(r: TiffReader): (Omit<CfaImage, 'data'> & { offset: number; length: number }) | undefined {
  for (const ifd of [r.ifd0, ...r.subIfds()]) {
    if (r.value(ifd, TAG.Photometric) !== PHOTOMETRIC_CFA) continue;
    if ((r.value(ifd, TAG.Compression) ?? 1) !== 1) throw new Error('Compressed DNGs are not supported');
    const offset = r.value(ifd, TAG.StripOffsets), length = r.value(ifd, TAG.StripByteCounts);
    const width = r.value(ifd, TAG.ImageWidth), height = r.value(ifd, TAG.ImageLength);
    if (offset === undefined || !length || !width || !height) continue;
    return {
      width, height, offset, length,
      bitsPerSample: r.value(ifd, TAG.BitsPerSample) ?? 16,
      cfaPattern: r.values(ifd, TAG.CFAPattern) ?? [0, 1, 1, 2],
      whiteLevel: r.value(ifd, TAG.WhiteLevel),
    };
  }
  return undefined;
}

/** Whether a DNG of `size` bytes has all of its raw data, judging by its header (the first bytes of the file). */
export function dngIsComplete(head: Uint8Array, size: number): boolean {
  try {
    const l = findCfaLayout(new TiffReader(head));
    return !!l && l.length >= Math.floor((l.width * l.height * l.bitsPerSample) / 8) && l.offset + l.length <= size;
  } catch {
    return false;
  }
}

/** The CFA strip: in IFD0 for camera files, in a SubIFD for LoFi Logic's own exports. */
export function findCfa(r: TiffReader): CfaImage | undefined {
  for (const ifd of [r.ifd0, ...r.subIfds()]) {
    if (r.value(ifd, TAG.Photometric) !== PHOTOMETRIC_CFA) continue;
    if ((r.value(ifd, TAG.Compression) ?? 1) !== 1) throw new Error('Compressed DNGs are not supported');
    const off = r.value(ifd, TAG.StripOffsets);
    const len = r.value(ifd, TAG.StripByteCounts);
    const width = r.value(ifd, TAG.ImageWidth);
    const height = r.value(ifd, TAG.ImageLength);
    if (off === undefined || !len || !width || !height) continue;
    if (off + len > r.bytes.length) throw new Error(`Raw strip truncated: ${r.bytes.length - off} of ${len} bytes`);
    return {
      width,
      height,
      bitsPerSample: r.value(ifd, TAG.BitsPerSample) ?? 16,
      data: r.bytes.subarray(off, off + len),
      cfaPattern: r.values(ifd, TAG.CFAPattern) ?? [0, 1, 1, 2],
      whiteLevel: r.value(ifd, TAG.WhiteLevel),
    };
  }
  return undefined;
}

export type DngInfo = { make?: string; exposureSeconds?: number };

export function readDngInfo(r: TiffReader): DngInfo {
  const exif = r.exifIfd();
  return {
    make: r.string(r.ifd0, TAG.Make),
    // The camera puts ExposureTime in IFD0; LoFi Logic's exports put it in the Exif IFD.
    exposureSeconds: (exif && r.value(exif, TAG.ExposureTime)) ?? r.value(r.ifd0, TAG.ExposureTime),
  };
}

/** A preview a camera stored inside the DNG: JPEG bytes, or 8-bit RGB pixels. */
export type DngPreview =
  | { kind: 'jpeg'; width: number; height: number; bytes: Uint8Array }
  | { kind: 'rgb'; width: number; height: number; data: Uint8Array };

/** Every IFD in the file: the IFD0 chain plus SubIFDs. */
function allIfds(r: TiffReader): Ifd[] {
  const out: Ifd[] = [];
  const seen = new Set<number>();
  let off = r.view.getUint32(4, r.le);
  while (off && off < r.bytes.length - 2 && !seen.has(off) && out.length < 16) {
    seen.add(off);
    const ifd = r.readIfd(off);
    out.push(ifd);
    for (const s of r.values(ifd, TAG.SubIFDs) ?? []) if (s && s < r.bytes.length && !seen.has(s)) { seen.add(s); out.push(r.readIfd(s)); }
    const n = r.view.getUint16(off, r.le);
    const next = off + 2 + n * 12;
    off = next + 4 <= r.bytes.length ? r.view.getUint32(next, r.le) : 0;
  }
  return out;
}

/**
 * The largest ready-made preview in a DNG (no RAW processing), or undefined. Looks for JPEG
 * previews (Compression 6/7, or JPEGInterchangeFormat) and uncompressed 8-bit RGB thumbnails.
 */
export function findPreview(r: TiffReader): DngPreview | undefined {
  let best: DngPreview | undefined;
  const take = (p: DngPreview) => { if (!best || p.width * p.height > best.width * best.height) best = p; };
  for (const ifd of allIfds(r)) {
    const photometric = r.value(ifd, TAG.Photometric);
    if (photometric === PHOTOMETRIC_CFA || photometric === 34892 /* LinearRaw */) continue;
    const width = r.value(ifd, TAG.ImageWidth) ?? 0, height = r.value(ifd, TAG.ImageLength) ?? 0;
    const comp = r.value(ifd, TAG.Compression) ?? 1;
    const jif = r.value(ifd, 513), jifLen = r.value(ifd, 514);
    const offs = r.values(ifd, TAG.StripOffsets), lens = r.values(ifd, TAG.StripByteCounts);
    const ok = (o: number, l: number) => o > 0 && l > 0 && o + l <= r.bytes.length;
    if (jif !== undefined && jifLen && ok(jif, jifLen)) {
      take({ kind: 'jpeg', width: width || 1, height: height || 1, bytes: r.bytes.subarray(jif, jif + jifLen) });
    } else if ((comp === 6 || comp === 7) && offs?.length === 1 && lens && ok(offs[0], lens[0])) {
      const b = r.bytes.subarray(offs[0], offs[0] + lens[0]);
      if (b[0] === 0xff && b[1] === 0xd8) take({ kind: 'jpeg', width, height, bytes: b });
    } else if (comp === 1 && photometric === 2 && width && height && offs && lens) {
      const spp = r.value(ifd, 277) ?? 3, bps = r.value(ifd, TAG.BitsPerSample) ?? 8;
      if (spp !== 3 || bps !== 8) continue;
      const need = width * height * 3;
      const data = new Uint8Array(need);
      let p = 0;
      for (let i = 0; i < offs.length && p < need; i++) {
        if (!ok(offs[i], lens[i])) break;
        const part = r.bytes.subarray(offs[i], offs[i] + Math.min(lens[i], need - p));
        data.set(part, p);
        p += part.length;
      }
      if (p === need) take({ kind: 'rgb', width, height, data });
    }
  }
  return best;
}
