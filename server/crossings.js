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

// Combine one OSM value with one community value. The newer of the two wins;
// a disagreement is flagged so the client can say so out loud.
export function mergeField(osmValue, osmTs, comm) {
  if (osmValue == null && !comm) {
    return { value: null, source: 'none', conflict: false };
  }
  if (osmValue == null) {
    return { value: comm.value, source: 'community', count: comm.count, lastAt: comm.lastAt, conflict: false };
  }
  if (!comm) {
    return { value: osmValue, source: 'osm', conflict: false };
  }
  if (comm.value === osmValue) {
    return { value: osmValue, source: 'both', count: comm.count, lastAt: comm.lastAt, conflict: false };
  }
  const communityNewer = comm.lastAt > osmTs;
  return communityNewer
    ? {
        value: comm.value, source: 'community', count: comm.count, lastAt: comm.lastAt,
        conflict: true, other: { source: 'osm', value: osmValue },
      }
    : {
        value: osmValue, source: 'osm', conflict: true,
        other: { source: 'community', value: comm.value, count: comm.count, lastAt: comm.lastAt },
      };
}

export function buildCrossing(item, community, center) {
  const comm = community?.get(item.key) || null;
  const osm = item.osm || {};
  const fields = {};
  for (const f of ['audible', 'button', 'tactile', 'vibration', 'kerb']) {
    fields[f] = mergeField(osm[f] ?? null, item.ts || 0, comm?.fields[f]);
  }
  const osmKind = osm.kind && !WEAK_KINDS.has(osm.kind) ? osm.kind : null;
  const kindMerged = mergeField(osmKind, item.ts || 0, comm?.fields.kind);
  const kind = kindMerged.value || osm.kind || 'unspecified';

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
