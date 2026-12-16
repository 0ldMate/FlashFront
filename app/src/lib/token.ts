// The BLE token this phone sends to the camera. The official app sends the user's online account id;
// we never use an account. Instead each install makes up a random id once and keeps it here.
import { getRandomBytes } from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import { encodeUserToken, makeLocalTokenId } from './core';

const tokenFile = () => new File(Paths.document, 'camera-token.txt');

export function localTokenId(): string {
  const f = tokenFile();
  if (f.exists) {
    const id = f.textSync().trim();
    if (id.length === 16) return id;
  }
  const id = makeLocalTokenId(getRandomBytes);
  f.writeSync(id);
  return id;
}

export const localToken = () => encodeUserToken(localTokenId());

/** Make a new id. The camera will then need a short press of its reset button before it accepts this phone again. */
export function resetLocalToken(): string {
  const f = tokenFile();
  if (f.exists) f.delete();
  return localTokenId();
}
