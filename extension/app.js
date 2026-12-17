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
const nowMinutes = () => { const d = new Date(); return SF.dayMinutes(`${d.getHours()}:${d.getMinutes()}`); };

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

async function loadWeek() {
  const run = ++S.loadRun;
  const days = nextDays();
  const byChain = {};
  for (const c of areaCinemas()) (byChain[c.chain] ||= []).push(c);
  S.loading = true; S.sitesChanged = false;
  setLoading(true, 'Getting showtimes…');
  let done = 0, total = 0;
  await Promise.all(Object.entries(byChain).map(async ([chain, list]) => {
    const src = sources[chain];
    const todo = [];
    for (const d of days) for (const c of list) if (!S.loaded.has(ck(c) + '|' + d.iso)) todo.push([c, d]);
    if (!todo.length) return;
    total += todo.length;
    try { await src.prepare(note); } catch (e) { note(`${CHAINS[chain].name}: ${e.message}`); return; }
    let fails = 0;
    for (const [c, d] of todo) {
      if (run !== S.loadRun) return;
      try {
        addShowings(await src.showings(c, d.iso), d.iso);
        S.loaded.add(ck(c) + '|' + d.iso);
        fails = 0;
      } catch (e) {
        if (++fails >= 3) { note(`${CHAINS[chain].name} isn't answering right now, so some of its times are missing. Try again in a few minutes.`); return; }
      }
      done++;
      setLoading(true, `Getting showtimes · ${d.i === 0 ? 'today' : d.dow}`);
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
  else if (r.name === 'film') { if (!$('#steps')) render(); else { renderSteps(); renderHeadIfMissing(r.key); } }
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

function posterEl(f, extra) {
  return el('div', { class: 'pimg' },
    f.poster ? el('img', { src: f.poster, alt: '', loading: 'lazy', onerror: e => e.target.replaceWith(genPoster(f)) }) : genPoster(f),
    extra);
}
function genPoster(f) {
  return el('div', { class: 'gen', style: `--h:${hue(f.title)}` }, el('i', {}, 'SeatFinder'), el('span', {}, f.title));
}
function certEl(c) { return c ? el('span', { class: 'cert c' + String(c).toLowerCase().replace(/[^a-z0-9]/g, '') }, String(c).toUpperCase()) : null; }
const filmHref = f => '#/film/' + encodeURIComponent(f.key);

function card(f, opts = {}) {
  return el('a', { class: 'poster-card', href: filmHref(f) },
    posterEl(f, [opts.rank ? el('span', { class: 'rank' }, String(opts.rank)) : null,
      opts.badge ? el('span', { class: 'badge' }, opts.badge) : null,
      opts.soon ? el('div', { class: 'soon' }, opts.soon.time) : null]),
    el('div', { class: 't' }, f.title),
    el('div', { class: 'm' }, opts.meta || [f.cert ? String(f.cert).toUpperCase() : '', runtimeText(f.runtime)].filter(Boolean).join(' · ')));
}

function renderHome(v) {
  const films = visibleFilms();
  if (!films.length) {
    if (S.loading || !S.loaded.size) { v.append(skeletonHome()); return; }
    v.append(el('div', { class: 'wrap' }, el('div', { class: 'empty' }, el('b', {}, S.query ? 'No films match that search' : 'Nothing found'),
      S.query ? 'Try another name.' : 'The cinemas may not be answering. Try again in a few minutes, or switch to Greater Manchester.')));
    return;
  }
  const popular = [...films].sort((a, b) => b.shows.length - a.shows.length);
  const heroPick = popular.slice(0, 5).find(x => x.f.banner) || popular[0];
  const hf = heroPick.f;
  const cinemaCount = new Set(heroPick.shows.map(s => s.chain + s.cinemaId)).size;

  // Hero
  v.append(el('section', { class: 'hero' },
    el('div', { class: 'hero-bg' + (hf.banner ? '' : ' blur'), style: `background-image:url("${hf.banner || hf.poster || ''}")` }),
    el('div', { class: 'hero-in' },
      hf.poster ? el('img', { class: 'hero-poster', src: hf.poster, alt: '' }) : null,
      el('div', {},
        el('span', { class: 'eyebrow' }, 'Most showings this week'),
        el('h1', {}, hf.title),
        el('div', { class: 'facts' }, certEl(hf.cert), hf.runtime ? el('span', {}, runtimeText(hf.runtime)) : null,
          (hf.genres || []).length ? el('span', { class: 'dot-sep' }, hf.genres.slice(0, 3).join(', ')) : null,
          el('span', { class: 'dot-sep' }, `${heroPick.shows.length} showings at ${cinemaCount} cinema${cinemaCount === 1 ? '' : 's'}`)),
        hf.synopsis ? el('p', { style: 'margin-top:14px' }, hf.synopsis) : null,
        el('div', { class: 'btns' },
          el('a', { class: 'btn primary', href: filmHref(hf) }, 'Find seats', el('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, svgPath('M5 12h14M13 6l6 6-6 6'))))))));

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
  if (soon.length) wrap.append(section('Starting soon', 'In the next 3 hours', el('div', { class: 'row' },
    soon.slice(0, 14).map(({ f, s }) => card(f, { soon: { time: s.time }, meta: `${inMinutes(SF.dayMinutes(s.time) - now)} · ${CHAINS[s.chain].name} ${cinemaOf(s).name}` })))));

  // Popular
  wrap.append(section('Popular this week', 'Most showings near you', el('div', { class: 'row' },
    popular.slice(0, 10).map((x, i) => card(x.f, { rank: i + 1, meta: `${x.shows.length} showings` })))));

  // New releases
  const cutoff = new Date(); cutoff.setDate(cutoff.getDate() - 14);
  const cut = cutoff.toISOString().slice(0, 10);
  const fresh = films.filter(x => x.f.release && x.f.release >= cut).sort((a, b) => b.f.release.localeCompare(a.f.release));
  if (fresh.length) wrap.append(section('New releases', 'Out in the last two weeks', el('div', { class: 'row' },
    fresh.slice(0, 14).map(x => card(x.f, { badge: x.f.release >= today ? 'New' : null, meta: 'Released ' + new Date(x.f.release).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) })))));

  // All films, with genre filter
  const genres = new Map();
  for (const x of films) for (const g of x.f.genres || []) genres.set(g, (genres.get(g) || 0) + 1);
  const topGenres = ['All', ...[...genres.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(e => e[0])];
  if (!topGenres.includes(S.genre)) S.genre = 'All';
  const shown = films.filter(x => S.genre === 'All' || (x.f.genres || []).includes(S.genre)).sort((a, b) => a.f.title.localeCompare(b.f.title));
  wrap.append(section('Now showing', `${films.length} films`, [
    topGenres.length > 2 ? el('div', { class: 'filters' }, topGenres.map(g => el('button', { type: 'button', class: 'pill', 'aria-pressed': String(g === S.genre), onclick: () => { S.genre = g; softRender(); } }, g))) : null,
    el('div', { class: 'grid' }, shown.map(x => card(x.f, { meta: `${x.shows.length} showings this week` })))
  ]));
}

function section(title, sub, body) {
  return el('section', { class: 'section' }, el('div', { class: 'section-head' }, el('h2', {}, title), sub ? el('span', { class: 'sub' }, sub) : null), body);
}
function inMinutes(m) { return m <= 0 ? 'Starting now' : m < 60 ? `In ${m} min` : `In ${Math.floor(m / 60)}h ${m % 60 ? (m % 60) + 'm' : ''}`.trim(); }
function svgPath(d) { const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); return p; }

function skeletonHome() {
  const f = el('div');
  f.append(el('section', { class: 'hero' }, el('div', { class: 'hero-bg skel', style: 'animation:shimmer 1.2s linear infinite' }),
    el('div', { class: 'hero-in' }, el('div', {}, el('span', { class: 'eyebrow' }, 'Getting what\'s on'),
      el('h1', {}, 'Finding films near you…'), el('p', {}, 'SeatFinder is reading this week\'s showtimes from the cinemas. It takes a few seconds the first time.')))));
  const row = el('div', { class: 'row' });
  for (let i = 0; i < 8; i++) row.append(el('div', {}, el('div', { class: 'skel', style: 'aspect-ratio:2/3' }), el('div', { class: 'skel', style: 'height:12px;margin-top:10px;width:70%' })));
  f.append(el('div', { class: 'wrap' }, section('Popular this week', '', row)));
  return f;
}

// ---------------------------------------------------------------------------
// Film page
function renderFilm(v, key) {
  const f = S.films.get(key);
  if (!f) {
    v.append(el('div', { class: 'wrap' }, el('a', { class: 'back', href: '#/' }, '← All films'),
      S.loading ? el('div', { class: 'empty' }, el('b', {}, 'Loading…'), 'Getting showtimes.') : el('div', { class: 'empty' }, el('b', {}, 'Film not found'), 'It may not be showing this week.')));
    return;
  }
  if (S.pick.film !== key) { S.pick = { film: key, day: null, tod: 'any' }; S.open = null; S.showNoFit = false; }
  v.append(el('section', { class: 'film-hero', id: 'filmHead' }, filmHead(f)));
  v.append(el('div', { class: 'wrap wide' }, el('div', { class: 'book' }, el('aside', { class: 'steps', id: 'steps' }), el('section', { id: 'results' }))));
  renderSteps();
  renderResults();
  scrollTo(0, 0);
}
function renderHeadIfMissing() { }

function filmHead(f) {
  return [
    el('div', { class: 'hero-bg' + (f.banner ? '' : ' blur'), style: `background-image:url("${f.banner || f.poster || ''}")` }),
    el('div', { class: 'wrap wide' },
      el('a', { class: 'back', href: '#/' }, '← All films'),
      el('div', { class: 'film-top' },
        el('div', { class: 'fposter' }, f.poster ? el('img', { src: f.poster, alt: '' }) : genPoster(f)),
        el('div', {},
          el('h1', {}, f.title),
          el('div', { class: 'facts' }, certEl(f.cert), f.runtime ? el('span', {}, runtimeText(f.runtime)) : null,
            (f.genres || []).length ? el('span', { class: 'dot-sep' }, f.genres.slice(0, 3).join(', ')) : null,
            f.release ? el('span', { class: 'dot-sep' }, 'Released ' + new Date(f.release).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })) : null),
          f.synopsis ? el('p', {}, f.synopsis) : null,
          f.cast ? el('div', { class: 'cast' }, 'Starring ' + String(f.cast).split(',').slice(0, 4).join(', ')) : null)))
  ];
}

function filmShows(f, day) {
  const set = areaSet();
  return [...f.shows.values()].filter(s => inArea(s, set) && (!day || s.date === day));
}

function renderSteps() {
  const box = $('#steps');
  const f = S.films.get(S.pick.film);
  if (!box || !f) return;
  const days = nextDays();
  const cins = areaCinemas();
  const all = filmShows(f);
  box.innerHTML = '';

  // 1. Day
  box.append(el('div', { class: 'step' + (S.pick.day ? ' done' : '') },
    el('div', { class: 'step-title' }, el('span', { class: 'n' }, '1'), 'Pick a day'),
    el('div', { class: 'days' }, days.map(d => {
      const n = all.filter(s => s.date === d.iso).length;
      const loaded = cins.every(c => S.loaded.has(ck(c) + '|' + d.iso));
      return el('button', { type: 'button', class: 'day' + (!loaded ? ' loading' : ''), disabled: loaded && !n, 'aria-pressed': String(S.pick.day === d.iso),
        onclick: () => { S.pick.day = d.iso; S.open = null; S.showNoFit = false; afterPick(); } },
        el('span', { class: 'dw' }, d.dow), el('span', { class: 'dd' }, String(d.day)), el('span', { class: 'dc' }, loaded ? (n ? `${n} time${n === 1 ? '' : 's'}` : 'None') : 'Loading'));
    }))));

  // 2. Rough time
  const dayShows = S.pick.day ? all.filter(s => s.date === S.pick.day) : [];
  box.append(el('div', { class: 'step' + (S.pick.day ? ' done' : '') },
    el('div', { class: 'step-title' }, el('span', { class: 'n' }, '2'), 'Roughly when?'),
    el('div', { class: 'times-of-day' }, TOD.map(t => {
      const n = t.id === 'any' ? dayShows.length : dayShows.filter(s => todOf(s) === t.id).length;
      return el('button', { type: 'button', class: 'tod' + (t.id === 'any' ? ' any' : ''), disabled: !!S.pick.day && !n, 'aria-pressed': String(S.pick.tod === t.id),
        onclick: () => { S.pick.tod = t.id; S.open = null; afterPick(); } },
        el('b', {}, t.label), el('span', {}, S.pick.day ? `${t.sub} · ${n} time${n === 1 ? '' : 's'}` : t.sub));
    }))));

  // 3. Party size
  const ppl = el('div', { class: 'ppl', 'aria-hidden': 'true' });
  for (let i = 0; i < S.settings.party; i++) ppl.append(el('i'));
  box.append(el('div', { class: 'step done' },
    el('div', { class: 'step-title' }, el('span', { class: 'n' }, '3'), 'How many of you?'),
    el('div', { class: 'party' },
      el('button', { type: 'button', 'aria-label': 'One fewer', onclick: () => setParty(-1) }, '−'),
      el('output', { 'aria-live': 'polite' }, String(S.settings.party)),
      el('button', { type: 'button', 'aria-label': 'One more', onclick: () => setParty(1) }, '+'),
      ppl),
    seatPrefs(),
    el('label', { class: 'opt' }, 'Skip the very front',
      el('select', { onchange: e => { S.settings.skipFront = +e.target.value; save(); renderResults(); } },
        [0, 1, 2, 3, 4].map(n => el('option', { value: n, selected: n === S.settings.skipFront }, n ? `Skip first ${n} row${n > 1 ? 's' : ''}` : 'Any row'))))));
}

const ZONE_WORD = { any: '', front: 'near the front', middle: 'in the middle', back: 'at the back' };
// Where a block of seats actually is, in plain words.
const rowsWord = d => d < 0.34 ? 'Front rows' : d < 0.67 ? 'Middle rows' : 'Back rows';
const pref = () => ({ zone: S.settings.zone, side: S.settings.side });

// "Where do you like to sit?": rows (front / middle / back) and side (centre / aisle).
function seatPrefs() {
  const seg = (key, opts) => el('div', { class: 'seg', role: 'radiogroup' }, opts.map(([id, label, pic]) =>
    el('button', { type: 'button', role: 'radio', 'aria-checked': String(S.settings[key] === id),
      onclick: () => { S.settings[key] = id; save(); renderSteps(); renderResults(); } },
      pic ? zonePic(pic) : null, el('span', {}, label))));
  return el('div', { class: 'prefs' },
    el('div', { class: 'pref-label' }, 'Where do you like to sit?'),
    seg('zone', [['any', 'Anywhere', 'any'], ['front', 'Front', 'front'], ['middle', 'Middle', 'middle'], ['back', 'Back', 'back']]),
    seg('side', [['centre', 'Centre'], ['any', 'Don\'t mind'], ['aisle', 'Aisle']]));
}
// A tiny screen-and-rows picture with the chosen rows lit.
function zonePic(z) {
  const lit = { any: [0, 1, 2, 3, 4], front: [0, 1], middle: [2], back: [3, 4] }[z];
  return el('i', { class: 'zpic', 'aria-hidden': 'true' }, el('b'), [0, 1, 2, 3, 4].map(r => el('u', { class: lit.includes(r) ? 'on' : '' })));
}

function setParty(d) {
  S.settings.party = Math.min(15, Math.max(1, S.settings.party + d));
  save(); renderSteps(); renderResults();
}

function afterPick() {
  renderSteps();
  renderResults();
  const list = currentShows();
  if (list.length) checkSeats(list);
  if (innerWidth <= 980) $('#results').scrollIntoView({ behavior: 'smooth', block: 'start' });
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
  if (!S.pick.day) {
    box.append(el('div', { class: 'pick-first' }, el('b', {}, 'Pick a day to see times'),
      'Then choose roughly when, and SeatFinder checks every seat map for you.'));
    return;
  }
  const list = currentShows();
  const tod = TOD.find(t => t.id === S.pick.tod);
  const n = S.settings.party;
  const vs = list.map(s => ({ s, v: verdict(s) }));
  const fits = vs.filter(x => x.v.cls === 'fit').length;
  const pend = vs.filter(x => x.v.cls === 'pending').length;

  box.append(el('div', { class: 'results-head' },
    el('h2', {}, `${fmtDay(S.pick.day)}${tod.id === 'any' ? '' : ' · ' + tod.label}`),
    el('span', { class: 'sub' }, pend ? `Checking ${pend} seat map${pend === 1 ? '' : 's'}… · ` : '',
      el('b', {}, String(fits)), ` of ${list.length} have ${n} seat${n === 1 ? '' : 's'} together${S.settings.zone === 'any' ? '' : ' ' + ZONE_WORD[S.settings.zone]}`),
    el('span', { class: 'key' }, el('i', { class: 'k fit' }), 'Fits', el('i', { class: 'k near' }), 'Fits elsewhere',
      S.settings.onlyFits ? null : [el('i', { class: 'k nofit' }), "Doesn't fit"],
      el('label', { class: 'switch' },
        el('input', { type: 'checkbox', checked: S.settings.onlyFits, onchange: e => { S.settings.onlyFits = e.target.checked; save(); renderResults(); } }),
        el('span', { class: 'track' }), 'Only times that fit'))));

  if (!list.length) { box.append(el('div', { class: 'pick-first' }, el('b', {}, 'No times then'), 'Try another time of day.')); return; }
  if (!fits && !pend) box.append(el('div', { class: 'pick-first slim' }, el('b', {}, `No showings with ${n} together`), 'Try another time or day, or change where you like to sit.'));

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
    const gf = g.filter(x => x.v.cls === 'fit').length;
    const tiles = el('div', { class: 'tiles' }, g.sort((A, B) => SF.dayMinutes(A.s.time) - SF.dayMinutes(B.s.time)).map(x => tile(x.s, x.v)));
    const open = g.find(x => x.s.key === S.open);
    box.append(el('section', { class: 'cinema-block' },
      el('div', { class: 'cinema-head', style: `--c:${CHAINS[s0.chain].color}` },
        el('span', { class: 'cdot' }), el('b', {}, `${CHAINS[s0.chain].name} ${c.name}`),
        el('span', { class: 'sub' }, `${gf} of ${all.length} fit`)),
      tiles,
      open ? detail(open.s, open.v) : null));
  }
  if (hidden) box.append(el('div', { class: 'hidden-note' }, `${hidden} time${hidden === 1 ? '' : 's'} without ${n} seats together hidden · `,
    el('button', { type: 'button', class: 'toggle-link', onclick: () => { S.settings.onlyFits = false; save(); renderResults(); } }, 'Show them')));
}

function tile(s, v) {
  const open = S.open === s.key;
  const first = !seenTiles.has(s.key); seenTiles.add(s.key);
  const short = v.cls === 'fit' && s.result ? (s.result.max >= 20 ? 'Plenty of seats' : `${s.result.max} together`) : v.text;
  return el('button', { type: 'button', class: `tile ${v.cls}${open ? ' open' : ''}`, style: first ? '' : 'animation:none', 'aria-expanded': String(open),
    title: [s.screen, ...s.tags, v.sub].filter(Boolean).join(' · '),
    onclick: () => { S.open = open ? null : s.key; S.openShown = null; renderResults(); } },
    el('span', { class: 't-time' }, s.time),
    el('span', { class: 't-verdict' }, short),
    el('span', { class: 't-meta' }, s.tags.length ? s.tags.slice(0, 2).map(shortTag).join(' · ') : (s.screen || '')),
    s.grid ? el('span', { class: 't-bar' }, el('i', { style: `width:${Math.max(4, s.busy * 100)}%` })) : el('span', { class: 't-bar', style: 'visibility:hidden' }));
}
const shortTag = t => t.replace(/ultra lux and lux/i, 'Lux').replace(/infinity vision/i, 'Infinity').replace(/dolby cinema/i, 'Dolby').replace(/recliners?/i, 'Recliner');

function detail(s, v) {
  const a = s.grid ? SF.analyse(s.grid, S.settings.party, S.settings.skipFront, pref()) : null;
  const node = el('div', { class: 'detail ' + v.cls });
  if (S.openShown === s.key) node.style.animation = 'none';
  S.openShown = s.key;
  const side = el('div', { class: 'detail-side' },
    el('div', { class: 'd-time' }, s.time, s.endTime && s.endTime !== s.time ? el('small', {}, 'ends ' + s.endTime) : null),
    el('div', { class: 'd-info' }, s.screen ? el('span', {}, s.screen) : null, s.tags.map(t => el('span', { class: 'tag' }, t))),
    el('div', { class: 'd-verdict' }, v.text),
    a ? el('p', { class: 'more-sum' }, a.fits && a.best
      ? [a.fitsPref ? `Best spot for ${S.settings.party}: ` : `${rowsWord(a.best.depth)} only. Best there: `, el('b', {}, `row ${a.best.row}, seats ${a.best.seats.join(', ')}`)]
      : ['Most seats together: ', el('b', {}, String(a.max)), a.maxRow ? ` (row ${a.maxRow})` : '']) : null,
    s.grid ? el('div', { class: 'busy' }, `${Math.round(s.busy * 100)}% full · ${a ? a.free : 0} seats free`, el('div', { class: 'bar' }, el('i', { style: `width:${Math.max(4, s.busy * 100)}%` }))) : null,
    el('a', { class: 'btn primary', href: s.url, target: '_blank', rel: 'noopener' }, `Book at ${CHAINS[s.chain].name}`, el('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, svgPath('M7 17 17 7M9 7h8v8'))),
    el('span', { class: 'note' }, (s.price ? 'From ' + s.price + ' · ' : '') + 'seats change fast; the booking page has the final say.'));
  node.append(side, s.grid ? seatMap(s.grid, a) : el('div', { class: 'map nomap' }, s.pending ? 'Checking seats…' : 'No seat map for this one.'));
  return node;
}

function seatMap(g, a) {
  const width = g.maxCol - g.minCol + 1;
  const rw = ($('#results') || document.body).clientWidth;
  const room = Math.min(760, rw > 900 ? rw - 340 : rw - 60);
  const sz = Math.max(6, Math.min(16, Math.floor(room / width) - 2));
  const best = new Set(a && a.best ? a.best.cols.map(col => a.best.row + '|' + col) : []);
  const map = el('div', { class: 'map', style: `--sz:${sz}px` }, el('div', { class: 'screen' }, 'SCREEN'));
  g.rows.forEach((r, ri) => {
    const cells = el('div', { class: 'cells', style: `grid-template-columns:repeat(${width}, var(--sz))` });
    const byCol = new Map(r.seats.map(x => [x.col, x]));
    for (let col = g.minCol; col <= g.maxCol; col++) {
      const seat = byCol.get(col);
      cells.append(seat ? el('span', { class: 'seat ' + (best.has(r.label + '|' + col) ? 'B' : seat.s), title: seat.label + (seat.area ? ' · ' + seat.area : '') }) : el('span'));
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
  addEventListener('beforeunload', () => closeWorkers());

  renderArea();
  render();
  if (await hasAccess()) loadWeek();
  else note('SeatFinder needs your OK to read the cinema websites (Vue, Odeon, Cineworld).', 'info', { label: 'Allow', run: askAccess });
})();
