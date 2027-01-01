import { File } from 'expo-file-system';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, BackHandler, FlatList, Image, Pressable, Text, View } from 'react-native';
import { setSelection } from '../lib/batch';
import { VIBE_PRESETS } from '../lib/core';
import { cameraJpegFile, deletePhoto, frameLabel, importPicked, listPhotos, noPreviewFile, peekVibe, thumbFile, type Photo } from '../lib/library';
import { onThumb, quickThumb } from '../lib/thumbs';
import { Button, C, F, Screen, TopBar, s } from '../lib/ui';

type Row = Photo & { thumb: string | null; vibe: string | null; frame: string | null; needsPreview: boolean };

export default function Library() {
  const [photos, setPhotos] = useState<Row[]>([]);
  const [selected, setSelected] = useState<Set<string> | null>(null); // null = not selecting

  const refresh = useCallback(() => {
    setPhotos(listPhotos().map((p) => {
      const t = thumbFile(p.name), j = cameraJpegFile(p.name);
      const v = peekVibe(p.name);
      return {
        ...p,
        thumb: t.exists ? `${t.uri}?v=${t.info().modificationTime ?? 0}` : j.exists ? j.uri : null,
        needsPreview: !t.exists && !j.exists && !noPreviewFile(p.name).exists,
        vibe: v && v in VIBE_PRESETS ? VIBE_PRESETS[v as keyof typeof VIBE_PRESETS].name : null,
        frame: frameLabel(p.name),
      };
    }));
  }, []);
  useFocusEffect(refresh);
  useEffect(() => onThumb(refresh), [refresh]);

  // Make thumbnails for photos with none yet, one at a time (embedded preview or a quick low-res develop).
  const working = useRef(false);
  useEffect(() => {
    const next = photos.find((p) => p.needsPreview);
    if (!next || working.current) return;
    working.current = true;
    const t = setTimeout(() => {
      quickThumb(next.name).catch(() => { try { noPreviewFile(next.name).writeSync(''); } catch { /* ignore */ } })
        .finally(() => { working.current = false; refresh(); });
    }, 300);
    return () => { clearTimeout(t); working.current = false; };
  }, [photos, refresh]);

  // Android back leaves selection mode first.
  useEffect(() => {
    if (!selected) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setSelected(null); return true; });
    return () => sub.remove();
  }, [selected]);

  const onImport = async () => {
    try {
      const r = await File.pickFileAsync({ multipleFiles: true });
      if (r.canceled) return;
      const n = await importPicked(r.result);
      if (n === 0) Alert.alert('Nothing imported', 'Pick DNG files.');
      refresh();
    } catch (e) {
      Alert.alert('Import failed', String((e as Error).message ?? e));
    }
  };

  const toggle = (name: string) => setSelected((sel) => {
    const n = new Set(sel ?? []);
    if (n.has(name)) n.delete(name); else n.add(name);
    return n;
  });

  const onDeleteSelected = () => {
    if (!selected?.size) return;
    const n = selected.size;
    Alert.alert(`Delete ${n} ${n === 1 ? 'photo' : 'photos'}?`, 'They are removed from the app. Photos you saved to the gallery stay there.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => { selected.forEach((name) => deletePhoto(name)); setSelected(null); refresh(); } },
    ]);
  };

  const onDevelopSelected = () => {
    if (!selected?.size) return;
    setSelection(photos.filter((p) => selected.has(p.name)).map((p) => p.name)); // in Roll order
    setSelected(null);
    router.push('/develop');
  };

  const selecting = selected !== null;
  const allSelected = selecting && selected.size === photos.length && photos.length > 0;

  return (
    <Screen>
      {selecting ? (
        <TopBar
          back={false} title={`${selected.size} selected`}
          right={
            <View style={[s.row, { gap: 18 }]}>
              <Pressable hitSlop={10} onPress={() => setSelected(allSelected ? new Set() : new Set(photos.map((p) => p.name)))}>
                <Text style={[s.barTitle, { color: C.text }]}>{allSelected ? 'None' : 'All'}</Text>
              </Pressable>
              <Pressable hitSlop={10} onPress={() => setSelected(null)}><Text style={[s.barTitle, { color: C.acc }]}>Cancel</Text></Pressable>
            </View>
          }
        />
      ) : (
        <TopBar
          big back={false} title="Roll"
          right={
            <View style={[s.row, { gap: 16 }]}>
              <Text style={[s.label, { fontSize: 12 }]}>{photos.length} {photos.length === 1 ? 'photo' : 'photos'}</Text>
              {photos.length > 0 && (
                <Pressable hitSlop={10} onPress={() => setSelected(new Set())}><Text style={[s.barTitle, { color: C.text }]}>Select</Text></Pressable>
              )}
              <Pressable hitSlop={10} onPress={() => router.push('/about')}><Text style={{ color: C.dim, fontFamily: F.monoSemi, fontSize: 16 }}>ⓘ</Text></Pressable>
            </View>
          }
        />
      )}
      {!selecting && (
        <View style={[s.row, { paddingHorizontal: 20, marginBottom: 14 }]}>
          <Button kind="primary" title="Camera" onPress={() => router.push('/camera')} style={{ flex: 1 }} />
          <Button title="Import DNG" onPress={onImport} style={{ flex: 1 }} />
        </View>
      )}
      <FlatList
        data={photos}
        numColumns={2}
        keyExtractor={(p) => p.name}
        columnWrapperStyle={{ gap: 12 }}
        contentContainerStyle={{ paddingHorizontal: 20, gap: 16, paddingBottom: 32 }}
        initialNumToRender={8}
        windowSize={5}
        removeClippedSubviews
        ListEmptyComponent={
          <View style={{ alignItems: 'center', marginTop: 80, gap: 10 }}>
            <Text style={{ color: C.acc, fontFamily: F.monoBold, fontSize: 40 }}>00</Text>
            <Text style={[s.dim, { textAlign: 'center' }]}>No photos yet. Connect the camera or import a DNG.</Text>
          </View>
        }
        renderItem={({ item }) => {
          const on = !!selected?.has(item.name);
          return (
            <Pressable
              onPress={() => (selecting ? toggle(item.name) : router.push({ pathname: '/edit/[name]', params: { name: item.name } }))}
              onLongPress={() => (selecting ? toggle(item.name) : setSelected(new Set([item.name])))}
              style={({ pressed }) => [{ flex: 1, maxWidth: '50%' }, pressed && { opacity: 0.7 }]}
            >
              <View style={{ aspectRatio: 3 / 2, borderRadius: 6, overflow: 'hidden', backgroundColor: C.card, alignItems: 'center', justifyContent: 'center',
                borderWidth: 2, borderColor: on ? C.acc : 'transparent' }}>
                {item.thumb
                  ? <Image source={{ uri: item.thumb }} style={{ width: '100%', height: '100%', opacity: selecting && !on ? 0.55 : 1 }} resizeMode="cover" resizeMethod="resize" />
                  : <Text style={[s.label, { color: C.faint }]}>RAW</Text>}
                {selecting && (
                  <View style={{ position: 'absolute', top: 6, right: 6, width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: on ? C.acc : '#fff9',
                    backgroundColor: on ? C.acc : '#0006', alignItems: 'center', justifyContent: 'center' }}>
                    {on && <Text style={{ color: C.onAcc, fontFamily: F.monoBold, fontSize: 12, marginTop: -1 }}>✓</Text>}
                  </View>
                )}
              </View>
              <View style={[s.row, { gap: 7, marginTop: 6 }]}>
                <Text style={{ color: C.acc, fontFamily: F.monoBold, fontSize: 11 }}>{item.frame ?? '··'}</Text>
                <Text numberOfLines={1} style={[s.mono, { fontSize: 10, flex: 1 }]}>{item.vibe ?? 'Not edited'}</Text>
              </View>
            </Pressable>
          );
        }}
      />
      {selecting && (
        <View style={[s.row, { paddingHorizontal: 20, paddingVertical: 12, borderTopWidth: 1, borderTopColor: C.line }]}>
          <Button kind="primary" title={selected.size ? `Develop ${selected.size}` : 'Tap photos to select'} style={{ flex: 2 }}
            disabled={!selected.size} onPress={onDevelopSelected} />
          <Button kind="danger" title="Delete" style={{ flex: 1 }} disabled={!selected.size} onPress={onDeleteSelected} />
        </View>
      )}
    </Screen>
  );
}
