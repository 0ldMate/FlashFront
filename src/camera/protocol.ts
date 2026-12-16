// Flashback camera protocol: constants and pure encoders/decoders.
// See docs/camera-protocol.md. Worked out from the official app; not yet verified on hardware.

import { utf8Decode } from '../util/bytes';
export const COMPANY_ID = 0x0c16;
export const SERVICE_UUID = '46246f52-c9f2-49a6-821b-d68f02298c97';

const short = (id: string) => `0000${id}-0000-1000-8000-00805f9b34fb`;

export const CHAR = {
  USER_TOKEN: short('fb00'),
  WIFIMODE: short('fb01'),
  WIFISTATUS: short('fb02'),
  SCAN: short('fb03'),
  CONNECT: short('fb04'),
  SSID: short('fb05'),
  PASSWORD: short('fb06'),
  IS_WOUND: short('fb10'),
  SELFTIMER_SHUTTER: short('fb11'),
  USBC_ACTIVE: short('fb12'),
  ROLL_JSON: short('fb20'),
  SHOOTINGPARAMS_JSON: short('fb21'),
  DELETEMEDIA_WITH_BASENAME: short('fb22'),
  SYSTEMLOCALTIME_EPOCH_S: short('fb23'),
  CUSTOM_AE_V1: short('fb30'),
  CUSTOM_AE_WEIGHTS_V1: short('fb31'),
  TURNOFFBLE: short('fbfe'),
} as const;

export enum WifiMode { NULL = 0, STATION = 1, AP = 2 }

export const MODELS = {
  309: { name: 'ONE35', serverHeader: 'Flashback-ONE35' },
  310: { name: 'ONE35 V2', serverHeader: 'Flashback-ONE35V2' },
  373: { name: 'ONE75', serverHeader: 'Flashback-ONE75' },
} as const;
export type ModelNumber = keyof typeof MODELS;

export const USER_TOKEN_LENGTH = 16;

const ALNUM = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * The 16-byte BLE token. The official app writes the user's online account id into it; we never
 * use an account. Instead each install makes up its own id once (see makeLocalTokenId), stores it on
 * the phone, and sends that. Zero-filled after the id, like the official app.
 */
export function encodeUserToken(localId: string | null): Uint8Array {
  const out = new Uint8Array(USER_TOKEN_LENGTH);
  if (localId) out.set(new TextEncoder().encode(localId).subarray(0, USER_TOKEN_LENGTH));
  return out;
}

/**
 * A new local token id: 16 random alphanumerics, the same shape as the official app's ids.
 * Generate once per install and keep it; the camera locks to whichever token it saw first, and a
 * short press of the camera's reset button unlocks it.
 */
export function makeLocalTokenId(randomBytes: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  return Array.from(randomBytes(USER_TOKEN_LENGTH), (b) => ALNUM[b % ALNUM.length]).join('');
}

export type WifiStatus =
  | { status: 'connected'; ipAddress: string }
  | { status: 'disconnected'; reason: number }
  | { status: 'unknown' };

export function parseWifiStatus(b: Uint8Array): WifiStatus {
  if (b.length >= 5 && b[0] === 1) return { status: 'connected', ipAddress: `${b[1]}.${b[2]}.${b[3]}.${b[4]}` };
  if (b.length >= 2 && b[0] === 0) return { status: 'disconnected', reason: b[1] };
  return { status: 'unknown' };
}

/** Credentials for the camera's own access point ("built-in network"), made up by the phone. */
export function makeApCredentials(random: () => number = Math.random): { ssid: string; password: string } {
  const pick = (n: number) => Array.from({ length: n }, () => ALNUM[Math.floor(random() * ALNUM.length)]).join('');
  return { ssid: `FB-${pick(3)}`, password: pick(8) };
}

/** Private ranges the official app accepts for the camera's IP. */
const ALLOWED_CIDRS: [number, number][] = [
  [0x0a000000, 8], [0xac100000, 12], [0xc0a80000, 16], [0x64400000, 10],
];

export function isAllowedCameraIp(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return false;
  const v = ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
  return ALLOWED_CIDRS.some(([net, len]) => ((v >>> (32 - len)) === (net >>> (32 - len))));
}

/** `Server: Flashback-ONE35V2/1.2.3` -> '1.2.3', or an error string. */
export function checkServerHeader(header: string | null, model: ModelNumber): { ok: true; version: string } | { ok: false; error: string } {
  if (!header) return { ok: false, error: 'Server header is missing' };
  const prefix = `${MODELS[model].serverHeader}/`;
  if (!header.startsWith(prefix)) return { ok: false, error: `Server header ${header} is missing expected prefix ${prefix}` };
  const version = header.slice(prefix.length);
  if (!/^\d+\.\d+\.\d+/.test(version)) return { ok: false, error: `Server header ${header} has an invalid version` };
  return { ok: true, version };
}

/** BLE manufacturer data: u16 company id, u16 model number (little-endian), then a model-specific payload. */
export function parseAdvertisementHeader(data: Uint8Array): { model: ModelNumber } | null {
  if (data.length < 4) return null;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (dv.getUint16(0, true) !== COMPANY_ID) return null;
  const model = dv.getUint16(2, true);
  return model in MODELS ? { model: model as ModelNumber } : null;
}

/** The BLE writes that put the camera on Wi-Fi; each is (characteristic, bytes). */
export function wifiProvisioningWrites(mode: WifiMode, ssid: string, password: string): [string, Uint8Array][] {
  const utf8 = (s: string) => new TextEncoder().encode(s);
  return [
    [CHAR.WIFIMODE, Uint8Array.of(mode)],
    [CHAR.SSID, utf8(ssid)],
    [CHAR.PASSWORD, utf8(password)],
    [CHAR.CONNECT, Uint8Array.of(1)], // payload byte unverified
  ];
}

/** SELFTIMER_SHUTTER: the official app writes a single byte 1 to start the camera's self-timer. */
export const SELFTIMER_PAYLOAD = Uint8Array.of(1);

/** SHOOTINGPARAMS_JSON (V2 firmware): the loaded roll and counters, as the official app reads it. */
export type ShootingParams = {
  film_type_id?: number;
  custom_film_type_id?: string;
  film_type_name?: string;
  length?: number;
  flash_odometer?: number;
  frame_odometer?: number;
  [k: string]: unknown;
};

export function parseShootingParams(bytes: Uint8Array): ShootingParams {
  const text = utf8Decode(bytes).replace(/\0+$/, '');
  const j = JSON.parse(text);
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error(`Unexpected shooting params: ${text.slice(0, 200)}`);
  return j as ShootingParams;
}

/**
 * Loading a roll on V2 firmware: the official app writes `{film_type_id, film_type_name, length}`
 * (or `custom_film_type_id` for a custom film) to SHOOTINGPARAMS_JSON. This reloads the current film
 * type, which starts a fresh roll, optionally with a new length.
 */
export function newRollParams(cur: ShootingParams, length = cur.length): Record<string, unknown> {
  if (!length || !Number.isInteger(length) || length <= 0) throw new Error('The roll needs a length');
  const name = cur.film_type_name ?? '';
  if (cur.custom_film_type_id) return { custom_film_type_id: cur.custom_film_type_id, film_type_name: name, length };
  if (typeof cur.film_type_id !== 'number') throw new Error('The camera did not report its film type');
  return { film_type_id: cur.film_type_id, film_type_name: name, length };
}
