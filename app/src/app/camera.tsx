import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { CameraLink, requestPermissions, scan, type CameraShot, type FoundCamera } from '../lib/camera';
import { Shutter } from '../lib/CameraControls';
import { MODELS } from '../lib/core';
import { cameraJpegFile, downloadedSet, freeName, markDownloaded, photoFile } from '../lib/library';
import { Button, C, F, Label, Screen, TopBar, s } from '../lib/ui';

type Phase =
  | { k: 'scan' }
  | { k: 'busy'; msg: string }
  | { k: 'network' }
  | { k: 'files'; all: CameraShot[]; fresh: CameraShot[] }
  | { k: 'download'; done: number; total: number; current: string };

export default function Camera() {
  const [phase, setPhase] = useState<Phase>({ k: 'scan' });
  const [found, setFound] = useState<FoundCamera[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [ssid, setSsid] = useState('');
  const [pw, setPw] = useState('');
  const link = useRef<CameraLink | null>(null);
  const [showOther, setShowOther] = useState(false);
  /** What we know about the roll: read over Wi-Fi, then counted down as the app fires the shutter. */
  const [roll, setRoll] = useState<{ length?: number; film?: string; onCamera: number; estimated: boolean } | null>(null);
  const cancelled = useRef(false);

  // Scan while on the scan phase.
  useEffect(() => {
    if (phase.k !== 'scan') return;
    let stop = () => {};
    let live = true;
    requestPermissions().then((ok) => {
      if (!live) return;
      if (!ok) { setError('Bluetooth and location permission are needed to find the camera.'); return; }
      stop = scan((c) => setFound((f) => (f.some((x) => x.id === c.id) ? f : [...f, c])), (e) => setError(e.message));
    });
    return () => { live = false; stop(); };
  }, [phase.k]);

  // Leave the camera's network when the screen closes.
  useEffect(() => () => { cancelled.current = true; link.current?.disconnect(); }, []);

  const fail = (e: unknown) => {
    setError(String((e as Error)?.message ?? e));
    link.current?.disconnect();
    link.current = null;
    setFound([]);
    setPhase({ k: 'scan' });
  };

  const onPick = async (cam: FoundCamera) => {
    setError(null);
    setRoll(null);
    setPhase({ k: 'busy', msg: `Connecting to ${cam.name}` });
    try {
      link.current = await CameraLink.connect(cam);
      setPhase({ k: 'network' });
    } catch (e) { fail(e); }
  };

  const listFiles = async () => {
    const l = link.current!;
    setPhase({ k: 'busy', msg: 'Reading the roll' });
    const all = await l.listPhotos();
    const params = await l.shootingParams().catch(() => null);
    setRoll({ length: params?.length, film: params?.film_type_name, onCamera: all.length, estimated: false });
    const have = await downloadedSet();
    setPhase({ k: 'files', all, fresh: all.filter((p) => !have.has(p.dng)) });
  };

  const onJoin = async (mode: 'camera' | 'home') => {
    setError(null);
    const step = (msg: string) => setPhase({ k: 'busy', msg });
    try {
      if (mode === 'camera') await link.current!.joinCameraNetwork(step);
      else await link.current!.joinNetwork(ssid, pw, step);
      await listFiles();
    } catch (e) { fail(e); }
  };

  const onDownload = async (shots: CameraShot[]) => {
    const l = link.current!;
    const have = await downloadedSet();
    try {
      for (let i = 0; i < shots.length && !cancelled.current; i++) {
        const p = shots[i];
        setPhase({ k: 'download', done: i, total: shots.length, current: p.dng });
        const base = p.dng.split('/').pop()!;
        // Downloaded before (e.g. by an older version without the JPEG): keep the DNG, just add the JPEG.
        const again = have.has(p.dng) && photoFile(base).exists;
        const name = again ? base : freeName(base);
        if (!again) await l.download(p.dng, photoFile(name));
        else if (!p.jpg || cameraJpegFile(name).exists) continue;
        // The camera's own JPEG, to compare edits against.
        if (p.jpg) await l.download(p.jpg, cameraJpegFile(name)).catch(() => {});
        have.add(p.dng);
        markDownloaded(have);
      }
      await listFiles();
    } catch (e) { fail(e); }
  };

  /** Download one shot (DNG, plus the camera's JPEG when there is one) and record it. Returns the local name. */
  const fetchShot = async (l: CameraLink, p: CameraShot): Promise<string> => {
    const name = freeName(p.dng.split('/').pop()!);
    await l.download(p.dng, photoFile(name));
    if (p.jpg) await l.download(p.jpg, cameraJpegFile(name)).catch(() => {});
    const have = await downloadedSet();
    have.add(p.dng);
    markDownloaded(have);
    return name;
  };

  // The camera only fires with its Wi-Fi off, so the shutter lives on the Bluetooth-only screen.
  const backToShooting = async () => {
    try {
      await link.current?.leaveWifi((msg) => setPhase({ k: 'busy', msg }));
      setPhase({ k: 'network' });
    } catch (e) {
      Alert.alert('Wi-Fi still on', String((e as Error).message ?? e));
      setPhase({ k: 'network' });
    }
  };


  // Unload, as the official app does: bring every photo over, then delete it from the camera,
  // which frees the roll. A photo is only deleted once its DNG is safely on the phone.
  const onUnload = (shots: CameraShot[]) => {
    Alert.alert(
      'Unload the roll?',
      `This downloads any of the ${shots.length} photos you don't have yet, then deletes all ${shots.length} from the camera so the roll starts again. Photos already in this app stay here. This can't be undone on the camera.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Unload', style: 'destructive', onPress: () => unload(shots) },
      ],
    );
  };

  const unload = async (shots: CameraShot[]) => {
    const l = link.current!;
    const have = await downloadedSet();
    let deleted = 0;
    try {
      for (let i = 0; i < shots.length && !cancelled.current; i++) {
        const p = shots[i];
        setPhase({ k: 'download', done: i, total: shots.length, current: `Unloading ${p.dng}` });
        const base = p.dng.split('/').pop()!;
        let name = have.has(p.dng) && photoFile(base).exists ? base : null;
        if (!name) name = await fetchShot(l, p);
        else if (p.jpg && !cameraJpegFile(name).exists) await l.download(p.jpg, cameraJpegFile(name)).catch(() => {});
        if ((photoFile(name).info().size ?? 0) <= 0) throw new Error(`${base} didn't download properly, so it was left on the camera`);
        for (const x of p.extras) await l.deleteOnCamera(x);
        await l.deleteOnCamera(p.dng);
        deleted++;
      }
      await listFiles();
      Alert.alert('Roll unloaded', `${deleted} photos are in the app and cleared from the camera.`);
    } catch (e) {
      Alert.alert('Unload stopped', `${deleted} photos were cleared before this: ${String((e as Error).message ?? e)}`);
      listFiles().catch(fail);
    }
  };

  const onDone = async () => {
    setPhase({ k: 'busy', msg: 'Turning the camera\'s Wi-Fi off and disconnecting' });
    await link.current?.disconnect();
    link.current = null;
    setFound([]);
    setPhase({ k: 'scan' });
  };

  const connected = phase.k === 'network' || phase.k === 'files' || phase.k === 'download';
  const onWifi = phase.k === 'files' || phase.k === 'download';
  const left = roll?.length != null ? Math.max(0, roll.length - roll.onCamera) : null;

  return (
    <Screen>
      <TopBar
        title="Camera"
        right={connected ? (
          <View style={[s.row, { gap: 6 }]}>
            <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: C.acc, shadowColor: C.acc, shadowOpacity: 1, shadowRadius: 6, elevation: 4 }} />
            <Text style={s.barTitle}>{onWifi ? 'Wi-Fi' : 'Bluetooth'}</Text>
          </View>
        ) : undefined}
      />
      <ScrollView contentContainerStyle={[s.pad, { paddingBottom: 32, flexGrow: 1 }]}>
        {error && <View style={[s.panel, { borderColor: C.accBorder }]}><Text style={s.err}>{error}</Text></View>}

        {phase.k === 'scan' && (
          <>
            <View style={[s.panel, { alignItems: 'flex-start', gap: 10 }]}>
              <Label>Searching</Label>
              <View style={s.row}><ActivityIndicator color={C.acc} /><Text style={s.t}>Turn the camera on nearby.</Text></View>
            </View>
            {found.map((item) => (
              <Pressable key={item.id} onPress={() => onPick(item)} style={({ pressed }) => [s.card, s.row, pressed && { backgroundColor: C.line }]}>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={s.h}>{item.name}</Text>
                  <Text style={s.mono}>{MODELS[item.model].name}{item.rssi != null ? ` · ${item.rssi} dBm` : ''}</Text>
                </View>
                <Text style={{ color: C.acc, fontFamily: F.monoSemi, fontSize: 12, letterSpacing: 1.5 }}>CONNECT ›</Text>
              </Pressable>
            ))}
          </>
        )}

        {phase.k === 'busy' && (
          <View style={[s.panel, { gap: 10 }]}>
            <Label>Working</Label>
            <View style={s.row}><ActivityIndicator color={C.acc} /><Text style={s.t}>{phase.msg}</Text></View>
          </View>
        )}

        {connected && (
          <View style={s.panel}>
            <Label>Frames left</Label>
            <Text style={{ color: C.acc, fontFamily: F.monoBold, fontSize: 92, lineHeight: 100, textShadowColor: C.accGlow, textShadowRadius: 24 }}>
              {left == null ? '––' : String(left).padStart(2, '0')}
            </Text>
            <Text style={s.mono}>
              {roll?.length != null
                ? `${roll.estimated ? 'about, ' : ''}of ${roll.length}${roll.film ? ` · ${roll.film}` : ''}`
                : 'Download once to read the roll'}
            </Text>
          </View>
        )}

        {phase.k === 'network' && link.current && (
          <>
            <Shutter link={link.current} onFired={() => setRoll((r) => (r ? { ...r, onCamera: r.onCamera + 1, estimated: true } : r))} />
            <View style={{ flex: 1 }} />
            <Text style={[s.mono, { textAlign: 'center', fontSize: 11, letterSpacing: 0.5 }]}>Camera Wi-Fi off · ready to shoot</Text>
            <View style={s.row}>
              <Button kind="primary" title="Download photos" style={{ flex: 1 }} onPress={() => onJoin('camera')} />
              <Button title="Disconnect" style={{ flex: 1 }} onPress={onDone} />
            </View>
            <Pressable onPress={() => setShowOther((v) => !v)} hitSlop={8}>
              <Text style={[s.mono, { textAlign: 'center', fontSize: 11, color: C.faint }]}>{showOther ? 'Hide' : 'Download over another Wi-Fi network instead'}</Text>
            </Pressable>
            {showOther && (
              <View style={[s.card, { gap: 10 }]}>
                <Text style={s.dim}>Puts the camera on this network instead of the phone joining the camera's own.</Text>
                <TextInput style={[s.input, { backgroundColor: C.bg }]} placeholder="Network name" placeholderTextColor={C.faint} value={ssid} onChangeText={setSsid} autoCapitalize="none" />
                <TextInput style={[s.input, { backgroundColor: C.bg }]} placeholder="Password" placeholderTextColor={C.faint} value={pw} onChangeText={setPw} secureTextEntry autoCapitalize="none" />
                <Button title="Connect the camera to this network" disabled={!ssid} onPress={() => onJoin('home')} />
              </View>
            )}
          </>
        )}

        {phase.k === 'files' && (
          <>
            <View style={[s.row, { justifyContent: 'space-between', marginTop: 4 }]}>
              <Label>On the camera</Label>
              <Text style={[s.mono, { color: C.accSoft }]}>{phase.all.length} photos · {phase.fresh.length} new</Text>
            </View>
            <Button kind="primary" title={phase.fresh.length ? `Download ${phase.fresh.length} new` : 'Nothing new to download'} disabled={!phase.fresh.length} onPress={() => onDownload(phase.fresh)} />
            <Button title={`Download all ${phase.all.length}`} disabled={!phase.all.length} onPress={() => onDownload(phase.all)} />
            <Button kind="danger" title={`Unload roll · clear ${phase.all.length} from camera`} disabled={!phase.all.length} onPress={() => onUnload(phase.all)} />
            <Text style={[s.dim, { fontSize: 12 }]}>Unloading downloads anything you don't have yet, then clears the camera so the roll starts again.</Text>
            <View style={[s.row, { marginTop: 6 }]}>
              <Button title="Back to shooting" style={{ flex: 1 }} onPress={backToShooting} />
              <Button title="Disconnect" style={{ flex: 1 }} onPress={onDone} />
            </View>
            <Text style={[s.mono, { fontSize: 10, color: C.faint, textAlign: 'center' }]}>The camera won't take photos while its Wi-Fi is on.</Text>
            <View style={{ gap: 4, marginTop: 8 }}>
              {phase.all.map((p) => (
                <View key={p.dng} style={[s.row, { gap: 8 }]}>
                  <Text style={{ color: phase.fresh.includes(p) ? C.acc : C.faint, fontFamily: F.monoBold, fontSize: 10, width: 30 }}>{phase.fresh.includes(p) ? 'NEW' : ''}</Text>
                  <Text numberOfLines={1} style={[s.mono, { flex: 1, fontSize: 11, color: phase.fresh.includes(p) ? C.text : C.faint }]}>{p.dng}{p.jpg ? ' + jpg' : ''}</Text>
                </View>
              ))}
            </View>
          </>
        )}

        {phase.k === 'download' && (
          <View style={[s.card, { gap: 8 }]}>
            <Label>Transferring</Label>
            <Text style={{ color: C.text, fontFamily: F.monoBold, fontSize: 28 }}>{phase.done + 1}<Text style={{ color: C.faint }}> / {phase.total}</Text></Text>
            <Text numberOfLines={1} style={s.mono}>{phase.current}</Text>
            <View style={{ height: 4, backgroundColor: C.line, borderRadius: 2, marginTop: 4 }}>
              <View style={{ height: 4, width: `${(100 * phase.done) / phase.total}%`, backgroundColor: C.acc, borderRadius: 2 }} />
            </View>
          </View>
        )}
      </ScrollView>
    </Screen>
  );
}
