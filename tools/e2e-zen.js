// Dev only: installs the extension as a temporary add-on in a throwaway Zen/Firefox profile and runs a search.
// Usage: node e2e-zen.js <path to zen.exe or firefox.exe> [party] [YYYY-MM-DD] [cinema keys]
const { Builder, By, until } = require('selenium-webdriver');
const firefox = require('selenium-webdriver/firefox');
const path = require('path'), os = require('os'), fs = require('fs'), { execFileSync } = require('child_process');

const [binary, party = '4', date = null, cinemas = 'vue:10091,cineworld:051'] = process.argv.slice(2);
const UUID = '5eaf1d3e-0000-4000-8000-5ea7f1d00001';

(async () => {
  // Pack the extension folder into a temporary .xpi (a zip).
  const xpi = path.join(os.tmpdir(), 'seatfinder-test.xpi');
  fs.rmSync(xpi, { force: true });
  execFileSync('powershell', ['-NoProfile', '-Command', `Compress-Archive -Path '${path.join(__dirname, '..', 'extension')}\\*' -DestinationPath '${xpi.replace('.xpi', '.zip')}' -Force`]);
  fs.renameSync(xpi.replace('.xpi', '.zip'), xpi);

  const opts = new firefox.Options().setBinary(binary)
    .setPreference('extensions.webextensions.uuids', JSON.stringify({ 'seatfinder@local': UUID }));
  const service = new firefox.ServiceBuilder(path.join(__dirname, '.geckodriver', 'geckodriver.exe')).addArguments('--allow-system-access');
  const driver = await new Builder().forBrowser('firefox').setFirefoxOptions(opts).setFirefoxService(service).build();
  try {
    await driver.installAddon(xpi, true);
    // The add-on opens its own tab on install; switch to it (WebDriver can't navigate to add-on pages itself).
    let found = false;
    for (let i = 0; i < 20 && !found; i++) {
      for (const h of await driver.getAllWindowHandles()) {
        await driver.switchTo().window(h);
        if ((await driver.getCurrentUrl()).startsWith('moz-extension://')) { found = true; break; }
      }
      if (!found) await driver.sleep(500);
    }
    if (!found) throw new Error('SeatFinder tab did not open after install');
    await driver.executeAsyncScript(function (party, date, cinemas, done) {
      chrome.storage.local.set({ settings: { party, date, from: '17:00', to: '', skipFront: 1, film: '', cinemas, view: 'film', showAll: false, seenChains: ['vue', 'odeon', 'cineworld'] } }).then(() => done());
    }, Number(party), date, cinemas.split(','));
    await driver.executeScript('location.reload()');
    await driver.sleep(1500);
    await driver.executeScript("document.getElementById('goBtn').click()");
    const t0 = Date.now();
    await driver.sleep(1500);
    await driver.wait(async () => !(await driver.findElement(By.id('goBtn')).getAttribute('class')).includes('busy'), 240000);
    const text = async sel => String(await driver.executeScript('const e=document.querySelector(arguments[0]); return e ? e.textContent : "(none)"', sel)).replace(/\s+/g, ' ').trim();
    console.log('finished in', ((Date.now() - t0) / 1000).toFixed(1), 's');
    console.log('status:', await text('#statusText'));
    console.log('notes:', await text('#notes'));
    console.log('summary:', await text('#summary'));
    const films = await driver.findElements(By.css('.film'));
    for (const f of films.slice(0, 4)) console.log(' -', String(await driver.executeScript('return arguments[0].textContent', f)).replace(/\s+/g, ' ').slice(0, 170));
    const handles = await driver.getAllWindowHandles();
    await driver.sleep(1500);
    const appHandle = await driver.getWindowHandle();
    const urls = [];
    for (const h of await driver.getAllWindowHandles()) { await driver.switchTo().window(h); urls.push(await driver.getCurrentUrl()); }
    await driver.switchTo().window(appHandle);
    console.log('open after run:', urls);
    console.log('worker log:', await driver.executeScript('return JSON.stringify(window.__sfWorkerLog || null)'));
    const fit = await driver.findElements(By.css('.show.fit'));
    if (fit.length) {
      await driver.executeScript('arguments[0].click()', fit[0]);
      await driver.sleep(600);
      console.log('drawer:', await text('.verdict'));
    }
  } finally {
    await driver.quit();
    fs.rmSync(xpi, { force: true });
  }
})().catch(e => { console.error('FAILED', e.message || e); process.exit(1); });
