# Convert the editor's grain PNGs to raw 8-bit RGB (512*512*3 bytes) for the app, which has no PNG
# decoder. Same pixels as LoFi Logic's cv2.imread + BGR2RGB. Run: python3 tools/gen-grain.py
import sys, pathlib, cv2
d = pathlib.Path(__file__).resolve().parent.parent / 'assets' / 'grain'
for p in sorted(d.glob('*.png')):
    img = cv2.cvtColor(cv2.imread(str(p), cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
    assert img.shape == (512, 512, 3), (p, img.shape)
    p.with_suffix('.rgb').write_bytes(img.tobytes())
    print(p.with_suffix('.rgb').name)
