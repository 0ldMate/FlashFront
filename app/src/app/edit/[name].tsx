import Slider from '@react-native-community/slider';
import { File, Paths } from 'expo-file-system';
import * as MediaLibrary from 'expo-media-library';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, Pressable, ScrollView, Text, View } from 'react-native';
import { Canvas, useCanvasRef, useDevice, type RNCanvasContext } from 'react-native-webgpu';
import { loadGrainTiles, loadLut } from '../../lib/assets';
import {
  defaultAdjustments, developDng, EditSession, GpuRenderer, PUSH_PULL_RANGE_EV, render, renderGpu, renderGpuFrame, VIBE_PRESETS,
  type Img, type ImageAdjustments, type Look,
} from '../../lib/core';
import { encodeJpeg } from '../../lib/jpeg';
import { writeThumb } from '../../lib/thumbs';
import { cameraJpegFile, deletePhoto, frameLabel, photoFile, readLook, writeLook } from '../../lib/library';
import { Button, C, Chip, F, Label, Screen, TopBar, s } from '../../lib/ui';

const SLIDERS: { key: keyof ImageAdjustments; label: string; min: number; max: number; step: number; fmt: (v: number) => string }[] = [
  { key: 'exposureEv', label: 'Exposure', min: -3, max: 3, step: 0.05, fmt: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)} EV` },
  { key: 'wbTemp', label: 'Warmth', min: -3000, max: 3000, step: 50, fmt: (v) => `${v >= 0 ? '+' : ''}${Math.round(v)} K` },
  { key: 'tint', label: 'Tint', min: -50, max: 50, step: 1, fmt: (v) => `${v >= 0 ? '+' : ''}${Math.round(v)}` },
  { key: 'pushPullEv', label: 'Push / pull', min: -PUSH_PULL_RANGE_EV, max: PUSH_PULL_RANGE_EV, step: 0.1, fmt: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} EV` },
];

const yieldToUi = () => new Promise((r) => setTimeout(r, 30));

export default function Edit() {
  const { name } = useLocalSearchParams<{ name: string }>();
  const { device } = useDevice();
  const gpu = useMemo(() => (device ? new GpuRenderer(device) : null), [device]);
  const canvas = useCanvasRef();
  const ctx = useRef<RNCanvasContext | null>(null);

  const [session, setSession] = useState<EditSession | null>(null);
  const [look, setLook] = useState<Look | null>(null);
  const [status, setStatus] = useState<string | null>('Developing');
  const [error, setError] = useState<string | null>(null);
  const [comparing, setComparing] = useState(false);
  /** What "before" shows: the camera's own JPEG when there is one, else the photo with no look. */
  const [beforeKind, setBeforeKind] = useState<'camera' | 'unedited'>('camera');
  const neutral = useRef<Img | null>(null);
  const camJpeg = useMemo(() => { const f = cameraJpegFile(name); return f.exists ? f.uri : null; }, [name]);

  // Develop once.
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const [bytes, tiles, saved] = await Promise.all([photoFile(name).bytes(), loadGrainTiles(), readLook(name)]);
        await yieldToUi();
        const developed = developDng(bytes);
        if (!live) return;
        setSession(new EditSession(developed, { loadLut, grainTiles: tiles }));
        savedLook.current = JSON.stringify(saved);
        setLook(saved);
        setStatus(null);
      } catch (e) {
        if (live) { setError(String((e as Error).message ?? e)); setStatus(null); }
      }
    })();
    return () => { live = false; };
  }, [name]);

  // Preview: one render at a time, always of the latest look.
  const busy = useRef(false);
  const want = useRef<Look | 'unedited' | null>(null);
  const lastLook = useRef<Look | null>(null);
  const draw = useCallback(async () => {
    if (busy.current || !session || !gpu) return;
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
        if (l === 'unedited') {
          neutral.current ??= render(session.neutralInput('preview'));
          gpu.present(gpu.upload(neutral.current), ctx.current.getCurrentTexture(), 0);
        } else {
          lastLook.current = l;
          const inp = await session.input(l, 'preview', gpu);
          const { frame, preLutEv } = renderGpuFrame(inp, gpu);
          gpu.present(frame, ctx.current.getCurrentTexture(), preLutEv);
        }
        ctx.current.present();
        gpu.release();
      }
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      busy.current = false;
    }
  }, [session, gpu, canvas]);

  // Refresh the Roll thumbnail with the final look when leaving the editor.
  const sessionRef = useRef<EditSession | null>(null);
  sessionRef.current = session;
  const savedLook = useRef<string | null>(null);
  useEffect(() => () => {
    const l = lastLook.current, ses = sessionRef.current;
    if (!l || !ses) return;
    writeLook(name, l);
    // Only re-render the thumbnail if the look changed, and after the screen transition.
    if (JSON.stringify(l) !== savedLook.current) setTimeout(() => writeThumb(name, ses.developed, l).catch(() => {}), 700);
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
    if (!session || !gpu || !look) return;
    try {
      const perm = await MediaLibrary.requestPermissionsAsync(true);
      if (!perm.granted) { Alert.alert('No access to photos', 'Allow saving to photos to export.'); return; }
      setStatus('Rendering full size');
      await yieldToUi();
      const img = await renderGpu(await session.input(look, 'full', gpu), gpu);
      setStatus('Saving');
      await yieldToUi();
      const out = new File(Paths.cache, `${name.replace(/\.dng$/i, '')}-${look.vibeId}.jpg`);
      out.writeSync(encodeJpeg(img));
      await MediaLibrary.Asset.create(out.uri);
      out.delete();
      session.releaseFull();
      Alert.alert('Saved', 'The photo is in your gallery.');
    } catch (e) {
      Alert.alert('Export failed', String((e as Error).message ?? e));
    } finally {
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
            <Text style={{ color: C.onAcc, fontFamily: F.monoBold, fontSize: 10, letterSpacing: 1.5 }}>{showCamera ? 'CAMERA JPEG' : 'ORIGINAL · NO LOOK'}</Text>
          </View>
        )}
        {(status || !gpu) && (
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
            {Object.entries(VIBE_PRESETS).map(([id, p]) => (
              <Chip key={id} title={p.name} on={look.vibeId === id} onPress={() => setLook({ ...look, vibeId: id })} />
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
