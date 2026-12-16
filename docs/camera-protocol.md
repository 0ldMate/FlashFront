# Flashback camera protocol (BLE + Wi-Fi HTTP)

Worked out from the official Android app, version 1.28.0, by disassembling and decompiling its
Hermes bytecode (v98) with hermes-dec. Nothing here has been tested against a real camera yet.
Anything marked **(unverified)** is a best reading of the bytecode and needs checking on hardware.

## Models

| Model | BLE model number | HTTP `Server` header prefix |
|-------|------------------|-----------------------------|
| Flashback ONE35 | 309 | `Flashback-ONE35` |
| Flashback ONE35 V2 | 310 | `Flashback-ONE35V2` |
| Flashback ONE75 | 373 | `Flashback-ONE75` |

## BLE

### Discovery
- Scan for advertisements that carry manufacturer data with **company ID `0x0C16` (3094)**.
  In the app this is "Tykee Labs".
- Manufacturer data is read little-endian with a sequential cursor: `u16 companyId`,
  `u16 modelNumber`, then a model-specific payload.
- ONE35 V2 / ONE75 payload (**field order unverified**): `u32`, `u16`, `u32`, `u16`, `u8`, `u8`
  (serial/variant/flags), then firmware version `u16 major?, u8, u8`, then flag bits
  (`0x01, 0x02, 0x04, 0x08, 0x80` masks), then `u16 rollLength` if the firmware supports
  `ADVERTISE_ROLL_LENGTH`. The result is `{intrinsics: {model, variant, serialNumber},
  state: {batteryPercentage, chargerPresent, agingTestActive, …, roll: {filmType, mediaRemaining,
  length}, isWound}}`.

### GATT
- Service: `46246f52-c9f2-49a6-821b-d68f02298c97`
- Characteristics are 16-bit UUIDs on the Bluetooth base UUID
  (`0000XXXX-0000-1000-8000-00805f9b34fb`):

| Name | UUID | Use |
|------|------|-----|
| USER_TOKEN | `fb00` | write 16 bytes right after connecting (authentication) |
| WIFIMODE | `fb01` | write 1 byte: `0` NULL, `1` STATION, `2` AP |
| WIFISTATUS | `fb02` | read/notify: see below |
| SCAN | `fb03` | read: Wi-Fi networks the camera can see (TLV list: RSSI, AUTHMODE, CHANNEL, SSID, ENDNETWORK) |
| CONNECT | `fb04` | write: start the Wi-Fi connection |
| SSID | `fb05` | write UTF-8 SSID |
| PASSWORD | `fb06` | write UTF-8 password |
| IS_WOUND | `fb10` | read: shutter wound |
| SELFTIMER_SHUTTER | `fb11` | write: fire the self-timer |
| USBC_ACTIVE | `fb12` | USB-C charger activation |
| ROLL_JSON | `fb20` | write JSON: load a roll (`film_type_id`, `custom_film_type_id`, `film_type_name`, `length`) |
| SHOOTINGPARAMS_JSON | `fb21` | read/write JSON shooting params (`film_type_id`, `custom_film_type_id`, `flash_odometer`, `frame_odometer`, `film_type_name`, `length`, …) |
| DELETEMEDIA_WITH_BASENAME | `fb22` | write: delete a file by base name |
| SYSTEMLOCALTIME_EPOCH_S | `fb23` | write: set the camera clock |
| CUSTOM_AE_V1 | `fb30` | write: auto-exposure limits (6 values) |
| CUSTOM_AE_WEIGHTS_V1 | `fb31` | write: metering weights |
| TURNOFFBLE | `fbfe` | write without response: turn BLE off |
| AGING_TEST | `fbff` | factory test, don't use |

- Connect with `requestMTU: 512`, discover services, then write USER_TOKEN.
- All values are sent base64 over react-native-ble-plx, so on the wire they're raw bytes/UTF-8.

### USER_TOKEN and the "locked by other" state
- The official app's token is a 16-byte buffer, zero-filled, with the signed-in online account's
  `uid` written into it as UTF-8 (the first 16 characters). A debug option sends 16 zero bytes.
- The camera locks to the token it sees first ("locked by other" errors in the official app).
  The app's own hint says: "A short press of the camera's reset button will unlock it."
- **Our app uses no account and never goes online.** Each install makes up a random 16-character
  id once, keeps it on the phone, and sends that as the token (`makeLocalTokenId`). If the camera is
  still locked to the official app, a short press of its reset button frees it for us.
  (Unverified on hardware.)

### WIFISTATUS (`fb02`)
- byte 0 = status: `0` DISCONNECTED, `1` CONNECTED_IP
- CONNECTED_IP: bytes 1–4 = the camera's IPv4 address
- DISCONNECTED: byte 1 = reason code (ESP-IDF style `WIFI_REASON_*`, e.g. AUTH_FAIL, NO_AP_FOUND,
  HANDSHAKE_TIMEOUT, ASSOC_TOOMANY)
- Any other status byte: unknown

## Getting onto Wi-Fi (three modes)

All three use the same BLE sequence (`BLEProvisionedStrategy`):

1. connect + write USER_TOKEN
2. write WIFIMODE
3. write SSID
4. write PASSWORD
5. write CONNECT
6. wait up to 10 s for WIFISTATUS = CONNECTED_IP and take the IP

| Mode | WIFIMODE | SSID / password |
|------|----------|-----------------|
| **Built-in network** (camera is the access point) | `2` AP | The **phone makes them up**: SSID `FB-` + 3 random `[0-9a-zA-Z]`, password 8 random `[0-9a-zA-Z]`. After step 6 the phone joins that network (`connectToProtectedSSID`, retried) |
| **Home network** (camera joins your Wi-Fi) | `1` STATION | Your network's SSID/password; the phone must already be on it |
| **Phone hotspot** (Android LocalOnlyHotspot) | `1` STATION | The hotspot's generated SSID/password |

The app only allows camera IPs in 10/8, 172.16/12, 192.168/16, 100.64/10.

## HTTP

- Base: `http://<ip>` (port 80), 5 s fetch timeout, 2 retries 1 s apart.
- With firmware feature `CHECK_HEADER`, each response's `Server` header must be
  `<serverHeaderValue>/<semver>`, e.g. `Flashback-ONE35V2/1.2.3`.

| Method | Path | Notes |
|--------|------|-------|
| GET | `/camera` | info JSON: `modelId`, `variantId`, `serialNumber`, `hardwareRevision`, `firmwareVersion`. Also the reachability check |
| POST | `/terminate` | end the Wi-Fi session |
| GET/PUT | `/params` | V2 media API: shooting params JSON (short keys `t`, `s`, `f`, `d`, `c`) |
| GET | `/files/<subdir>/` | V2 media API: directory listing JSON, entries `{name, type: "file" \| "d"}` |
| GET | `/files/<subdir>/<name>` | V2: download a file (`.jpg` or `.dng`) |
| DELETE | `/files/<subdir>/<name>` | V2: delete a file |
| GET/PUT/DELETE | `/roll` | V1 media API: roll JSON |
| GET | `/media/<n>` | V1: download a frame (`Content-Type: image/x.ov5640`, the ONE35 V1 raw negative) |
| GET | `/meta/<n>` | V1: frame metadata |
| PUT | `/<target>` | firmware upload (don't use) |

- V2 (firmware feature `MEDIAAPI_V2`) is what the ONE35 V2 uses. `<subdir>` is a module constant
  the decompiler couldn't resolve. **To find on hardware with `GET /files/`.**
- Downloads use stall detection (abort if there's no progress for a while) and retry.

## Firmware feature flags seen
FACTORY_UPDATE, ADVERTISE_FIRMWARE_VERSION, STABLE_WIFI_WITHOUT_WINDING, IS_WOUND,
SELFTIMER_SHUTTER, CHECK_HEADER, MEDIAAPI_V2, USB_CHARGER_ACTIVATION, V1_EXPOSURE_SETTINGS,
UNLOCK_ON_RESET_KEY, SYSTEM_RTC, FIRMWARE_UPDATE_WITH_MEDIA_PRESENT, GET_PARAMS_BY_BLE,
ADVERTISE_ROLL_LENGTH, CUSTOM_FILM_TYPES. They're gated on the firmware version from the
advertisement.

## Self-timer and new roll (from the official app)
- Self-timer: write the single byte `1` to SELFTIMER_SHUTTER (`fb11`), with response.
- V2 firmware: read SHOOTINGPARAMS_JSON (`fb21`, UTF-8 JSON: `film_type_id`, `custom_film_type_id`,
  `flash_odometer`, `frame_odometer`, `film_type_name`, `length`). Loading a roll writes
  `{film_type_id, film_type_name, length}` (or `custom_film_type_id` instead of `film_type_id`) back
  to it. Older firmware uses ROLL_JSON (`fb20`) with `{filmTypeId, length, rollId}`.
- `/files/` listing (checked on a real camera): `{"c": {"<name>": {"t": "d" | ...}}}`; `t === "d"`
  is a folder. The official app treats each folder under `/files/` as a roll.

## Still open
1. Exact manufacturer-data field order and firmware version thresholds per feature.
2. That a short reset-button press really unlocks the camera for a new token.
3. The V2 `/files/` subdirectory name and the `/params` schema.
