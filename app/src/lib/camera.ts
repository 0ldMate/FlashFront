// Talking to the camera: BLE to find it, authenticate with the local token and put it on Wi-Fi,
// then HTTP over that Wi-Fi to list and download photos. See ../../../docs/camera-protocol.md.
// Everything here is local: no account and no internet.
import { PermissionsAndroid, Platform } from 'react-native';
import { BleManager, ConnectionPriority, type Device } from 'react-native-ble-plx';
import WifiManager from 'react-native-wifi-reborn';
import { File } from 'expo-file-system';
import {
  CameraHttp, CHAR, fromBase64, newRollParams, parseShootingParams, SELFTIMER_PAYLOAD, type ShootingParams, isAllowedCameraIp, makeApCredentials, MODELS, parseAdvertisementHeader,
  parseWifiStatus, SERVICE_UUID, toBase64, WifiMode, wifiProvisioningWrites, type FileEntry, type ModelNumber,
} from './core';
import { holdScreen, holdWifi } from './native';
import { localToken } from './token';

/** One photo on the camera: its DNG, the camera's JPEG if any, and every other file of the same shot (sidecars). */
export type CameraShot = { dng: string; jpg?: string; extras: string[] };
const stem = (n: string) => n.replace(/\.[^.]*$/, '').toLowerCase();

export type FoundCamera = { id: string; name: string; model: ModelNumber; rssi: number | null };

let manager: BleManager | null = null;
const ble = () => (manager ??= new BleManager());

export async function requestPermissions(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  const P = PermissionsAndroid.PERMISSIONS;
  const res = await PermissionsAndroid.requestMultiple([P.BLUETOOTH_SCAN, P.BLUETOOTH_CONNECT, P.ACCESS_FINE_LOCATION]);
  return Object.values(res).every((r) => r === PermissionsAndroid.RESULTS.GRANTED);
}

/** Scan for cameras (by manufacturer data). Returns a function that stops the scan. */
export function scan(onFound: (c: FoundCamera) => void, onError: (e: Error) => void): () => void {
  const seen = new Set<string>();
  ble().startDeviceScan(null, { allowDuplicates: false }, async (err, dev) => {
    if (err) { onError(err); return; }
    if (!dev?.manufacturerData || seen.has(dev.id)) return;
    const hdr = parseAdvertisementHeader(fromBase64(dev.manufacturerData));
    if (!hdr) return;
    seen.add(dev.id);
    onFound({ id: dev.id, name: dev.localName ?? dev.name ?? MODELS[hdr.model].name, model: hdr.model, rssi: dev.rssi });
  }).catch(onError);
  return () => { ble().stopDeviceScan().catch(() => {}); };
}

export class LockedError extends Error {
  constructor() {
    super('The camera is paired with another phone or app. Give the camera\'s reset button a short press, then try again.');
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const withTimeout = <T,>(p: Promise<T> | undefined, ms: number) =>
  Promise.race([p ?? Promise.resolve(undefined), sleep(ms).then(() => { throw new Error('timed out'); })]);

/** A connected camera. */
export class CameraLink {
  http: CameraHttp | null = null;
  private apSsid: string | null = null;

  private constructor(public device: Device, readonly model: ModelNumber) {}

  static async connect(cam: FoundCamera): Promise<CameraLink> {
    const dev = await ble().connectToDevice(cam.id, { requestMTU: 512, timeout: 15000 });
    await dev.discoverAllServicesAndCharacteristics();
    const link = new CameraLink(dev, cam.model);
    try {
      await link.write(CHAR.USER_TOKEN, localToken());
    } catch (e) {
      // The official app reports "locked by other" here. How the firmware refuses a token isn't
      // verified yet; a refused or dropped write right after connecting is the likely sign.
      await link.dropBle();
      throw new LockedError();
    }
    return link;
  }

  /** Write to a characteristic. If the camera dropped Bluetooth (it does around Wi-Fi sessions), reconnect once and retry. */
  private async write(ch: string, bytes: Uint8Array, retry = true): Promise<void> {
    try {
      await this.device.writeCharacteristicWithResponseForService(SERVICE_UUID, ch, toBase64(bytes));
    } catch (e) {
      if (!retry || (await this.device.isConnected().catch(() => false))) throw e;
      await this.ensureBle();
      await this.write(ch, bytes, false);
    }
  }

  private async read(ch: string): Promise<Uint8Array> {
    if (!(await this.device.isConnected().catch(() => false))) await this.ensureBle();
    const c = await this.device.readCharacteristicForService(SERVICE_UUID, ch);
    return c.value ? fromBase64(c.value) : new Uint8Array();
  }

  private async provision(mode: WifiMode, ssid: string, password: string): Promise<string> {
    for (const [ch, bytes] of wifiProvisioningWrites(mode, ssid, password)) await this.write(ch, bytes);
    const deadline = Date.now() + 10000;
    let last = 'no answer';
    while (Date.now() < deadline) {
      await sleep(200);
      const st = parseWifiStatus(await this.read(CHAR.WIFISTATUS));
      if (st.status === 'connected') {
        if (!isAllowedCameraIp(st.ipAddress)) throw new Error(`Camera reported an unexpected address ${st.ipAddress}`);
        return st.ipAddress;
      }
      if (st.status === 'disconnected') last = `reason ${st.reason}`;
    }
    throw new Error(`The camera didn't get onto Wi-Fi in time (${last})`);
  }

  /** Start the camera's self-timer (works over Bluetooth alone; the camera must be wound). */
  async selfTimer(): Promise<void> {
    await this.write(CHAR.SELFTIMER_SHUTTER, SELFTIMER_PAYLOAD);
  }

  /**
   * The loaded roll and counters, or null if the camera has no roll loaded. Over Wi-Fi this is
   * GET /params (what the official app uses on V2 firmware); before Wi-Fi it tries Bluetooth, which
   * only newer firmware answers.
   */
  async shootingParams(): Promise<ShootingParams | null> {
    if (this.http) return (await this.http.getParams()) as ShootingParams | null;
    return parseShootingParams(await this.read(CHAR.SHOOTINGPARAMS_JSON));
  }

  /** Load a fresh roll of the current film type, as the official app does, which resets the shot count. Reads over Wi-Fi, writes over Bluetooth. */
  async startNewRoll(length?: number): Promise<void> {
    const http = this.need();
    const cur = await http.getParams();
    if (!cur) throw new Error('The camera has no roll loaded, so there is no film type to reload.');
    // GET /params works but PUT is refused (405); the official app's updateParams writes the same
    // JSON over Bluetooth to SHOOTINGPARAMS_JSON.
    await this.write(CHAR.SHOOTINGPARAMS_JSON, new TextEncoder().encode(JSON.stringify(newRollParams(cur as ShootingParams, length))));
  }

  /** The camera makes its own network and the phone joins it. Works anywhere. */
  async joinCameraNetwork(onStep: (s: string) => void): Promise<void> {
    const { ssid, password } = makeApCredentials();
    onStep('Starting the camera\'s Wi-Fi');
    const ip = await this.provision(WifiMode.AP, ssid, password);
    onStep(`Joining ${ssid}`);
    let err: unknown;
    for (let i = 0; i < 3; i++) {
      try {
        await WifiManager.connectToProtectedWifiSSID({ ssid, password, isHidden: false, timeout: 20 });
        err = null;
        break;
      } catch (e) { err = e; await sleep(1500); }
    }
    if (err) throw new Error(`Couldn't join the camera's Wi-Fi: ${String((err as Error).message ?? err)}`);
    this.apSsid = ssid;
    // The camera's network has no internet; keep this app's traffic on it anyway.
    await WifiManager.forceWifiUsageWithOptions(true, { noInternet: true }).catch(() => {});
    await this.startHttp(ip, onStep);
  }

  /** The camera joins a network the phone is already on. */
  async joinNetwork(ssid: string, password: string, onStep: (s: string) => void): Promise<void> {
    onStep(`Putting the camera on ${ssid}`);
    const ip = await this.provision(WifiMode.STATION, ssid, password);
    await this.startHttp(ip, onStep);
  }

  private async startHttp(ip: string, onStep: (s: string) => void) {
    onStep(`Reaching the camera at ${ip}`);
    // Server-header checks are off until verified on real firmware.
    const http = new CameraHttp({ ip, model: this.model, checkHeaders: false });
    let err: unknown;
    for (let i = 0; i < 5; i++) {
      try { await http.info(); this.http = http; return; } catch (e) { err = e; await sleep(1000); }
    }
    throw new Error(`The camera isn't answering at ${ip}: ${String((err as Error)?.message ?? err)}`);
  }

  /**
   * All photos on the camera as paths under /files/, each DNG with the camera's own JPEG of the same
   * shot when there is one (same folder, same name stem). The folder name isn't known, so walk the tree.
   */
  async listPhotos(): Promise<CameraShot[]> {
    const http = this.need();
    const out: CameraShot[] = [];
    const walk = async (dir: string, depth: number) => {
      let entries: FileEntry[];
      try { entries = await http.listFiles(dir); } catch (e) { if (depth === 0) throw e; return; }
      const jpgs = new Map<string, string>();
      const byStem = new Map<string, string[]>();
      for (const e of entries) {
        if (e.type !== 'file' || /\.dng$/i.test(e.name)) continue;
        if (/\.jpe?g$/i.test(e.name)) jpgs.set(stem(e.name), `${dir}${e.name}`);
        byStem.set(stem(e.name), [...(byStem.get(stem(e.name)) ?? []), `${dir}${e.name}`]);
      }
      for (const e of entries) {
        if (e.type === 'd' && depth < 3) await walk(`${dir}${e.name}/`, depth + 1);
        else if (e.type === 'file' && /\.dng$/i.test(e.name)) out.push({ dng: `${dir}${e.name}`, jpg: jpgs.get(stem(e.name)), extras: byStem.get(stem(e.name)) ?? [] });
      }
    };
    await walk('', 0);
    return out.sort((a, b) => a.dng.localeCompare(b.dng));
  }

  /** Delete one file on the camera (DELETE /files/<path>), as the official app does after unloading each photo. */
  async deleteOnCamera(path: string): Promise<void> {
    await this.need().deleteFile(path);
  }

  /**
   * Download one camera file into `dest` and return its size. Uses the native downloader, so big DNGs
   * don't go through JS. The file only gets its real name once it has all arrived.
   */
  async download(path: string, dest: File): Promise<number> {
    const http = this.need();
    const part = new File(`${dest.uri}.part`);
    try {
      await File.downloadFileAsync(`${http.base}/files/${path}`, part, { idempotent: true });
      const size = part.info().size ?? 0;
      if (size <= 0) throw new Error(`${path} arrived empty`);
      if (dest.exists) dest.delete();
      part.moveSync(dest);
      return size;
    } catch (e) {
      const left = new File(`${dest.uri}.part`);
      if (left.exists) left.delete();
      throw e;
    }
  }

  /**
   * Give a big transfer the best conditions: the camera shares one radio between Bluetooth and Wi-Fi,
   * so ask for a quieter Bluetooth link, and keep the phone's Wi-Fi and screen from sleeping.
   * Returns the function that puts everything back.
   */
  async boostTransfer(): Promise<() => void> {
    const priority = (p: ConnectionPriority) => this.device.requestConnectionPriority(p).catch(() => {});
    const releaseScreen = holdScreen();
    holdWifi(true);
    await withTimeout(priority(ConnectionPriority.LowPower), 2000).catch(() => {});
    return () => {
      releaseScreen();
      holdWifi(false);
      priority(ConnectionPriority.Balanced);
    };
  }

  private need(): CameraHttp {
    if (!this.http) throw new Error('Not connected to the camera\'s Wi-Fi');
    return this.http;
  }

  private async dropBle() {
    await this.device.cancelConnection().catch(() => {});
  }

  // disconnectFromSSID only exists on iOS; on Android, disconnect() drops the camera's network.
  private async leaveAp() {
    if (!this.apSsid) return;
    try {
      if (Platform.OS === 'android') await WifiManager.disconnect();
      else await WifiManager.disconnectFromSSID(this.apSsid);
    } catch { /* already gone */ }
    this.apSsid = null;
  }

  /**
   * Turn the camera's Wi-Fi off and leave its network, keeping Bluetooth: the camera only fires with
   * its Wi-Fi off. Leaving the network on the phone isn't enough, so this also tells the camera:
   * POST /terminate, then WIFIMODE = NULL over Bluetooth, and waits until it reports it is off.
   */
  async leaveWifi(onStep?: (s: string) => void): Promise<void> {
    onStep?.('Ending the Wi-Fi session');
    await withTimeout(this.http?.terminate(), 4000).catch(() => {});
    this.http = null;
    await WifiManager.forceWifiUsageWithOptions(false, { noInternet: false }).catch(() => {});
    await this.leaveAp();
    onStep?.('Turning the camera\'s Wi-Fi off');
    await this.ensureBle();
    await this.write(CHAR.WIFIMODE, Uint8Array.of(WifiMode.NULL)).catch(() => {});
    await this.write(CHAR.CONNECT, Uint8Array.of(1)).catch(() => {});
    if ((await this.waitWifiOff(4000)) === 'off') return;
    // The official app ends a session by dropping Bluetooth; the camera then shuts its Wi-Fi.
    // Do the same, then reconnect Bluetooth so the shutter works.
    onStep?.('Reconnecting Bluetooth');
    await this.dropBle();
    await sleep(2500);
    await this.ensureBle();
    if ((await this.waitWifiOff(6000)) !== 'on') return;
    throw new Error('The camera still reports its Wi-Fi as on. Turn the camera off and on, then connect again.');
  }

  /** Poll WIFISTATUS until the camera says its Wi-Fi is off; 'unknown' if it never answers. */
  private async waitWifiOff(ms: number): Promise<'off' | 'on' | 'unknown'> {
    const deadline = Date.now() + ms;
    let last: 'on' | 'unknown' = 'unknown';
    while (Date.now() < deadline) {
      await sleep(500);
      const st = await this.read(CHAR.WIFISTATUS).then(parseWifiStatus).catch(() => null);
      if (st && st.status !== 'connected') return 'off';
      if (st) last = 'on';
    }
    return last;
  }

  /** Reconnect Bluetooth (with the phone's camera ID) if the camera dropped it. */
  private async ensureBle() {
    if (await this.device.isConnected().catch(() => false)) return;
    let err: unknown;
    for (let i = 0; i < 3; i++) {
      try {
        const dev = await ble().connectToDevice(this.device.id, { requestMTU: 512, timeout: 15000 });
        await dev.discoverAllServicesAndCharacteristics();
        this.device = dev;
        await this.device.writeCharacteristicWithResponseForService(SERVICE_UUID, CHAR.USER_TOKEN, toBase64(localToken()));
        return;
      } catch (e) { err = e; await sleep(1500); }
    }
    throw new Error(`Couldn't reconnect Bluetooth to the camera: ${String((err as Error)?.message ?? err)}`);
  }

  /** Turn the camera's Wi-Fi off, leave its network and drop Bluetooth. */
  async disconnect(): Promise<void> {
    if (this.http || this.apSsid) await this.leaveWifi().catch(() => {});
    await this.dropBle();
  }

}
