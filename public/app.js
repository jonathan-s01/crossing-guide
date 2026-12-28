(() => {
  'use strict';

  // ---------- small helpers ----------

  const $ = (sel, root = document) => root.querySelector(sel);

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  const ls = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
  };

  function ago(ms) {
    const s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 90) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} minutes ago`;
    if (s < 86400) return `${plural(Math.round(s / 3600), 'hour')} ago`;
    const d = Math.round(s / 86400);
    return d === 1 ? 'yesterday' : `${d} days ago`;
  }

  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const monthYear = (ms) => { const d = new Date(ms); return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };

  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;

  const statusEl = $('#status');
  function status(message, isError = false) {
    statusEl.classList.toggle('error', isError);
    statusEl.textContent = '';
    // Clearing first makes screen readers announce repeated messages.
    setTimeout(() => { statusEl.textContent = message; }, 40);
  }

  async function api(path, { method = 'GET', body } = {}) {
    const headers = {};
    if (body) headers['Content-Type'] = 'application/json';
    const token = ls.get('cg.token');
    if (token) headers.Authorization = `Bearer ${token}`;
    let res;
    try {
      res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    } catch {
      const err = new Error('Cannot reach the server. Check your connection and try again.');
      err.offline = true;
      throw err;
    }
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) {
      const err = new Error((data && data.error) || `Request failed (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function getPosition() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        reject(new Error('Location is not available on this device or browser.'));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude }),
        (e) => reject(new Error(e.code === 1
          ? 'Location permission was denied. You can allow it in your browser or phone settings.'
          : 'Could not get your location. Try again, or search by place name instead.')),
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 },
      );
    });
  }

  // ---------- vocabulary ----------

  const FIELDS = [
    {
      id: 'audible', label: 'Audible signal',
      values: {
        yes: 'Yes, it makes a sound during the walk phase',
        no: 'No audible signal',
        locate: 'Locator sound only (helps find the button, does not say when to walk)',
        walk: 'Walk sound only (no locator sound)',
      },
    },
    {
      id: 'button', label: 'Push button',
      values: { yes: 'Yes, press the button to cross', no: 'No button' },
    },
    {
      id: 'tactile', label: 'Tactile paving (bumpy surface at the curb)',
      values: { yes: 'Yes', no: 'No', incorrect: 'Present, but may be laid incorrectly' },
    },
    {
      id: 'vibration', label: 'Vibrating button or arrow',
      values: { yes: 'Yes', no: 'No' },
    },
    {
      id: 'kerb', label: 'Curb cut (ramp or flat entry from sidewalk to road)',
      values: {
        lowered: 'Yes, a ramp or lowered curb',
        flush: 'Yes, flush with the road (no lip)',
        rolled: 'Rolled curb (a sloped bump, not fully flat)',
        raised: 'No, full-height curb',
      },
    },
  ];

  const KINDS = {
    signals: 'Traffic signals with a walk signal',
    zebra: 'Zebra crossing',
    marked: 'Marked crossing, no signals',
    flashing: 'Crossing with flashing lights',
    unmarked: 'Unmarked crossing',
  };

  const WEAK_KINDS = ['signal-node', 'unspecified'];

  // ---------- state ----------

  const state = {
    center: null, // { lat, lon, name }
    crossings: [],
    summary: null,
    radius: 400,
    savedAt: null,
  };

  // ---------- routing ----------

  const VIEWS = ['search', 'leaderboard', 'me', 'about'];
  const TITLES = {
    search: 'Find crossings', leaderboard: 'Leaderboard', me: 'My account', about: 'About',
  };
  let firstRoute = true;

  function route() {
    const raw = location.hash.replace(/^#\/?/, '');
    const view = VIEWS.includes(raw) ? raw : 'search';
    for (const section of document.querySelectorAll('[data-view]')) {
      section.hidden = section.dataset.view !== view;
    }
    for (const a of document.querySelectorAll('[data-nav]')) {
      if (a.dataset.nav === view) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
    document.title = `${TITLES[view]} - Crossing Guide`;
    if (!firstRoute) {
      const heading = $(view === 'search' ? '#h-search' : `#h-${view}`);
      if (heading) heading.focus();
    }
    firstRoute = false;
    if (view === 'leaderboard') loadLeaderboard();
    if (view === 'me') renderMe();
    if (view === 'about') loadSources();
  }
  window.addEventListener('hashchange', route);

  // Following the link would change the address to #main, which route() takes as the search page.
  $('.skip').addEventListener('click', (e) => {
    e.preventDefault();
    $('#main').focus();
  });

  // ---------- search ----------

  function shortName(full) {
    return String(full).split(',').slice(0, 2).join(',').trim();
  }

  // Only the latest search may change the page: a slow answer to an earlier one must not replace it.
  let searchId = 0;

  async function searchByText(q) {
    const id = ++searchId;
    status(`Searching for ${q}...`);
    try {
      const { results } = await api(`api/geocode?q=${encodeURIComponent(q)}`);
      if (id !== searchId) return;
      if (!results.length) {
        status(`No place found for ${q}. Try adding the city, for example "${q}, Edmonton".`, true);
        return;
      }
      showMatches(results);
      const first = results[0];
      await loadCrossings({ lat: first.lat, lon: first.lon, name: shortName(first.name) });
    } catch (err) {
      if (id !== searchId) return;
      if (err.offline && restoreLast(true)) return;
      status(err.message, true);
    }
  }

  function showMatches(results) {
    const box = $('#matches');
    const list = $('#matches-list');
    list.replaceChildren();
    if (results.length < 2) {
      box.hidden = true;
      return;
    }
    for (const r of results.slice(1)) {
      list.append(h('li', {},
        h('button', {
          type: 'button',
          onclick: () => loadCrossings({ lat: r.lat, lon: r.lon, name: shortName(r.name) }),
        }, `Search near ${r.name}`)));
    }
    box.hidden = false;
    box.open = false;
  }

  // Keep the current results for the next visit or for when there is no connection.
  function saveLast() {
    ls.set('cg.last', JSON.stringify({
      center: state.center, radius: state.radius, crossings: state.crossings, summary: state.summary,
      savedAt: state.savedAt, credits: state.credits, mapMissing: state.mapMissing, stale: state.stale, route: state.route,
    }));
  }

  // quiet is used after a report, when the thank-you message must stay.
  async function loadCrossings(center, { quiet = false, focusKey = null, focus = true } = {}) {
    if (state.route && focusKey) return refreshRoute(focusKey);
    const id = ++searchId;
    const radius = (focusKey && state.radius) || Number($('#radius').value) || 400;
    if (!quiet) status(`Looking up crossings near ${center.name}...`);
    try {
      const data = await api(`api/crossings?lat=${center.lat}&lon=${center.lon}&radius=${radius}`);
      if (id !== searchId) return;
      state.route = null;
      state.center = center;
      state.crossings = data.crossings;
      state.summary = data.summary;
      state.radius = data.radius;
      state.stale = data.source && data.source.stale ? data.source.fetchedAt : null;
      state.mapMissing = !!(data.source && data.source.mapMissing);
      state.credits = data.cityCredits || [];
      state.savedAt = Date.now();
      saveLast();
      renderResults({ focus: focus && !focusKey });
      if (!quiet) status(summaryText());
      if (focusKey) focusCrossing(focusKey);
    } catch (err) {
      if (id !== searchId) return;
      if (quiet) {
        status(notRefreshed(err), true);
        return;
      }
      if (err.offline && restoreLast(true)) return;
      status(err.message, true);
    }
  }

  const notRefreshed = (err) => `Thank you. Your report was saved, but the list could not be updated. ${err.message}`;

  const MAP_MISSING = 'OpenStreetMap could not be reached, so this list has only city data and community reports. Other crossings nearby are missing. Search again later for the full list.';

  function countsText(s) {
    const bits = [`${s.audibleYes} with an audible signal recorded`];
    if (s.audiblePartial) bits.push(`${s.audiblePartial} with a partial sound signal`);
    bits.push(`${s.audibleNo} without`, `${s.audibleUnknown} unknown`);
    return bits.join(', ');
  }

  function summaryText() {
    const s = state.summary;
    if (state.route) {
      if (!s || s.total === 0) return `No crossings found on or next to the walking route ${state.center.name}.`;
      return `${plural(s.total, 'crossing')} on or next to the walking route ${state.center.name}, about ${state.route.distanceM} metres. ${countsText(s)}.`;
    }
    if (!s || s.total === 0) {
      return `No crossings found within ${state.radius} metres of ${state.center.name}. Try a larger search distance.`;
    }
    return `${plural(s.total, 'crossing')} within ${state.radius} metres of ${state.center.name}. ${countsText(s)}.` +
      (state.mapMissing ? ` ${MAP_MISSING}` : '');
  }

  function restoreLast(offline = false) {
    let saved;
    try { saved = JSON.parse(ls.get('cg.last') || 'null'); } catch { saved = null; }
    if (!saved || !Array.isArray(saved.crossings)) return false;
    searchId += 1;
    // The user may have moved since this was saved.
    state.center = { ...saved.center, name: saved.center.name.replace(/\byour location\b/, 'your earlier location') };
    state.crossings = saved.crossings;
    state.summary = saved.summary;
    state.radius = saved.radius;
    if ([...$('#radius').options].some((o) => o.value === String(saved.radius))) $('#radius').value = String(saved.radius);
    state.route = saved.route || null;
    state.savedAt = saved.savedAt;
    state.credits = saved.credits || [];
    state.mapMissing = !!saved.mapMissing;
    state.stale = saved.stale || null;
    renderResults({ focus: offline });
    const prefix = offline ? 'You are offline. ' : '';
    status(`${prefix}Showing your last search from ${ago(saved.savedAt)}. ${summaryText()}`, offline);
    return true;
  }

  // ---------- rendering results ----------

  function visibleCrossings() {
    const f = $('#filter').value;
    if (f === 'all') return state.crossings;
    return state.crossings.filter((c) => {
      const v = c.fields.audible.value;
      if (f === 'yes') return v === 'yes' || v === 'locate' || v === 'walk';
      if (f === 'no') return v === 'no';
      return v == null;
    });
  }

  function renderResults({ focus = false } = {}) {
    const area = $('#results-area');
    area.hidden = false;
    const list = $('#results');
    list.replaceChildren();
    const items = visibleCrossings();

    // With a filter on, the count must not sound like the number of crossings there are.
    const total = plural(state.crossings.length, 'crossing');
    const count = $('#filter').value === 'all' ? total : `${items.length} of ${total}`;
    $('#results-heading').textContent = state.route
      ? `${count} on the walk ${state.center.name}`
      : `${count} near ${state.center.name}`;
    $('#results-note').textContent = (state.route
      ? `In walking order from the start. The walk is about ${state.route.distanceM} metres, roughly ${plural(state.route.durationMin, 'minute')}. These crossings are on or next to the route, and the route may not use every one. Information may be incomplete or out of date.`
      : `Nearest first, within ${state.radius} metres. Information may be incomplete or out of date.`) +
      (state.stale ? ` The map data service is busy, so the OpenStreetMap part of this list is from ${ago(state.stale)}.` : '') +
      (state.mapMissing ? ` ${MAP_MISSING}` : '');

    items.forEach((c, i) => list.append(renderCrossing(c, i)));
    if (!items.length) {
      list.append(h('li', {}, state.crossings.length ? 'No crossings match this filter.' : 'No crossings found.'));
    }
    if (focus) $('#results-heading').focus();
  }

  function focusCrossing(key) {
    const el = document.querySelector(`[data-key="${CSS.escape(key)}"]`);
    // The report may have moved it out of the current filter. Focus must still land somewhere useful.
    (el || $('#results-heading')).focus();
  }

  function distanceText(c) {
    if (c.alongM != null) return c.alongM < 10 ? 'At the start of the walk.' : `About ${c.alongM} metres from the start of the walk.`;
    if (c.direction === 'here') return 'Right at the search point.';
    return `About ${c.distanceM} metres ${c.direction} of the search point.`;
  }

  const MEANING = { installed: 'installed', surveyed: 'surveyed', updated: 'list updated' };

  function cityText(c) {
    const when = c.at ? `, ${MEANING[c.atMeaning] || 'updated'} ${monthYear(c.at)}` : '';
    return `${c.name} open data${when}`;
  }

  function communityText(f) {
    return `${plural(f.count || 1, 'community report')}, last ${ago(f.lastAt)}`;
  }

  function sourceText(f) {
    const sources = f.sources || (f.source === 'both' ? ['osm', 'community'] : [f.source]);
    return sources.map((s) => (s === 'osm' ? 'OpenStreetMap' : s === 'city' ? cityText(f.city) : communityText(f)))
      .join(' and ');
  }

  function whoSays(o) {
    if (o.source === 'osm') return 'OpenStreetMap';
    if (o.source === 'city') return cityText(o);
    return `The community (${communityText(o)})`;
  }

  function valueLabel(def, value) {
    if (def.id === 'kind') return KINDS[value] || value;
    return def.values[value] || value;
  }

  function describeField(def, f) {
    if (f.value == null) return h('dd', {}, 'Unknown. Nobody has recorded this yet.');
    const dd = h('dd', {}, `${valueLabel(def, f.value)} (${sourceText(f)})`);
    if (f.city && f.city.detail) dd.append(h('div', {}, f.city.detail));
    if (f.city && f.city.wide) dd.append(h('div', {}, 'The city records this for the intersection as a whole, not for each crossing.'));
    if (f.conflict && f.other) {
      const rule = f.other.source === 'city' && f.other.wide && f.sources.includes('osm')
        ? 'OpenStreetMap describes this crossing in particular, so its answer is shown.'
        : 'The newer information is shown.';
      for (const o of f.others || [f.other]) {
        dd.append(h('div', { class: 'conflict' }, `Disagreement: ${whoSays(o)} says ${valueLabel(def, o.value)}.${o.detail ? ` ${o.detail}` : ''}`));
      }
      dd.lastChild.append(` ${rule}`);
    }
    return dd;
  }

  function renderCrossing(c, idx) {
    const headingId = `c${idx}-h`;
    const article = h('article', { 'aria-labelledby': headingId },
      h('h3', { id: headingId, tabindex: '-1', 'data-key': c.key }, `${c.label}, ${c.kindLabel}`),
      h('p', {}, distanceText(c)),
      h('dl', {}, FIELDS.flatMap((def) => [h('dt', {}, def.label), describeField(def, c.fields[def.id])])),
    );

    if (c.notes && c.notes.length) {
      article.append(
        h('p', {}, 'Notes from the community:'),
        h('ul', { class: 'notes' }, c.notes.map((n) => h('li', {}, `${n.text} (${ago(n.at)})`))),
      );
    }
    if (c.osmUrl) {
      article.append(h('p', {}, h('a', { href: c.osmUrl, rel: 'noopener' }, `View ${c.label} crossing on OpenStreetMap`)));
    } else if (c.citySource) {
      article.append(h('p', {}, 'This location comes from city open data and is not mapped as a crossing on OpenStreetMap. Its position may be the middle of the intersection.'));
    }

    const details = h('details', {},
      h('summary', {}, `Report or correct details for ${c.label}`));
    let built = false;
    details.addEventListener('toggle', () => {
      if (details.open && !built) {
        built = true;
        details.append(buildReportForm({ crossing: c, idx }));
      }
    });
    article.append(details);
    return h('li', { class: 'crossing' }, article);
  }

  // ---------- report form ----------

  function currentHint(c, def) {
    const f = c.fields[def.id];
    return f.value == null ? 'currently unknown' : `currently: ${def.values[f.value] || f.value}`;
  }

  function radioFieldset(name, legend, options, uid) {
    return h('fieldset', {},
      h('legend', {}, legend),
      h('label', {},
        h('input', { type: 'radio', name, value: '', checked: true }),
        h('span', {}, 'No change or not sure')),
      Object.entries(options).map(([value, label]) =>
        h('label', {},
          h('input', { type: 'radio', name, value }),
          h('span', {}, label))),
    );
  }

  function buildReportForm({ crossing, idx }) {
    const isNew = !crossing;
    const uid = isNew ? 'new' : `r${idx}`;
    const errorEl = h('p', { class: 'form-error', role: 'alert' });
    const form = h('form', { novalidate: true });

    if (isNew) {
      form.append(
        h('p', {}, 'Stand at the crossing before you submit. This uses your current location to place it on the map.'),
        h('div', { class: 'field' },
          h('label', { for: `${uid}-label` }, 'Street name or short description'),
          h('input', { type: 'text', id: `${uid}-label`, name: 'label', maxlength: '80' })),
        radioFieldset('kind', 'Type of crossing', KINDS, uid),
      );
    } else if (WEAK_KINDS.includes(crossing.kind)) {
      form.append(radioFieldset('kind', 'Type of crossing (currently not recorded)', KINDS, uid));
    }

    for (const def of FIELDS) {
      const legend = isNew ? def.label : `${def.label}, ${currentHint(crossing, def)}`;
      form.append(radioFieldset(def.id, legend, def.values, uid));
    }

    form.append(
      h('div', { class: 'field' },
        h('label', { for: `${uid}-note` }, 'Note (optional), for example where the button is'),
        h('textarea', { id: `${uid}-note`, name: 'note', maxlength: '280' })),
    );

    if (!isNew) {
      form.append(h('label', { class: 'check' },
        h('input', { type: 'checkbox', name: 'onsite' }),
        h('span', {}, 'I am at this crossing right now. Use my location to confirm, which earns more points.')));
    }

    if (!ls.get('cg.token')) {
      form.append(h('div', { class: 'field' },
        h('label', { for: `${uid}-name` }, 'Display name for the leaderboard (public)'),
        h('input', { type: 'text', id: `${uid}-name`, name: 'name', maxlength: '30', autocomplete: 'nickname' })));
    }

    const submit = h('button', { type: 'submit', class: 'primary' }, 'Submit report');
    form.append(errorEl, h('div', { class: 'row' }, submit));

    // Disabling the button would drop keyboard focus, so repeated presses are ignored instead.
    let busy = false;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      busy = true;
      errorEl.textContent = '';
      try {
        await submitReport(form, crossing);
      } catch (err) {
        errorEl.textContent = err.message;
      } finally {
        busy = false;
      }
    });
    return form;
  }

  async function submitReport(form, crossing) {
    const data = new FormData(form);
    const body = {};
    for (const f of ['audible', 'button', 'tactile', 'vibration', 'kerb', 'kind']) {
      const v = data.get(f);
      if (v) body[f] = v;
    }
    const note = String(data.get('note') || '').trim();
    if (note) body.note = note;

    if (!crossing) {
      const label = String(data.get('label') || '').trim();
      if (!label) throw new Error('Describe the crossing, for example the street name.');
      if (!body.kind) throw new Error('Choose what type of crossing it is.');
      body.label = label;
    } else {
      body.key = crossing.key;
      if (Object.keys(body).length === 1) {
        throw new Error('Choose at least one answer or add a note.');
      }
    }

    let pos = null;
    if (!crossing || data.get('onsite')) {
      status('Getting your location...');
      pos = await getPosition();
      body.deviceLat = pos.lat;
      body.deviceLon = pos.lon;
    }

    if (!ls.get('cg.token')) {
      // The form was opened while signed in, so it has no name field.
      if (!data.has('name')) throw new Error('You are no longer signed in. Sign in or create an account on the My account page, then submit again.');
      const name = String(data.get('name') || '').trim();
      if (!name) throw new Error('Choose a display name for the leaderboard.');
      const reg = await api('api/users', { method: 'POST', body: { name } });
      ls.set('cg.token', reg.token);
    }

    let result;
    try {
      result = await api('api/reports', { method: 'POST', body });
    } catch (err) {
      if (err.status === 401) {
        ls.del('cg.token');
        throw new Error('This account was not recognised, so the report was not saved. Sign in or create an account on the My account page, then submit again.');
      }
      throw err;
    }

    const thanks = result.points > 0
      ? `Thank you. You earned ${plural(result.points, 'point')} and now have ${result.stats.points}.`
      : 'Thank you. Your report was saved. You reported those details recently, so no new points this time.';
    status(result.capped ? `${thanks} You reached today's points limit.` : thanks);

    if (crossing) {
      await loadCrossings(state.center, { quiet: true, focusKey: crossing.key });
    } else if (pos) {
      form.reset(); // so the next crossing does not start with this one's answers
      await loadCrossings({ lat: pos.lat, lon: pos.lon, name: 'your location' }, { quiet: true });
      const add = $('#add-crossing');
      if (add.contains(document.activeElement)) $('summary', add).focus(); // closing would hide the focused button
      add.open = false;
    }
  }

  // ---------- about: city data sources ----------

  let sourcesLoaded = false;
  async function loadSources() {
    if (sourcesLoaded) return;
    const box = $('#city-sources');
    try {
      const { sources } = await api('api/sources');
      sourcesLoaded = true;
      const on = sources.filter((s) => s.enabled && s.rows > 0);
      const off = sources.filter((s) => !(s.enabled && s.rows > 0));
      box.replaceChildren(
        on.length
          ? h('ul', {}, on.map((s) => h('li', {},
            `${s.name}: ${s.covers}. ${s.rows.toLocaleString('en')} locations` +
            `${s.dataDate ? `, city list updated ${monthYear(s.dataDate)}` : ''}. ${s.credit}. Licence: `,
            h('a', { href: s.licence.url, rel: 'noopener' }, s.licence.name), '. ',
            h('a', { href: s.page, rel: 'noopener' }, `${s.name} dataset page`), '.')))
          : h('p', {}, 'No city data has been loaded on this server yet.'),
        off.length ? h('p', {}, `Known but not in use here: ${off.map((s) => `${s.name} (${s.covers})${s.off ? `, because ${s.off.charAt(0).toLowerCase()}${s.off.slice(1).replace(/\.$/, '')}` : ''}`).join('; ')}.`) : '',
      );
    } catch (err) {
      box.replaceChildren(h('p', {}, `Could not load the list of city data sources: ${err.message}`));
    }
  }

  // ---------- export ----------

  function buildText() {
    const lines = [];
    // The date of the search, in local time: the list may be an old one restored from the last visit.
    const d = new Date(state.savedAt || Date.now());
    const date = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
    const filter = $('#filter');
    lines.push(state.route
      ? `Crossing Guide: crossings on or next to the walk ${state.center.name}`
      : `Crossing Guide: crossings near ${state.center.name}`);
    lines.push(state.route
      ? `Walk of about ${state.route.distanceM} metres. Looked up ${date}.`
      : `Search distance ${state.radius} metres. Looked up ${date}.`);
    if (filter.value !== 'all') {
      lines.push(`Only part of the list: ${visibleCrossings().length} of ${plural(state.crossings.length, 'crossing')}, filter "${filter.selectedOptions[0].textContent}".`);
    }
    if (state.stale) lines.push(`The OpenStreetMap part was older: from ${ago(state.stale)}.`);
    lines.push('Data: OpenStreetMap contributors and community reports.');
    for (const cr of state.credits || []) lines.push(`City data: ${cr.credit}. Licence: ${cr.licence.name}.`);
    if (state.mapMissing) lines.push(MAP_MISSING);
    lines.push('May be incomplete or out of date. Unknown means nobody has recorded it.');
    lines.push('');
    const asciiValue = (def, f) => {
      if (f.value == null) return 'unknown';
      const short = { yes: 'yes', no: 'no', locate: 'locator sound only', walk: 'walk sound only', incorrect: 'present, may be laid incorrectly', lowered: 'ramp or lowered curb', flush: 'flush with road', rolled: 'rolled curb', raised: 'no, full-height curb' };
      const sources = f.sources || (f.source === 'both' ? ['osm', 'community'] : [f.source]);
      const src = sources.map((s) => (s === 'osm' ? 'OSM' : s === 'city'
        ? `${f.city.name}${f.city.at ? ` ${new Date(f.city.at).getUTCFullYear()}` : ''}` : `community, ${f.count || 1}`)).join(' + ');
      const other = f.conflict && f.other ? (f.others || [f.other]).map((o) =>
        `; ${o.source === 'osm' ? 'OSM' : o.source === 'city' ? o.name : 'community'} says ${short[o.value] || o.value}`).join('') : '';
      return `${short[f.value] || f.value} (${src}${other})`;
    };
    const items = visibleCrossings();
    items.forEach((c, i) => {
      lines.push(`${i + 1}. ${c.label} - ${c.kindLabel}`);
      lines.push(`   ${c.alongM != null ? `${c.alongM} m from the start of the walk` : c.direction === 'here' ? 'At the search point' : `${c.distanceM} m ${c.direction}`}`);
      lines.push(`   Audible signal: ${asciiValue(FIELDS[0], c.fields.audible)}`);
      lines.push(`   Push button: ${asciiValue(FIELDS[1], c.fields.button)}`);
      lines.push(`   Tactile paving: ${asciiValue(FIELDS[2], c.fields.tactile)}`);
      lines.push(`   Vibrating button: ${asciiValue(FIELDS[3], c.fields.vibration)}`);
      lines.push(`   Curb cut: ${asciiValue(FIELDS[4], c.fields.kerb)}`);
      for (const n of c.notes || []) lines.push(`   Note: ${n.text}`);
      lines.push('');
    });
    return lines.join('\n').normalize('NFKD').replace(/[^\x09\x0a\x20-\x7e]/g, '');
  }

  function downloadText() {
    if (!state.center) return;
    const slug = state.center.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'crossings';
    const blob = new Blob([buildText()], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: `crossings-${slug}.txt` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    status('Text file created. Check your Downloads or Files app.');
  }

  async function copyText() {
    if (!state.center) return;
    const text = buildText();
    try {
      await navigator.clipboard.writeText(text);
      status('Copied the crossing list to the clipboard.');
    } catch {
      status('Could not copy automatically. Use Download as text file instead.', true);
    }
  }

  // ---------- leaderboard ----------

  let leaderboardId = 0;
  async function loadLeaderboard({ announce = false } = {}) {
    const id = ++leaderboardId;
    const select = $('#period');
    try {
      const { leaders } = await api(`api/leaderboard?period=${select.value}`);
      if (id !== leaderboardId) return; // the period was changed again meanwhile
      $('#leaders').replaceChildren(...(leaders.length
        ? leaders.map((l) => h('li', {},
          h('span', {}, `${l.name}: `),
          h('span', { class: 'pts' }, plural(l.points, 'point')),
          h('span', {}, `, ${plural(l.reports, 'report')}`)))
        : [h('li', {}, 'No points yet for this period. Be the first.')]));
      if (announce) status(`Leaderboard updated: ${select.selectedOptions[0].textContent}.`);
    } catch (err) {
      if (id !== leaderboardId) return;
      status(err.message, true);
    }
    const mine = $('#my-rank');
    mine.textContent = '';
    if (ls.get('cg.token')) {
      try {
        const me = await api('api/me');
        mine.textContent = me.rank
          ? `You are ranked ${me.rank} of all time with ${plural(me.points, 'point')}.`
          : 'You have no points yet. Report on a crossing to get started.';
      } catch { /* ignore */ }
    }
  }
  $('#period').addEventListener('change', () => loadLeaderboard({ announce: true }));

  // ---------- account ----------

  // Rebuilding the page removes the button that was pressed, so put focus on the page heading.
  function refreshMe() {
    $('#h-me').focus();
    renderMe();
  }

  async function renderMe() {
    const body = $('#me-body');
    body.replaceChildren();
    const token = ls.get('cg.token');

    if (!token) {
      const nameErr = h('p', { class: 'form-error', role: 'alert' });
      const create = h('form', { novalidate: true },
        h('h2', {}, 'Create an account'),
        h('p', {}, 'You only need a display name. It is shown publicly on the leaderboard.'),
        h('div', { class: 'field' },
          h('label', { for: 'new-name' }, 'Display name'),
          h('input', { type: 'text', id: 'new-name', maxlength: '30', autocomplete: 'nickname' })),
        nameErr,
        h('div', { class: 'row' }, h('button', { type: 'submit', class: 'primary' }, 'Create account')));
      create.addEventListener('submit', async (e) => {
        e.preventDefault();
        nameErr.textContent = '';
        try {
          const reg = await api('api/users', { method: 'POST', body: { name: $('#new-name').value.trim() } });
          ls.set('cg.token', reg.token);
          status(`Account created. Welcome, ${reg.user.name}.`);
          refreshMe();
        } catch (err) { nameErr.textContent = err.message; }
      });

      const codeErr = h('p', { class: 'form-error', role: 'alert' });
      const restore = h('form', { novalidate: true },
        h('h2', {}, 'Already have an account?'),
        h('p', {}, 'Enter your recovery code to sign in on this device.'),
        h('div', { class: 'field' },
          h('label', { for: 'code' }, 'Recovery code'),
          h('input', { type: 'text', id: 'code', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' })),
        codeErr,
        h('div', { class: 'row' }, h('button', { type: 'submit' }, 'Sign in')));
      restore.addEventListener('submit', async (e) => {
        e.preventDefault();
        codeErr.textContent = '';
        const code = $('#code').value.trim();
        const unknown = 'That recovery code was not recognised.';
        if (!/^[\w-]+$/.test(code)) {
          codeErr.textContent = unknown;
          return;
        }
        ls.set('cg.token', code);
        try {
          const me = await api('api/me');
          status(`Signed in as ${me.name}.`);
          refreshMe();
        } catch (err) {
          ls.del('cg.token');
          codeErr.textContent = err.status === 401 ? unknown : err.message;
        }
      });
      body.append(create, restore);
      return;
    }

    try {
      const me = await api('api/me');
      const renameErr = h('p', { class: 'form-error', role: 'alert' });
      const rename = h('form', { novalidate: true },
        h('div', { class: 'field' },
          h('label', { for: 'rename' }, 'Change display name'),
          h('input', { type: 'text', id: 'rename', maxlength: '30', value: me.name })),
        renameErr,
        h('div', { class: 'row' }, h('button', { type: 'submit' }, 'Save name')));
      rename.addEventListener('submit', async (e) => {
        e.preventDefault();
        renameErr.textContent = '';
        try {
          const updated = await api('api/me', { method: 'PATCH', body: { name: $('#rename').value.trim() } });
          status(`Display name changed to ${updated.name}.`);
          refreshMe();
        } catch (err) { renameErr.textContent = err.message; }
      });

      const codeBox = h('p', { class: 'code-box' }, token);
      const signOut = h('button', {
        type: 'button',
        onclick: () => {
          if (confirm('Sign out on this device? Keep your recovery code, or you will lose access to this account.')) {
            ls.del('cg.token');
            status('Signed out on this device.');
            refreshMe();
          }
        },
      }, 'Sign out on this device');

      if (ls.get('cg.token') !== token) return;
      // Replace, not append: two overlapping visits to this page would show everything twice.
      body.replaceChildren(
        h('p', {}, `Signed in as ${me.name}.`),
        h('p', {}, `${plural(me.points, 'point')} from ${plural(me.reports, 'report')}.` +
          (me.rank ? ` Ranked ${me.rank} of all time.` : '')),
        rename,
        h('details', {},
          h('summary', {}, 'Show my recovery code'),
          h('p', {}, 'Keep this somewhere safe. Anyone with this code can use your account. It lets you sign in on another device or in the Home Screen app.'),
          codeBox),
        h('div', { class: 'row' }, signOut),
      );
    } catch (err) {
      if (err.status === 401) {
        ls.del('cg.token');
        renderMe();
      } else {
        body.replaceChildren(h('p', { class: 'form-error' }, err.message));
      }
    }
  }

  // ---------- wiring ----------

  $('#search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('#q').value.trim();
    if (q.length < 2) {
      status('Type a place, address or bus stop first.', true);
      $('#q').focus();
      return;
    }
    searchByText(q);
  });

  $('#use-location').addEventListener('click', async () => {
    const id = ++searchId;
    status('Getting your location...');
    try {
      const pos = await getPosition();
      if (id !== searchId) return;
      showMatches([]); // these belonged to an earlier search by name
      await loadCrossings({ lat: pos.lat, lon: pos.lon, name: 'your location' });
    } catch (err) {
      if (id !== searchId) return;
      status(err.message, true);
    }
  });

  // ---------- walking route ----------

  async function refreshRoute(focusKey) {
    const id = ++searchId;
    try {
      const { from, to } = state.route;
      const data = await api(`api/route?fromLat=${from.lat}&fromLon=${from.lon}&toLat=${to.lat}&toLon=${to.lon}`);
      if (id !== searchId) return;
      state.route = data.route;
      state.crossings = data.crossings;
      state.summary = data.summary;
      state.stale = data.source && data.source.stale ? data.source.fetchedAt : null;
      state.credits = data.cityCredits || [];
      state.savedAt = Date.now();
      saveLast();
      renderResults({ focus: false });
      focusCrossing(focusKey);
    } catch (err) {
      if (id !== searchId) return;
      status(notRefreshed(err), true);
    }
  }

  async function resolvePlace(text, emptyMeansHere) {
    const q = text.trim();
    if (!q) {
      if (!emptyMeansHere) throw new Error('Enter where the walk ends.');
      const pos = await getPosition();
      return { lat: pos.lat, lon: pos.lon, name: 'your location' };
    }
    const { results } = await api(`api/geocode?q=${encodeURIComponent(q)}`);
    if (!results.length) throw new Error(`No place found for ${q}. Try adding the city.`);
    return { lat: results[0].lat, lon: results[0].lon, name: shortName(results[0].name) };
  }

  let routeBusy = false; // not a disabled button, which would drop keyboard focus
  $('#route-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (routeBusy) return;
    routeBusy = true;
    const id = ++searchId;
    try {
      status('Finding the walking route...');
      const from = await resolvePlace($('#route-from').value, true);
      const to = await resolvePlace($('#route-to').value, false);
      const data = await api(`api/route?fromLat=${from.lat}&fromLon=${from.lon}&toLat=${to.lat}&toLon=${to.lon}`);
      if (id !== searchId) return;
      showMatches([]);
      state.route = data.route;
      state.center = { lat: from.lat, lon: from.lon, name: `from ${from.name} to ${to.name}` };
      state.crossings = data.crossings;
      state.summary = data.summary;
      state.stale = data.source && data.source.stale ? data.source.fetchedAt : null;
      state.mapMissing = !!(data.source && data.source.mapMissing);
      state.credits = data.cityCredits || [];
      state.savedAt = Date.now();
      saveLast();
      renderResults({ focus: true });
      status(summaryText());
    } catch (err) {
      if (id === searchId) status(err.message, true);
    } finally {
      routeBusy = false;
    }
  });

  $('#radius').addEventListener('change', () => {
    // Focus stays on the menu: arrow keys change it one step at a time in some browsers.
    if (state.center && !state.route) loadCrossings(state.center, { focus: false });
  });
  $('#filter').addEventListener('change', () => {
    if (!state.center) return;
    renderResults();
    status(`Showing ${visibleCrossings().length} of ${plural(state.crossings.length, 'crossing')}.`);
  });
  $('#export-txt').addEventListener('click', downloadText);
  $('#copy-txt').addEventListener('click', copyText);

  {
    const add = $('#add-crossing');
    let built = false;
    add.addEventListener('toggle', () => {
      if (add.open && !built) {
        built = true;
        $('#add-crossing-body').append(buildReportForm({ crossing: null, idx: 0 }));
      }
    });
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* needs HTTPS; fine without */ });
  }

  // Deep link: ?lat=53.54&lon=-113.49&name=Bus%20stop&radius=400 searches straight away.
  function deepLink() {
    const q = new URLSearchParams(location.search);
    const lat = Number(q.get('lat'));
    const lon = Number(q.get('lon'));
    if (!q.has('lat') || !q.has('lon') || !Number.isFinite(lat) || !Number.isFinite(lon) ||
        Math.abs(lat) > 90 || Math.abs(lon) > 180) return false;
    const radius = q.get('radius');
    if (['200', '400', '800'].includes(radius)) {
      $('#radius').value = radius;
      state.radius = Number(radius);
    }
    const name = (q.get('name') || '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 80) || 'the linked location';
    history.replaceState(null, '', location.pathname + location.hash); // so a reload does not repeat it
    loadCrossings({ lat, lon, name });
    return true;
  }

  route();
  if (!deepLink()) restoreLast(false);
})();
