// Dev only: loads the extension into a throwaway Edge profile and runs a search (Vue Printworks and Quayside unless you name cinemas).
// Usage: node e2e.js [party] [YYYY-MM-DD] [cinema keys, comma separated]
const { chromium } = require('playwright-core');
const path = require('path'), os = require('os'), fs = require('fs');
const ext = path.join(__dirname, '..', 'extension');
const party = Number(process.argv[2] || 4);
(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-e2e-'));
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: 'msedge', headless: false,
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`]
  });
  try {
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
    const id = new URL(sw.url()).host;
    const page = await ctx.newPage();
    page.on('pageerror', e => console.log('PAGE ERROR', e.message));
    page.on('console', m => { if (m.type() === 'error') console.log('console:', m.text()); });
    await page.goto(`chrome-extension://${id}/app.html`);
    await page.evaluate(async ({ party, date, cinemas }) => {
      await chrome.storage.local.set({ settings: { party, date, from: '17:00', to: '', skipFront: 1, film: '', cinemas, view: 'film', showAll: false } });
    }, { party, date: process.argv[3] || null, cinemas: (process.argv[4] || 'vue:10091,vue:10057').split(',') });
    await page.reload();
    await page.click('#goBtn');
    const t0 = Date.now();
    await page.waitForFunction(() => !document.querySelector('#goBtn').classList.contains('busy'), null, { timeout: 180000 });
    console.log('finished in', ((Date.now() - t0) / 1000).toFixed(1), 's');
    console.log('status:', await page.textContent('#statusText'));
    console.log('notes:', await page.textContent('#notes'));
    console.log('summary:', await page.textContent('#summary'));
    const films = await page.$$eval('.film', fs => fs.slice(0, 4).map(f => f.querySelector('h3').textContent + ' :: ' + [...f.querySelectorAll('.show')].slice(0, 6).map(s => s.textContent.replace(/\s+/g, ' ')).join(' | ')));
    console.log(films.join('\n'));
    const windows = ctx.pages().map(p => p.url());
    console.log('open pages after run:', windows);
    console.log('cinema chips:', await page.$$eval('#cinemaChips .chip', cs => cs.map(c => c.textContent).join(' | ')));
    await page.click('.show.fit');
    await page.waitForTimeout(500);
    console.log('drawer:', (await page.textContent('.verdict')).replace(/\s+/g, ' '));
    await page.screenshot({ path: path.join(__dirname, 'e2e-results.png') });
  } finally {
    await ctx.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
})().catch(e => { console.error('FAILED', e); process.exit(1); });
