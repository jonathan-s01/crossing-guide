// SQLite storage (built-in node:sqlite, no native dependencies).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export const REPORT_FIELDS = ['audible', 'button', 'tactile', 'vibration', 'kerb', 'kind'];

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS known_crossings (
  key TEXT PRIMARY KEY,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  label TEXT NOT NULL,
  osm_json TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS known_pos ON known_crossings(lat, lon);

CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  key TEXT NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  label TEXT,
  audible TEXT,
  button TEXT,
  tactile TEXT,
  vibration TEXT,
  kerb TEXT,
  kind TEXT,
  note TEXT,
  on_site INTEGER NOT NULL DEFAULT 0,
  points INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS reports_key ON reports(key, created_at);
CREATE INDEX IF NOT EXISTS reports_user ON reports(user_id, created_at);
CREATE INDEX IF NOT EXISTS reports_pos ON reports(lat, lon);

-- Facts from city open data, one row per city point (signal, beacon or curb ramp).
CREATE TABLE IF NOT EXISTS city_features (
  source TEXT NOT NULL,
  ext_id TEXT NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  type TEXT NOT NULL,
  scope TEXT,
  audible TEXT,
  button TEXT,
  vibration TEXT,
  tactile TEXT,
  kerb TEXT,
  label TEXT,
  detail TEXT,
  observed_at INTEGER,
  PRIMARY KEY (source, ext_id)
);
CREATE INDEX IF NOT EXISTS city_pos ON city_features(lat, lon);

CREATE TABLE IF NOT EXISTS city_sources (
  id TEXT PRIMARY KEY,
  rows INTEGER NOT NULL DEFAULT 0,
  data_date INTEGER,
  imported_at INTEGER,
  last_attempt INTEGER,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS cache (
  key TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);
`;

export class Store {
  constructor(dataDir) {
    let file = ':memory:';
    if (dataDir) {
      mkdirSync(dataDir, { recursive: true });
      file = path.join(dataDir, 'crossing-guide.db');
    }
    this.db = new DatabaseSync(file);
    this.db.exec(SCHEMA);
    // Older databases: add columns introduced after the first release.
    const cols = this.db.prepare('PRAGMA table_info(reports)').all().map((c) => c.name);
    if (!cols.includes('kerb')) this.db.exec('ALTER TABLE reports ADD COLUMN kerb TEXT');
    if (!cols.includes('hidden')) this.db.exec('ALTER TABLE reports ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0');
    const ucols = this.db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    if (!ucols.includes('blocked')) this.db.exec('ALTER TABLE users ADD COLUMN blocked INTEGER NOT NULL DEFAULT 0');
  }

  close() {
    this.db.close();
  }

  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  // ---- users ----
  createUser(name, tokenHash) {
    try {
      const r = this.db
        .prepare('INSERT INTO users (name, token_hash, created_at) VALUES (?, ?, ?)')
        .run(name, tokenHash, Date.now());
      return Number(r.lastInsertRowid);
    } catch (err) {
      if (/UNIQUE/i.test(String(err.message))) return null;
      throw err;
    }
  }

  userByTokenHash(hash) {
    return this.db.prepare('SELECT id, name, blocked FROM users WHERE token_hash = ?').get(hash) || null;
  }

  renameUser(id, name) {
    try {
      this.db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, id);
      return true;
    } catch (err) {
      if (/UNIQUE/i.test(String(err.message))) return false;
      throw err;
    }
  }

  userStats(id) {
    const row = this.db
      .prepare('SELECT COALESCE(SUM(points), 0) AS points, COUNT(*) AS reports FROM reports WHERE user_id = ? AND hidden = 0')
      .get(id);
    const points = Number(row.points);
    let rank = null;
    if (points > 0) {
      const r = this.db
        .prepare(
          `SELECT COUNT(*) + 1 AS rank FROM
             (SELECT r.user_id, SUM(r.points) AS p FROM reports r JOIN users u ON u.id = r.user_id
               WHERE r.hidden = 0 AND u.blocked = 0 GROUP BY r.user_id)
           WHERE p > ?`,
        )
        .get(points);
      rank = Number(r.rank);
    }
    return { points, reports: Number(row.reports), rank };
  }

  leaderboard(sinceMs, limit = 25) {
    return this.db
      .prepare(
        `SELECT u.name AS name, SUM(r.points) AS points, COUNT(r.id) AS reports
           FROM reports r JOIN users u ON u.id = r.user_id
          WHERE r.created_at >= ? AND r.hidden = 0 AND u.blocked = 0
          GROUP BY u.id
         HAVING SUM(r.points) > 0
          ORDER BY points DESC, reports DESC, MIN(r.created_at) ASC
          LIMIT ?`,
      )
      .all(sinceMs, limit)
      .map((r) => ({ name: r.name, points: Number(r.points), reports: Number(r.reports) }));
  }

  // ---- cache ----
  cacheGet(key, maxAgeMs) {
    const row = this.db.prepare('SELECT body, fetched_at FROM cache WHERE key = ?').get(key);
    if (!row) return null;
    if (Date.now() - Number(row.fetched_at) > maxAgeMs) return null;
    return { body: JSON.parse(row.body), fetchedAt: Number(row.fetched_at) };
  }

  cachePut(key, body) {
    this.db
      .prepare('INSERT OR REPLACE INTO cache (key, body, fetched_at) VALUES (?, ?, ?)')
      .run(key, JSON.stringify(body), Date.now());
  }

  // ---- city open data ----
  replaceCityFeatures(source, features, dataDate) {
    const del = this.db.prepare('DELETE FROM city_features WHERE source = ?');
    const ins = this.db.prepare(
      `INSERT OR REPLACE INTO city_features
         (source, ext_id, lat, lon, type, scope, audible, button, vibration, tactile, kerb, label, detail, observed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    return this.tx(() => {
      del.run(source);
      for (const f of features) {
        ins.run(
          source, f.extId, f.lat, f.lon, f.type, f.scope ?? null, f.audible ?? null, f.button ?? null,
          f.vibration ?? null, f.tactile ?? null, f.kerb ?? null, f.label || null, f.detail ?? null, f.observedAt ?? null,
        );
      }
      const rows = Number(this.db.prepare('SELECT COUNT(*) AS n FROM city_features WHERE source = ?').get(source).n);
      const now = Date.now();
      this.db
        .prepare(
          `INSERT INTO city_sources (id, rows, data_date, imported_at, last_attempt, last_error)
           VALUES (?, ?, ?, ?, ?, NULL)
           ON CONFLICT(id) DO UPDATE SET rows = excluded.rows, data_date = excluded.data_date,
             imported_at = excluded.imported_at, last_attempt = excluded.last_attempt, last_error = NULL`,
        )
        .run(source, rows, dataDate ?? null, now, now);
      return rows;
    });
  }

  recordCityFailure(source, message) {
    this.db
      .prepare(
        `INSERT INTO city_sources (id, last_attempt, last_error) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET last_attempt = excluded.last_attempt, last_error = excluded.last_error`,
      )
      .run(source, Date.now(), String(message).slice(0, 500));
  }

  citySourceStatus() {
    const rows = this.db.prepare('SELECT * FROM city_sources').all();
    return new Map(rows.map((r) => [r.id, {
      rows: Number(r.rows), dataDate: r.data_date == null ? null : Number(r.data_date),
      importedAt: r.imported_at == null ? null : Number(r.imported_at),
      lastAttempt: r.last_attempt == null ? null : Number(r.last_attempt), lastError: r.last_error,
    }]));
  }

  cityFeaturesInBox(minLat, maxLat, minLon, maxLon, sources) {
    if (!sources.length) return [];
    const marks = sources.map(() => '?').join(',');
    return this.db
      .prepare(
        `SELECT * FROM city_features
          WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? AND source IN (${marks})`,
      )
      .all(minLat, maxLat, minLon, maxLon, ...sources);
  }

  // ---- known crossings ----
  upsertKnown(items, labelFor) {
    const stmt = this.db.prepare(
      `INSERT INTO known_crossings (key, lat, lon, label, osm_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET lat = excluded.lat, lon = excluded.lon,
         label = excluded.label, osm_json = excluded.osm_json, updated_at = excluded.updated_at`,
    );
    this.tx(() => {
      for (const i of items) {
        stmt.run(i.key, i.lat, i.lon, labelFor(i.streets), JSON.stringify(i.osm), Date.now());
      }
    });
  }

  addKnown(key, lat, lon, label) {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO known_crossings (key, lat, lon, label, osm_json, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?)`,
      )
      .run(key, lat, lon, label, Date.now());
  }

  getKnown(key) {
    const row = this.db.prepare('SELECT * FROM known_crossings WHERE key = ?').get(key);
    if (!row) return null;
    return { ...row, osm: row.osm_json ? JSON.parse(row.osm_json) : null };
  }

  knownNear(lat, lon, deltaDeg) {
    return this.db
      .prepare(
        `SELECT key, lat, lon, label FROM known_crossings
          WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?`,
      )
      .all(lat - deltaDeg, lat + deltaDeg, lon - deltaDeg, lon + deltaDeg);
  }

  // ---- reports ----
  insertReport(r) {
    const res = this.db
      .prepare(
        `INSERT INTO reports
           (user_id, key, lat, lon, label, audible, button, tactile, vibration, kerb, kind, note, on_site, points, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        r.userId, r.key, r.lat, r.lon, r.label ?? null,
        r.audible ?? null, r.button ?? null, r.tactile ?? null, r.vibration ?? null, r.kerb ?? null, r.kind ?? null,
        r.note ?? null, r.onSite ? 1 : 0, r.points, Date.now(),
      );
    return Number(res.lastInsertRowid);
  }

  userReportedFieldSince(userId, key, field, sinceMs) {
    if (!REPORT_FIELDS.includes(field)) throw new Error('bad field');
    return !!this.db
      .prepare(`SELECT 1 FROM reports WHERE user_id = ? AND key = ? AND ${field} IS NOT NULL AND created_at >= ? LIMIT 1`)
      .get(userId, key, sinceMs);
  }

  anyoneReportedField(key, field) {
    if (!REPORT_FIELDS.includes(field)) throw new Error('bad field');
    return !!this.db
      .prepare(`SELECT 1 FROM reports WHERE key = ? AND ${field} IS NOT NULL LIMIT 1`)
      .get(key);
  }

  pointsSince(userId, sinceMs) {
    const r = this.db
      .prepare('SELECT COALESCE(SUM(points), 0) AS p FROM reports WHERE user_id = ? AND created_at >= ?')
      .get(userId, sinceMs);
    return Number(r.p);
  }

  reportCountSince(userId, sinceMs) {
    const r = this.db
      .prepare('SELECT COUNT(*) AS c FROM reports WHERE user_id = ? AND created_at >= ?')
      .get(userId, sinceMs);
    return Number(r.c);
  }

  reportsInBox(minLat, maxLat, minLon, maxLon) {
    return this.db
      .prepare(
        `SELECT r.* FROM reports r JOIN users u ON u.id = r.user_id
          WHERE r.hidden = 0 AND u.blocked = 0
            AND r.lat BETWEEN ? AND ? AND r.lon BETWEEN ? AND ?
          ORDER BY r.created_at DESC, r.id DESC`,
      )
      .all(minLat, maxLat, minLon, maxLon);
  }

  // ---- moderation ----
  recentReports(limit = 50, key = null) {
    const where = key ? 'WHERE r.key = ?' : '';
    const args = key ? [key, limit] : [limit];
    return this.db
      .prepare(
        `SELECT r.id, r.key, r.label, r.audible, r.button, r.tactile, r.vibration, r.kerb, r.kind,
                r.note, r.hidden, r.created_at, u.name AS user, u.blocked AS blocked
           FROM reports r JOIN users u ON u.id = r.user_id
           ${where} ORDER BY r.id DESC LIMIT ?`,
      )
      .all(...args);
  }

  setReportHidden(id, hidden) {
    return Number(this.db.prepare('UPDATE reports SET hidden = ? WHERE id = ?').run(hidden ? 1 : 0, id).changes) > 0;
  }

  setUserBlocked(name, blocked) {
    return Number(this.db.prepare('UPDATE users SET blocked = ? WHERE name = ?').run(blocked ? 1 : 0, name).changes) > 0;
  }
}
