"""Write a small synthetic ONE35 V2-style DNG and the reference develop from rawpy (LibRaw)."""
import struct, sys
import numpy as np, rawpy, cv2

out_dir = sys.argv[1]
W, H = 96, 64
rng = np.random.default_rng(7)
# Smooth gradients + a blown highlight blob, 10-bit, RGGB.
yy, xx = np.mgrid[0:H, 0:W]
base = 64 + (xx / W * 700 + yy / H * 200).astype(np.int32)
mosaic = base.copy()
mosaic[0::2, 0::2] = (base[0::2, 0::2] * 0.6).astype(np.int32)      # R
mosaic[1::2, 1::2] = (base[1::2, 1::2] * 0.8).astype(np.int32)      # B
mosaic += rng.integers(-8, 8, size=mosaic.shape)
blob = (xx - 60) ** 2 + (yy - 30) ** 2 < 120
mosaic[blob & ((yy % 2 == 1) | (xx % 2 == 1))] = 1023               # clip G and B, keep R
mosaic = np.clip(mosaic, 0, 1023).astype(np.uint16)

# Pack MSB-first, 4 samples in 5 bytes.
flat = mosaic.reshape(-1).astype(np.uint64)
packed = bytearray()
for i in range(0, flat.size, 4):
    v = (int(flat[i]) << 30) | (int(flat[i+1]) << 20) | (int(flat[i+2]) << 10) | int(flat[i+3])
    packed += v.to_bytes(5, 'big')

def ifd_bytes(entries, start):
    entries = sorted(entries)
    body = struct.pack('<H', len(entries))
    extra = b''
    extra_off = start + 2 + 12 * len(entries) + 4
    for tag, typ, count, data in entries:
        if len(data) <= 4:
            body += struct.pack('<HHI', tag, typ, count) + data.ljust(4, b'\0')
        else:
            body += struct.pack('<HHII', tag, typ, count, extra_off + len(extra))
            extra += data + (b'\0' if len(data) % 2 else b'')
    return body + struct.pack('<I', 0) + extra

make = b'Flashback\0'
model = b'ONE35 V2\0'
data_off = 4096
S, L, B, R, A, U = 3, 4, 1, 5, 2, 7
entries = [
    (254, L, 1, struct.pack('<I', 0)),
    (256, L, 1, struct.pack('<I', W)), (257, L, 1, struct.pack('<I', H)),
    (258, S, 1, struct.pack('<H', 10)), (259, S, 1, struct.pack('<H', 1)),
    (262, S, 1, struct.pack('<H', 32803)),
    (271, A, len(make), make), (272, A, len(model), model),
    (273, L, 1, struct.pack('<I', data_off)), (277, S, 1, struct.pack('<H', 1)),
    (278, L, 1, struct.pack('<I', H)), (279, L, 1, struct.pack('<I', len(packed))),
    (33421, S, 2, struct.pack('<HH', 2, 2)), (33422, B, 4, b'\x00\x01\x01\x02'),
    (33434, R, 1, struct.pack('<II', 1, 125)),
    (50706, B, 4, b'\x01\x04\x00\x00'),
    (50708, A, len(model), model),
    (50714, L, 1, struct.pack('<I', 64)), (50717, L, 1, struct.pack('<I', 1023)),
    (50721, 10, 9, struct.pack('<9i', *[int(v * 10000) for v in [1,0,0,0,1,0,0,0,1] for v in [v, 10000][:1]] ) if False else
        b''.join(struct.pack('<ii', int(v*10000), 10000) for v in [1,0,0,0,1,0,0,0,1])),
    (50728, R, 3, b''.join(struct.pack('<II', int(v*10000), 10000) for v in [0.541, 1.0, 0.597])),
]
ifd = ifd_bytes(entries, 8)
assert 8 + len(ifd) <= data_off
dng = b'II*\0' + struct.pack('<I', 8) + ifd
dng = dng.ljust(data_off, b'\0') + bytes(packed)
open(f'{out_dir}/synthetic.dng', 'wb').write(dng)

with rawpy.imread(f'{out_dir}/synthetic.dng') as raw:
    rgb = raw.postprocess(demosaic_algorithm=rawpy.DemosaicAlgorithm.LINEAR, user_wb=[1.0]*4,
        use_camera_wb=False, use_auto_wb=False, user_black=64, half_size=True,
        no_auto_bright=True, bright=1.0, highlight_mode=1, gamma=(1, 1), output_bps=16,
        output_color=rawpy.ColorSpace.raw).astype(np.float32) / 65535.0

ASN = np.array([0.541, 1.0, 0.597], dtype=np.float32)
def recover(rgb_raw, asn, threshold=0.95):  # transcribed from core/processor.py
    rgb_wb = rgb_raw * (1.0 / asn).astype(rgb_raw.dtype)
    clipped = rgb_raw >= threshold
    if not clipped.any():
        return rgb_wb.astype(np.float32)
    c = np.cbrt(np.maximum(0.0, rgb_wb)); R, G, Bc = c[..., 0], c[..., 1], c[..., 2]
    refavg = np.stack([((G+Bc)*.5)**3, ((R+Bc)*.5)**3, ((R+G)*.5)**3], -1).astype(rgb_wb.dtype)
    chroma = np.zeros(3, dtype=rgb_wb.dtype)
    near = cv2.dilate(clipped.any(-1).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_RECT, (15, 15))).astype(bool)
    for ch in range(3):
        s = near & ~clipped[..., ch]
        if s.sum() > 30:
            chroma[ch] = float((rgb_wb[..., ch] - refavg[..., ch])[s].mean())
    return np.where(clipped, np.maximum(rgb_wb, refavg + chroma.reshape(1, 1, 3)), rgb_wb).astype(np.float32)

BRAD = np.array([[0.987224,-0.00611327,0.0159533],[-0.00759836,1.00186,0.00533002],[0.00307257,-0.00509595,1.08168]])
D60 = np.array([[1.6410233797,-0.3248032942,-0.2364246952],[-0.6636628587,1.6153315917,0.0167563477],[0.0117218943,-0.008284442,0.9883948585]])
FM1 = np.array([[0.53086,0.22116,0.21219],[0.0857,0.9893,-0.075],[0.04526,-0.37228,1.15192]])
M = D60 @ BRAD @ FM1
half = rgb.copy()
aces = recover(rgb, ASN) @ M.T.astype(np.float32)
print('half', half.shape, 'clipped px', int((rgb >= 0.95).any(-1).sum()))
half.astype('<f4').tofile(f'{out_dir}/synthetic.half.f32')
aces.astype('<f4').tofile(f'{out_dir}/synthetic.acescg.f32')
