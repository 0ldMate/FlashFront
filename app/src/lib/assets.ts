// LUTs (binary, tools/gen-luts.ts) and grain tiles (raw RGB, tools/gen-grain.py) bundled from ../assets.
import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import { decodeLutBinary, FACTORY_LUTS, grainTilesFromRgb8, type Img, type Lut3d } from './core';

const LUT_MODULES: Record<string, number> = {
  disposable: require('../../../assets/luts/disposable.lut'),
  disposable_v1: require('../../../assets/luts/disposable_V1.lut'),
  flashback_classic_v1: require('../../../assets/luts/V1.lut'),
  point_shoot: require('../../../assets/luts/pointandshoot.lut'),
  rangefinder: require('../../../assets/luts/rangefinder.lut'),
  monochrome: require('../../../assets/luts/monochrome.lut'),
};

const GRAIN_MODULES: number[] = [
  require('../../../assets/grain/grain_01.rgb'),
  require('../../../assets/grain/grain_02.rgb'),
  require('../../../assets/grain/grain_03.rgb'),
  require('../../../assets/grain/grain_04.rgb'),
];

async function bundled(mod: number): Promise<File> {
  const a = Asset.fromModule(mod);
  await a.downloadAsync();
  if (!a.localUri) throw new Error(`Asset ${a.name} has no local file`);
  return new File(a.localUri);
}

const luts = new Map<string, Promise<Lut3d>>();
export function loadLut(id: string): Promise<Lut3d> {
  if (!(id in FACTORY_LUTS) || !(id in LUT_MODULES)) return Promise.reject(new Error(`Unknown LUT ${id}`));
  let p = luts.get(id);
  if (!p) {
    p = bundled(LUT_MODULES[id]).then(async (f) => decodeLutBinary(await f.bytes()));
    p.catch(() => luts.delete(id));
    luts.set(id, p);
  }
  return p;
}

let tiles: Promise<Img[]> | null = null;
export function loadGrainTiles(): Promise<Img[]> {
  if (!tiles) {
    tiles = Promise.all(GRAIN_MODULES.map(async (m) => (await bundled(m)).bytes())).then((raw) => grainTilesFromRgb8(raw));
    tiles.catch(() => { tiles = null; });
  }
  return tiles;
}
