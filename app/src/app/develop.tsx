// Bulk developing: pick one look for every selected photo (or keep each photo's own), then save them
// all to the gallery.
import * as MediaLibrary from 'expo-media-library';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Alert, BackHandler, Text, View } from 'react-native';
import { developBatch, EXPORT_SIZES, getSelection, type BatchResult, type ExportSize } from '../lib/batch';
import { LOOKS } from '../lib/core';
import { Button, C, Chip, F, Label, Screen, TopBar, s } from '../lib/ui';

const count = (n: number) => `${n} ${n === 1 ? 'photo' : 'photos'}`;

export default function Develop() {
  const [names, setNames] = useState(getSelection);
  const [vibeId, setVibeId] = useState<string | null>(null); // null = each photo's own look
  const [size, setSize] = useState<ExportSize>('standard');
  const [progress, setProgress] = useState<BatchResult | null>(null);
  const [state, setState] = useState<'ready' | 'running' | 'stopping' | 'done'>('ready');
  const [seconds, setSeconds] = useState(0);
  const stop = useRef(false);
  useEffect(() => () => { stop.current = true; }, []);

  const running = state === 'running' || state === 'stopping';
  const onStop = () => { stop.current = true; setState('stopping'); };

  // Android back stops a running batch instead of leaving it half done in the background.
  useEffect(() => {
    if (!running) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { onStop(); return true; });
    return () => sub.remove();
  }, [running]);

  const onStart = async (list: string[]) => {
    const perm = await MediaLibrary.requestPermissionsAsync(true).catch(() => null);
    if (!perm?.granted) { Alert.alert('No access to photos', 'Allow saving to photos to develop.'); return; }
    stop.current = false;
    setNames(list);
    setProgress({ saved: [], failed: [], standardOnly: 0 });
    setState('running');
    const t0 = Date.now();
    try {
      setProgress(await developBatch(list, vibeId, size, { onProgress: setProgress, cancelled: () => stop.current }));
    } catch (e) {
      Alert.alert('Developing stopped', String((e as Error).message ?? e));
    }
    setSeconds((Date.now() - t0) / 1000);
    setState('done');
  };

  const saved = progress?.saved.length ?? 0, failed = progress?.failed.length ?? 0, finished = saved + failed;
  const left = progress ? names.filter((n) => !progress.saved.includes(n)) : [];

  return (
    <Screen>
      <TopBar title="Develop" back={!running} />
      <View style={[s.pad, { flex: 1 }]}>
        <View style={s.panel}>
          <Label>{state === 'ready' ? 'Selected' : state === 'done' ? 'Saved to gallery' : 'Developing'}</Label>
          <Text style={{ color: C.acc, fontFamily: F.monoBold, fontSize: 64, lineHeight: 72 }}>
            {state === 'ready' ? names.length : state === 'done' ? saved : finished}
            {state !== 'ready' && <Text style={{ color: C.accDim, fontSize: 28 }}> / {names.length}</Text>}
          </Text>
          {state !== 'ready' && (
            <View style={{ height: 4, backgroundColor: C.line, borderRadius: 2, marginVertical: 6 }}>
              <View style={{ height: 4, width: `${(100 * finished) / Math.max(1, names.length)}%`, backgroundColor: C.acc, borderRadius: 2 }} />
            </View>
          )}
          <Text style={s.mono}>
            {state === 'ready' ? 'Developed from the RAW files, saved to your gallery as JPEGs'
              : state === 'running' ? 'Keep the app open until this finishes'
                : state === 'stopping' ? 'Finishing the current photo'
                  : saved ? `${(seconds / saved).toFixed(1)} s per photo` : 'Nothing was saved'}
          </Text>
        </View>

        {state === 'ready' && (
          <>
            <Label style={{ marginTop: 8 }}>Look</Label>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Chip title="Each photo's own" on={vibeId === null} onPress={() => setVibeId(null)} />
              {LOOKS.map(({ id, name }) => (
                <Chip key={id} title={name} on={vibeId === id} onPress={() => setVibeId(id)} />
              ))}
            </View>
            <Text style={s.dim}>
              {vibeId === null
                ? 'Uses the look and sliders you set on each photo. Photos you haven\'t edited get Disposable.'
                : vibeId === 'original' ? 'No film look on any photo. Exposure and the other sliders you set on a photo are kept.'
                  : 'Puts this look on every photo. Exposure and the other sliders you set on a photo are kept.'}
            </Text>
            <Label style={{ marginTop: 8 }}>Size</Label>
            <View style={[s.row, { gap: 8 }]}>
              {EXPORT_SIZES.map((z) => (
                <Chip key={z.id} title={z.name} on={size === z.id} style={{ flex: 1 }} onPress={() => setSize(z.id)} />
              ))}
            </View>
            <Text style={s.dim}>{size === 'full' ? 'Finer detail from every sensor pixel. Slower, and the files are several times bigger.' : 'Quick, and plenty for sharing.'}</Text>
          </>
        )}

        {state === 'done' && !!progress?.standardOnly && (
          <Text style={s.dim}>{count(progress.standardOnly)} could only be saved at the standard size, because of how the DNG stores its RAW data.</Text>
        )}
        {failed > 0 && (
          <View style={[s.panel, { borderColor: C.accBorder, gap: 6 }]}>
            <Text style={s.err}>{count(failed)} couldn't be developed</Text>
            {progress!.failed.slice(0, 4).map((f) => <Text key={f.name} numberOfLines={2} style={s.mono}>{f.name}: {f.error}</Text>)}
          </View>
        )}

        <View style={{ flex: 1 }} />
        {state === 'ready' && <Button kind="solid" title={`Develop ${count(names.length)}`} disabled={!names.length} onPress={() => onStart(names)} />}
        {running && <Button title={state === 'stopping' ? 'Stopping' : 'Stop'} disabled={state === 'stopping'} onPress={onStop} />}
        {state === 'done' && (
          <>
            {left.length > 0 && <Button title={`Develop the remaining ${left.length}`} onPress={() => onStart(left)} />}
            <Button kind="primary" title="Done" onPress={() => router.back()} />
          </>
        )}
      </View>
    </Screen>
  );
}
