// Importing city open data into the database, by hand (cli.js) or on a timer inside the server.
import { SOURCE_BY_ID } from './sources.js';

const DAY = 24 * 60 * 60 * 1000;
const TYPES = new Set(['signal', 'beacon', 'ramp']);
const ALLOWED = {
  audible: ['yes', 'no', 'locate', 'walk'],
  button: ['yes', 'no'],
  vibration: ['yes', 'no'],
  tactile: ['yes', 'no', 'incorrect'],
  kerb: ['lowered', 'flush', 'rolled', 'raised'],
};

// Keep only well-formed features; drop anything with a value outside the app's vocabulary.
export function cleanFeatures(features) {
  const out = [];
  const latest = Date.now() + DAY;
  for (const f of features) {
    if (!f || !TYPES.has(f.type)) continue;
    if (!Number.isFinite(f.lat) || !Number.isFinite(f.lon) || Math.abs(f.lat) > 90 || Math.abs(f.lon) > 180) continue;
    if (f.lat === 0 && f.lon === 0) continue;
    const extId = String(f.extId ?? '').slice(0, 60);
    if (!extId) continue;
    const clean = {
      extId, lat: f.lat, lon: f.lon, type: f.type,
      scope: f.type === 'ramp' ? null : f.scope === 'device' ? 'device' : 'intersection',
      label: f.label ? String(f.label).slice(0, 120) : null,
      detail: f.detail ? String(f.detail).slice(0, 200) : null,
      // A date in the future is a typing mistake, and would make the row beat every newer report.
      observedAt: Number.isFinite(f.observedAt) && f.observedAt <= latest ? f.observedAt : null,
    };
    let any = false;
    for (const [k, allowed] of Object.entries(ALLOWED)) {
      clean[k] = allowed.includes(f[k]) ? f[k] : null;
      if (clean[k]) any = true;
    }
    if (any) out.push(clean);
  }
  return out;
}

export async function importSource(store, id, ctx) {
  const source = SOURCE_BY_ID.get(id);
  if (!source) throw new Error(`Unknown city source ${id}`);
  try {
    const { features, dataDate } = await source.load(ctx);
    const clean = cleanFeatures(features || []);
    if (clean.length === 0) throw new Error('The download had no usable rows');
    // A sudden large drop usually means a broken download, not a city removing half its signals.
    const before = store.citySourceStatus().get(id);
    if (before?.rows > 100 && clean.length < before.rows * 0.5 && !ctx.force) {
      throw new Error(`Only ${clean.length} usable rows, down from ${before.rows}. Kept the old data. Run the import with --force if this is right.`);
    }
    const rows = store.replaceCityFeatures(id, clean, dataDate);
    return { id, ok: true, rows, skipped: (features?.length || 0) - clean.length };
  } catch (err) {
    store.recordCityFailure(id, err.message);
    return { id, ok: false, error: err.message };
  }
}

// Import the given sources one after another. Only those older than their refresh interval,
// unless force is set. Returns one result per source attempted.
export async function importSources(store, ids, ctx, { force = false, log = () => {} } = {}) {
  const status = store.citySourceStatus();
  const results = [];
  for (const id of ids) {
    const source = SOURCE_BY_ID.get(id);
    const st = status.get(id);
    const now = Date.now();
    if (!force && st) {
      if (st.importedAt && now - st.importedAt < source.refreshDays * DAY) continue;
      // After a failure, wait a day before trying again.
      if (st.lastError && st.lastAttempt && now - st.lastAttempt < DAY) continue;
    }
    log(`City data: importing ${id}`);
    const r = await importSource(store, id, { ...ctx, force });
    log(r.ok ? `City data: ${id} has ${r.rows} rows` : `City data: ${id} failed: ${r.error}`);
    results.push(r);
  }
  return results;
}

// Check for due sources shortly after start, then every few hours.
export function startCityUpdater(store, ids, ctx, { firstDelayMs = 60_000, everyMs = 6 * 3600_000, log = console.log } = {}) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await importSources(store, ids, ctx, { log });
    } catch (err) {
      log(`City data update failed: ${err.message}`);
    } finally {
      running = false;
    }
  };
  const first = setTimeout(run, firstDelayMs);
  const timer = setInterval(run, everyMs);
  first.unref();
  timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}
