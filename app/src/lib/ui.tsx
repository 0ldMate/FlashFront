// "Cyanotype" look: blue-black, a blueprint-blue accent, instrument-style mono readouts.
import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, type PressableProps, type TextStyle, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export const C = {
  bg: '#070a10', card: '#11151d', raised: '#141924', line: '#1d2330', text: '#e6eaf0', dim: '#8a93a3', faint: '#535b69',
  acc: '#3fa9ff', accSoft: '#5cb6ff', accDim: '#29699f', accDeep: '#0f2234', accBorder: '#1b4264',
  accPanel: '#0b1521', accPanelLine: '#0f2234', accDark: '#235d8c', accGlow: 'rgba(63,169,255,0.45)',
  onAcc: '#03121f', danger: '#ff5a4f',
};

/** Font families, embedded by the expo-font plugin (see app.json). */
export const F = {
  sans: 'Inter_400Regular', sansSemi: 'Inter_600SemiBold', sansBold: 'Inter_800ExtraBold',
  mono: 'JetBrainsMono_400Regular', monoSemi: 'JetBrainsMono_600SemiBold', monoBold: 'JetBrainsMono_800ExtraBold',
};

type Kind = 'plain' | 'primary' | 'solid' | 'danger';

export function Button({ title, kind = 'plain', style, textStyle, ...p }: PressableProps & { title: string; kind?: Kind; style?: ViewStyle; textStyle?: TextStyle }) {
  return (
    <Pressable
      {...p}
      style={({ pressed }) => [s.btn, kind === 'primary' && s.primary, kind === 'solid' && s.solid, kind === 'danger' && s.dangerBtn,
        pressed && { opacity: 0.7 }, p.disabled && { opacity: 0.35 }, style]}
    >
      <Text style={[s.btnText, kind === 'primary' && { color: C.accSoft }, kind === 'solid' && { color: C.onAcc }, kind === 'danger' && { color: C.danger }, textStyle]}>{title}</Text>
    </Pressable>
  );
}

/** A pill: vibe picks, timer picks. */
export function Chip({ title, on, onPress, disabled, style, mono }: { title: string; on?: boolean; onPress?: () => void; disabled?: boolean; style?: ViewStyle; mono?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} style={({ pressed }) => [s.chip, on && s.chipOn, pressed && { opacity: 0.7 }, disabled && !on && { opacity: 0.4 }, style]}>
      <Text style={[s.chipText, mono && { fontFamily: F.monoSemi }, on && { color: C.onAcc }]}>{title}</Text>
    </Pressable>
  );
}

/** Small spaced-out red caps, used above readouts. */
export const Label = ({ children, style }: { children: ReactNode; style?: TextStyle }) => <Text style={[s.label, style]}>{children}</Text>;

/** The screen's own top bar (the native header is hidden). */
export function TopBar({ title, big, back = true, right }: { title: string; big?: boolean; back?: boolean; right?: ReactNode }) {
  return (
    <View style={[s.row, { paddingHorizontal: 20, paddingTop: 6, paddingBottom: 12, minHeight: 44 }]}>
      {back && (
        <Pressable hitSlop={14} onPress={() => router.back()}>
          <Text style={{ color: C.acc, fontSize: 28, fontFamily: F.sansSemi, marginTop: -4, paddingRight: 6 }}>‹</Text>
        </Pressable>
      )}
      <Text numberOfLines={1} style={[big ? s.bigTitle : s.barTitle, { flex: 1 }]}>{title}</Text>
      {right}
    </View>
  );
}

/** A full screen with safe-area padding (the native header is hidden). */
export function Screen({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  const inset = useSafeAreaInsets();
  return <View style={[s.screen, { paddingTop: inset.top, paddingBottom: inset.bottom }, style]}>{children}</View>;
}

export const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.bg },
  pad: { paddingHorizontal: 20, paddingVertical: 8, gap: 12 },
  bigTitle: { color: '#fff', fontFamily: F.sansBold, fontSize: 32, letterSpacing: -0.5 },
  barTitle: { color: C.dim, fontFamily: F.monoSemi, fontSize: 12, letterSpacing: 1.8, textTransform: 'uppercase' },
  h: { color: C.text, fontFamily: F.sansSemi, fontSize: 17 },
  t: { color: C.text, fontFamily: F.sans, fontSize: 15 },
  dim: { color: C.dim, fontFamily: F.sans, fontSize: 13, lineHeight: 18 },
  mono: { color: C.dim, fontFamily: F.mono, fontSize: 12 },
  err: { color: C.danger, fontFamily: F.mono, fontSize: 13 },
  label: { color: C.accDim, fontFamily: F.monoSemi, fontSize: 10, letterSpacing: 2, textTransform: 'uppercase' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  card: { backgroundColor: C.card, borderRadius: 14, padding: 16, gap: 6 },
  panel: { backgroundColor: C.accPanel, borderRadius: 14, borderWidth: 1, borderColor: C.accPanelLine, padding: 18, gap: 4 },
  input: { backgroundColor: C.card, color: C.text, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, fontSize: 15, fontFamily: F.sans },
  btn: { backgroundColor: C.raised, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 13, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: C.raised },
  primary: { backgroundColor: C.accDeep, borderColor: C.accBorder },
  solid: { backgroundColor: C.acc, borderColor: C.acc },
  dangerBtn: { backgroundColor: 'transparent', borderColor: '#5a1f1c' },
  btnText: { color: '#ccc', fontSize: 14, fontFamily: F.sansSemi, textAlign: 'center' },
  chip: { backgroundColor: C.card, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 9, alignItems: 'center' },
  chipOn: { backgroundColor: C.acc },
  chipText: { color: '#999', fontFamily: F.sansSemi, fontSize: 13 },
});
