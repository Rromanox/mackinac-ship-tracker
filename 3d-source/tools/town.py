# Sharp aerial photos of Mackinaw City for the live map: USGS NAIP Plus (public domain, 60 cm), cut into 512 px tiles.
# The photo ends softly a little way out from the shore, so the map's own water takes over.  python tools/town.py
import io, json, math, os, sys, urllib.request, concurrent.futures as cf
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
HERE = os.path.dirname(os.path.abspath(__file__)); OUT = os.path.join(HERE, '..', 'pages', 'bed', 'town'); TMP = sys.argv[1]
W, S, E, N, Z, T = -84.756, 45.764, -84.708, 45.7915, 17, 512
API = 'https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer/exportImage'
R = 20037508.342789244; n = 2 ** Z; size = 2 * R / n
tx = lambda lon: (lon + 180) / 360 * n
ty = lambda lat: (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
x0, x1, y0, y1 = int(tx(W)) // 4 * 4, int(tx(E)) // 4 * 4 + 4, int(ty(N)) // 4 * 4, int(ty(S)) // 4 * 4 + 4   # whole z15 tiles
def chunk(cx, cy):
    f = os.path.join(TMP, f'c{cx}_{cy}.png')
    if not os.path.exists(f):
        b = f'{cx * size - R},{R - (cy + 4) * size},{(cx + 4) * size - R},{R - cy * size}'
        u = f'{API}?bbox={b}&bboxSR=3857&imageSR=3857&size=2048,2048&format=png24&interpolation=RSP_CubicConvolution&f=image'
        for k in range(4):
            try:
                d = urllib.request.urlopen(urllib.request.Request(u, headers={'User-Agent': 'Mozilla/5.0'}), timeout=60).read(); Image.open(io.BytesIO(d)).load(); open(f, 'wb').write(d); break
            except Exception as e: err = e
        else: raise err
    return cx, cy, Image.open(f).convert('RGB')
w, h = (x1 - x0) * T, (y1 - y0) * T; big = Image.new('RGB', (w, h)); print('tiles', x1 - x0, 'x', y1 - y0, 'picture', w, h)
with cf.ThreadPoolExecutor(6) as ex:
    for cx, cy, im in ex.map(lambda c: chunk(*c), [(cx, cy) for cx in range(x0, x1, 4) for cy in range(y0, y1, 4)]): big.paste(im, ((cx - x0) * T, (cy - y0) * T))
big = big.filter(ImageFilter.UnsharpMask(1.6, 70, 2))
# Where the photo shows: the land and a strip of shallows, softly ending, and softly at the edges of the box
k = 8; m = Image.new('L', (w // k, h // k), 128); d = ImageDraw.Draw(m); px = lambda p: ((tx(p['lon']) - x0) * T / k, (ty(p['lat']) - y0) * T / k)
for e in json.load(open(os.path.join(HERE, 'shore.json'), encoding='utf8'))['elements']:
    g = [p for p in (e.get('geometry') or []) if p]
    if len(g) > 1 and max(abs(a['lon'] - b['lon']) + abs(a['lat'] - b['lat']) for a, b in zip(g, g[1:])) < .05: d.line([px(p) for p in g], fill=255, width=2)
lake = px({'lon': -84.7105, 'lat': 45.789}); ImageDraw.floodfill(m, (int(lake[0]), int(lake[1])), 0); a = np.array(m); print('water share', (a == 0).mean().round(3))
land = Image.fromarray(np.where(a == 0, 0, 255).astype('uint8')); land = land.filter(ImageFilter.MaxFilter(15)).filter(ImageFilter.GaussianBlur(5))
box = Image.new('L', m.size, 0); p, q = px({'lon': W, 'lat': N}), px({'lon': E, 'lat': S}); ImageDraw.Draw(box).rectangle([p[0] + 22, -99, q[0], q[1] - 22], fill=255); box = box.filter(ImageFilter.GaussianBlur(9))
al = Image.fromarray((np.array(land, float) * np.array(box, float) / 255).astype('uint8')).resize((w, h), Image.BICUBIC); big.putalpha(al)
total = count = 0
for z in (17, 16, 15, 14):
    s = 2 ** (17 - z); im = big if s == 1 else big.resize((w // s, h // s), Image.LANCZOS)
    if z == 14: ox, oy = x0 % 8 * T // 8, y0 % 8 * T // 8; whole = Image.new('RGBA', (-(-(im.width + ox) // T) * T, -(-(im.height + oy) // T) * T)); whole.paste(im, (ox, oy)); im = whole
    for x in range(im.width // T):
        for y in range(im.height // T):
            t = im.crop((x * T, y * T, x * T + T, y * T + T))
            f = os.path.join(OUT, str(z), str(x0 // s + x), str(y0 // s + y) + '.webp'); os.makedirs(os.path.dirname(f), exist_ok=True); t.save(f, quality=74, method=5); total += os.path.getsize(f); count += 1
print(count, 'tiles', round(total / 1e6, 1), 'MB'); big.resize((w // 8, h // 8)).save(os.path.join(TMP, 'town.png'))
