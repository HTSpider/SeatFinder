// SeatFinder core: turns each chain's data into one common shape and finds seats together.
// Pure functions only (no browser-extension APIs), so it can be tested on its own.
(function (root) {
  'use strict';

  // ---- seat grid shape ------------------------------------------------------
  // grid = { rows: [ { label, seats: [ { col, s, label, area } ] } ], minCol, maxCol }
  //   rows are ordered front (nearest the screen) to back.
  //   s: 'F' free, 'T' taken, 'W' wheelchair space or companion seat (never offered).

  const rowKey = (label) => {
    // A..Z then AA, AB… ; numbers sort numerically.
    const l = String(label || '').trim().toUpperCase();
    if (/^\d+$/.test(l)) return 1000 + Number(l);
    return l.length * 100 + [...l].reduce((a, ch) => a * 27 + (ch.charCodeAt(0) - 64), 0) / Math.pow(27, l.length);
  };

  function finishGrid(rowsMap) {
    const rows = [...rowsMap.values()]
      .map(r => ({ label: r.label, seats: r.seats.sort((a, b) => a.col - b.col) }))
      .filter(r => r.seats.length)
      .sort((a, b) => rowKey(a.label) - rowKey(b.label));
    let minCol = Infinity, maxCol = -Infinity;
    for (const r of rows) for (const s of r.seats) { minCol = Math.min(minCol, s.col); maxCol = Math.max(maxCol, s.col); }
    return { rows, minCol, maxCol };
  }

  // Only tags worth seeing on a showtime button (formats, seat types, special screenings).
  const TAG_OK = /imax|laser|lux|3d|dolby|screenx|4dx|isense|superscreen|infinity|recliner|vip|premiere|autism|relaxed|parent|baby|toddler|kids|seniors|subtitl|\bsubs?\b|q ?& ?a|preview|sing[- ]?a[- ]?long|marathon|70mm|35mm/i;
  const tagOk = (name) => !!name && TAG_OK.test(name) && !/strobe|flash|audio ?des/i.test(name);

  // ---- Vue ------------------------------------------------------------------
  function vueShowings(json, cinema, date) {
    const out = [];
    for (const f of (json && json.result) || []) {
      for (const g of f.showingGroups || []) {
        if (!String(g.date).startsWith(date)) continue;
        for (const s of g.sessions || []) {
          const tags = (s.attributes || [])
            .filter(a => tagOk(a.name) || tagOk(a.shortName))
            .map(a => a.shortName || a.name);
          out.push({
            key: 'vue:' + cinema.id + ':' + s.sessionId,
            chain: 'vue', cinemaId: cinema.id, sessionId: String(s.sessionId),
            film: f.filmTitle, filmId: f.filmId,
            poster: f.posterImageSrc || null,
            banner: f.panelImageUrl || null,
            synopsis: f.synopsisShort || '',
            genres: (f.genres || []).map(g => typeof g === 'object' ? (g.name || g.title || '') : g).filter(Boolean),
            release: f.releaseDate ? String(f.releaseDate).slice(0, 10) : '',
            cast: f.cast || '',
            cert: typeof f.certificate === 'object' && f.certificate ? (f.certificate.name || '') : (f.certificate || ''),
            runtime: Number(f.runningTime) || null,
            time: String(s.startTime).slice(11, 16),
            endTime: String(s.endTime || '').slice(11, 16),
            screen: s.screenName || '',
            tags: [...new Set(tags)].slice(0, 4),
            soldOut: !!s.isSoldOut || s.isBookingAvailable === false,
            url: 'https://www.myvue.com' + s.bookingUrl,
            price: s.formattedPrice || ''
          });
        }
      }
    }
    return out;
  }

  function vueSeats(json) {
    const res = json && json.result;
    if (!res || !res.seatRows) return null;
    const rows = new Map();
    // Vue numbers columns right-to-left, so flip them to draw seat 1 on the left.
    for (const r of res.seatRows) {
      const label = r.rowLabel;
      if (!rows.has(label)) rows.set(label, { label, seats: [] });
      for (const c of r.columns || []) {
        if (!c) continue;
        let s = 'T';
        if (c.seatStatus === 0) s = 'F';
        if (c.seatStatus === 3 || c.seatStatus === 7 || /WB|WC|-W/i.test(c.name || '')) s = 'W';
        rows.get(label).seats.push({ col: -c.columnIndex, s, label: c.name, area: c.areaCategoryCode });
      }
    }
    return finishGrid(rows);
  }

  // ---- Odeon ----------------------------------------------------------------
  // Odeon and Cineworld both run Vista's booking system, so they share one reader.
  // links: { chain, book(showtimeId), poster(filmId) }
  function ocapiShowings(json, cinema, links) {
    const rel = (json && json.relatedData) || {};
    const films = new Map((rel.films || []).map(f => [f.id, f]));
    const attrs = new Map((rel.attributes || []).map(a => [a.id, a]));
    const screens = new Map((rel.screens || []).map(s => [s.id, s]));
    const ratings = new Map((rel.censorRatings || []).map(c => [c.id, c]));
    const txt = (v) => (v && typeof v === 'object') ? (v.text || '') : (v || '');
    const out = [];
    for (const s of (json && json.showtimes) || []) {
      const f = films.get(s.filmId) || {};
      const start = new Date(s.schedule.startsAt);
      const end = new Date(s.schedule.endsAt);
      const t = (d) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
      const tags = (s.attributeIds || []).map(id => attrs.get(id)).filter(Boolean)
        .filter(a => tagOk(txt(a.name)) || tagOk(txt(a.shortName)))
        .map(a => txt(a.name) || txt(a.shortName));
      const poster = (links.poster && links.poster(s.filmId)) || null;
      const genres = new Map((rel.genres || []).map(g => [g.id, txt(g.name)]));
      out.push({
        key: links.chain + ':' + s.id,
        banner: null,
        synopsis: txt(f.shortSynopsis) || txt(f.synopsis),
        genres: (f.genreIds || []).map(id => genres.get(id)).filter(Boolean),
        release: f.releaseDate ? String(f.releaseDate).slice(0, 10) : '',
        cast: '',
        chain: links.chain, cinemaId: cinema.id, sessionId: s.id, layoutId: s.seatLayoutId,
        film: txt(f.title) || s.filmId, filmId: s.filmId,
        poster,
        cert: (r => r ? (txt(r.classification) || txt(r.shortName) || txt(r.name)) : '')(ratings.get(f.censorRatingId)),
        runtime: f.runtimeInMinutes || null,
        time: t(start), endTime: t(end),
        screen: txt((screens.get(s.screenId) || {}).name),
        tags: [...new Set(tags)].slice(0, 4),
        soldOut: !!s.isSoldOut,
        allocated: s.isAllocatedSeating !== false,
        url: links.book(s.id),
        price: ''
      });
    }
    return out;
  }

  function ocapiSeats(layoutJson, availJson) {
    const layout = layoutJson && layoutJson.seatLayout;
    if (!layout || !availJson || !availJson.seatAvailabilities) return null;
    const free = new Set(availJson.seatAvailabilities.filter(a => a.status === 'Available').map(a => a.seatId));
    const rows = new Map();
    for (const area of layout.areas || []) {
      const areaName = area.name && area.name.text;
      for (const r of area.rows || []) {
        for (const seat of r.seats || []) {
          const label = seat.rowLabel || r.label;
          if (!label) continue;
          if (!rows.has(label)) rows.set(label, { label, seats: [] });
          let s = free.has(seat.id) ? 'F' : 'T';
          if (/wheelchair|companion/i.test(seat.type || '')) s = 'W';
          rows.get(label).seats.push({ col: seat.position.columnNumber, s, label: label + seat.label, area: areaName });
        }
      }
    }
    return finishGrid(rows);
  }

  // ---- the search -----------------------------------------------------------
  // How many people can sit together, and the nicest block for `n` of them.
  // Where people like to sit. Depth runs 0 (front row) to 1 (back row).
  const ZONES = {
    any: { from: 0, to: 1, aim: 0.66 },
    front: { from: 0, to: 0.36, aim: 0.18 },
    middle: { from: 0.3, to: 0.7, aim: 0.5 },
    back: { from: 0.64, to: 1, aim: 0.85 }
  };

  // pref: { zone: 'any'|'front'|'middle'|'back', side: 'centre'|'any'|'aisle' }
  function analyse(grid, n, skipFront, pref) {
    if (!grid || !grid.rows.length) return { max: 0, fits: false, best: null, free: 0, fitsPref: false };
    const zone = ZONES[(pref && pref.zone) || 'any'] || ZONES.any;
    const side = (pref && pref.side) || 'centre';
    const rows = grid.rows;
    const span = Math.max(1, grid.maxCol - grid.minCol);
    const usable = rows.slice(Math.min(skipFront || 0, rows.length));
    let max = 0, maxRow = null, best = null, bestPref = null, free = 0;
    usable.forEach((row) => {
      const depth = rows.length > 1 ? rows.indexOf(row) / (rows.length - 1) : 0.5;
      const inZone = depth >= zone.from - 1e-9 && depth <= zone.to + 1e-9;
      const cols = new Set(row.seats.map(x => x.col));
      let run = [];
      const flush = () => {
        if (run.length > max) { max = run.length; maxRow = row.label; }
        if (run.length >= n) {
          for (let i = 0; i + n <= run.length; i++) {
            const block = run.slice(i, i + n);
            const first = block[0].col, last = block[n - 1].col;
            const centre = ((first + last) / 2 - grid.minCol) / span;
            const aisle = !cols.has(first - 1) || !cols.has(last + 1);   // next to a gap or the row end
            // Lower is better.
            let score = Math.abs(depth - zone.aim) * 1.2;
            if (side === 'centre') score += Math.abs(centre - 0.5);
            else if (side === 'any') score += Math.abs(centre - 0.5) * 0.25;
            else score += (aisle ? 0 : 0.6) + Math.abs(centre - 0.5) * 0.15;
            const cand = { score, row: row.label, seats: block.map(b => b.label), cols: block.map(b => b.col), aisle, depth, inPref: inZone };
            if (!best || score < best.score) best = cand;
            if (inZone && (!bestPref || score < bestPref.score)) bestPref = cand;
          }
        }
        run = [];
      };
      row.seats.forEach((seat) => {
        if (seat.s === 'F') free++;
        const prev = run[run.length - 1];
        if (seat.s === 'F' && (!prev || seat.col === prev.col + 1)) run.push(seat);
        else { flush(); if (seat.s === 'F') run.push(seat); }
      });
      flush();
    });
    return { max, maxRow, fits: max >= n, best: bestPref || best, free, fitsPref: !!bestPref, zone };
  }

  // Which rows count as the chosen part of the screen (for shading the seat map).
  function inZone(grid, rowIndex, zoneId) {
    const z = ZONES[zoneId] || ZONES.any;
    const d = grid.rows.length > 1 ? rowIndex / (grid.rows.length - 1) : 0.5;
    return d >= z.from - 1e-9 && d <= z.to + 1e-9;
  }

  function distanceKm(a, b) {
    const R = 6371, rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  // Minutes after the start of the cinema day (shows after midnight count as late, not early).
  function dayMinutes(hhmm) {
    const [h, m] = String(hhmm).split(':').map(Number);
    return (h < 5 ? h + 24 : h) * 60 + (m || 0);
  }

  root.SF = { vueShowings, vueSeats, ocapiShowings, ocapiSeats, analyse, inZone, ZONES, distanceKm, dayMinutes };
})(typeof window !== 'undefined' ? window : globalThis);
