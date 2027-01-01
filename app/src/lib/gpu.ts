// One GPU device for the whole app (editor, bulk developing, thumbnails), so the shaders compile once.
import { useEffect, useState } from 'react';
import { loadGrainTiles, loadLut } from './assets';
import { GpuRenderer, type EditAssets } from './core';

let renderer: Promise<GpuRenderer> | null = null;

export function getGpu(): Promise<GpuRenderer> {
  if (!renderer) {
    const p: Promise<GpuRenderer> = (async () => {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) throw new Error('No graphics adapter found on this phone');
      const device = await adapter.requestDevice();
      // Android can take the device away; make a new one next time.
      device.lost.then(() => { if (renderer === p) renderer = null; }).catch(() => {});
      return new GpuRenderer(device);
    })();
    p.catch(() => { if (renderer === p) renderer = null; });
    renderer = p;
  }
  return renderer;
}

export function useGpu(onError: (e: Error) => void): GpuRenderer | null {
  const [gpu, setGpu] = useState<GpuRenderer | null>(null);
  useEffect(() => {
    let live = true;
    getGpu().then((g) => { if (live) setGpu(g); }, (e) => { if (live) onError(e as Error); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return gpu;
}

export const editAssets = async (): Promise<EditAssets> => ({ loadLut, grainTiles: await loadGrainTiles() });
