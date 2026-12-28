// OpenStreetMap access: Overpass query, tag interpretation, street naming.
import { distanceM } from './util.js';

export const KIND_LABELS = {
  signals: 'signal-controlled crossing',
  zebra: 'zebra crossing (marked, no signals)',
  marked: 'marked crossing (no signals)',
  flashing: 'crossing with flashing lights',
  unmarked: 'unmarked crossing',
  'signal-node': 'traffic signals (no pedestrian crossing mapped)',
  unspecified: 'crossing (type not mapped)',
};

// Kinds people can pick when reporting.
export const REPORTABLE_KINDS = ['signals', 'zebra', 'marked', 'flashing', 'unmarked'];
// Kinds that mean "OSM does not really say what this is".
export const WEAK_KINDS = new Set(['signal-node', 'unspecified']);

const SIGNAL_CROSSINGS = new Set(['traffic_signals', 'pelican', 'toucan', 'puffin', 'pegasus']);

const ROAD_REGEX =
  '^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|' +
  'motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$';

export function kindOf(tags) {
  const c = tags.crossing;
  if (SIGNAL_CROSSINGS.has(c) || tags['crossing:signals'] === 'yes') return 'signals';
  if (tags.highway === 'traffic_signals') return 'signal-node';
  if (c === 'zebra' || tags.crossing_ref === 'zebra') return 'zebra';
  if (tags.flashing_lights && tags.flashing_lights !== 'no') return 'flashing';
  if (c === 'marked' || c === 'uncontrolled') return 'marked';
  if (c === 'unmarked') return 'unmarked';
  return 'unspecified';
}

function norm(value, allowed) {
  if (value == null) return null;
  const v = String(value).toLowerCase();
  return allowed.includes(v) ? v : null;
}

// Turn raw OSM tags into the small set of facts this app cares about.
// null always means "not mapped", never "no".
export function interpret(tags = {}) {
  return {
    kind: kindOf(tags),
    audible: norm(tags['traffic_signals:sound'], ['yes', 'no', 'locate', 'walk']),
    button: norm(tags.button_operated, ['yes', 'no']),
    tactile: norm(tags.tactile_paving, ['yes', 'no', 'incorrect']),
    vibration: norm(tags['traffic_signals:vibration'], ['yes', 'no']),
    kerb: norm(tags.kerb, ['lowered', 'flush', 'rolled', 'raised']),
  };
}

export function buildQuery(lat, lon, radius) {
  return buildQueryAround(`(around:${Math.round(radius)},${lat.toFixed(5)},${lon.toFixed(5)})`);
}

export function buildQueryAround(around) {
  return (
    `[out:json][timeout:25];(` +
    `node${around}[highway=crossing];` +
    `node${around}[highway=traffic_signals];` +
    `)->.c;` +
    `way(bn.c)[highway~"${ROAD_REGEX}"][name]->.w;` +
    `.c out meta;` +
    `.w out body;`
  );
}

// Convert an Overpass response into crossing items (no distances yet).
export function parseOverpass(data) {
  const elements = Array.isArray(data?.elements) ? data.elements : [];
  const nodes = elements.filter((e) => e.type === 'node' && Number.isFinite(e.lat) && Number.isFinite(e.lon));
  const ways = elements.filter((e) => e.type === 'way' && e.tags?.name && Array.isArray(e.nodes));

  const streetsByNode = new Map();
  const nodeIds = new Set(nodes.map((n) => n.id));
  for (const way of ways) {
    for (const id of way.nodes) {
      if (!nodeIds.has(id)) continue;
      if (!streetsByNode.has(id)) streetsByNode.set(id, []);
      const list = streetsByNode.get(id);
      if (!list.includes(way.tags.name)) list.push(way.tags.name);
    }
  }

  const items = nodes.map((n) => {
    const osm = interpret(n.tags);
    return {
      key: `osm:node:${n.id}`,
      osmId: n.id,
      lat: n.lat,
      lon: n.lon,
      osm,
      streets: streetsByNode.get(n.id) || [],
      ts: n.timestamp ? Date.parse(n.timestamp) || 0 : 0,
    };
  });

  return dedupeSignalNodes(items);
}

// Plain traffic_signals nodes are often one-per-approach and duplicate real crossings.
// Drop those near a proper crossing, and collapse clusters to one.
function dedupeSignalNodes(items) {
  const crossings = items.filter((i) => i.osm.kind !== 'signal-node');
  const signals = items.filter((i) => i.osm.kind === 'signal-node');
  const keptSignals = [];
  for (const s of signals) {
    const nearCrossing = crossings.some((c) => distanceM(s.lat, s.lon, c.lat, c.lon) < 30);
    const nearKept = keptSignals.some((k) => distanceM(s.lat, s.lon, k.lat, k.lon) < 30);
    if (!nearCrossing && !nearKept) keptSignals.push(s);
  }
  return [...crossings, ...keptSignals];
}

export function labelFor(streets) {
  if (!streets || streets.length === 0) return 'Unnamed street';
  return streets.slice(0, 3).join(' and ');
}

// Query Overpass, trying each mirror in turn.
// A server may hold only one region (such as a private copy of Alberta), and answers "nothing here"
// for anywhere else. So an empty answer counts only when a second server agrees, or when it is
// the only server there is.
export async function fetchCrossings({ urls, lat, lon, radius, around = null, userAgent, timeoutMs = 30_000, retryDelayMs = 3000, rounds = 2 }) {
  const body = new URLSearchParams({ data: around ? buildQueryAround(around) : buildQuery(lat, lon, radius) });
  let lastError;
  const empty = new Set();
  for (let round = 0; round < rounds; round += 1) {
    if (round > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
    for (const url of urls) {
      if (empty.has(url)) continue;
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'User-Agent': userAgent, 'Content-Type': 'application/x-www-form-urlencoded' },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) throw new Error(`Overpass responded ${res.status}`);
        const text = await res.text();
        let data;
        try {
          data = JSON.parse(text);
        } catch {
          throw new Error('Overpass sent a non-JSON answer (server error): ' + text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 160));
        }
        // Overpass can stop early and still send what it had found. A partial list would look complete, so refuse it.
        if (data.remark && /error|timed out|out of memory/i.test(data.remark)) {
          throw new Error(`Overpass remark: ${data.remark}`);
        }
        const items = parseOverpass(data);
        if (items.length) return items;
        empty.add(url);
        if (empty.size >= Math.min(2, new Set(urls).size)) return [];
      } catch (err) {
        lastError = err;
      }
    }
  }
  throw lastError || new Error('No Overpass endpoint configured');
}
