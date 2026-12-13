// Import city open data by hand.
//   node server/city/cli.js                 import every enabled source that is due
//   node server/city/cli.js --force         import every enabled source now
//   node server/city/cli.js nyc-aps sf-ramps  import just these, now
//   node server/city/cli.js --list          show sources and their status
// Uses DATA_DIR, CONTACT_EMAIL and CITY_SOURCES like the server does.
import { Store } from '../db.js';
import { loadConfig } from '../app.js';
import { SOURCES } from './sources.js';
import { importSources } from './import.js';

const args = process.argv.slice(2);
const config = loadConfig();
const store = new Store(config.dataDir);

if (args.includes('--list')) {
  const status = store.citySourceStatus();
  for (const s of SOURCES) {
    const st = status.get(s.id) || {};
    const on = config.citySources.includes(s.id) ? 'on ' : 'off';
    const when = st.importedAt ? new Date(st.importedAt).toISOString().slice(0, 10) : 'never';
    console.log(`${on} ${s.id.padEnd(16)} ${String(st.rows || 0).padStart(7)} rows, imported ${when}${st.lastError ? `, last error: ${st.lastError}` : ''}${s.off && !config.citySources.includes(s.id) ? ` (${s.off})` : ''}`);
  }
} else {
  const named = args.filter((a) => !a.startsWith('--'));
  for (const id of named) if (!SOURCES.some((s) => s.id === id)) throw new Error(`Unknown source ${id}`);
  const ids = named.length ? named : config.citySources;
  const force = args.includes('--force') || named.length > 0;
  const results = await importSources(store, ids, { fetch, userAgent: config.userAgent }, { force, log: console.log });
  if (!results.length) console.log('Nothing due. Use --force to import anyway.');
  process.exitCode = results.some((r) => !r.ok) ? 1 : 0;
}
store.close();
