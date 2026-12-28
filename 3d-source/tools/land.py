# Builds the land pictures of the live map (pages/bed/land-*.webp): USGS aerial photos (public domain), shaded with real elevation.
# The detailed photos stop at the Canadian border; there the coarser ones, which cover everything, fill in with matched colours.
# Run:  python tools/land.py <work folder> straits|lakes      needs: numpy, pillow
import sys, os, io, math, json, urllib.request, urllib.parse, concurrent.futures as cf
import numpy as np
from PIL import Image, ImageFilter
work, which = sys.argv[1], sys.argv[2]; out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'pages', 'bed'); os.makedirs(work, exist_ok=True)
PHOTO = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}'
HEIGHT = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'
R = 6378137; mx = lambda o: math.radians(o) * R; my = lambda a: math.log(math.tan(math.pi / 4 + math.radians(a) / 2)) * R
fx = lambda o, z: (o + 180) / 360 * 2 ** z * 256; fy = lambda a, z: (1 - my(a) / R / math.pi) / 2 * 2 ** z * 256

def tile(url, z, x, y):
    f = os.path.join(work, f"{'h' if 'elev' in url else 'p'}-{z}-{x}-{y}")
    if not os.path.exists(f):
        for n in range(3):
            try: b = urllib.request.urlopen(urllib.request.Request(url.format(z=z, x=x, y=y), headers={'User-Agent': 'Mozilla/5.0'}), timeout=25).read(); break
            except Exception as e:
                if '404' in str(e) or n == 2: return None
        open(f, 'wb').write(b)
    return Image.open(f).convert('RGB')
def area(url, z, box, size, height=False):
    w, s, e, n = box; X0, X1, Y0, Y1 = fx(w, z), fx(e, z), fy(n, z), fy(s, z); ax, ay = int(X0 // 256), int(Y0 // 256); J = [(x, y) for x in range(ax, int(X1 // 256) + 1) for y in range(ay, int(Y1 // 256) + 1)]
    big = Image.new('RGB', ((int(X1 // 256) - ax + 1) * 256, (int(Y1 // 256) - ay + 1) * 256), (255, 255, 255) if not height else (128, 177, 0))
    with cf.ThreadPoolExecutor(8) as ex:
        for (x, y), t in zip(J, ex.map(lambda q: tile(url, z, *q), J)):
            if t: big.paste(t, ((x - ax) * 256, (y - ay) * 256))
    crop = (X0 - ax * 256, Y0 - ay * 256, X1 - ax * 256, Y1 - ay * 256)
    if not height: return np.asarray(big.resize(size, Image.BICUBIC, box=crop)).astype('float32')
    a = np.asarray(big).astype('float32'); m = a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
    m = np.clip(np.where((m < 60) | (m > 1000), 177, m), 60, 1000); im = Image.fromarray(m.astype('float32'))
    return np.asarray(im.resize(size, Image.BICUBIC, box=crop)).astype('float32')
blur = lambda a, r: np.asarray(Image.fromarray(a.astype('float32')).resize((a.shape[1] // r, a.shape[0] // r), Image.BOX).resize((a.shape[1], a.shape[0]), Image.BICUBIC))

box, px, zp, zh, relief = {'straits': ((-85.95, 45.25, -83.45, 46.2), 3400, 11, 11, 5), 'lakes': ((-114, 35, -60, 55), 4000, 6, 6, 20)}[which]
w, s, e, n = box; size = (px, round(px * (my(n) - my(s)) / (mx(e) - mx(w)))); metres = (mx(e) - mx(w)) / px * math.cos(math.radians((s + n) / 2))
rgb, h = area(PHOTO, zp, box, size), area(HEIGHT, zh, box, size, True)
if which == 'straits':
    far = area(PHOTO, 8, box, size); hole = ((rgb.min(-1) > 246) | (rgb.max(-1) < 9)).astype('float32')
    solid = np.asarray(Image.fromarray(((blur(hole, 16) > .6) * 255).astype('uint8')).filter(ImageFilter.MaxFilter(33)).filter(ImageFilter.GaussianBlur(9))).astype('float32') / 255
    dry = (h > 180) & (solid < .02); wet = (h > 180)
    for c in range(3): far[..., c] = (far[..., c] - far[..., c][dry].mean()) / far[..., c][dry].std() * rgb[..., c][dry].std() * .8 + rgb[..., c][dry].mean()
    rgb = rgb * (1 - solid[..., None]) + far * solid[..., None]
# Evening light: natural colours, brought down so names and ships stay readable, hills lit from the northwest
g = rgb.mean(-1, keepdims=True); land = h > 180 if which == 'straits' else h > 60; ref = np.array([np.median(rgb[..., c][land]) for c in range(3)]); print('median colour', ref.round())
goal = np.array([58, 70, 48]); v = np.clip((rgb - ref) * (.62 if which == 'straits' else .95) + goal, 8, 190); m = v.mean(-1, keepdims=True); v = m + (v - m) * .92
gy, gx = np.gradient(h, metres); nx, ny = -gx * relief, -gy * relief; k = 1 / np.sqrt(nx * nx + ny * ny + 1); sh = np.clip((-.5 * nx - .62 * ny + .6) * k / .6, .3, 1.9); v = v * (1 + (sh - 1) * .8)[..., None]
high = np.clip((h - 177) / 260, 0, 1)[..., None]; v = v * (1 + .22 * high)
a = np.full(size[::-1], 255.0)
if which == 'straits': yy, xx = np.mgrid[0:size[1], 0:size[0]]; a = np.clip(np.minimum(np.minimum(xx, size[0] - 1 - xx), np.minimum(yy, size[1] - 1 - yy)) / 170, 0, 1) * 255
img = Image.fromarray(np.dstack([np.clip(v, 0, 255), a]).astype('uint8')); f = os.path.join(out, f'land-{which}.webp'); img.save(f, quality=86 if which == 'straits' else 70, method=4)
img.convert('RGB').resize((1500, round(1500 * size[1] / size[0]))).save(os.path.join(work, which + '.png')); print(which, size, os.path.getsize(f) // 1024, 'KB')
