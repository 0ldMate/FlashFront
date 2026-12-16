"""Render the synthetic intermediate through each factory vibe with LoFi Logic's CPU code."""
import sys
sys.path.insert(0, '/tmp/ref')
import numpy as np
from core import config as C
from core.processor import FlashbackProcessor
out = sys.argv[1]
img = np.fromfile(f'{out}/render_in.f32', '<f4').reshape(80, 120, 3)
for vid in C.VIBE_PRESETS:
    v = C.vibe_config_for(vid); v.enable_grain = False
    p = FlashbackProcessor(v, C.ImageAdjustments(exposure_ev=0.2, wb_temp=300))
    assert p.lut is not None, vid
    p.intermediate_acescg = img.copy(); p._set_spatial_scale(img)
    p._render().astype('<f4').tofile(f'{out}/vibe_{vid}.f32')
    print(vid, 'ok')
