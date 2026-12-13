// Merging OpenStreetMap facts with community reports into what the client shows.
import { distanceM, bearingDeg, compass } from './util.js';
import { KIND_LABELS, WEAK_KINDS, labelFor } from './osm.js';
import { REPORT_FIELDS } from './db.js';

// Group raw report rows (newest first) per crossing key.
// Each user's most recent value for a field is what counts.
export function aggregateReports(rows) {
  const byKey = new Map();
  for (const row of rows) {
    let entry = byKey.get(row.key);
    if (!entry) {
      entry = { fields: {}, notes: [], reports: 0, label: null, lat: row.lat, lon: row.lon, _users: {} };
      byKey.set(row.key, entry);
    }
    entry.reports += 1;
    if (row.label) entry.label = row.label; // rows are newest first, so the oldest label wins
    for (const f of REPORT_FIELDS) {
      if (row[f] == null) continue;
      const users = (entry._users[f] ||= new Map());
      if (!entry.fields[f]) entry.fields[f] = { value: row[f], lastAt: row.created_at, count: 0 };
      if (!users.has(row.user_id)) users.set(row.user_id, row[f]);
    }
    if (row.note && entry.notes.length < 3) entry.notes.push({ text: row.note, at: row.created_at });
  }
  for (const entry of byKey.values()) {
    for (const f of Object.keys(entry.fields)) {
      const latest = entry.fields[f].value;
      entry.fields[f].count = [...entry._users[f].values()].filter((v) => v === latest).length;
    }
    delete entry._users;
  }
  return byKey;
}

// Combine what OpenStreetMap, the city and the community say about one field.
// The newest wins; on a tie, a community report beats city data beats OpenStreetMap.
// A city record that covers a whole intersection ("wide") never overrides what OpenStreetMap
// says about one particular crossing there: the more specific fact wins.
// Disagreements are flagged so the client can say so out loud.
const RANK = { osm: 0, city: 1, community: 2 };

function describe(c) {
  if (c.source === 'community') return { source: 'community', value: c.value, count: c.count, lastAt: c.lastAt };
  if (c.source === 'city') return { source: 'city', value: c.value, name: c.name, at: c.at, atMeaning: c.atMeaning, wide: !!c.wide, detail: c.detail || null };
  return { source: 'osm', value: c.value };
}

export function mergeField(osmValue, osmTs, comm, city = null) {
  const cands = [];
  if (osmValue != null) cands.push({ source: 'osm', value: osmValue, ts: osmTs || 0 });
  if (city) {
    const ts = city.wide && osmValue != null ? Math.min(city.at || 0, (osmTs || 0) - 1) : city.at || 0;
    cands.push({ ...city, source: 'city', ts });
  }
  if (comm) cands.push({ source: 'community', value: comm.value, ts: comm.lastAt || 0, count: comm.count, lastAt: comm.lastAt });
  if (!cands.length) return { value: null, source: 'none', sources: [], conflict: false };

  const winner = cands.reduce((a, b) => (b.ts > a.ts || (b.ts === a.ts && RANK[b.source] > RANK[a.source]) ? b : a));
  const agree = cands.filter((c) => c.value === winner.value);
  const disagree = cands.filter((c) => c.value !== winner.value).sort((a, b) => b.ts - a.ts);
  const sources = agree.map((c) => c.source);

  const out = {
    value: winner.value,
    source: sources.length === 1 ? winner.source : sources.length === 2 && !sources.includes('city') ? 'both' : 'several',
    sources,
    conflict: disagree.length > 0,
  };
  const c = agree.find((x) => x.source === 'community');
  if (c) { out.count = c.count; out.lastAt = c.lastAt; }
  const k = agree.find((x) => x.source === 'city');
  if (k) out.city = { name: k.name, at: k.at, atMeaning: k.atMeaning, detail: k.detail || null, wide: !!k.wide };
  if (disagree.length) {
    out.other = describe(disagree[0]);
    if (disagree.length > 1) out.others = disagree.map(describe);
  }
  return out;
}

export function buildCrossing(item, community, center, cityFacts = null) {
  const comm = community?.get(item.key) || null;
  const city = cityFacts?.get(item.key) || {};
  const osm = item.osm || {};
  const fields = {};
  for (const f of ['audible', 'button', 'tactile', 'vibration', 'kerb']) {
    fields[f] = mergeField(osm[f] ?? null, item.ts || 0, comm?.fields[f], city[f] || null);
  }
  const osmKind = osm.kind && !WEAK_KINDS.has(osm.kind) ? osm.kind : null;
  const kindMerged = mergeField(osmKind, item.ts || 0, comm?.fields.kind);
  const kind = kindMerged.value || osm.kind || item.cityKind || 'unspecified';

  const streets = item.streets?.length ? item.streets : item.label ? [item.label] : [];
  const dist = distanceM(center.lat, center.lon, item.lat, item.lon);
  const bearing = bearingDeg(center.lat, center.lon, item.lat, item.lon);

  return {
    key: item.key,
    lat: item.lat,
    lon: item.lon,
    label: labelFor(streets),
    kind,
    kindLabel: KIND_LABELS[kind] || KIND_LABELS.unspecified,
    distanceM: Math.round(dist),
    direction: dist < 15 ? 'here' : compass(bearing),
    fields,
    reports: comm?.reports || 0,
    notes: comm?.notes || [],
    osmUrl: item.osmId ? `https://www.openstreetmap.org/node/${item.osmId}` : null,
    citySource: item.citySource || null,
  };
}

// Crossings that exist only because someone added them (not on OpenStreetMap).
export function communityOnlyItems(community, seenKeys, center, radius) {
  const items = [];
  for (const [key, entry] of community) {
    if (!key.startsWith('loc:') || seenKeys.has(key)) continue;
    if (distanceM(center.lat, center.lon, entry.lat, entry.lon) > radius) continue;
    items.push({
      key, lat: entry.lat, lon: entry.lon, osm: null, streets: [], label: entry.label || 'Added crossing', ts: 0,
    });
  }
  return items;
}

export function summarize(crossings) {
  const s = { total: crossings.length, audibleYes: 0, audibleNo: 0, audiblePartial: 0, audibleUnknown: 0 };
  for (const c of crossings) {
    const v = c.fields.audible.value;
    if (v === 'yes') s.audibleYes += 1;
    else if (v === 'no') s.audibleNo += 1;
    else if (v === 'locate' || v === 'walk') s.audiblePartial += 1;
    else s.audibleUnknown += 1;
  }
  return s;
}
