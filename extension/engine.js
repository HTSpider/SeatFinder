/* SeatFinder engine: fetches showtimes and seat maps from each cinema's own website.
   It opens the cinema's site in a background tab (never a new window, never switching you to it)
   and asks for the same data that site shows you, from inside that page. Gentle: Odeon and
   Cineworld one request at a time, short pauses, results kept for a few minutes. */
'use strict';

// ---------------------------------------------------------------------------
// Cinemas
const CENTRE = { lat: 53.4808, lon: -2.2426 };   // Manchester city centre
const RADIUS_KM = 25;
const CHAINS = {
  vue: { name: 'Vue', color: 'var(--vue)', home: 'https://www.myvue.com/cinema/manchester-printworks/whats-on' },
  odeon: { name: 'Odeon', color: 'var(--odeon)', home: 'https://www.odeon.co.uk/cinemas/manchester-great-northern/' },
  // Any page on web.cineworld.co.uk carries the key its booking pages use; the bare address is the lightest.
  cineworld: { name: 'Cineworld', color: 'var(--cineworld)', home: 'https://web.cineworld.co.uk/' }
};
const VUE_CINEMAS = [
  { chain: 'vue', id: '10091', name: 'Printworks', lat: 53.4851, lon: -2.2404 },
  { chain: 'vue', id: '10057', name: 'Quayside, MediaCity', lat: 53.4722, lon: -2.2978 },
  { chain: 'vue', id: '10077', name: 'Altrincham', lat: 53.3870, lon: -2.3486 },
  { chain: 'vue', id: '10073', name: 'Bury The Rock', lat: 53.5925, lon: -2.2930 },
  { chain: 'vue', id: '10040', name: 'Bolton Horwich', lat: 53.5891, lon: -2.5470 }
];
const ODEON_FALLBACK = [
  { chain: 'odeon', id: '856', name: 'Great Northern', lat: 53.4773, lon: -2.249 },
  { chain: 'odeon', id: '955', name: 'Trafford Centre', lat: 53.4667, lon: -2.3487 }
];
const CINEWORLD_FALLBACK = [
  { chain: 'cineworld', id: '051', name: 'Didsbury', lat: 53.4098, lon: -2.2183 },
  { chain: 'cineworld', id: '068', name: 'Ashton-under-Lyne', lat: 53.4895, lon: -2.1095 },
  { chain: 'cineworld', id: '032', name: 'Bolton', lat: 53.5979, lon: -2.4218 }
];
const DEFAULT_ON = ['vue:10091', 'vue:10057', 'odeon:856', 'odeon:955', 'cineworld:051'];
// Cinemas found from each chain's own list (Odeon, Cineworld); Vue's list has no map positions.
const siteLists = { odeon: ODEON_FALLBACK, cineworld: CINEWORLD_FALLBACK };
const allCinemas = () => [...VUE_CINEMAS, ...siteLists.odeon, ...siteLists.cineworld];
// Town centre = within this distance of Piccadilly Gardens / St Peter's Square.
const TOWN_KM = 3;

const cache = new Map();    // url -> { at, data }
const TTL = 3 * 60 * 1000;
const LIST_TTL = 10 * 60 * 1000;
const layoutCache = new Map();
const workers = {};
const cinemaKey = c => c.chain + ':' + c.id;

async function loadSiteLists() {
  const stored = await chrome.storage.local.get(['sites:odeon', 'sites:cineworld']);
  for (const chain of Object.keys(siteLists)) {
    const s = stored['sites:' + chain];
    if (s && s.list && s.list.length && Date.now() - s.at < 7 * 864e5) siteLists[chain] = s.list;
  }
}
let onSitesChanged = () => { };

// ---------------------------------------------------------------------------
// Worker tabs: the cinema's own site, open in a background tab.
const sleep = ms => new Promise(r => setTimeout(r, ms));

function waitForLoad(tabId, timeout = 40000) {
  return new Promise((resolve) => {
    const done = () => { chrome.tabs.onUpdated.removeListener(on); clearTimeout(t); resolve(); };
    const on = (id, info) => { if (id === tabId && info.status === 'complete') done(); };
    const t = setTimeout(done, timeout);
    chrome.tabs.onUpdated.addListener(on);
    chrome.tabs.get(tabId).then(tab => { if (tab.status === 'complete') done(); }).catch(done);
  });
}

async function openWorker(chain) {
  if (workers[chain]) {
    try { await chrome.tabs.get(workers[chain].tabId); return workers[chain]; } catch { delete workers[chain]; }
  }
  const url = CHAINS[chain].home;
  // A background tab next to SeatFinder, never a new window: new windows can grab focus
  // from whatever else you're doing on the PC.
  const tab = await chrome.tabs.create({ url, active: false });
  const w = { tabId: tab.id, ownWindow: false };
  workers[chain] = w;
  await waitForLoad(w.tabId);
  return w;
}

async function closeWorkers() {
  for (const [chain, w] of Object.entries(workers)) {
    try { w.ownWindow ? await chrome.windows.remove(w.winId) : await chrome.tabs.remove(w.tabId); } catch { }
    delete workers[chain];
  }
}

async function inPage(chain, func, args = []) {
  const w = workers[chain];
  const [res] = await chrome.scripting.executeScript({ target: { tabId: w.tabId }, world: 'MAIN', func, args });
  return res ? res.result : undefined;
}

// Runs inside the cinema's page. Returns JSON, or { __err }.
// tokenKind: '' (none), 'odeon' (authToken in the page) or 'cineworld' (gasToken in Next.js data).
function pageGetJson(url, tokenKind) {
  return (async () => {
    try {
      const headers = {};
      if (tokenKind) {
        if (!window.__sfTok) {
          if (tokenKind === 'odeon') {
            const m = document.documentElement.innerHTML.match(/"authToken":"([^"]+)"/);
            if (m) window.__sfTok = m[1];
          } else if (tokenKind === 'cineworld') {
            try { window.__sfTok = JSON.parse(document.getElementById('__NEXT_DATA__').textContent).props.pageProps.environment.gasToken; } catch (e) { }
          }
        }
        if (!window.__sfTok) return { __err: 'no-token' };
        headers.Authorization = 'Bearer ' + window.__sfTok;
      }
      const r = await fetch(url, { headers });
      if (!r.ok) return { __err: 'HTTP ' + r.status, status: r.status };
      return await r.json();
    } catch (e) { return { __err: String((e && e.message) || e) }; }
  })();
}
function pageTokenReady(tokenKind) {
  let tok = null;
  if (tokenKind === 'odeon') tok = (document.documentElement.innerHTML.match(/"authToken":"([^"]+)"/) || [])[1];
  if (tokenKind === 'cineworld') { try { tok = JSON.parse(document.getElementById('__NEXT_DATA__').textContent).props.pageProps.environment.gasToken; } catch (e) { } }
  if (tok) { window.__sfTok = tok; return 'ready'; }
  return /just a moment|attention required/i.test(document.title) ? 'challenge' : 'waiting';
}

async function get(chain, url, { ttl = TTL, token = '' } = {}) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  let data = await inPage(chain, pageGetJson, [url, token]);
  if (data && data.__err && (data.status === 401 || data.__err === 'no-token')) {
    // Session or token went stale: reload the cinema page once and retry.
    await chrome.tabs.reload(workers[chain].tabId);
    await waitForLoad(workers[chain].tabId);
    await sleep(1200);
    data = await inPage(chain, pageGetJson, [url, token]);
  }
  if (!data || data.__err) throw new Error((data && data.__err) || 'no data');
  cache.set(url, { at: Date.now(), data });
  return data;
}

// ---------------------------------------------------------------------------
// Chains
const sources = {
  vue: {
    concurrency: 4, gap: 120,
    async prepare(note) {
      await openWorker('vue');
      // The whats-on page sets the cookies the API needs; give it a moment.
      for (let i = 0; i < 6; i++) {
        const r = await inPage('vue', pageGetJson, ['/api/microservice/showings/cinemas', false]);
        if (r && !r.__err) return;
        await sleep(1500);
      }
      throw new Error("Vue's website didn't load. Check you can open myvue.com, then try again.");
    },
    async showings(c, date) {
      const url = `/api/microservice/showings/cinemas/${c.id}/films?showingDate=${date}T00:00:00&minEmbargoLevel=3&includesSession=true&includeSessionAttributes=true`;
      return SF.vueShowings(await get('vue', url, { ttl: LIST_TTL }), c, date);
    },
    async seats(s) {
      return SF.vueSeats(await get('vue', `/api/microservice/booking/Session/${s.cinemaId}/${s.sessionId}/seats`));
    }
  },
  // Odeon and Cineworld both use Vista's booking system ("OCAPI"), so they share this code.
  odeon: ocapiSource({
    chain: 'odeon', api: 'https://vwc.odeon.co.uk/WSVistaWebClient/ocapi/v1', site: 'odeon.co.uk', concurrency: 3, gap: 120,
    layoutPath: s => `/showtimes/${encodeURIComponent(s.sessionId)}/seat-layout`,
    links: { chain: 'odeon', book: id => 'https://www.odeon.co.uk/ticketing/seat-picker/?showtimeId=' + encodeURIComponent(id) }
  }),
  cineworld: ocapiSource({
    chain: 'cineworld', api: 'https://digital-api.cineworld.co.uk/ocapi/v1', site: 'cineworld.co.uk', concurrency: 2, gap: 200,
    layoutPath: s => `/seat-layouts/${encodeURIComponent(s.layoutId)}`,
    links: {
      chain: 'cineworld',
      book: id => `https://web.cineworld.co.uk/order/showtimes/${encodeURIComponent(id)}/seats`,
      poster: filmId => `https://cinwld-digital-cdn.app.vista.co/media/entity/get/FilmPosterGraphic/${encodeURIComponent(filmId)}?width=200`
    }
  })
};

function ocapiSource({ chain, api, site, layoutPath, links, concurrency, gap }) {
  const name = CHAINS[chain].name;
  const src = {
    concurrency, gap, baseGap: gap,
    async prepare(note) {
      const w = await openWorker(chain);
      let shown = false;
      for (let i = 0; i < 90; i++) {
        const st = await inPage(chain, pageTokenReady, [chain]).catch(() => 'waiting');
        if (st === 'ready') break;
        if (st === 'challenge' && i > 8 && !shown) {
          // A real person check: show the window so you can tick it yourself.
          shown = true;
          if (w.ownWindow) await chrome.windows.update(w.winId, { state: 'normal', focused: true });
          else await chrome.tabs.update(w.tabId, { active: true });
          note(`${name} wants to check you're a person. Finish the check in the ${name} tab it just switched you to. SeatFinder carries on by itself.`, 'info');
        }
        if (i === 89) throw new Error(`${name}'s website didn't finish loading. Open ${site} yourself once, then try again.`);
        await sleep(1000);
      }
      if (shown && w.ownWindow) chrome.windows.update(w.winId, { state: 'minimized' }).catch(() => { });
      try { chrome.tabs.update(workers[chain].tabId, { autoDiscardable: false }).catch(() => { }); } catch { /* not in every browser */ }
      await refreshSites(chain, api).catch(() => { });
    },
    async showings(c, date) {
      const json = await get(chain, `${api}/showtimes/by-business-date/${date}?siteIds=${c.id}`, { ttl: LIST_TTL, token: chain });
      return SF.ocapiShowings(json, c, links).filter(s => s.allocated);
    },
    async seats(s) {
      let layout = layoutCache.get(chain + s.layoutId);
      if (!layout) {
        layout = await get(chain, api + layoutPath(s), { ttl: 864e5, token: chain });
        layoutCache.set(chain + s.layoutId, layout);
      }
      try {
        const avail = await get(chain, `${api}/showtimes/${encodeURIComponent(s.sessionId)}/seat-availability`, { token: chain });
        src.gap = Math.max(src.baseGap, src.gap * 0.8);   // going fine: ease back towards full speed
        return SF.ocapiSeats(layout, avail);
      } catch (e) {
        src.gap = Math.min(3000, src.gap * 2 + 200);      // being refused: slow right down
        throw e;
      }
    }
  };
  return src;
}

// Each chain's cinemas within RADIUS_KM of the city centre, from its own list.
async function refreshSites(chain, api) {
  const json = await get(chain, `${api}/sites`, { ttl: 864e5, token: chain });
  const list = (json.sites || [])
    .filter(s => s.location && SF.distanceKm(CENTRE, { lat: s.location.latitude, lon: s.location.longitude }) <= RADIUS_KM)
    .map(s => ({ chain, id: String(s.id), name: (s.name && s.name.text) || s.id, lat: s.location.latitude, lon: s.location.longitude }));
  if (list.length) {
    // Only a list that really differs counts: loadWeek starts again on a change, so the same list would loop.
    const changed = JSON.stringify(list) !== JSON.stringify(siteLists[chain]);
    siteLists[chain] = list;
    await chrome.storage.local.set({ ['sites:' + chain]: { at: Date.now(), list } });
    if (changed) onSitesChanged();
  }
}
