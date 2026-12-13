// Runs the real content.js in jsdom on fake PVE console pages and plays the popup's
// "sendText" message at it, recording the keyboard events it dispatches.

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadContentScript, waitFor } = require('./helpers');

const KVM_URL = 'https://pve.example:8006/?console=kvm&novnc=1&vmid=100&node=pve';
const PVE_ORIGIN = 'https://pve.example:8006';
const APPROVED = 'pmx_approved_hosts';
// Values made inside the page's vm realm; copy them out so deepEqual compares plain data.
const plain = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const MODIFIER_KEYS = new Set(['Shift', 'AltGraph', 'Control', 'Meta']);
// No artificial pauses between keystrokes so tests run fast.
const FAST = { pmx_keystroke_delay_ms: 0, pmx_first_char_delay_ms: 0, pmx_enter_delay_ms: 0 };

function isInjected(window) {
  return Boolean(window.document.getElementById('pmx-wrap'));
}

// Type `text` through the noVNC path and return the non-modifier keydowns the canvas saw.
async function typeIntoCanvas(text, layout) {
  const { window, chrome } = await loadContentScript({
    url: KVM_URL, sync: { ...FAST, ...(layout ? { pmx_keyboard_layout: layout } : {}) }
  });
  const keydowns = [];
  window.document.querySelector('canvas').addEventListener('keydown', (e) => {
    if (!MODIFIER_KEYS.has(e.key)) {
      keydowns.push({ key: e.key, code: e.code, shift: e.shiftKey, altGr: e.altKey });
    }
  });
  const reply = await chrome.sendToContent({ action: 'sendText', text, origin: PVE_ORIGIN });
  assert.equal(reply.ok, true);
  const toast = await waitFor(() => {
    const el = window.document.getElementById('pmx-paste-toast');
    return el && /Pasted/.test(el.textContent) && el.textContent;
  });
  window.close();
  return { keydowns, toast };
}

test('activates only on PVE console URLs', async (t) => {
  const cases = [
    ['https://pve.example:8006/?console=kvm&novnc=1&vmid=100&node=pve', true],
    ['https://pve.example:8006/?console=lxc&xtermjs=1&vmid=101&node=pve', true],
    ['https://pve.example:8006/?console=shell&xtermjs=1&node=pve', true],
    ['https://pve.example:8006/?console=upgrade&xtermjs=1&node=pve', true],
    ['https://pve.example:8006/novnc/vnc.html?vmid=100', true],
    ['https://pve.example:8006/#v1:0:=qemu%2F100:4', false],
    ['https://example.com/novnc/vnc.html', false],
    ['https://example.com/?console=kvm', false],
    ['https://example.com/', false]
  ];
  for (const [url, expected] of cases) {
    await t.test(url, async () => {
      const origin = new URL(url).origin;
      const { window } = await loadContentScript({ url, local: { [APPROVED]: [origin] } });
      assert.equal(isInjected(window), expected);
      window.close();
    });
  }
});

test('does not activate on a console URL whose site was not turned on', async () => {
  const { window, chrome } = await loadContentScript({ url: KVM_URL });
  assert.equal(isInjected(window), false);
  assert.deepEqual(plain(chrome.sent), [{ type: 'pmx_site_not_enabled' }]);
  window.close();
});

test('a copycat site with a PVE-looking URL gets nothing, even when the real PVE is on', async () => {
  const { window } = await loadContentScript({
    url: 'https://evil.example/novnc/?console=kvm&novnc=1&vmid=100&node=pve',
    local: { [APPROVED]: [PVE_ORIGIN] }
  });
  assert.equal(isInjected(window), false);
  window.close();
});

test('approval comes from extension storage only, not the page\'s localStorage', async () => {
  const { window } = await loadContentScript({
    url: KVM_URL,
    beforeScripts(w) { w.localStorage.setItem(APPROVED, JSON.stringify([PVE_ORIGIN])); }
  });
  assert.equal(isInjected(window), false);
  window.close();
});

test('Ctrl+V is left alone on a console page whose site is off', async () => {
  const { window } = await loadContentScript({ url: KVM_URL });
  const e = new window.KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true, cancelable: true });
  window.document.querySelector('canvas').dispatchEvent(e);
  assert.equal(e.defaultPrevented, false);
  window.close();
});

test('turning the site on and off takes effect without a reload', async () => {
  const { window, chrome } = await loadContentScript({ url: KVM_URL });
  assert.equal(isInjected(window), false);

  await chrome.storage.local.set({ [APPROVED]: [PVE_ORIGIN] });
  await waitFor(() => isInjected(window));
  const on = new window.KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true, cancelable: true });
  window.document.querySelector('canvas').dispatchEvent(on);
  assert.equal(on.defaultPrevented, true, 'Ctrl+V is handled once the site is on');

  await chrome.storage.local.set({ [APPROVED]: [] });
  await waitFor(() => !isInjected(window));
  const off = new window.KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true, cancelable: true });
  window.document.querySelector('canvas').dispatchEvent(off);
  assert.equal(off.defaultPrevented, false, 'Ctrl+V is released once the site is off');
  window.close();
});

test('answers the popup\'s site check only for a console on the asked-about site', async () => {
  const { window, chrome } = await loadContentScript({ url: KVM_URL });
  assert.deepEqual(
    plain(await chrome.queryContent({ action: 'pmx_site_status', origin: PVE_ORIGIN })),
    { console: true, origin: PVE_ORIGIN }
  );
  assert.equal(await chrome.queryContent({ action: 'pmx_site_status', origin: 'https://other.example' }), undefined);
  window.close();

  const uiPage = await loadContentScript({ url: 'https://pve.example:8006/#v1:0:=qemu%2F100:4' });
  assert.equal(await uiPage.chrome.queryContent({ action: 'pmx_site_status', origin: PVE_ORIGIN }), undefined);
  uiPage.window.close();
});

test('types plain text with the US layout by default', async () => {
  const { keydowns, toast } = await typeIntoCanvas('Hi!');
  assert.deepEqual(keydowns, [
    { key: 'H', code: 'KeyH', shift: true, altGr: false },
    { key: 'i', code: 'KeyI', shift: false, altGr: false },
    { key: '!', code: 'Digit1', shift: true, altGr: false }
  ]);
  assert.match(toast, /Pasted 3 characters/);
});

test('newlines (including CRLF) become a single Enter each', async () => {
  const { keydowns } = await typeIntoCanvas('a\r\nb\nc');
  assert.deepEqual(keydowns.map((k) => k.code), ['KeyA', 'Enter', 'KeyB', 'Enter', 'KeyC']);
});

test('uses the configured layout, including AltGr', async () => {
  const { keydowns } = await typeIntoCanvas('zy@', 'de');
  assert.deepEqual(keydowns, [
    { key: 'z', code: 'KeyY', shift: false, altGr: false },
    { key: 'y', code: 'KeyZ', shift: false, altGr: false },
    { key: '@', code: 'KeyQ', shift: false, altGr: true }
  ]);
});

test('composes accented characters from a dead key then the base key', async () => {
  const { keydowns } = await typeIntoCanvas('á', 'es');
  assert.deepEqual(keydowns, [
    { key: 'Dead', code: 'Quote', shift: false, altGr: false },
    { key: 'á', code: 'KeyA', shift: false, altGr: false }
  ]);
});

test('skips characters the layout cannot type and says so', async () => {
  const { keydowns, toast } = await typeIntoCanvas('a^b', 'de');
  assert.deepEqual(keydowns.map((k) => k.key), ['a', 'b']);
  assert.match(toast, /Pasted 2 characters, skipped 1/);
});

test('falls back to US for an unknown stored layout', async () => {
  const { keydowns } = await typeIntoCanvas('z', 'nonexistent');
  assert.deepEqual(keydowns.map((k) => k.code), ['KeyZ']);
});

test('pastes into xterm.js as one paste event, not keystrokes', async () => {
  // jsdom has neither DataTransfer nor ClipboardEvent; stub just enough of both.
  function stubClipboard(window) {
    window.DataTransfer = class {
      constructor() { this.store = {}; }
      setData(type, value) { this.store[type] = value; }
      getData(type) { return this.store[type]; }
    };
    window.ClipboardEvent = class extends window.Event {
      constructor(type, init) { super(type, init); this.clipboardData = init.clipboardData; }
    };
  }
  const { window, chrome } = await loadContentScript({
    url: 'https://pve.example:8006/?console=lxc&xtermjs=1&vmid=101&node=pve',
    body: '<div class="xterm"><textarea class="xterm-helper-textarea"></textarea><canvas></canvas></div>',
    beforeScripts: stubClipboard
  });
  const textarea = window.document.querySelector('.xterm-helper-textarea');
  const pasted = [];
  let keydowns = 0;
  // Like xterm: take the paste and stop it from reaching the document.
  textarea.addEventListener('paste', (e) => { pasted.push(e.clipboardData.getData('text/plain')); e.stopPropagation(); });
  textarea.addEventListener('keydown', () => { keydowns++; });

  const reply = await chrome.sendToContent({ action: 'sendText', text: "echo 'hi'\nls", origin: PVE_ORIGIN });
  assert.equal(reply.ok, true);
  assert.deepEqual(pasted, ["echo 'hi'\nls"]);
  assert.equal(keydowns, 0);
  window.close();
});

test('rejects an empty sendText', async () => {
  const { window, chrome } = await loadContentScript({ url: KVM_URL });
  const reply = await chrome.sendToContent({ action: 'sendText', text: '', origin: PVE_ORIGIN });
  assert.equal(reply.ok, false);
  window.close();
});

// F4/F5: the popup's Send reaches every frame in the tab. Only frames on the tab's own site
// may act on it, so an embedded ad or widget never sees the text.
test('a frame from another site ignores popup Send and gets no events', async () => {
  const { window, chrome } = await loadContentScript({
    url: 'https://ads.example/widget',
    body: '<textarea class="xterm-helper-textarea"></textarea><canvas></canvas><input id="i">'
  });
  const seen = [];
  const doc = window.document;
  doc.querySelector('canvas').addEventListener('keydown', (e) => seen.push('key:' + e.key));
  doc.querySelector('.xterm-helper-textarea').addEventListener('paste', (e) => seen.push('paste:' + e.clipboardData.getData('text/plain')));
  doc.getElementById('i').focus();
  const reply = await chrome.queryContent({ action: 'sendText', text: 'hunter2', origin: PVE_ORIGIN });
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(reply, undefined, 'no answer, so another frame\'s answer reaches the popup');
  assert.deepEqual(seen, []);
  assert.equal(doc.getElementById('i').value, '');
  window.close();
});

test('popup Send with no site, or an opaque one, is ignored', async () => {
  for (const origin of [undefined, 'null', '', 42]) {
    const { window, chrome } = await loadContentScript({ url: KVM_URL, sync: FAST });
    const seen = [];
    window.document.querySelector('canvas').addEventListener('keydown', (e) => seen.push(e.key));
    const reply = await chrome.queryContent({ action: 'sendText', text: 'x', origin });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(reply, undefined, String(origin));
    assert.deepEqual(seen, [], String(origin));
    window.close();
  }
});

test('popup Send still fills a focused text field on an ordinary page of the tab\'s site', async () => {
  const { window, chrome } = await loadContentScript({ url: 'https://shop.example/login', body: '<input id="i">' });
  window.document.getElementById('i').focus();
  const reply = await chrome.sendToContent({ action: 'sendText', text: 'hello', origin: 'https://shop.example' });
  assert.equal(reply.ok, true);
  assert.equal(window.document.getElementById('i').value, 'hello');
  window.close();
});

test('says so when focus is in an embedded frame from another site', async () => {
  const { window, chrome } = await loadContentScript({
    url: 'https://shop.example/', body: '<iframe src="https://pay.example/"></iframe>'
  });
  const frame = window.document.querySelector('iframe');
  frame.focus();
  // jsdom can't load the cross-site frame; make it look like a browser's cross-origin frame.
  Object.defineProperty(frame, 'contentDocument', { get() { return null; } });
  const reply = await chrome.sendToContent({ action: 'sendText', text: 'x', origin: 'https://shop.example' });
  assert.equal(reply.ok, false);
  assert.match(reply.error, /embedded frame from another site/);
  window.close();
});
