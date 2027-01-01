import Slider from '@react-native-community/slider';
import { File, Paths } from 'expo-file-system';
import * as MediaLibrary from 'expo-media-library';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, Pressable, ScrollView, Text, View } from 'react-native';
import { Canvas, useCanvasRef, type RNCanvasContext } from 'react-native-webgpu';
import { EXPORT_SIZES, exportTitle, renderExport, saveToGallery, type ExportSize } from '../../lib/batch';
import { defaultAdjustments, GpuPhoto, LOOKS, PUSH_PULL_RANGE_EV, type ImageAdjustments, type Look } from '../../lib/core';
import { editAssets, useGpu } from '../../lib/gpu';
import { writeThumb } from '../../lib/thumbs';
import { cameraJpegFile, deletePhoto, frameLabel, photoFile, readLook, writeLook } from '../../lib/library';
import { Button, C, Chip, F, Label, Screen, TopBar, s } from '../../lib/ui';

const SLIDERS: { key: keyof ImageAdjustments; label: string; min: number; max: number; step: number; fmt: (v: number) => string }[] = [
  { key: 'exposureEv', label: 'Exposure', min: -3, max: 3, step: 0.05, fmt: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)} EV` },
  { key: 'wbTemp', label: 'Warmth', min: -3000, max: 3000, step: 50, fmt: (v) => `${v >= 0 ? '+' : ''}${Math.round(v)} K` },
  { key: 'tint', label: 'Tint', min: -50, max: 50, step: 1, fmt: (v) => `${v >= 0 ? '+' : ''}${Math.round(v)}` },
  { key: 'pushPullEv', label: 'Push / pull', min: -PUSH_PULL_RANGE_EV, max: PUSH_PULL_RANGE_EV, step: 0.1, fmt: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} EV` },
];

/** Kept between photos while the app is open. */
let lastSize: ExportSize = 'standard';
const PREVIEW_LONG_EDGE = 1200;
const yieldToUi = () => new Promise((r) => setTimeout(r, 30));

export default function Edit() {
  const { name } = useLocalSearchParams<{ name: string }>();
  const canvas = useCanvasRef();
  const ctx = useRef<RNCanvasContext | null>(null);

  const [photo, setPhoto] = useState<GpuPhoto | null>(null);
  const [look, setLook] = useState<Look | null>(null);
  const [status, setStatus] = useState<string | null>('Developing');
  const [error, setError] = useState<string | null>(null);
  const gpu = useGpu((e) => { setError(e.message); setStatus(null); });
  const [size, setSize] = useState<ExportSize>(lastSize);
  const [comparing, setComparing] = useState(false);
  /** What "before" shows: the camera's own JPEG when there is one, else the photo with no look. */
  const [beforeKind, setBeforeKind] = useState<'camera' | 'unedited'>('camera');
  const camJpeg = useMemo(() => { const f = cameraJpegFile(name); return f.exists ? f.uri : null; }, [name]);

  // Develop once.
  useEffect(() => {
    if (!gpu) return;
    let live = true;
    (async () => {
      try {
        const [bytes, assets, saved] = await Promise.all([photoFile(name).bytes(), editAssets(), readLook(name)]);
        if (!live) return;
        const p = GpuPhoto.fromDng(gpu, bytes, assets);
        photoRef.current = p;
        setPhoto(p);
        savedLook.current = JSON.stringify(saved);
        setLook(saved);
        setStatus(null);
      } catch (e) {
        if (live) { setError(String((e as Error).message ?? e)); setStatus(null); }
      }
    })();
    return () => { live = false; };
  }, [name, gpu]);

  // Preview: one render at a time, always of the latest look.
  const busy = useRef(false);
  const want = useRef<Look | 'unedited' | null>(null);
  const lastLook = useRef<Look | null>(null);
  const draw = useCallback(async () => {
    if (busy.current || !photo || !gpu) return;
    busy.current = true;
    try {
      while (want.current) {
        const l = want.current;
        want.current = null;
        if (!ctx.current) {
          const c = canvas.current?.getContext('webgpu');
          if (!c) break;
          c.configure({ device: gpu.device, format: navigator.gpu.getPreferredCanvasFormat(), alphaMode: 'opaque' });
          ctx.current = c;
        }
        const show = l === 'unedited' ? null : l;
        if (show) lastLook.current = show;
        const lut = show ? await photo.lutFor(show) : null;
        if (closed.current) break;
        try {
          const { frame, preLutEv } = photo.frame(show, lut, PREVIEW_LONG_EDGE);
          gpu.present(frame, ctx.current.getCurrentTexture(), preLutEv);
          ctx.current.present();
        } finally {
          gpu.release();
        }
      }
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      busy.current = false;
    }
  }, [photo, gpu, canvas]);

  // When leaving the editor: refresh the Roll thumbnail with the final look, then free the photo.
  const photoRef = useRef<GpuPhoto | null>(null);
  const savedLook = useRef<string | null>(null);
  const closed = useRef(false);
  const exporting = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
      const l = lastLook.current, p = photoRef.current;
      photoRef.current = null;
      if (!p) return;
      const exists = photoFile(name).exists; // not when it was just deleted
      if (l && exists) writeLook(name, l);
      // Only re-render the thumbnail if the look changed, and after the screen transition.
      const redo = l && exists && JSON.stringify(l) !== savedLook.current;
      setTimeout(async () => {
        try {
          await exporting.current;
          if (redo) await writeThumb(name, p, l);
        } catch { /* the old thumbnail stays */ } finally { p.destroy(); }
      }, redo ? 700 : 0);
    };
  }, [name]);

  useEffect(() => {
    if (!look) return;
    want.current = look;
    draw();
    const t = setTimeout(() => writeLook(name, look), 400);
    return () => clearTimeout(t);
  }, [look, draw, name]);

  const showCamera = !!camJpeg && beforeKind === 'camera';
  const onCompare = (on: boolean) => {
    setComparing(on);
    if (showCamera) return; // the camera JPEG is an overlay
    want.current = on ? 'unedited' : lastLook.current ?? look;
    draw();
  };

  const onDelete = () =>
    Alert.alert('Delete this photo?', 'It is removed from the app. Photos you saved to the gallery stay there.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => { deletePhoto(name); router.back(); } },
    ]);

  const setAdj = (k: keyof ImageAdjustments, v: number) => setLook((l) => (l ? { ...l, adjustments: { ...l.adjustments, [k]: v } } : l));

  const onExport = async () => {
    if (!photo || !look) return;
    let done = () => {};
    exporting.current = new Promise((r) => { done = r; });
    try {
      const perm = await MediaLibrary.requestPermissionsAsync(true);
      if (!perm.granted) { Alert.alert('No access to photos', 'Allow saving to photos to export.'); return; }
      const full = size === 'full' && !!photo.fullSize;
      setStatus(full ? 'Developing at full resolution' : 'Developing from the RAW');
      await yieldToUi();
      const encode = await renderExport(photo, look, size);
      photo.releaseFull();
      setStatus('Saving');
      await saveToGallery(encode, exportTitle(name, look, full));
      Alert.alert('Saved', 'The photo is in your gallery.');
    } catch (e) {
      Alert.alert('Export failed', String((e as Error).message ?? e));
    } finally {
      done();
      setStatus(null);
    }
  };

  const onSaveCameraJpeg = async () => {
    if (!camJpeg) return;
    try {
      const perm = await MediaLibrary.requestPermissionsAsync(true);
      if (!perm.granted) { Alert.alert('No access to photos', 'Allow saving to photos to export.'); return; }
      // Copy under a clear name first, so the gallery shows which one it is.
      const out = new File(Paths.cache, `${name.replace(/\.dng$/i, '')}-camera.jpg`);
      if (out.exists) out.delete();
      cameraJpegFile(name).copySync(out);
      await MediaLibrary.Asset.create(out.uri);
      out.delete();
      Alert.alert('Saved', 'The camera\'s JPEG is in your gallery.');
    } catch (e) {
      Alert.alert('Save failed', String((e as Error).message ?? e));
    }
  };

  const frame = frameLabel(name);
  return (
    <Screen>
      <TopBar
        title={frame ? `Frame ${frame}` : name.replace(/\.dng$/i, '')}
        right={<Pressable hitSlop={10} onPress={onDelete}><Text style={[s.barTitle, { color: C.danger }]}>Delete</Text></Pressable>}
      />
      <View style={{ flex: 1, minHeight: 240 }}>
        <Canvas ref={canvas} style={{ flex: 1 }} android={{ opaque: true }} />
        {comparing && showCamera && camJpeg && (
          <View style={{ position: 'absolute', inset: 0, backgroundColor: C.bg }}>
            <Image source={{ uri: camJpeg }} style={{ flex: 1 }} resizeMode="contain" />
          </View>
        )}
        {comparing && (
          <View style={{ position: 'absolute', top: 10, left: 10, backgroundColor: C.acc, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 4 }}>
            <Text style={{ color: C.onAcc, fontFamily: F.monoBold, fontSize: 10, letterSpacing: 1.5 }}>{showCamera ? 'CAMERA JPEG' : 'ORIGINAL · NO EDITS'}</Text>
          </View>
        )}
        {(status || (!gpu && !error)) && (
          <View style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', gap: 10, backgroundColor: C.bg + 'cc' }}>
            <ActivityIndicator color={C.acc} size="large" />
            <Text style={[s.mono, { color: C.accSoft, letterSpacing: 1 }]}>{(status ?? 'Starting the GPU').toUpperCase()}</Text>
          </View>
        )}
      </View>
      {error && <Text style={[s.err, { padding: 12 }]}>{error}</Text>}
      {look && (
        <ScrollView style={{ maxHeight: 360 }} contentContainerStyle={[s.pad, { paddingTop: 14, gap: 14 }]}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {LOOKS.map(({ id, name: title }) => (
              <Chip key={id} title={title} on={look.vibeId === id} onPress={() => setLook({ ...look, vibeId: id })} />
            ))}
          </ScrollView>
          {SLIDERS.map((sl) => (
            <View key={sl.key}>
              <View style={[s.row, { justifyContent: 'space-between' }]}>
                <Text style={{ color: '#bbb', fontFamily: F.sansSemi, fontSize: 13 }}>{sl.label}</Text>
                <Pressable hitSlop={8} onLongPress={() => setAdj(sl.key, defaultAdjustments()[sl.key] as number)}>
                  <Text style={{ color: C.accSoft, fontFamily: F.mono, fontSize: 12 }}>{sl.fmt(look.adjustments[sl.key])}</Text>
                </Pressable>
              </View>
              <Slider
                style={{ marginHorizontal: -10 }}
                minimumValue={sl.min} maximumValue={sl.max} step={sl.step} value={look.adjustments[sl.key]}
                onValueChange={(v) => setAdj(sl.key, v)}
                minimumTrackTintColor={C.acc} maximumTrackTintColor={C.line} thumbTintColor={C.acc}
              />
            </View>
          ))}
          {camJpeg && (
            <View style={{ gap: 8 }}>
              <Label>Compare against</Label>
              <View style={[s.row, { gap: 8 }]}>
                <Chip title="Camera JPEG" on={beforeKind === 'camera'} style={{ flex: 1 }} onPress={() => setBeforeKind('camera')} />
                <Chip title="No look" on={beforeKind === 'unedited'} style={{ flex: 1 }} onPress={() => setBeforeKind('unedited')} />
              </View>
            </View>
          )}
          {photo?.fullSize && (
            <View style={{ gap: 8 }}>
              <Label>Export size</Label>
              <View style={[s.row, { gap: 8 }]}>
                {EXPORT_SIZES.map((z) => (
                  <Chip key={z.id} title={z.name} on={size === z.id} style={{ flex: 1 }} onPress={() => { lastSize = z.id; setSize(z.id); }} />
                ))}
              </View>
            </View>
          )}
          <View style={s.row}>
            <Pressable
              onPressIn={() => onCompare(true)} onPressOut={() => onCompare(false)}
              style={[s.btn, { flex: 1 }, comparing && { borderColor: C.acc }]}
            >
              <Text style={s.btnText}>Hold for original</Text>
            </Pressable>
            <Button kind="primary" title="Save to gallery" style={{ flex: 1 }} disabled={!!status || !gpu} onPress={onExport} />
          </View>
          <View style={[s.row, { justifyContent: 'center', gap: 22, paddingBottom: 6 }]}>
            <Pressable hitSlop={8} onPress={() => setLook({ ...look, adjustments: defaultAdjustments() })}>
              <Text style={[s.mono, { fontSize: 11, letterSpacing: 1 }]}>RESET SLIDERS</Text>
            </Pressable>
            {camJpeg && (
              <Pressable hitSlop={8} onPress={onSaveCameraJpeg}>
                <Text style={[s.mono, { fontSize: 11, letterSpacing: 1 }]}>SAVE CAMERA JPEG</Text>
              </Pressable>
            )}
          </View>
        </ScrollView>
      )}
    </Screen>
  );
}
