"""Reference renders from LoFi Logic's own CPU code (GPU stubbed out) for the TS parity tests."""
import sys, json
sys.path.insert(0, '/tmp/ref')
import numpy as np
from core import config as C
from core import effects as E
from core.processor import FlashbackProcessor

out = sys.argv[1]
W, H = 120, 80
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
img = np.stack([0.02 + 0.3 * xx / W, 0.05 + 0.25 * yy / H, 0.1 + 0.1 * (xx + yy) / (W + H)], -1).astype(np.float32)
img += (np.sin(xx * 0.7) * np.cos(yy * 0.5) * 0.02)[..., None]
img[30:40, 80:95] = [6.0, 5.0, 3.0]   # bright highlight
img[60:63, 20:24] = [0.9, 0.2, 0.1]
img = np.maximum(img, 0).astype(np.float32)
img.astype('<f4').tofile(f'{out}/render_in.f32')

# Synthetic LUT: 17^3, a gentle S-curve with a warm tint, in .cube order (red fastest).
N = 17
lines = ['LUT_3D_SIZE 17']
for b in range(N):
    for g in range(N):
        for r in range(N):
            v = np.array([r, g, b]) / (N - 1)
            s = v * v * (3 - 2 * v)
            s = s * np.array([1.02, 1.0, 0.95])
            lines.append(' '.join(f'{x:.6f}' for x in s))
open(f'{out}/test.cube', 'w').write('\n'.join(lines) + '\n')

cases = {
  'nolut': dict(vibe=dict(lut_ref='', enable_grain=False), adj=dict(exposure_ev=0.3, wb_temp=-800, tint=5)),
  'lut': dict(vibe=dict(lut_ref=f'user:{out}/test.cube', enable_grain=False, enable_edge_softness=True, ca_pixels=8.0), adj=dict(exposure_ev=-0.5, wb_temp=1500, tint=-3, push_pull_ev=0.7)),
}
meta = {}
for name, c in cases.items():
    v = C.VibeConfig(**c['vibe'])
    a = C.ImageAdjustments(**c['adj'])
    p = FlashbackProcessor(v, a)
    p.intermediate_acescg = img.copy()
    p._set_spatial_scale(img)
    res = p._render()
    res.astype('<f4').tofile(f'{out}/render_{name}.f32')
    meta[name] = {'vibe': c['vibe'], 'adj': c['adj']}

hal = E.apply_halation(img, C.stops_above_mid_grey_to_acescct(4.5), 8.0 * max(W, H) / C.WORKING_LONG_EDGE, 0.75, 120.0)
hal.astype('<f4').tofile(f'{out}/halation.f32')

rng = np.random.default_rng(3)
disp = rng.random((H, W, 3), dtype=np.float32)
grain = rng.random((H, W, 3), dtype=np.float32)
from core.kernels import apply_grain
disp.astype('<f4').tofile(f'{out}/grain_disp.f32'); grain.astype('<f4').tofile(f'{out}/grain_layer.f32')
apply_grain(disp, grain, intensity=0.8, highlight_bias=0.3).astype('<f4').tofile(f'{out}/grain_out.f32')
json.dump(meta, open(f'{out}/render_meta.json', 'w'), indent=1)
print('ok', {k: float(np.fromfile(f'{out}/render_{k}.f32', '<f4').mean()) for k in cases})
