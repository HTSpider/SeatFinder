/* SeatFinder page: a cinema-style home (what's on, starting soon, popular) and a film page where you
   pick a day, a rough time and how many of you, then see which showings have seats together.
   Fetching lives in engine.js; turning chain data into seat grids lives in core.js. */
'use strict';

const $ = (s, r = document) => r.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'style') n.style.cssText = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) n.append(k.nodeType ? k : document.createTextNode(k));
  return n;
};

const DAYS = 7;
const TOD = [
  { id: 'any', label: 'Any time', sub: 'Show every time' },
  { id: 'morning', label: 'Morning', sub: 'Before 12:00', from: 0, to: 719 },
  { id: 'afternoon', label: 'Afternoon', sub: '12:00 – 17:00', from: 720, to: 1019 },
  { id: 'evening', label: 'Evening', sub: '17:00 – 20:00', from: 1020, to: 1199 },
  { id: 'late', label: 'Late', sub: 'From 20:00', from: 1200, to: 99999 }
];

const S = {
  settings: { area: 'town', party: 2, skipFront: 0, zone: 'any', side: 'centre', onlyFits: false },
  films: new Map(),        // film key -> film
  loaded: new Set(),       // "chain:id|YYYY-MM-DD" already fetched
  loadRun: 0, loading: false, sitesChanged: false,
  checking: 0,
  genre: 'All', query: '',
  pick: { film: null, day: null, tod: 'any' },
  open: null,              // expanded showing key
  showNoFit: false
};

// ---------------------------------------------------------------------------
// Dates, keys, small helpers
function nextDays() {
  const out = [], now = new Date();
  for (let i = 0; i < DAYS; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    out.push({ iso, i, dow: i === 0 ? 'Today' : i === 1 ? 'Tmrw' : d.toLocaleDateString('en-GB', { weekday: 'short' }), day: d.getDate(), mon: d.toLocaleDateString('en-GB', { month: 'short' }) });
  }
  return out;
}
const todayIso = () => nextDays()[0].iso;
const fmtDay = iso => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }); };
const filmKey = t => String(t).toLowerCase().replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/[^a-z0-9]+/g, ' ').replace(/\b(the|a|an)\b/g, ' ').replace(/\s+/g, ' ').trim();
const ck = c => c.chain + ':' + c.id;
const cinemaOf = s => allCinemas().find(c => c.chain === s.chain && c.id === s.cinemaId) || { name: s.cinemaId, chain: s.chain };
const hue = t => [...t].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) % 360, 7);
const runtimeText = m => m ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : '';
// Plain minutes since midnight: the date has moved on too, so today's times are all still to come.
const nowMinutes = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };

function areaCinemas() {
  return allCinemas().filter(c => S.settings.area === 'all' || SF.distanceKm(CENTRE, c) <= TOWN_KM);
}
const inArea = (s, set) => set.has(s.chain + ':' + s.cinemaId);
const areaSet = () => new Set(areaCinemas().map(ck));

function todOf(s) {
  const m = SF.dayMinutes(s.time);
  return TOD.find(t => t.id !== 'any' && m >= t.from && m <= t.to).id;
}

// ---------------------------------------------------------------------------
// Notes and loading pill
function note(msg, kind, action) {
  const box = $('#notes');
  if ([...box.children].some(n => n.dataset.msg === msg)) return;
  const n = el('div', { class: kind || '', 'data-msg': msg }, el('span', {}, msg), action ? el('button', { type: 'button', onclick: action.run }, action.label) : null);
  box.append(n);
  if (!action && kind === 'info') setTimeout(() => n.remove(), 12000);
}
function setLoading(on, text) {
  $('#loadPill').hidden = !on;
  if (text) $('#loadText').textContent = text;
}

// ---------------------------------------------------------------------------
// Loading showtimes for the week (only what isn't loaded yet for this area)
function addShowings(list, date) {
  for (const s of list) {
    s.date = date;
    const k = filmKey(s.film);
    let f = S.films.get(k);
    if (!f) { f = { key: k, title: s.film, shows: new Map() }; S.films.set(k, f); }
    // Vue has the richest film details, so let them win.
    const rich = s.chain === 'vue';
    for (const p of ['poster', 'banner', 'synopsis', 'cert', 'runtime', 'release', 'cast']) if (s[p] && (!f[p] || (rich && p !== 'runtime'))) f[p] = s[p];
    if (s.genres && s.genres.length && (!f.genres || !f.genres.length || rich)) f.genres = s.genres;
    if (rich) f.title = s.film;
    if (!f.shows.has(s.key)) f.shows.set(s.key, s);
  }
}

// Only what's missing is asked for again.
const again = { label: 'Try again', run: () => { $('#notes').innerHTML = ''; loadWeek(); softRender(); } };
async function loadWeek() {
  const run = ++S.loadRun;
  const days = nextDays();
  const byChain = {};
  for (const c of areaCinemas()) (byChain[c.chain] ||= []).push(c);
  S.loading = true; S.sitesChanged = false; S.week = days[0].iso;
  setLoading(true, 'Getting showtimes…');
  let done = 0, total = 0;
  await Promise.all(Object.entries(byChain).map(async ([chain, list]) => {
    const src = sources[chain];
    const todo = [];
    for (const d of days) for (const c of list) if (!S.loaded.has(ck(c) + '|' + d.iso)) todo.push([c, d]);
    if (!todo.length) return;
    total += todo.length;
    try { await src.prepare(note); } catch (e) { note(`${CHAINS[chain].name}: ${e.message}`, '', again); return; }
    let fails = 0;
    for (const [c, d] of todo) {
      if (run !== S.loadRun) return;
      try {
        addShowings(await src.showings(c, d.iso), d.iso);
        S.loaded.add(ck(c) + '|' + d.iso);
        fails = 0;
      } catch (e) {
        if (++fails >= 3) { note(`${CHAINS[chain].name} isn't answering right now, so some of its times are missing. Try again in a few minutes.`, '', again); return; }
      }
      done++;
      setLoading(true, `Getting ${d.i === 0 ? 'today' : d.dow}'s times…`);
      renderSoon();
      await sleep(src.gap);
    }
  }));
  if (run !== S.loadRun) return;
  S.loading = false;
  setLoading(false);
  scheduleClose();
  render();
  // Odeon or Cineworld told us about more cinemas nearby: load those too.
  if (S.sitesChanged && S.settings.area === 'all') loadWeek();
}
onSitesChanged = () => { S.sitesChanged = true; renderFooter(); };

let closeTimer = null;
function scheduleClose() {
  clearTimeout(closeTimer);
  closeTimer = setTimeout(() => { if (!S.loading && !S.checking) closeWorkers(); }, 90 * 1000);
}

// ---------------------------------------------------------------------------
// Seat checks, for the showings you're looking at
async function checkSeats(list) {
  const fresh = s => s.checkedAt && Date.now() - s.checkedAt < TTL;
  const todo = list.filter(s => !s.soldOut && !fresh(s) && !s.pending);
  for (const s of list) if (s.soldOut) s.soldOutFlag = true;
  if (!todo.length) return;
  for (const s of todo) { s.pending = true; s.error = null; }
  renderResults();
  S.checking++;
  const byChain = {};
  for (const s of todo.sort((a, b) => SF.dayMinutes(a.time) - SF.dayMinutes(b.time))) (byChain[s.chain] ||= []).push(s);
  await Promise.all(Object.entries(byChain).map(async ([chain, ss]) => {
    const src = sources[chain];
    try { await src.prepare(note); } catch (e) { for (const s of ss) { s.pending = false; s.error = e.message; } return; }
    let i = 0, fails = 0;
    const worker = async () => {
      while (i < ss.length) {
        const s = ss[i++];
        try {
          s.grid = await src.seats(s);
          s.error = s.grid ? null : 'No seat map';
          s.checkedAt = Date.now();
          fails = 0;
        } catch (e) {
          s.error = e.message;
          if (++fails >= 4) {
            note(`${CHAINS[chain].name} is limiting how fast seats can be checked. Wait a few minutes and try again.`);
            for (const r of ss.slice(i)) { r.pending = false; r.error = 'Not checked'; }
            i = ss.length;
          }
        }
        s.pending = false;
        renderResultsSoon();
        await sleep(src.gap);
      }
    };
    await Promise.all(Array.from({ length: src.concurrency }, worker));
  }));
  S.checking--;
  renderResults();
  scheduleClose();
}

// Seats move while the page sits open, so a time is looked at again when you open it or come back to it.
// checkSeats leaves anything under 3 minutes old alone.
function recheck(s) { if (s.date >= todayIso()) checkSeats([s]); }
function cameBack() {
  if (!document.hidden && S.week && S.week !== todayIso()) { newDay(); return; }
  const s = !document.hidden && route().name === 'film' && currentShows().find(x => x.key === S.open);
  if (s && s.checkedAt && !s.error) recheck(s);
}
// The page was left open since another day: finished days go, and the week and its seats are looked at again.
function newDay() {
  const today = todayIso();
  for (const f of S.films.values()) for (const [k, s] of f.shows) {
    if (s.date < today) f.shows.delete(k);
    else { s.grid = null; s.checkedAt = 0; s.error = null; }
  }
  S.loaded.clear();
  if (S.pick.day && S.pick.day < today) { S.pick.day = today; S.pick.chosen = false; S.open = null; }
  loadWeek();
  if (route().name === 'home') softRender();
  else { renderSteps(); renderResults(); }   // seats are checked as the times come in
}

function verdict(s) {
  if (s.pending) return { cls: 'pending', text: 'Checking…' };
  if (s.soldOutFlag) return { cls: 'nofit', text: 'Sold out' };
  if (s.error) return { cls: 'nofit', text: "Couldn't check", sub: 'See it on the booking page' };
  if (!s.grid) return { cls: 'pending', text: 'Checking…' };
  const a = SF.analyse(s.grid, S.settings.party, S.settings.skipFront, pref());
  s.result = a;
  let seats = 0, taken = 0;
  for (const r of s.grid.rows) for (const x of r.seats) if (x.s !== 'W') { seats++; if (x.s === 'T') taken++; }
  s.busy = seats ? taken / seats : 0;
  if (a.fits && !a.fitsPref) {
    const b = a.best.seats;
    return { cls: 'near', text: rowsWord(a.best.depth), sub: `Row ${a.best.row}, ${b[0]}${b.length > 1 ? '–' + b[b.length - 1] : ''}` };
  }
  if (a.fits) {
    const b = a.best.seats;
    return { cls: 'fit', text: a.max >= 20 ? 'Plenty of seats' : `${a.max} seats together`, sub: `Best: row ${a.best.row}, ${b[0]}${b.length > 1 ? '–' + b[b.length - 1] : ''}` };
  }
  return { cls: 'nofit', text: a.max ? `Only ${a.max} together` : 'Full', sub: `${a.free} seats left in total` };
}

// ---------------------------------------------------------------------------
// Router
function route() {
  const h = location.hash.replace(/^#\/?/, '');
  if (h.startsWith('film/')) return { name: 'film', key: decodeURIComponent(h.slice(5)) };
  return { name: 'home' };
}
let renderTimer = null;
function renderSoon() { if (!renderTimer) renderTimer = setTimeout(() => { renderTimer = null; softRender(); }, 300); }
function render() {
  const r = route();
  const v = $('#view');
  v.innerHTML = '';
  if (r.name === 'film') renderFilm(v, r.key); else renderHome(v);
  renderFooter();
}
// While data streams in, refresh without losing your place.
function softRender() {
  const r = route();
  if (r.name === 'home') { const y = scrollY; render(); scrollTo(0, y); }
  else if (r.name === 'film') { if (!$('#steps')) render(); else { renderSteps(); renderResults(); autoCheck(); } }
}

// ---------------------------------------------------------------------------
// Home
function visibleFilms() {
  const set = areaSet();
  const q = S.query.trim().toLowerCase();
  return [...S.films.values()]
    .map(f => ({ f, shows: [...f.shows.values()].filter(s => inArea(s, set)) }))
    .filter(x => x.shows.length && (!q || x.f.title.toLowerCase().includes(q)));
}

function posterEl(f) {
  return el('div', { class: 'pimg' }, f.poster ? el('img', { src: f.poster, alt: '', loading: 'lazy', onerror: e => e.target.replaceWith(genPoster(f)) }) : genPoster(f));
}
function genPoster(f) {
  return el('div', { class: 'gen', style: `--h:${hue(f.title)}` }, el('span', {}, f.title));
}
const filmHref = f => '#/film/' + encodeURIComponent(f.key);

function card(f, meta) {
  return el('a', { class: 'poster-card', href: filmHref(f) }, posterEl(f), el('div', { class: 't' }, f.title), el('div', { class: 'm' }, meta));
}

function renderHome(v) {
  const films = visibleFilms();
  if (!films.length) {
    if (S.loading || !S.loadRun) { v.append(skeletonHome()); return; }
    v.append(el('div', { class: 'wrap' }, el('div', { class: 'empty' }, el('b', {}, S.query ? 'No films match that search' : 'Nothing found'),
      S.query ? 'Try another name.' : 'The cinemas may not be answering. Try again in a few minutes, or switch to Greater Manchester.')));
    return;
  }
  const popular = [...films].sort((a, b) => b.shows.length - a.shows.length);
  const heroPick = popular.slice(0, 5).find(x => x.f.banner) || popular[0];
  const hf = heroPick.f;
  const cinemaCount = new Set(heroPick.shows.map(s => s.chain + s.cinemaId)).size;

  // The film with the most showings
  v.append(el('section', { class: 'hero' },
    el('div', { class: 'hero-bg' + (hf.banner ? '' : ' blur'), style: `background-image:url("${hf.banner || hf.poster || ''}")` }),
    el('div', { class: 'hero-in' },
      el('h1', {}, hf.title),
      el('div', { class: 'facts' }, hf.cert ? el('span', {}, String(hf.cert).toUpperCase()) : null, hf.runtime ? el('span', {}, runtimeText(hf.runtime)) : null,
        el('span', {}, `${heroPick.shows.length} showings at ${cinemaCount} cinema${cinemaCount === 1 ? '' : 's'} this week`)),
      el('a', { class: 'btn primary', href: filmHref(hf) }, 'Find seats'))));

  const wrap = el('div', { class: 'wrap' });
  v.append(wrap);

  // Starting soon (today)
  const today = todayIso(), now = nowMinutes();
  const soon = [];
  for (const x of films) {
    const next = x.shows.filter(s => s.date === today && SF.dayMinutes(s.time) >= now - 5 && SF.dayMinutes(s.time) <= now + 180)
      .sort((a, b) => SF.dayMinutes(a.time) - SF.dayMinutes(b.time))[0];
    if (next) soon.push({ f: x.f, s: next });
  }
  soon.sort((a, b) => SF.dayMinutes(a.s.time) - SF.dayMinutes(b.s.time));
  if (soon.length) wrap.append(section('Starting soon', null, el('div', { class: 'row' },
    soon.slice(0, 14).map(({ f, s }) => card(f, `${s.time}, ${CHAINS[s.chain].name} ${cinemaOf(s).name}`)))));

  // All films, with genre filter
  const genres = new Map();
  for (const x of films) for (const g of x.f.genres || []) genres.set(g, (genres.get(g) || 0) + 1);
  const topGenres = ['All', ...[...genres.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(e => e[0])];
  if (!topGenres.includes(S.genre)) S.genre = 'All';
  const shown = films.filter(x => S.genre === 'All' || (x.f.genres || []).includes(S.genre)).sort((a, b) => b.shows.length - a.shows.length || a.f.title.localeCompare(b.f.title));
  wrap.append(section('All films',
    topGenres.length > 2 ? segEl(topGenres.map(g => [g, g]), S.genre, g => { S.genre = g; softRender(); }, 'Kind of film') : null,
    el('div', { class: 'grid' }, shown.map(x => card(x.f, `${x.shows.length} showing${x.shows.length === 1 ? '' : 's'}`)))));
}

function section(title, right, body) {
  return el('section', { class: 'section' }, el('div', { class: 'section-head' }, el('h2', {}, title), right), body);
}
// One choice out of a few, side by side.
function segEl(opts, on, pick, name) {
  return el('div', { class: 'seg', role: 'radiogroup', 'aria-label': name }, opts.map(([id, label, off]) =>
    el('button', { type: 'button', role: 'radio', 'aria-checked': String(id === on), disabled: !!off, onclick: () => pick(id) }, label)));
}

function skeletonHome() {
  const f = el('div');
  f.append(el('section', { class: 'hero' }, el('div', { class: 'hero-bg skel' }), el('div', { class: 'hero-in' }, el('h1', {}, 'Finding films near you…'))));
  const row = el('div', { class: 'row' });
  for (let i = 0; i < 8; i++) row.append(el('div', {}, el('div', { class: 'skel', style: 'aspect-ratio:2/3' }), el('div', { class: 'skel', style: 'height:14px;margin-top:12px;width:70%' })));
  f.append(el('div', { class: 'wrap' }, section('Starting soon', null, row)));
  return f;
}

// ---------------------------------------------------------------------------
// Film page
function renderFilm(v, key) {
  const f = S.films.get(key);
  if (!f) {
    v.append(el('div', { class: 'wrap' }, el('a', { class: 'back', href: '#/' }, 'All films'),
      S.loading ? el('div', { class: 'empty' }, el('b', {}, 'Loading…'), 'Getting showtimes.') : el('div', { class: 'empty' }, el('b', {}, 'Film not found'), 'It may not be showing this week.')));
    return;
  }
  if (S.pick.film !== key) { S.pick = { film: key, day: todayIso(), tod: 'any' }; S.open = null; S.showNoFit = false; }
  v.append(el('div', { class: 'book' },
    el('aside', { class: 'side' }, el('a', { class: 'back', href: '#/' }, 'All films'), posterEl(f), el('div', {}, el('h1', {}, f.title),
      el('div', { class: 'facts' }, [f.cert ? String(f.cert).toUpperCase() : '', runtimeText(f.runtime), (f.genres || []).slice(0, 2).join(', ')].filter(Boolean).map(x => el('span', {}, x)))),
      el('div', { id: 'party' })),
    el('section', { class: 'times' }, el('div', { class: 'when', id: 'steps' }), el('div', { id: 'results' }))));
  renderSteps();
  renderResults();
  scrollTo(0, 0);
  autoCheck();
}

// The film opens on today, or the next day it's on. Seats are checked as the times come in, each showing once.
function autoCheck() {
  const f = S.films.get(S.pick.film);
  if (!f) return;
  const loaded = d => areaCinemas().every(c => S.loaded.has(ck(c) + '|' + d));
  if (!S.pick.chosen && !filmShows(f, S.pick.day).length && loaded(S.pick.day)) {
    const next = nextDays().find(d => d.iso > S.pick.day && filmShows(f, d.iso).length);
    if (next) { S.pick.day = next.iso; renderSteps(); renderResults(); }
  }
  const todo = currentShows().filter(s => !s.error && !s.checkedAt && !s.pending);
  if (todo.length) checkSeats(todo);
}

function filmShows(f, day) {
  const set = areaSet();
  const today = todayIso(), now = nowMinutes();
  return [...f.shows.values()].filter(s => inArea(s, set) && (!day || s.date === day) && (s.date !== today || SF.dayMinutes(s.time) >= now - 10));
}

function renderSteps() {
  const box = $('#steps'), who = $('#party');
  const f = S.films.get(S.pick.film);
  if (!box || !f) return;
  const cins = areaCinemas(), all = filmShows(f), today = todayIso();
  const pick = (k, v) => { S.pick[k] = v; S.pick.chosen = true; S.open = null; afterPick(); };
  const dayShows = all.filter(s => s.date === S.pick.day);
  box.replaceChildren(
    segEl(nextDays().map(d => [d.iso, d.iso === today ? 'Today' : `${d.dow} ${d.day}`,
      cins.every(c => S.loaded.has(ck(c) + '|' + d.iso)) && !all.some(s => s.date === d.iso)]), S.pick.day, d => pick('day', d), 'Day'),
    segEl(TOD.map(t => [t.id, t.label, t.id !== 'any' && !dayShows.some(s => todOf(s) === t.id)])
      .filter(t => t[0] !== 'morning' || !t[2] || S.pick.tod === 'morning'), S.pick.tod, t => pick('tod', t), 'Time of day'));

  const set = (k, v) => { S.settings[k] = v; save(); renderSteps(); renderResults(); };
  who.replaceChildren(
    el('h2', {}, 'How many of you?'),
    el('div', { class: 'party' },
      el('button', { type: 'button', 'aria-label': 'One fewer', disabled: S.settings.party <= 1, onclick: () => setParty(-1) }, '−'),
      el('output', { 'aria-live': 'polite' }, String(S.settings.party)),
      el('button', { type: 'button', 'aria-label': 'One more', onclick: () => setParty(1) }, '+')),
    el('h2', {}, 'Where do you like to sit?'),
    segEl([['back', 'Back'], ['middle', 'Middle'], ['front', 'Front'], ['any', 'Any']], S.settings.zone, z => set('zone', z), 'Rows'),
    segEl([['centre', 'Centre'], ['aisle', 'Aisle'], ['any', 'Any']], S.settings.side, x => set('side', x), 'Side'),
    el('label', { class: 'opt' }, 'Skip the front rows',
      el('select', { onchange: e => set('skipFront', +e.target.value) },
        [0, 1, 2, 3, 4].map(n => el('option', { value: n, selected: n === S.settings.skipFront }, n ? String(n) : 'None')))),
    el('label', { class: 'opt' }, 'Only times that fit',
      el('input', { type: 'checkbox', role: 'switch', checked: S.settings.onlyFits, onchange: e => set('onlyFits', e.target.checked) })));
}

// Where a block of seats actually is, in plain words.
const rowsWord = d => d < 0.34 ? 'Front rows' : d < 0.67 ? 'Middle rows' : 'Back rows';
const pref = () => ({ zone: S.settings.zone, side: S.settings.side });

function setParty(d) {
  S.settings.party = Math.min(15, Math.max(1, S.settings.party + d));
  save(); renderSteps(); renderResults();
}

function afterPick() {
  renderSteps();
  renderResults();
  const list = currentShows();
  if (list.length) checkSeats(list);
}

function currentShows() {
  const f = S.films.get(S.pick.film);
  if (!f || !S.pick.day) return [];
  return filmShows(f, S.pick.day)
    .filter(s => S.pick.tod === 'any' || todOf(s) === S.pick.tod)
    .sort((a, b) => SF.dayMinutes(a.time) - SF.dayMinutes(b.time) || a.chain.localeCompare(b.chain));
}

let resultsTimer = null;
function renderResultsSoon() { if (!resultsTimer) resultsTimer = setTimeout(() => { resultsTimer = null; renderResults(); }, 200); }

// Results: one block per cinema, each a grid of compact time tiles (like a cinema's own listings).
// Clicking a tile opens its seat map underneath that cinema's tiles.
const seenTiles = new Set();
function renderResults() {
  const box = $('#results');
  if (!box) return;
  box.innerHTML = '';
  const list = currentShows();
  const n = S.settings.party;
  const vs = list.map(s => ({ s, v: verdict(s) }));
  const fits = vs.filter(x => x.v.cls === 'fit').length;
  const pend = vs.filter(x => x.v.cls === 'pending').length;
  if (!list.length) {
    const waiting = !areaCinemas().every(c => S.loaded.has(ck(c) + '|' + S.pick.day)) && S.loading;
    box.append(el('div', { class: 'empty' }, el('b', {}, waiting ? 'Getting times…' : S.pick.tod === 'any' ? 'No more times that day' : 'No times then')));
    return;
  }
  if (!fits && !pend) box.append(el('p', { class: 'nofits' }, `No showing has ${n} together where you like to sit.`));

  // Group by cinema: the cinemas with the most matches first.
  const groups = new Map();
  for (const x of vs) {
    const k = x.s.chain + ':' + x.s.cinemaId;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(x);
  }
  const order = [...groups.values()].sort((A, B) => B.filter(x => x.v.cls === 'fit').length - A.filter(x => x.v.cls === 'fit').length
    || cinemaOf(A[0].s).name.localeCompare(cinemaOf(B[0].s).name));
  let hidden = 0;
  for (const all of order) {
    const g = S.settings.onlyFits ? all.filter(x => x.v.cls !== 'nofit') : all;
    hidden += all.length - g.length;
    if (!g.length) continue;
    const s0 = g[0].s, c = cinemaOf(s0);
    const tiles = el('div', { class: 'tiles' }, g.sort((A, B) => SF.dayMinutes(A.s.time) - SF.dayMinutes(B.s.time)).map(x => tile(x.s, x.v)));
    const open = g.find(x => x.s.key === S.open);
    box.append(el('section', { class: 'cinema-block' }, el('h2', {}, `${CHAINS[s0.chain].name} ${c.name}`),
      tiles,
      open ? detail(open.s, open.v) : null));
  }
  if (hidden) box.append(el('button', { type: 'button', class: 'btn', onclick: () => { S.settings.onlyFits = false; save(); renderSteps(); renderResults(); } },
    `Show ${hidden} more that ${hidden === 1 ? "doesn't" : "don't"} fit`));
}

function tile(s, v) {
  const open = S.open === s.key;
  const first = !seenTiles.has(s.key); seenTiles.add(s.key);
  const short = v.cls === 'fit' && s.result ? (s.result.max >= 20 ? 'Plenty of seats' : `${s.result.max} together`) : v.text;
  return el('button', { type: 'button', class: `tile ${v.cls}${open ? ' open' : ''}`, style: first ? '' : 'animation:none', 'aria-expanded': String(open),
    onclick: () => { S.open = open ? null : s.key; S.openShown = null; renderResults(); if (!open) recheck(s); } },
    el('span', { class: 't-time' }, s.time),
    el('span', { class: 't-verdict' }, short),
    s.tags.length ? el('span', { class: 't-meta' }, s.tags.slice(0, 2).map(shortTag).join(', ')) : null);
}
const shortTag = t => t.replace(/ultra lux and lux/i, 'Lux').replace(/infinity vision/i, 'Infinity').replace(/dolby cinema/i, 'Dolby').replace(/recliners?/i, 'Recliner');

function detail(s, v) {
  const a = s.grid ? SF.analyse(s.grid, S.settings.party, S.settings.skipFront, pref()) : null;
  const node = el('div', { class: 'detail ' + v.cls });
  if (S.openShown === s.key) node.style.animation = 'none';
  S.openShown = s.key;
  const side = el('div', { class: 'detail-side' },
    el('div', { class: 'd-time' }, s.time, s.endTime && s.endTime !== s.time ? el('small', {}, 'ends ' + s.endTime) : null),
    el('div', { class: 'd-info' }, [s.screen, ...s.tags].filter(Boolean).join(', ')),
    el('div', { class: 'd-verdict' }, v.text),
    a ? el('p', { class: 'more-sum' }, a.fits && a.best
      ? [a.fitsPref ? `Best spot for ${S.settings.party}: ` : `${rowsWord(a.best.depth)} only. Best there: `, el('b', {}, `row ${a.best.row}, seats ${a.best.seats.join(', ')}`)]
      : ['Most seats together: ', el('b', {}, String(a.max)), a.maxRow ? ` (row ${a.maxRow})` : '']) : null,
    s.grid ? el('div', { class: 'busy' }, `${Math.round(s.busy * 100)}% full, ${a ? a.free : 0} seats free`) : null,
    el('a', { class: 'btn primary', href: s.url, target: '_blank', rel: 'noopener' }, `Book at ${CHAINS[s.chain].name}`),
    s.price ? el('span', { class: 'note' }, 'From ' + s.price) : null);
  node.append(side, s.grid ? seatMap(s.grid, a) : el('div', { class: 'map nomap' }, s.pending ? 'Checking seats…' : 'No seat map for this one.'));
  return node;
}

function seatMap(g, a) {
  const width = g.maxCol - g.minCol + 1;
  const rw = ($('#results') || document.body).clientWidth;
  const room = Math.min(1000, rw > 900 ? rw - 480 : rw - 60);
  const sz = Math.max(6, Math.min(26, Math.floor(room / width) - 3));
  const best = new Set(a && a.best ? a.best.cols.map(col => a.best.row + '|' + col) : []);
  const map = el('div', { class: 'map', style: `--sz:${sz}px` }, el('div', { class: 'screen' }, 'Screen'));
  g.rows.forEach((r, ri) => {
    const cells = el('div', { class: 'cells', style: `grid-template-columns:repeat(${width}, var(--sz))` });
    const byCol = new Map(r.seats.map(x => [x.col, x]));
    for (let col = g.minCol; col <= g.maxCol; col++) {
      const seat = byCol.get(col);
      cells.append(seat ? el('span', { class: 'seat ' + (best.has(r.label + '|' + col) ? 'B' : seat.s), title: seat.label + (seat.area ? ', ' + seat.area : '') }) : el('span'));
    }
    map.append(el('div', { class: 'mrow' + (ri < S.settings.skipFront ? ' skipped' : '') + (S.settings.zone !== 'any' && SF.inZone(g, ri, S.settings.zone) ? ' zone' : '') }, el('span', { class: 'rl' }, r.label), cells, el('span', { class: 'rl' }, r.label)));
  });
  map.append(el('div', { class: 'legend' },
    el('span', {}, el('i', { class: 'seat B' }), 'Best for you'), el('span', {}, el('i', { class: 'seat F' }), 'Free'),
    el('span', {}, el('i', { class: 'seat T' }), 'Taken'), el('span', {}, el('i', { class: 'seat W' }), 'Wheelchair / companion')));
  return map;
}

// ---------------------------------------------------------------------------
// Nav, footer, settings, start-up
function renderFooter() {
  const names = areaCinemas().map(c => `${CHAINS[c.chain].name} ${c.name}`);
  $('#cinemaList').textContent = (S.settings.area === 'town' ? 'Town centre: ' : 'Greater Manchester: ') + names.join(', ');
}
function renderArea() {
  for (const b of document.querySelectorAll('.area button')) b.setAttribute('aria-checked', String(b.dataset.area === S.settings.area));
}
const save = () => chrome.storage.local.set({ settings2: S.settings });

async function hasAccess() {
  try { return await chrome.permissions.contains({ origins: chrome.runtime.getManifest().host_permissions }); } catch { return true; }
}
function askAccess() {
  // Firefox and Zen ask before an add-on may read other sites. Must run straight from the click.
  let p; try { p = chrome.permissions.request({ origins: chrome.runtime.getManifest().host_permissions }); } catch { p = Promise.resolve(true); }
  Promise.resolve(p).catch(() => false).then(ok => { if (ok) { $('#notes').innerHTML = ''; loadWeek(); } });
}

(async function init() {
  const stored = await chrome.storage.local.get(['settings2', 'settings']);
  if (stored.settings2) Object.assign(S.settings, stored.settings2);
  else if (stored.settings) { S.settings.party = stored.settings.party || 2; S.settings.skipFront = stored.settings.skipFront || 0; }
  await loadSiteLists();

  for (const b of document.querySelectorAll('.area button')) b.onclick = () => {
    if (S.settings.area === b.dataset.area) return;
    S.settings.area = b.dataset.area; save(); renderArea(); render(); loadWeek();
  };
  $('#search').oninput = e => { S.query = e.target.value; if (route().name !== 'home') location.hash = '#/'; else softRender(); };
  addEventListener('hashchange', render);
  document.addEventListener('visibilitychange', cameBack);
  addEventListener('beforeunload', () => closeWorkers());

  renderArea();
  render();
  if (await hasAccess()) loadWeek();
  else note('SeatFinder needs your OK to read the cinema websites (Vue, Odeon, Cineworld).', 'info', { label: 'Allow', run: askAccess });
})();
