import { useState } from 'react';
import { Alert, Linking, ScrollView, Text } from 'react-native';
import { localTokenId, resetLocalToken } from '../lib/token';
import { Button, C, F, Label, Screen, TopBar, s } from '../lib/ui';

export default function About() {
  const [token, setToken] = useState(localTokenId);
  const onReset = () =>
    Alert.alert('Make a new camera ID?', 'The camera will refuse this phone until you give its reset button a short press.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Make new ID', style: 'destructive', onPress: () => setToken(resetLocalToken()) },
    ]);
  return (
    <Screen>
      <TopBar title="About" />
      <ScrollView contentContainerStyle={[s.pad, { paddingBottom: 32 }]}>
        <Text style={s.bigTitle}>FlashFront</Text>
        <Text style={s.dim}>
          Downloads RAW photos from your camera over its own Wi-Fi and develops them on the phone. It works fully offline: there is no
          account and nothing is sent anywhere.
        </Text>
        <Text style={s.dim}>
          The develop and look pipeline, LUTs, grain and shaders come from LoFi Logic's RAW editor, used under the GNU GPL v3. This app is
          GPL-3.0 too. It is not affiliated with the camera's maker. Fonts: Inter and JetBrains Mono (SIL Open Font License).
        </Text>
        <Button title="GPL-3.0 licence" onPress={() => Linking.openURL('https://www.gnu.org/licenses/gpl-3.0.html')} />
        <Label style={{ marginTop: 20 }}>Camera ID</Label>
        <Text style={s.dim}>
          The camera pairs with the first ID it sees. This phone's ID is made up on the phone and never leaves it except to the camera over
          Bluetooth.
        </Text>
        <Text style={{ color: C.accSoft, fontFamily: F.mono, fontSize: 13 }}>{token}</Text>
        <Button kind="danger" title="Make a new camera ID" onPress={onReset} />
      </ScrollView>
    </Screen>
  );
}
