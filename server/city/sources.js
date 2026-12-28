// City open data sources: where each one lives, its licence, and how its rows become facts.
//
// Every source turns its rows into "features":
//   { extId, lat, lon, type, scope, audible, button, vibration, tactile, kerb, label, detail, observedAt }
// type:  'signal' (traffic signal), 'beacon' (flashing beacon crossing), 'ramp' (curb ramp)
// scope: 'intersection' (one point stands for a whole intersection) or 'device' (one point per crossing end)
// A field is only set when the city's data actually says it. Nothing is guessed from absence.
import { socrata, arcgis, opendatasoft, getJson, getText, parseCsv, dateOf, yearOf, num, tidy, joinStreets } from './fetch.js';

const CC_BY = { name: 'Creative Commons Attribution 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' };
const PDDL = { name: 'Open Data Commons Public Domain Dedication and License (PDDL)', url: 'https://opendatacommons.org/licenses/pddl/1-0/' };
const ODBL = { name: 'Open Database License (ODbL)', url: 'https://opendatacommons.org/licenses/odbl/1-0/' };
const NYC_TERMS = { name: 'NYC Open Data Terms of Use', url: 'https://opendata.cityofnewyork.us/overview/#termsofuse' };

const point = (lon, lat) => ({ lat: num(lat), lon: num(lon) });
const geomPoint = (g) => (g && g.type === 'Point' && Array.isArray(g.coordinates) ? point(g.coordinates[0], g.coordinates[1]) : null);
const yesNo = (v) => {
  const s = String(v ?? '').trim().toLowerCase();
  return s === 'yes' || s === 'y' || s === '1' ? 'yes' : s === 'no' || s === 'n' || s === '0' ? 'no' : null;
};
// French audible signals are normally switched on with the standard remote control for blind pedestrians.
const FRENCH_REMOTE = 'In France these signals usually sound when switched on with the standard remote control (télécommande) for blind and partially sighted pedestrians.';

const coordId = (p) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;

// Madrid's file has some letters already broken at the source ("SEÃORA" for "SEÑORA").
// Between two vowels the lost letter is Ñ; anywhere else it cannot be known, so the name is dropped.
export function madridName(s) {
  const fixed = String(s ?? '').replace(/(?<=[AEIOU])Ã(?=[AEIOU])/g, 'Ñ');
  return fixed.includes('Ã') ? '' : tidy(fixed);
}

export const SOURCES = [
  {
    id: 'nyc-aps',
    name: 'City of New York',
    title: 'Accessible pedestrian signal locations',
    covers: 'audible signals',
    page: 'https://data.cityofnewyork.us/d/de3m-c5p4',
    licence: NYC_TERMS,
    credit: 'NYC Department of Transportation, via NYC Open Data',
    dateMeaning: 'installed',
    refreshDays: 7,
    async load(ctx) {
      const { rows, dataDate } = await socrata({
        host: 'data.cityofnewyork.us', id: 'de3m-c5p4', select: 'the_geom,location,date_insta',
      }, ctx);
      const features = rows.map((r) => {
        const p = geomPoint(r.the_geom);
        return p && {
          ...p, extId: coordId(p), type: 'signal', scope: 'intersection', audible: 'yes',
          label: tidy(r.location), observedAt: dateOf(r.date_insta),
        };
      });
      return { features, dataDate };
    },
  },
  {
    id: 'nyc-ramps',
    name: 'City of New York',
    title: 'Pedestrian ramp locations',
    covers: 'curb ramps',
    page: 'https://data.cityofnewyork.us/d/ufzp-rrqu',
    licence: NYC_TERMS,
    credit: 'NYC Department of Transportation, via NYC Open Data',
    dateMeaning: 'surveyed',
    refreshDays: 60,
    async load(ctx) {
      const { rows, dataDate } = await socrata({
        host: 'data.cityofnewyork.us', id: 'ufzp-rrqu', select: 'the_geom,rampid,stname1,stname2,geocyclora',
      }, ctx);
      const features = rows.map((r) => {
        const p = geomPoint(r.the_geom);
        return p && r.rampid && {
          ...p, extId: String(r.rampid), type: 'ramp', kerb: 'lowered',
          label: joinStreets(r.stname1, r.stname2), observedAt: dateOf(r.geocyclora),
        };
      });
      return { features, dataDate };
    },
  },
  {
    id: 'calgary-signals',
    name: 'City of Calgary',
    title: 'Traffic signals (accessible pedestrian signal and push button fields)',
    covers: 'audible signals and push buttons, including where there are none',
    page: 'https://data.calgary.ca/Health-and-Safety/Accessible-Pedestrian-Traffic-Signals/cqiv-q7en',
    licence: { name: 'Open Government Licence - City of Calgary', url: 'https://data.calgary.ca/d/Open-Data-Terms/u45n-7awa' },
    credit: 'Contains information licensed under the Open Government Licence - City of Calgary',
    dateMeaning: 'updated',
    refreshDays: 7,
    async load(ctx) {
      // The "Accessible Pedestrian Traffic Signals" map is a view of this Traffic Signals table.
      const { rows, dataDate } = await socrata({
        host: 'data.calgary.ca', id: 'qr97-4jvx',
        select: 'unitid,firstroad,secondroad,quadrant,int_type,pedbuttons,accessible_pedestrian_signal,latitude,longitude',
      }, ctx);
      const features = rows.map((r) => {
        const type = /rrfb|flasher/i.test(r.int_type || '') ? 'beacon' : /fire/i.test(r.int_type || '') ? null : 'signal';
        const p = point(r.longitude, r.latitude);
        if (!type || !r.unitid) return null;
        const quad = r.quadrant ? ` (${String(r.quadrant).trim()})` : '';
        return {
          ...p, extId: String(r.unitid), type, scope: 'intersection',
          audible: yesNo(r.accessible_pedestrian_signal), button: yesNo(r.pedbuttons),
          label: joinStreets(r.firstroad, r.secondroad) + quad, observedAt: null,
        };
      });
      return { features, dataDate };
    },
  },
  {
    id: 'montreal-aps',
    name: 'Ville de Montréal',
    title: 'Feux pour piétons avec signal sonore (sound signals for the visually impaired)',
    covers: 'audible signals',
    page: 'https://donnees.montreal.ca/dataset/0200c4ee-1644-4cbc-9dcf-ef2b6f5ac1e1',
    licence: CC_BY,
    credit: 'Ville de Montréal, CC BY 4.0',
    dateMeaning: 'updated',
    refreshDays: 7,
    async load(ctx) {
      const url = 'https://donnees.montreal.ca/dataset/0200c4ee-1644-4cbc-9dcf-ef2b6f5ac1e1/resource/29a7b30d-8a27-4f22-aabc-d8ab5dbac770/download/traverses-pietonnes-signal-sonore.geojson';
      const { json, lastModified } = await getJson(url, ctx);
      const features = (json.features || []).map((f) => {
        const pr = f.properties || {};
        const p = geomPoint(f.geometry) || point(pr.Longitude, pr.Latitude);
        const temporary = /temp/i.test(pr.PERMANENT_OU_TEMPORAIRE || '');
        return pr.INT_NO != null && {
          ...p, extId: String(pr.INT_NO), type: 'signal', scope: 'intersection', audible: 'yes',
          label: joinStreets(pr.RUE_1, pr.RUE_2), detail: temporary ? 'The city lists this audible signal as temporary.' : null,
          observedAt: null,
        };
      });
      return { features, dataDate: lastModified };
    },
  },
  {
    id: 'madrid-aps',
    name: 'Ayuntamiento de Madrid',
    title: 'Semáforos con avisadores acústicos (traffic lights with audible signals)',
    covers: 'audible signals',
    page: 'https://datos.gob.es/es/catalogo/l01280796-trafico-semaforos-con-avisadores-acusticos1',
    licence: CC_BY,
    credit: 'Ayuntamiento de Madrid, datos.madrid.es, CC BY 4.0',
    dateMeaning: 'installed',
    refreshDays: 7,
    async load(ctx) {
      // The file name changes every month, so find the current CSV through the national catalogue.
      const { json: cat } = await getJson('https://datos.gob.es/apidata/catalog/dataset/l01280796-trafico-semaforos-con-avisadores-acusticos1.json', ctx);
      const dists = cat?.result?.items?.[0]?.distribution || [];
      const csv = dists.find((d) => /\/CSV$/i.test(String(d.format)) && /\.csv$/i.test(String(d.accessURL)));
      if (!csv) throw new Error('Madrid catalogue lists no CSV file');
      const { text, lastModified } = await getText(csv.accessURL, ctx);
      const features = parseCsv(text, ';').map((r) => {
        const p = point(r.longitud, r.latitud);
        const street = madridName(r.localizaci);
        return r.id && {
          ...p, extId: String(r.id), type: 'signal', scope: 'device', audible: 'yes',
          label: street ? `${street}${r.num ? ` ${r.num}` : ''}` : '',
          detail: 'Madrid audible signals sound between 8 am and 10 pm.',
          observedAt: dateOf(r.fecha_inst),
        };
      });
      return { features, dataDate: lastModified };
    },
  },
  {
    id: 'toulouse-aps',
    name: 'Toulouse Métropole',
    title: 'Carrefours feux sonores (intersections with audible signals)',
    covers: 'audible signals',
    page: 'https://www.data.gouv.fr/datasets/carrefours-feux-sonores-toulouse-metropole',
    licence: { name: 'Licence Ouverte 2.0 (Etalab)', url: 'https://www.etalab.gouv.fr/licence-ouverte-open-licence/' },
    credit: 'Toulouse Métropole, Licence Ouverte 2.0',
    dateMeaning: 'updated',
    refreshDays: 7,
    async load(ctx) {
      const { rows, dataDate } = await opendatasoft({ base: 'https://data.toulouse-metropole.fr', id: 'carrefours-feux-sonores' }, ctx);
      const features = rows.map((r) => {
        if (r.etat && !/^en service/i.test(String(r.etat).trim())) return null;
        const g = r.geo_point_2d || {};
        return r.numero != null && {
          ...point(g.lon, g.lat), extId: String(r.numero), type: 'signal', scope: 'intersection', audible: 'yes',
          label: tidy(r.nom).replace(/\s+-\s+/g, ' and '),
          detail: /vocal/i.test(r.sonore || '') ? `Speaking signal (voice message), according to the city. ${FRENCH_REMOTE}` : FRENCH_REMOTE,
          observedAt: dateOf(r.date_maj),
        };
      });
      return { features, dataDate };
    },
  },
  {
    id: 'paris-aps',
    name: 'Ville de Paris',
    title: 'Modules sonores passages piétons (audible modules at pedestrian crossings)',
    covers: 'audible signals',
    page: 'https://www.data.gouv.fr/datasets/modules-sonores-passages-pietons',
    licence: ODBL,
    credit: 'Ville de Paris, ODbL',
    dateMeaning: 'installed',
    refreshDays: 7,
    async load(ctx) {
      const { rows, dataDate } = await opendatasoft({ base: 'https://opendata.paris.fr', id: 'modules-sonores-passages-pietons' }, ctx);
      const features = rows.map((r) => {
        const g = r.geo_point_2d || {};
        // "585 / CONSTANTINE / MARECHAL GALLIENI" -> crossing number, then street names.
        const names = String(r.libell_voie || '').split('/').map((s) => s.trim()).filter((s) => s && !/^\d+$/.test(s));
        return r.code_ouvrage && {
          ...point(g.lon, g.lat), extId: String(r.code_ouvrage), type: 'signal', scope: 'device', audible: 'yes',
          label: joinStreets(...names.slice(0, 3)), detail: FRENCH_REMOTE, observedAt: dateOf(r.date_inst_accessoire),
        };
      });
      return { features, dataDate };
    },
  },
  {
    id: 'dc-aps',
    name: 'District of Columbia (DDOT)',
    title: 'ADA audible pedestrian signals, 2016 survey',
    covers: 'audible signals, push buttons and vibrating arrows (2016)',
    page: 'https://opendata.dc.gov/datasets/cd2ad95fa31247c0bbaa156fb4b9df28_0',
    licence: CC_BY,
    credit: 'District Department of Transportation, CC BY 4.0',
    dateMeaning: 'surveyed',
    refreshDays: 60,
    async load(ctx) {
      const { features: rows, dataDate } = await arcgis({
        url: 'https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_DATA/Transportation_ADA_WebMercator/MapServer/0',
        outFields: 'GIS_ID,PUSHBUTTON_TYPE,YEAR_INSPECTED',
      }, ctx);
      const features = rows.map((f) => {
        const pr = f.properties || {};
        const t = String(pr.PUSHBUTTON_TYPE || '');
        const p = geomPoint(f.geometry);
        if (!p || !pr.GIS_ID) return null;
        // "None" is not clear enough to mean "no signal", so those rows are left out.
        let facts = null;
        if (/^type c/i.test(t)) facts = { audible: 'yes', button: 'yes', vibration: 'yes' };
        else if (/^type [ab]/i.test(t)) facts = { button: 'yes', detail: 'Older push button that did not meet accessibility rules in 2016.' };
        return facts && {
          ...p, ...facts, extId: String(pr.GIS_ID), type: 'signal', scope: 'device',
          label: '', observedAt: yearOf(pr.YEAR_INSPECTED),
        };
      });
      return { features, dataDate };
    },
  },
  {
    id: 'dc-ramps',
    name: 'District of Columbia (DDOT)',
    title: 'ADA curb ramps, 2016 survey',
    covers: 'curb ramps, including missing ones (2016)',
    page: 'https://opendata.dc.gov/datasets/f94e9628f2604e6e9a25fd8c496b4c6c_3',
    licence: CC_BY,
    credit: 'District Department of Transportation, CC BY 4.0',
    dateMeaning: 'surveyed',
    refreshDays: 60,
    async load(ctx) {
      const { features: rows, dataDate } = await arcgis({
        url: 'https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_DATA/Transportation_ADA_WebMercator/MapServer/3',
        outFields: 'GIS_ID,CONDITION,YEAR_INSPECTED',
      }, ctx);
      const features = rows.map((f) => {
        const pr = f.properties || {};
        const c = String(pr.CONDITION || '');
        const p = geomPoint(f.geometry);
        if (!p || !pr.GIS_ID || !c) return null;
        const missing = /missing/i.test(c);
        return {
          ...p, extId: String(pr.GIS_ID), type: 'ramp', kerb: missing ? 'raised' : 'lowered',
          label: '', observedAt: yearOf(pr.YEAR_INSPECTED),
        };
      });
      return { features, dataDate };
    },
  },
  {
    id: 'sf-ramps',
    name: 'City of San Francisco',
    title: 'Curb ramps',
    covers: 'curb ramps, including missing ones, and tactile paving',
    page: 'https://data.sf.gov/d/ch9w-7kih',
    licence: PDDL,
    credit: 'San Francisco Public Works, via DataSF (PDDL)',
    dateMeaning: 'updated',
    refreshDays: 30,
    async load(ctx) {
      const { rows, dataDate } = await socrata({
        host: 'data.sfgov.org', id: 'ch9w-7kih',
        select: 'locid,latitude,longitude,locationdescription,lastupdate,crexist,detectablesurf',
        where: 'latitude IS NOT NULL',
      }, ctx);
      const features = rows.map((r) => {
        const exists = yesNo(r.crexist);
        if (!r.locid || !exists) return null;
        return {
          ...point(r.longitude, r.latitude), extId: String(r.locid), type: 'ramp',
          kerb: exists === 'yes' ? 'lowered' : 'raised',
          tactile: exists === 'yes' ? yesNo(r.detectablesurf) : null,
          label: tidy(String(r.locationdescription || '').replace(/\s*intersection$/i, '')).replace(/\s*:\s*/, ' and '),
          observedAt: dateOf(r.lastupdate),
        };
      });
      return { features, dataDate };
    },
  },
  {
    id: 'boston-ramps',
    name: 'City of Boston',
    title: 'Pedestrian ramp inventory',
    covers: 'curb ramps (inspected about 2009 to 2014)',
    page: 'https://bostonopendata-boston.opendata.arcgis.com/maps/boston::pedestrian-ramp-inventory',
    licence: PDDL,
    credit: 'City of Boston Public Works Department (PDDL)',
    dateMeaning: 'surveyed',
    refreshDays: 60,
    async load(ctx) {
      const { features: rows, dataDate } = await arcgis({
        url: 'https://gisportal.boston.gov/arcgis/rest/services/Infrastructure/OpenData/MapServer/3',
        outFields: 'ramp_id,highway,insp_date',
      }, ctx);
      const features = rows.map((f) => {
        const pr = f.properties || {};
        const p = geomPoint(f.geometry);
        return p && pr.ramp_id != null && {
          ...p, extId: String(pr.ramp_id), type: 'ramp', kerb: 'lowered',
          label: tidy(pr.highway), observedAt: dateOf(pr.insp_date),
        };
      });
      return { features, dataDate };
    },
  },
  {
    id: 'seattle-ramps',
    name: 'City of Seattle',
    title: 'Curb ramps (SDOT)',
    covers: 'curb ramps and tactile paving',
    page: 'https://data-seattlecitygis.opendata.arcgis.com/datasets/SeattleCityGIS::curb-ramps-1',
    // The portal gives only a disclaimer, no licence. Off unless you turn it on (CITY_SOURCES).
    licence: { name: 'Not stated by the city', url: 'https://data-seattlecitygis.opendata.arcgis.com/datasets/SeattleCityGIS::curb-ramps-1' },
    credit: 'Seattle Department of Transportation',
    off: 'The City of Seattle does not state a licence for this data.',
    dateMeaning: 'surveyed',
    refreshDays: 30,
    async load(ctx) {
      const { features: rows, dataDate } = await arcgis({
        url: 'https://services.arcgis.com/ZOyb2t4B0UYuYNYH/arcgis/rest/services/Curb_Ramps_CDL/FeatureServer/0',
        where: "CURRENT_STATUS IN ('INSVC','PLNRECON') OR CURRENT_STATUS = ' ' OR CURRENT_STATUS IS NULL",
        outFields: 'UNITID,INT_UNITDESC,DETWARN_EXISTS,VERIFICATION_DATE,ASSESSMENT_DATE',
      }, ctx);
      const features = rows.map((f) => {
        const pr = f.properties || {};
        const p = geomPoint(f.geometry);
        return p && pr.UNITID && {
          ...p, extId: String(pr.UNITID), type: 'ramp', kerb: 'lowered', tactile: yesNo(pr.DETWARN_EXISTS),
          label: tidy(pr.INT_UNITDESC), observedAt: dateOf(pr.VERIFICATION_DATE) || dateOf(pr.ASSESSMENT_DATE),
        };
      });
      return { features, dataDate };
    },
  },
];

export const SOURCE_BY_ID = new Map(SOURCES.map((s) => [s.id, s]));

// CITY_SOURCES: empty or "default" = every source with a usable licence; "none" = off;
// otherwise a comma list, where "default" can be combined with extra ids or "-id" to drop one.
export function enabledSourceIds(setting) {
  const parts = String(setting ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.includes('none')) return [];
  const defaults = SOURCES.filter((s) => !s.off).map((s) => s.id);
  let ids = parts.length === 0 || parts.includes('default') ? new Set(defaults) : new Set();
  for (const p of parts) {
    if (p === 'default') continue;
    if (p === 'all') SOURCES.forEach((s) => ids.add(s.id));
    else if (p.startsWith('-')) ids.delete(p.slice(1));
    else if (SOURCE_BY_ID.has(p)) ids.add(p);
    else throw new Error(`Unknown city source "${p}". Known: ${SOURCES.map((s) => s.id).join(', ')}`);
  }
  return [...ids];
}
