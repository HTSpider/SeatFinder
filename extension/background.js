// Clicking the toolbar button opens SeatFinder in a tab (or focuses the one already open).
// Firefox/Zen can't search tabs by a moz-extension:// address, so look through all tabs instead.
async function openApp() {
  const url = chrome.runtime.getURL('app.html');
  let existing = null;
  try { existing = (await chrome.tabs.query({})).find(t => t.url && t.url.startsWith(url)); } catch { }
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true });
    try { await chrome.windows.update(existing.windowId, { focused: true }); } catch { }
  } else {
    await chrome.tabs.create({ url });
  }
}
chrome.action.onClicked.addListener(() => { openApp().catch(() => chrome.tabs.create({ url: chrome.runtime.getURL('app.html') })); });

// Open SeatFinder straight after it's installed, so you can start right away.
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('app.html') });
});
