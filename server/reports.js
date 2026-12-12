// Validation and points for community reports.
import { HttpError, distanceM, parseCoord } from './util.js';
import { REPORTABLE_KINDS } from './osm.js';

export const ALLOWED = {
  audible: ['yes', 'no', 'locate', 'walk'],
  button: ['yes', 'no'],
  tactile: ['yes', 'no', 'incorrect'],
  vibration: ['yes', 'no'],
  kerb: ['lowered', 'flush', 'rolled', 'raised'],
  kind: REPORTABLE_KINDS,
};

export const ON_SITE_METRES = 60;
const DAY = 24 * 60 * 60 * 1000;

export const LIMITS = {
  dailyPoints: 150,
  dailyReports: 120,
  sameFieldCooldownMs: 7 * DAY,
  newCrossingDedupeMetres: 20,
};

const POINTS = { remote: 1, onSite: 3, unknownBonus: 2, newCrossing: 5 };

export function cleanName(raw) {
  const name = String(raw ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (name.length < 2 || name.length > 30 || !/^[\p{L}\p{N} ._'-]+$/u.test(name)) {
    throw new HttpError(400, 'Display name must be 2 to 30 characters: letters, numbers, spaces, and . _ \' -');
  }
  return name;
}

export function cleanText(raw, max) {
  if (raw == null || raw === '') return null;
  // Strip control characters; keep it plain text.
  const text = String(raw).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.slice(0, max);
}

// Pull and validate the optional answer fields from a request body.
export function readAnswers(body) {
  const answers = {};
  for (const [field, allowed] of Object.entries(ALLOWED)) {
    const v = body[field];
    if (v == null || v === '') continue;
    if (!allowed.includes(v)) throw new HttpError(400, `Invalid value for ${field}`);
    answers[field] = v;
  }
  return answers;
}

export function readDevicePosition(body) {
  if (body.deviceLat == null || body.deviceLon == null) return null;
  return {
    lat: parseCoord(body.deviceLat, -90, 90, 'deviceLat'),
    lon: parseCoord(body.deviceLon, -180, 180, 'deviceLon'),
  };
}

// Work out points for each answered field. Pure function over what the store tells us.
export function scoreReport({ store, userId, key, answers, osm, onSite, isNewCrossing }) {
  const awarded = {};
  let total = 0;
  const since = Date.now() - LIMITS.sameFieldCooldownMs;
  for (const field of Object.keys(answers)) {
    if (store.userReportedFieldSince(userId, key, field, since)) {
      awarded[field] = 0; // already reported this lately: no farming
      continue;
    }
    let pts = onSite ? POINTS.onSite : POINTS.remote;
    const knownBefore = (osm && osm[field] != null && !(field === 'kind' && ['unspecified', 'signal-node'].includes(osm[field]))) ||
      store.anyoneReportedField(key, field);
    if (!knownBefore) pts += POINTS.unknownBonus;
    awarded[field] = pts;
    total += pts;
  }
  if (isNewCrossing) total += POINTS.newCrossing;
  return { awarded, total };
}

export function nearEnough(a, b, metres) {
  return distanceM(a.lat, a.lon, b.lat, b.lon) <= metres;
}
