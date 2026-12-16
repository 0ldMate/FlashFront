// The remote shutter: Now / 3s / 5s / 10s, fired over Bluetooth. The camera's own self-timer
// command fires straight away, so the countdown runs on the phone and can be cancelled.
import { useEffect, useRef, useState } from 'react';
import { Alert, Pressable, Text, View } from 'react-native';
import type { CameraLink } from './camera';
import { C, Chip, F, Label, s } from './ui';

const DELAYS = [0, 3, 5, 10];

export function Shutter({ link, onFired }: { link: CameraLink; onFired?: () => void }) {
  const [delay, setDelay] = useState(0);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [firing, setFiring] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);

  const fire = async () => {
    setFiring(true);
    try {
      await link.selfTimer();
      onFired?.();
    } catch (e) {
      Alert.alert('Shutter didn\'t fire', `Make sure the camera is fully wound and its Wi-Fi is off, then try again.\n\n(${String((e as Error).message ?? e)})`);
    } finally {
      setFiring(false);
    }
  };

  const stop = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    setCountdown(null);
  };

  const onShutter = () => {
    if (countdown !== null) { stop(); return; }
    if (delay === 0) { fire(); return; }
    let left = delay;
    setCountdown(left);
    timer.current = setInterval(() => {
      left -= 1;
      if (left <= 0) { stop(); fire(); } else setCountdown(left);
    }, 1000);
  };

  const counting = countdown !== null;
  return (
    <View style={{ gap: 10 }}>
      <Label>Self-timer</Label>
      <View style={[s.row, { gap: 8 }]}>
        {DELAYS.map((d) => (
          <Chip key={d} mono title={d === 0 ? 'Now' : `${d}s`} on={delay === d} disabled={counting} onPress={() => setDelay(d)}
            style={{ flex: 1, borderRadius: 10, paddingVertical: 11 }} />
        ))}
      </View>
      <View style={{ alignItems: 'center', paddingVertical: 28 }}>
        <Pressable onPress={onShutter} disabled={firing} hitSlop={20}
          style={({ pressed }) => ({
            width: 128, height: 128, borderRadius: 64, borderWidth: 3, borderColor: C.acc, padding: 9,
            shadowColor: C.acc, shadowOpacity: 0.6, shadowRadius: 24, elevation: 12, backgroundColor: C.bg,
            transform: [{ scale: pressed ? 0.95 : 1 }],
          })}>
          <View style={{ flex: 1, borderRadius: 60, backgroundColor: counting ? C.accDeep : firing ? C.accDark : C.acc, alignItems: 'center', justifyContent: 'center' }}>
            {counting && <Text style={{ color: C.acc, fontFamily: F.monoBold, fontSize: 48 }}>{countdown}</Text>}
          </View>
        </Pressable>
        <Text style={[s.mono, { marginTop: 14, fontSize: 11, letterSpacing: 0.5 }]}>
          {counting ? 'Tap to cancel' : firing ? 'Firing…' : delay === 0 ? 'Tap to take a photo' : `Tap to take a photo in ${delay}s`}
        </Text>
      </View>
    </View>
  );
}
