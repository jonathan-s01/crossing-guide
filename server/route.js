// Walking routes (from a self-hosted OSRM) and finding crossings along them.
import { HttpError } from './util.js';

const R = 6371000;
const toRad = (d) => (d * Math.PI) / 180;

// Flat-earth metres relative to a reference latitude. Fine for a few kilometres.
function makeProjector(lat0) {
  const k = Math.cos(toRad(lat0));
  return (lat, lon) => ({ x: toRad(lon) * R * k, y: toRad(lat) * R });
}

export async function fetchWalkingRoute({ url, from, to, timeoutMs = 15_000 }) {
  const coords = `${from.lon.toFixed(6)},${from.lat.toFixed(6)};${to.lon.toFixed(6)},${to.lat.toFixed(6)}`;
  let data;
  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/route/v1/foot/${coords}?overview=full&geometries=geojson&steps=false`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    data = await res.json();
    if (!res.ok && data.code !== 'NoRoute') throw new Error(`router responded ${res.status}`);
  } catch (err) {
    console.error('Router error:', err.message);
    throw new HttpError(502, 'The walking route service is not available right now. Please try again in a moment.');
  }
  if (data.code === 'NoRoute' || !data.routes?.length) {
    throw new HttpError(404, 'No walking route was found between those two places.');
  }
  const r = data.routes[0];
  return {
    distanceM: Math.round(r.distance),
    durationS: Math.round(r.duration),
    line: r.geometry.coordinates.map(([lon, lat]) => ({ lat, lon })), // [{lat, lon}]
  };
}

// Douglas-Peucker with a tolerance in metres; keeps the shape within that tolerance.
export function simplify(line, toleranceM) {
  if (line.length <= 2) return line;
  const proj = makeProjector(line[0].lat);
  const pts = line.map((p) => proj(p.lat, p.lon));
  const keep = new Array(line.length).fill(false);
  keep[0] = keep[line.length - 1] = true;
  const stack = [[0, line.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let worst = -1;
    let worstD = 0;
    for (let i = a + 1; i < b; i += 1) {
      const d = segDistance(pts[i], pts[a], pts[b]).d;
      if (d > worstD) { worstD = d; worst = i; }
    }
    if (worst !== -1 && worstD > toleranceM) {
      keep[worst] = true;
      stack.push([a, worst], [worst, b]);
    }
  }
  return line.filter((_, i) => keep[i]);
}

function segDistance(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  const cx = a.x + t * dx;
  const cy = a.y + t * dy;
  return { d: Math.hypot(p.x - cx, p.y - cy), t, len: Math.sqrt(len2) };
}

// Overpass "around" expression following a line (keeps the query small).
export function aroundLine(line, bufferM) {
  let tol = 4;
  let pts = simplify(line, tol);
  while (pts.length > 150 && tol < 40) { tol *= 1.5; pts = simplify(line, tol); }
  const coords = pts.map((p) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`).join(',');
  return `(around:${bufferM},${coords})`;
}

// Where along the route (metres from the start) and how far to the side each item is.
export function placeAlongRoute(line, items) {
  const proj = makeProjector(line[0].lat);
  const pts = line.map((p) => proj(p.lat, p.lon));
  const cum = [0];
  for (let i = 1; i < pts.length; i += 1) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  return items.map((item) => {
    const p = proj(item.lat, item.lon);
    let best = { d: Infinity, along: 0 };
    for (let i = 1; i < pts.length; i += 1) {
      const s = segDistance(p, pts[i - 1], pts[i]);
      if (s.d < best.d) best = { d: s.d, along: cum[i - 1] + s.t * s.len };
    }
    return { item, alongM: Math.round(best.along), offM: Math.round(best.d) };
  });
}
