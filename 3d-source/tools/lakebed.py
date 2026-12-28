# Builds the lake-bed pictures and the water grid of the live map (pages/bed/) from NOAA's public Great Lakes depth model.
# Run:  python tools/lakebed.py <empty work folder>      needs: numpy, pillow
import sys, os, json, math, base64, urllib.parse, urllib.request
import numpy as np
from PIL import Image
work, out = sys.argv[1], os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'pages', 'bed'); os.makedirs(out, exist_ok=True)
URL = 'https://gis.ngdc.noaa.gov/arcgis/rest/services/DEM_mosaics/DEM_all/ImageServer/exportImage'
R = 6378137
mx = lambda lon: math.radians(lon) * R
my = lambda lat: math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)) * R
AREAS = {'lakes': (-92.4, 41.2, -75.9, 49.1, 3400), 'straits': (-85.95, 45.25, -83.45, 46.2, 3400)}

def fetch(name, w, s, e, n, px):
    f = os.path.join(work, name + '.tif'); box = (mx(w), my(s), mx(e), my(n)); py = round(px * (box[3] - box[1]) / (box[2] - box[0]))
    if not os.path.exists(f):
        q = dict(bbox=','.join(map(str, box)), bboxSR=3857, imageSR=3857, size=f'{px},{py}', format='tiff', pixelType='F32', interpolation='RSP_BilinearInterpolation', f='image',
                 mosaicRule=json.dumps({'mosaicMethod': 'esriMosaicAttribute', 'where': "Name='greatlakes_lakedatum'", 'sortField': 'Name'}))
        urllib.request.urlretrieve(URL + '?' + urllib.parse.urlencode(q), f)
    a = np.array(Image.open(f)).astype('float64'); a[~np.isfinite(a) | (a < -410) | (a > 900)] = 1
    return a

def lakes_only(a):   # the model has specks of noise on land: keep only water joined to a real lake
    water, small = a < 0, 4
    m = Image.fromarray((water * 255).astype('uint8')).resize((a.shape[1] // small, a.shape[0] // small), Image.BOX); g = np.array(m) > 90
    seen, best = np.zeros(g.shape, bool), np.zeros(g.shape, bool)
    for sy, sx in zip(*np.where(g)):
        if seen[sy, sx]: continue
        stack, cells = [(sy, sx)], []; seen[sy, sx] = True
        while stack:
            y, x = stack.pop(); cells.append((y, x))
            for yy, xx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
                if 0 <= yy < g.shape[0] and 0 <= xx < g.shape[1] and g[yy, xx] and not seen[yy, xx]: seen[yy, xx] = True; stack.append((yy, xx))
        if len(cells) > 900:
            ys, xs = zip(*cells); best[list(ys), list(xs)] = True
    from PIL import ImageFilter
    near = Image.fromarray((best * 255).astype('uint8')).filter(ImageFilter.MaxFilter(5)).resize((a.shape[1], a.shape[0]), Image.NEAREST)
    return water & (np.array(near) > 0)

RAMP = [(0, (52, 124, 150)), (12, (43, 108, 138)), (30, (31, 86, 118)), (60, (23, 66, 98)), (110, (17, 50, 79)), (180, (13, 38, 63)), (400, (10, 28, 49))]
def paint(a, water, metres, relief, w, s, e, n):
    d = np.where(water, -a, 0.0); soft = np.array(Image.fromarray(d.astype('float32')).resize((d.shape[1], d.shape[0])))
    gy, gx = np.gradient(soft, metres); nx, ny = -gx * relief, -gy * relief      # depth grows downward, so the slope is flipped
    lx, ly, lz = -.5, -.62, .6; k = 1 / np.sqrt(nx * nx + ny * ny + 1); shade = np.clip((-nx * lx - ny * ly + lz) * k / lz, .45, 1.6)
    img = np.zeros(d.shape + (4,), 'uint8')
    for c in range(3): img[..., c] = np.clip(np.interp(d, [p[0] for p in RAMP], [p[1][c] for p in RAMP]) * (1 + (shade - 1) * .62), 0, 255)
    # The model stops short of Little Traverse Bay's east end (85.0 W): fade there instead of ending in a straight cut
    lon = np.linspace(w, e, d.shape[1])[None, :]; lat = np.degrees(2 * np.arctan(np.exp(np.linspace(my(n), my(s), d.shape[0]) / R)) - math.pi / 2)[:, None]
    fade = np.where((lon > -85.09) & (lon <= -84.99) & (lat > 45.3) & (lat < 45.46), np.clip((-85.002 - lon) / .085, 0, 1), 1)
    img[..., 3] = np.where(water, np.clip((d - 2) / 8, 0, 1) * 255 * fade, 0)
    return Image.fromarray(img)

meta = {}
for name, (w, s, e, n, px) in AREAS.items():
    a = fetch(name, w, s, e, n, px); water = lakes_only(a); metres = (mx(e) - mx(w)) / px * math.cos(math.radians((s + n) / 2))
    paint(a, water, metres, 9 if name == 'straits' else 22, w, s, e, n).save(os.path.join(out, name + '.webp'), quality=84, method=6)
    meta[name] = [w, s, e, n]; print(name, a.shape, round(-a[water].min()), 'm deepest', os.path.getsize(os.path.join(out, name + '.webp')) // 1024, 'KB')
    if name == 'lakes': wide = (a, water)
# Water grid for the route lines: 2 bits' worth in one character per cell: 0 land, 1 shallow or close to shore, 2 open water
a, water = wide; W, H = 850, round(850 * a.shape[0] / a.shape[1]); d = np.where(water, -a, 0)
f = np.array(Image.fromarray((water * 255).astype('uint8')).resize((W, H), Image.BOX)) / 255; dd = np.array(Image.fromarray(d.astype('float32')).resize((W, H), Image.BOX))
g = np.where(f < .5, 0, np.where((f < .97) | (dd < 9), 1, 2)).astype('uint8')
flat = np.concatenate([g.ravel(), np.zeros(-g.size % 4, 'uint8')]).reshape(-1, 4); packed = (flat[:, 0] | flat[:, 1] << 2 | flat[:, 2] << 4 | flat[:, 3] << 6).astype('uint8')
meta['grid'] = {'w': W, 'h': H, 'bits': base64.b64encode(packed.tobytes()).decode()}
json.dump(meta, open(os.path.join(out, 'water.json'), 'w'), separators=(',', ':')); print('grid', W, H, os.path.getsize(os.path.join(out, 'water.json')) // 1024, 'KB')
