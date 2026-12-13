// Runs the real popup.js in jsdom and checks the "console panel on/off for this site"
// banner: when it appears, what it says, and what turning a site on or off stores.

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadPopup, waitFor } = require('./helpers');

const PVE_ORIGIN = 'https://pve.example:8006';
const PVE_UI = PVE_ORIGIN + '/#v1:0:=qemu%2F100:4';
const APPROVED = 'pmx_approved_hosts';
const plain = (v) => JSON.parse(JSON.stringify(v));

function banner(window) {
  const el = window.document.getElementById('pmx-site-banner');
  return {
    open: el.classList.contains('open'),
    off: el.classList.contains('off'),
    text: window.document.getElementById('pmx-site-text').textContent,
    button: window.document.getElementById('pmx-site-btn')
  };
}

const consoleOn = (origin) => (msg) =>
  (msg.action === 'pmx_site_status' && msg.origin === origin ? { console: true, origin } : undefined);

test('offers to turn the panel on when the tab shows a PVE console', async () => {
  const { window, chrome } = await loadPopup({ tabUrl: PVE_UI, contentReply: consoleOn(PVE_ORIGIN) });
  await waitFor(() => banner(window).open);
  const b = banner(window);
  assert.equal(b.off, true);
  assert.match(b.text, /Console panel off for pve\.example:8006/);
  assert.equal(b.button.textContent, 'Turn on');

  b.button.click();
  await waitFor(() => banner(window).button.textContent === 'Turn off');
  assert.deepEqual(plain(chrome.storage.local.data[APPROVED]), [PVE_ORIGIN]);
  assert.ok(chrome.badges.some((d) => d.tabId === 7), 'the tab\'s "+" badge is cleared');
  window.close();
});

test('offers to turn the panel off on a site that is on, and removes only that site', async () => {
  const { window, chrome } = await loadPopup({
    tabUrl: PVE_UI,
    local: { [APPROVED]: ['https://other.example', PVE_ORIGIN] }
  });
  await waitFor(() => banner(window).open);
  assert.equal(banner(window).off, false);
  assert.match(banner(window).text, /Console panel on for pve\.example:8006/);
  banner(window).button.click();
  await waitFor(() => banner(window).button.textContent === 'Turn on');
  assert.deepEqual(plain(chrome.storage.local.data[APPROVED]), ['https://other.example']);
  window.close();
});

test('stays hidden on a page with no PVE console', async () => {
  const { window } = await loadPopup({ tabUrl: 'https://example.com/' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(banner(window).open, false);
  window.close();
});

test('ignores a console reported for another site than the tab\'s', async () => {
  const { window } = await loadPopup({
    tabUrl: PVE_UI,
    contentReply: (msg) => (msg.action === 'pmx_site_status' ? { console: true, origin: 'https://evil.example' } : undefined)
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(banner(window).open, false);
  window.close();
});

test('never offers a non-web page', async () => {
  for (const tabUrl of ['chrome://extensions/', 'file:///tmp/x.html', 'about:blank']) {
    const { window } = await loadPopup({ tabUrl, contentReply: () => ({ console: true, origin: 'null' }) });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(banner(window).open, false, tabUrl);
    window.close();
  }
});

// F4/F5: Send carries the tab's own site, taken from the browser's tab record, so content
// scripts in embedded frames from other sites can tell the text isn't for them.
test('Send tells the content scripts which site the tab is on', async () => {
  const sent = [];
  const { window } = await loadPopup({
    tabUrl: PVE_UI,
    contentReply: (msg) => { if (msg.action === 'sendText') { sent.push(plain(msg)); return { ok: true }; } return undefined; }
  });
  window.document.getElementById('pmx-textarea').value = 'ls -la';
  window.document.getElementById('popup-send-btn').click();
  await waitFor(() => sent.length === 1);
  assert.deepEqual(sent[0], { action: 'sendText', text: 'ls -la', origin: PVE_ORIGIN });
  window.close();
});

test('Send refuses a tab that is not a web page', async () => {
  const sent = [];
  const { window } = await loadPopup({
    tabUrl: 'chrome://extensions/',
    contentReply: (msg) => { if (msg.action === 'sendText') sent.push(msg); return { ok: true }; }
  });
  window.document.getElementById('pmx-textarea').value = 'ls';
  window.document.getElementById('popup-send-btn').click();
  const hint = window.document.getElementById('popup-paste-hint');
  await waitFor(() => /only send to web pages/.test(hint.textContent));
  assert.equal(sent.length, 0);
  window.close();
});
