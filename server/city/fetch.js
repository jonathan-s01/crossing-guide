// Downloading open data: Socrata, ArcGIS, Opendatasoft, plain files. No dependencies.

const MAX_BYTES = 300 * 1024 * 1024;

export async function getResponse(url, ctx) {
  const res = await ctx.fetch(url, {
    headers: { 'User-Agent': ctx.userAgent, Accept: 'application/json, text/csv, */*' },
    signal: AbortSignal.timeout(ctx.timeoutMs ?? 180_000),
  });
  if (!res.ok) throw new Error(`${new URL(url).host} responded ${res.status}`);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_BYTES) throw new Error(`Download too large (${len} bytes)`);
  return res;
}

export async function getText(url, ctx) {
  const res = await getResponse(url, ctx);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error('Download too large');
  return { text, lastModified: dateOf(res.headers.get('last-modified')) };
}

export async function getJson(url, ctx) {
  const { text, lastModified } = await getText(url, ctx);
  try {
    return { json: JSON.parse(text), lastModified };
  } catch {
    throw new Error(`${new URL(url).host} sent something that is not JSON: ${text.slice(0, 120)}`);
  }
}

// Socrata (data.cityofnewyork.us, data.sfgov.org, data.calgary.ca). Pages through all rows.
export async function socrata({ host, id, select, where, pageSize = 50_000 }, ctx) {
  const rows = [];
  for (let offset = 0; offset < 5_000_000; offset += pageSize) {
    const q = new URLSearchParams({ $select: select, $order: ':id', $limit: String(pageSize), $offset: String(offset) });
    if (where) q.set('$where', where);
    const { json } = await getJson(`https://${host}/resource/${id}.json?${q}`, ctx);
    if (!Array.isArray(json)) throw new Error(`Unexpected answer from ${host}`);
    rows.push(...json);
    if (json.length < pageSize) break;
  }
  let dataDate = null;
  try {
    const { json } = await getJson(`https://${host}/api/views/${id}.json`, ctx);
    if (json.rowsUpdatedAt) dataDate = json.rowsUpdatedAt * 1000;
  } catch { /* the date is nice to have */ }
  return { rows, dataDate };
}

// ArcGIS REST layer (MapServer or FeatureServer). Returns GeoJSON features in WGS84.
export async function arcgis({ url, where = '1=1', outFields = '*' }, ctx) {
  const { json: info } = await getJson(`${url}?f=json`, ctx);
  const oid = info.objectIdField || info.fields?.find((f) => f.type === 'esriFieldTypeOID')?.name || 'OBJECTID';
  const pageSize = Math.min(Number(info.maxRecordCount) || 1000, 2000);
  const features = [];
  for (let page = 0; page < 2000; page += 1) {
    const q = new URLSearchParams({
      where, outFields, outSR: '4326', f: 'geojson', orderByFields: oid,
      resultOffset: String(page * pageSize), resultRecordCount: String(pageSize),
    });
    const { json } = await getJson(`${url}/query?${q}`, ctx);
    if (json.error) throw new Error(`ArcGIS error: ${json.error.message || JSON.stringify(json.error)}`);
    const got = Array.isArray(json.features) ? json.features : [];
    features.push(...got);
    const more = json.exceededTransferLimit || json.properties?.exceededTransferLimit;
    if (got.length === 0 || (!more && got.length < pageSize)) break;
  }
  const dataDate = info.editingInfo?.dataLastEditDate || info.editingInfo?.lastEditDate || null;
  return { features, dataDate };
}

// Opendatasoft portals (Toulouse, Paris).
export async function opendatasoft({ base, id }, ctx) {
  const { json: rows } = await getJson(`${base}/api/explore/v2.1/catalog/datasets/${id}/exports/json`, ctx);
  if (!Array.isArray(rows)) throw new Error(`Unexpected answer from ${base}`);
  let dataDate = null;
  try {
    const { json } = await getJson(`${base}/api/explore/v2.1/catalog/datasets/${id}`, ctx);
    const m = json.metas?.default || {};
    dataDate = dateOf(m.data_processed) || dateOf(m.modified);
  } catch { /* optional */ }
  return { rows, dataDate };
}

// Minimal CSV reader: quoted fields, doubled quotes, CRLF. Returns objects keyed by header.
export function parseCsv(text, sep = ',') {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const [head, ...body] = rows;
  if (!head) return [];
  const keys = head.map((k) => k.trim());
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, r[i] ?? ''])));
}

// ---- value helpers shared by the source definitions ----

// Accepts ISO strings, HTTP dates, epoch milliseconds, dd/mm/yyyy. Returns ms or null.
export function dateOf(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : null;
  const s = String(v).trim();
  const dmy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (dmy) return Date.UTC(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]));
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return null;
  // Placeholder dates like 1899-12-30 mean "not recorded".
  return t < Date.UTC(1950, 0, 1) ? null : t;
}

export function yearOf(y) {
  const n = Number(y);
  return Number.isInteger(n) && n > 1950 && n < 2200 ? Date.UTC(n, 6, 1) : null;
}

export function num(v) {
  if (v == null || v === '') return NaN;
  return typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
}

const KEEP_UPPER = new Set(['N', 'S', 'E', 'W', 'NE', 'NW', 'SE', 'SW', 'NB', 'SB', 'EB', 'WB', 'US', 'FDR']);

// "15TH AVE NE" -> "15th Ave NE". Leaves mixed-case text alone.
export function tidy(s) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  if (t !== t.toUpperCase()) return t;
  return t
    .toLowerCase()
    .replace(/(^|[^\p{L}\p{N}'])(\p{L})/gu, (m, pre, c) => pre + c.toUpperCase())
    .replace(/\b[\p{L}]{1,3}\b/gu, (w) => (KEEP_UPPER.has(w.toUpperCase()) ? w.toUpperCase() : w))
    .replace(/(?<=\S) (And|De|Del|La|Las|Los|El|Du|Des|Le|Les|Et|Of|The)(?= )/g, (m, w) => ` ${w.toLowerCase()}`);
}

export function joinStreets(...names) {
  const parts = names.map(tidy).filter(Boolean);
  return [...new Set(parts)].join(' and ');
}
