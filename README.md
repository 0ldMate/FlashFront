<img src="docs/images/icon.png" width="96" align="right" alt="">

# FlashFront

An unofficial, fully offline Android app for the **Flashback ONE35 V2** film-style digital camera:
a Bluetooth remote shutter with a self-timer, photo download over the camera's own Wi-Fi, and a RAW
(DNG) editor with the camera's film looks. These film looks were using [lofilogic's project](https://github.com/lofilogic/flashback-raw-editor).

- **No account, no sign-in, no internet.** The app only ever talks to the camera.
- **Remote shutter**: fire now, or after 3, 5 or 10 seconds (the countdown runs on the phone).
- **Download**: new photos, all photos, or "unload" the roll (download everything, then clear the camera so the roll starts again).
- **Bulk develop**: select any number of photos, pick one look for all of them (or keep each photo's own), and save them all to your gallery.
- **Edit**: live GPU preview with five looks (Classic V1, Disposable, Point & Shoot, Rangefinder, Monochrome) or **Original** with no film look, plus exposure, warmth, tint and push/pull. Hold to compare with the original. Save JPEGs developed from the RAW to your gallery, at 2072 × 1544 (each 2x2 block of sensor pixels becomes one full-colour pixel) or at the sensor's full 4144 × 3088.
- **Roll**: every photo in one grid, multi-select to develop or delete.

> FlashFront is an independent project. It is not made, endorsed or supported by Flashback or
> Tykee Labs. "Flashback" and "ONE35" are their trademarks, used here only to say which camera this
> works with.

## Looks
Pick a look in the editor and see it on the photo straight away: Disposable, Point & Shoot, Rangefinder,
Monochrome and Classic V1. Then fine-tune exposure, warmth, tint and push/pull.

![The look selector: Disposable, Point & Shoot, Rangefinder, Monochrome, Classic V1](docs/images/looks.jpg)

![Camera and Roll screens](docs/images/design.jpg)
<sub>Camera and Roll screens (mockup with placeholder photos).</sub>

## Install
Download the APK from [Releases](../../releases) and open it on your phone (Android 8+, 64-bit ARM;
you may need to allow installs from your browser or file manager).

## Using it
1. Turn the camera on near the phone and open **Camera**. Pick it from the list.
   The app gives the camera a random ID made on your phone. If the camera is still paired with the
   official app, it refuses: give the camera's reset button a short press and try again.
2. **Shoot**: choose Now / 3s / 5s / 10s and tap the red shutter. The camera must be wound, and it
   only fires while its Wi-Fi is off.
3. **Download photos** turns on the camera's Wi-Fi and joins it. When you're done, **Back to shooting**
   turns the camera's Wi-Fi off again.
4. Tap a photo on the Roll to edit it, or tap **Select** to develop several at once. After a download,
   the camera screen also offers to develop everything you just brought over.

## Want a discount on a Flashback Camera?
Use my [affiliate link](https://www.joinflashback.co/JOSH37952) for 5% off your order. 

## How it works
The camera protocol (Bluetooth characteristics, Wi-Fi provisioning, the camera's HTTP file API) was
worked out by studying the official app; see [docs/camera-protocol.md](docs/camera-protocol.md).

The develop and look pipeline is a TypeScript port of
[LoFi Logic's RAW editor](https://github.com/lofilogic/flashback-raw-editor) (GPL-3.0), including its
LUTs, grain and WGSL shaders. It runs on WebGPU on the phone, with a CPU path that tests check
against the desktop code.

| Folder | What's in it |
| --- | --- |
| `src/raw/` | DNG reading, half-size develop to linear ACEScg, fast thumbnail develop |
| `src/color/` | colour matrices for the ONE35 V2, `.cube` and binary LUTs |
| `src/render/` | the edit pipeline on the CPU |
| `src/gpu/` | the same pipeline on WebGPU (LoFi Logic's shaders, plus our own for RAW develop, grain layout, resizing and output) |
| `src/edit/` | one photo being edited: `gpuPhoto.ts` is what the app uses, `session.ts` its CPU reference |
| `src/camera/` | camera protocol: BLE encoders, the HTTP client and the download scheduler |
| `app/` | the Expo (React Native) Android app; `app/modules/` has its small Kotlin module (JPEG encoding, Wi-Fi and screen locks) |
| `assets/` | LUTs and grain tiles |
| `tools/` | asset and shader generators |
| `test/` | `npm test` |

## Building
Needs Node 20+, JDK 17 and the Android SDK (platform 37, NDK 27.1, CMake 3.22).

```sh
npm install && npm test          # the core, no phone needed
cd app && npm install
cd android && ./gradlew assembleRelease
# app/android/app/build/outputs/apk/release/app-release.apk
```

The release build is signed with the debug key unless `FLASHFRONT_KEYSTORE` points to a
`keystore.properties` file (`storeFile`, `keyAlias`, `storePassword`, `keyPassword`).
`app/android/gradle.properties` builds 64-bit ARM only, to keep the build small.

## Status
Checked on a real ONE35 V2: Bluetooth connect, the remote shutter and self-timer, joining the
camera's Wi-Fi, listing and downloading photos, switching back to shooting, and editing (0.1.0).
Not yet checked on a phone: GPU develop, bulk developing, parallel downloads (0.2.0), and full-resolution export (0.3.0).

## Licence
GPL-3.0, like LoFi Logic's editor it builds on. See [LICENSE](LICENSE). Fonts: Inter and JetBrains
Mono, SIL Open Font License (`app/assets/fonts`).
