// Attach city points to the crossings found on the map, and turn the rest into crossings of their own.
import { distanceM } from '../util.js';

// How far a city point may be from a crossing node and still describe it.
export const RADIUS = { intersection: 40, device: 20, ramp: 20 };
const CLUSTER_M = 30;

// Which mapped crossing kinds each kind of city point can describe.
const KINDS_FOR = {
  signal: new Set(['signals', 'signal-node', 'unspecified']),
  beacon: new Set(['flashing', 'marked', 'zebra', 'unspecified']),
};
const SIGNAL_FIELDS = ['audible', 'button', 'vibration', 'tactile'];
// Worst first: one corner without a ramp matters more than three with one.
const KERB_ORDER = ['raised', 'rolled', 'lowered', 'flush'];
const TACTILE_ORDER = ['no', 'incorrect', 'yes'];

function kindOfItem(item) {
  return item.osm?.kind || item.cityKind || 'unspecified';
}

// meta: Map(sourceId -> { name, dataDate, dateMeaning })
function factFrom(row, value, meta, detail) {
  const m = meta.get(row.source) || {};
  const at = row.observed_at ?? m.dataDate ?? null;
  return {
    value, sourceId: row.source, name: m.name || row.source, at, wide: row.scope === 'intersection',
    atMeaning: row.observed_at != null ? m.dateMeaning : 'updated', detail: detail ?? row.detail ?? null,
  };
}

// Keep, per crossing and field, the newest fact; within one source, the nearest point.
function propose(facts, key, field, fact, dist) {
  let byField = facts.get(key);
  if (!byField) facts.set(key, (byField = {}));
  const cur = byField[field];
  if (!cur) { byField[field] = { ...fact, _d: dist }; return; }
  if (cur.sourceId === fact.sourceId ? dist < cur._d : (fact.at || 0) > (cur.at || 0)) {
    byField[field] = { ...fact, _d: dist };
  }
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/**
 * items: crossings from OpenStreetMap and community (need key, lat, lon, osm.kind).
 * rows: city_features rows in the area. meta: source info.
 * Returns { facts: Map(key -> { field: fact }), extra: new crossing items for unmatched city signals }.
 */
export function matchCity(items, rows, meta) {
  const facts = new Map();
  const extra = [];
  const signals = rows.filter((r) => r.type === 'signal' || r.type === 'beacon');
  const ramps = rows.filter((r) => r.type === 'ramp');

  // 1. Signals and beacons onto mapped crossings.
  const unmatched = [];
  for (const row of signals) {
    const radius = RADIUS[row.scope] || RADIUS.intersection;
    let cands = [];
    for (const item of items) {
      if (!KINDS_FOR[row.type].has(kindOfItem(item))) continue;
      const d = distanceM(row.lat, row.lon, item.lat, item.lon);
      if (d <= radius) cands.push({ item, d });
    }
    if (!cands.length) { unmatched.push(row); continue; }
    if (row.scope === 'device') cands = [cands.reduce((a, b) => (b.d < a.d ? b : a))];
    for (const { item, d } of cands) {
      for (const f of SIGNAL_FIELDS) if (row[f]) propose(facts, item.key, f, factFrom(row, row[f], meta), d);
    }
  }

  // 2. Unmatched signals become crossings of their own, one per cluster per source.
  const clusters = [];
  for (const row of unmatched) {
    const c = clusters.find((k) => k.source === row.source && k.type === row.type &&
      distanceM(row.lat, row.lon, k.lat, k.lon) <= CLUSTER_M);
    if (c) c.rows.push(row);
    else clusters.push({ source: row.source, type: row.type, lat: row.lat, lon: row.lon, rows: [row] });
  }
  for (const c of clusters) {
    // Key from the lowest id in the cluster, so it stays the same from one search to the next.
    const first = c.rows.reduce((a, b) => (String(b.ext_id) < String(a.ext_id) ? b : a));
    const key = `city:${c.source}:${first.ext_id}`;
    const label = c.rows.map((r) => r.label).find(Boolean) ||
      `Signal location from ${meta.get(c.source)?.name || 'city data'}, no street name given`;
    extra.push({
      key, lat: first.lat, lon: first.lon, osm: null, streets: [label], label, ts: 0,
      cityKind: c.type === 'beacon' ? 'flashing' : 'signals', citySource: c.source,
    });
    for (const row of c.rows) {
      const d = distanceM(row.lat, row.lon, first.lat, first.lon);
      for (const f of SIGNAL_FIELDS) if (row[f]) propose(facts, key, f, factFrom(row, row[f], meta), d);
    }
  }

  // 3. Curb ramps onto every crossing within reach (mapped or city-only), worst case per source.
  const all = [...items, ...extra];
  const perCrossing = new Map(); // key -> Map(source -> rows)
  for (const row of ramps) {
    for (const item of all) {
      if (distanceM(row.lat, row.lon, item.lat, item.lon) > RADIUS.ramp) continue;
      if (!perCrossing.has(item.key)) perCrossing.set(item.key, new Map());
      const bySource = perCrossing.get(item.key);
      if (!bySource.has(row.source)) bySource.set(row.source, []);
      bySource.get(row.source).push(row);
    }
  }
  for (const [key, bySource] of perCrossing) {
    for (const list of bySource.values()) {
      const kerbs = list.map((r) => r.kerb).filter(Boolean);
      // The date must belong to a corner that says this, not to a newer corner that says something else.
      const newestWith = (field, value) => list.filter((r) => r[field] === value)
        .reduce((a, b) => ((b.observed_at || 0) > (a.observed_at || 0) ? b : a));
      if (kerbs.length) {
        const worst = KERB_ORDER.find((k) => kerbs.includes(k));
        const without = kerbs.filter((k) => k === 'raised').length;
        const withRamp = kerbs.length - without;
        let detail = `${plural(withRamp, 'curb ramp')} recorded near this crossing`;
        if (without) detail += `, and ${plural(without, 'corner')} recorded without one`;
        propose(facts, key, 'kerb', factFrom(newestWith('kerb', worst), worst, meta, `${detail}.`), 0);
      }
      const tact = list.map((r) => r.tactile).filter(Boolean);
      if (tact.length) {
        const worst = TACTILE_ORDER.find((t) => tact.includes(t));
        const yes = tact.filter((t) => t === 'yes').length;
        const detail = `${yes} of ${plural(tact.length, 'recorded curb ramp')} near this crossing ${yes === 1 ? 'has' : 'have'} tactile paving.`;
        propose(facts, key, 'tactile', factFrom(newestWith('tactile', worst), worst, meta, detail), 0);
      }
    }
  }

  for (const byField of facts.values()) for (const f of Object.values(byField)) delete f._d;
  return { facts, extra };
}
