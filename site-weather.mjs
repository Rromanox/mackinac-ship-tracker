// The sky as nearby airports report it (National Weather Service). The forecast fills in temperature and wind for the bridge itself.
const STATIONS = ['KMCD', 'KSJX', 'KPLN', 'KCIU'];   // Mackinac Island, Beaver Island, Pellston, Kinross: nearest first
const COVER = { CLR: 4, SKC: 4, FEW: 20, SCT: 45, BKN: 78, OVC: 100, VV: 100 };
let last = { at: 0, p: null };
async function station(id) {
  const r = await fetch(`https://api.weather.gov/stations/${id}/observations/latest`, { headers: { 'User-Agent': 'ship-page-weather', Accept: 'application/geo+json' }, signal: AbortSignal.timeout(6000) });
  if (!r.ok) throw new Error(r.status); return (await r.json()).properties;
}
export function blend(current, reports, now = Date.now()) {
  if (current.wind_direction_10m == null) current = { ...current, wind_direction_10m: reports.filter(o => o && now - Date.parse(o.timestamp) < 100 * 60e3 && o.windSpeed?.value > 0).map(o => o.windDirection?.value).find(Number.isFinite) ?? 0 };   // no direction given: the nearest airport's
  const fresh = reports.filter(o => o && now - Date.parse(o.timestamp) < 100 * 60e3), sky = fresh.map(o => Math.max(...(o.cloudLayers || []).map(l => COVER[l.amount] ?? -1), -1)).filter(v => v >= 0);
  if (!sky.length) return current;
  // One station can sit under its own cloud: the middle of the nearest three
  const near = sky.slice(0, 3).sort((a, b) => a - b), cloud = near.length === 2 ? (near[0] + near[1]) / 2 : near[near.length >> 1], c = { ...current, cloud_cover: cloud };
  // Rain, snow and fog only when one of the two nearest reports it
  const falling = fresh.slice(0, 2).flatMap(o => o.presentWeather || []), has = (...k) => falling.find(w => k.includes(w.weather)), step = (w, l, m, h) => w.intensity === 'light' ? l : w.intensity === 'heavy' ? h : m;
  const snow = has('snow', 'snow_grains', 'snow_pellets', 'ice_crystals'), rain = has('rain', 'drizzle', 'freezing_rain', 'freezing_drizzle'), thunder = has('thunderstorms'), fog = has('fog', 'freezing_fog');
  c.weather_code = thunder ? 95 : snow ? step(snow, 71, 73, 75) : rain ? step(rain, 61, 63, 65) : fog ? 45 : cloud < 12 ? 0 : cloud < 37 ? 1 : cloud < 70 ? 2 : 3;
  if (snow || rain || thunder) c.cloud_cover = Math.max(cloud, 90);
  const v = fresh.slice(0, 2).map(o => o.visibility?.value).find(Number.isFinite); if (v !== undefined) c.visibility = v >= 16000 ? Math.max(v, 19000) : v;
  if (c.weather_code === 45) { const low = fresh.slice(0, 2).filter(o => (o.presentWeather || []).some(w => /fog/.test(w.weather))).map(o => o.visibility?.value).filter(Number.isFinite); if (low.length) c.visibility = Math.min(...low); }   // how far one can see where the fog is
  return { ...c, sky_from: 'airports' };
}
export async function withRealSky(body) {
  const j = JSON.parse(body); if (!last.p || Date.now() - last.at > 5 * 60e3) last = { at: Date.now(), p: Promise.all(STATIONS.map(s => station(s).catch(() => null))) };
  j.current = blend(j.current, await last.p); return JSON.stringify(j);
}
