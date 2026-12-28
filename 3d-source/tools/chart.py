# Builds the chart of the Straits behind the ships on the public pages (pages/bed/chart.webp) from the live map's own pictures.
# It covers 85.62 W to 83.835 W and 45.60 N to 46.02 N; straits.js places the ships with the same numbers.   Run:  python tools/chart.py
import math, os
import numpy as np
from PIL import Image, ImageFilter
bed = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'pages', 'bed')
W, S, E, N = -85.95, 45.25, -83.45, 46.2; w, s, e, n = -85.62, 45.60, -83.835, 46.02
my = lambda a: math.log(math.tan(math.pi / 4 + math.radians(a) / 2))
land = Image.open(f'{bed}/land-straits.webp').convert('RGB'); water = Image.open(f'{bed}/straits.webp').convert('RGBA').resize(land.size)
px, py = land.size; X = lambda o: (o - W) / (E - W) * px; Y = lambda a: (my(N) - my(a)) / (my(N) - my(S)) * py
base = Image.new('RGB', land.size, (45, 112, 137)); a = water.getchannel('A')
wet = a.point(lambda v: 255 if v > 0 else 0)
full = Image.composite(base, land, wet.filter(ImageFilter.GaussianBlur(.8))); full.paste(water.convert('RGB'), (0, 0), a)
c = full.crop((round(X(w)), round(Y(n)), round(X(e)), round(Y(s)))); print(c.size)
c.save(f'{bed}/chart.webp', quality=84, method=6); print(os.path.getsize(f'{bed}/chart.webp') // 1024, 'KB'); c.save(os.environ.get('OUT', 'chart.png'))
