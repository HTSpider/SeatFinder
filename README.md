# SeatFinder – Manchester cinemas

Pick a day and how many of you are going. SeatFinder checks **Vue**, **Odeon** and **Cineworld** around Manchester and shows every showing that has that many seats **side by side**. It also picks the best block for you, at the front, middle or back, central or on the aisle, as you like.

## Install in Zen (or Firefox)

1. Open the latest release: https://github.com/HTSpider/SeatFinder/releases/latest
2. Click the `seatfinder-….xpi` file. Zen asks to add SeatFinder: choose **Add**.
3. The orange seat appears in the toolbar. Click it any time to open SeatFinder.
4. The first time, it may ask to let SeatFinder read the cinema websites. Choose **Allow**.

It stays installed after restarts and **updates itself**: Zen checks about once a day. To update straight away, go to `about:addons`, click the gear icon, then **Check for Updates**.

## Install in Edge or Chrome

1. Open `edge://extensions` (or `chrome://extensions`).
2. Turn on **Developer mode** (a switch on the left in Edge, top right in Chrome).
3. Click **Load unpacked** and choose the folder `E:\dev\SeatFinder\extension`.
4. Click the puzzle-piece icon in the toolbar and **pin** SeatFinder (the orange seat).

Click the orange seat any time to open it.

## Using it

The home page works like a cinema website: the most-shown film at the top, then **Starting soon** (next 3 hours), **Popular this week**, **New releases**, and every film showing, with genre filters and a search box.

- **Town centre / Greater Manchester** (top bar): Town centre is Vue Printworks and Odeon Great Northern. Greater Manchester adds Vue Quayside, Altrincham, Bury and Bolton, Odeon Trafford Centre and the Cineworlds (Didsbury, Ashton, Bolton), plus any other Odeon or Cineworld within 25 km.
- Click a film, then:
  1. **Pick a day** (the next 7 days; each shows how many times there are).
  2. **Roughly when?** Morning, Afternoon, Evening, Late, or Any time.
  3. **How many of you?** Use + and −. Then **Where do you like to sit?**: Anywhere, Front, Middle or Back, and Centre, Don't mind or Aisle. Times where you only fit somewhere else show in amber.
- SeatFinder then checks every seat map for those times. Green ones have enough seats together, and the best spot is shown.
- Click a time to see the **seat map** with your best seats lit up, then **Book** to go straight to it on the cinema's own site.
- Changing the group size or front rows afterwards is instant: no new checking needed.

## How it works, and being polite

SeatFinder runs inside your own browser. It opens the cinema's website in a background tab (it never switches you to it), reads the same showtimes and seat maps that the site itself shows you, then closes it. It books, holds and buys nothing.

It goes gently: Odeon and Cineworld get one request at a time with a short pause, and results are kept for 3 minutes. If a cinema says "slow down", SeatFinder stops checking that cinema and tells you. Wait a few minutes and try again.

If Odeon or Cineworld shows a "check you're a person" box, SeatFinder switches to that tab so you can tick it yourself, then carries on.

## Good to know

- Wheelchair spaces and companion seats are never counted as free seats.
- "Row A" is taken to be the front row, which is normal in UK cinemas.
- Seats change all the time. The booking page always has the final say.
- Not included yet: Everyman, Light, and independent cinemas such as HOME.

## Developer notes

- `extension/core.js`: turns each chain's data into one seat-grid shape and finds seats together (pure functions).
- `extension/engine.js`: fetching from each chain in background tabs, the request queue and caches.
- `extension/app.js`: the page (home, film page, results, seat map).
- `tools/release.js`: signs a new version with Mozilla (unlisted), uploads it as a GitHub release and adds it to `updates.json`, which installed copies check for updates. Bump the version in `extension/manifest.json` first. Needs `tools/amo-keys.txt` (never committed).
- `tools/harness.html` + `tools/serve.js`: run the page in an ordinary tab with made-up data (`node tools/serve.js`, then open `http://localhost:5177/tools/harness.html`).
- `tools/e2e.js`: loads the extension into a throwaway Edge profile and runs a real search (`cd tools && npm i && node e2e.js 4 2026-12-18 vue:10091,cineworld:051`).
