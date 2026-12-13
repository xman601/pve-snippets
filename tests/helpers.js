// Shared test helpers. The extension ships plain browser scripts (no modules, no build
// step), so tests load the real files from extension/ as-is rather than importing them.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const EXTENSION_DIR = path.join(__dirname, '..', 'extension');

function readExtensionFile(name) {
  return fs.readFileSync(path.join(EXTENSION_DIR, name), 'utf8');
}

// keyboard-layouts.js declares top-level consts, which don't become properties of a vm
// context's global -- so evaluate it with a trailing expression that hands them back.
function loadKeyboardLayouts() {
  const src = readExtensionFile('keyboard-layouts.js');
  return vm.runInNewContext(src + `
;({
  KEYBOARD_LAYOUTS, KEYBOARD_LAYOUT_LABELS, KEYBOARD_LAYOUT_LOCALE_GUESSES,
  DEFAULT_KEYBOARD_LAYOUT, guessKeyboardLayoutFromLocale, resolveKey
})`, {}, { filename: 'keyboard-layouts.js' });
}

// A minimal chrome.* stand-in: storage.local/storage.sync backed by plain objects (promise-
// or callback-style, and firing storage.onChanged like the real thing), a runtime.onMessage
// that records listeners so tests can play the popup, and a log of runtime.sendMessage calls.
function createChromeStub({ local = {}, sync = {} } = {}) {
  const changeListeners = [];
  function area(data, name) {
    return {
      data,
      get(keys, cb) {
        const out = {};
        (Array.isArray(keys) ? keys : [keys]).forEach((k) => { if (k in data) out[k] = data[k]; });
        if (cb) { cb(out); return undefined; }
        return Promise.resolve(out);
      },
      set(obj, cb) {
        const changes = {};
        Object.keys(obj).forEach((k) => { changes[k] = { oldValue: data[k], newValue: obj[k] }; });
        Object.assign(data, obj);
        setTimeout(() => changeListeners.forEach((fn) => fn(changes, name)), 0);
        if (cb) { cb(); return undefined; }
        return Promise.resolve();
      }
    };
  }
  const listeners = [];
  const sent = [];
  return {
    storage: {
      local: area(local, 'local'),
      sync: area(sync, 'sync'),
      onChanged: { addListener(fn) { changeListeners.push(fn); } }
    },
    runtime: {
      onMessage: { addListener(fn) { listeners.push(fn); } },
      sendMessage(msg) { sent.push(msg); return Promise.resolve(); },
      getURL(p) { return 'chrome-extension://test/' + p; },
      getManifest() { return { version: '0.0.0' }; },
      lastError: undefined
    },
    sent,
    // Deliver a message the way the popup does and resolve with the content script's reply.
    sendToContent(msg) {
      return new Promise((resolve) => {
        listeners.forEach((fn) => fn(msg, {}, resolve));
      });
    },
    // Like sendToContent, but resolves undefined when no listener answers (as the
    // browser does when every frame stays silent).
    queryContent(msg) {
      return new Promise((resolve) => {
        let answered = false;
        listeners.forEach((fn) => fn(msg, {}, (r) => { answered = true; resolve(r); }));
        if (!answered) setTimeout(() => resolve(undefined), 0);
      });
    }
  };
}

// Load content.js (plus keyboard-layouts.js, its sibling content script) into a jsdom page
// at `url`, exactly as the manifest injects them, and wait for its init() to have run.
async function loadContentScript({ url, body = '<canvas></canvas>', sync = {}, local = {}, beforeScripts } = {}) {
  const dom = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, {
    url, runScripts: 'outside-only', pretendToBeVisual: true
  });
  const { window } = dom;
  const chrome = createChromeStub({ sync, local });
  window.chrome = chrome;
  window.console.log = () => {};
  window.console.warn = () => {};
  if (beforeScripts) beforeScripts(window);
  // Run as classic scripts in the page's context, like the manifest does -- not via
  // window.eval, whose indirect-eval semantics would keep keyboard-layouts.js's top-level
  // consts out of the global scope content.js reads them from.
  const context = dom.getInternalVMContext();
  for (const file of ['keyboard-layouts.js', 'content.js']) {
    new vm.Script(readExtensionFile(file), { filename: file }).runInContext(context);
  }
  if (window.document.readyState === 'loading') {
    await new Promise((resolve) => window.document.addEventListener('DOMContentLoaded', resolve));
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { dom, window, chrome };
}

async function waitFor(fn, { timeout = 3000, interval = 5 } = {}) {
  const start = Date.now();
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}

// Load popup.html and popup.js in jsdom with a chrome stub whose active tab is `tabUrl`.
// `contentReply` plays the content scripts' answer to the popup's messages to that tab.
async function loadPopup({ tabUrl, local = {}, sync = {}, contentReply = () => undefined } = {}) {
  const html = readExtensionFile('popup.html').replace(/<script[^>]*src="popup.js"[^>]*><\/script>/, '');
  const dom = new JSDOM(html, { url: 'chrome-extension://test/popup.html', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  const chrome = createChromeStub({ local, sync });
  const badges = [];
  chrome.tabs = {
    query(_q, cb) { cb([{ id: 7, url: tabUrl }]); },
    sendMessage(tabId, msg, optsOrCb, maybeCb) {
      const cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb;
      const reply = contentReply(msg);
      setTimeout(() => {
        if (reply === undefined) chrome.runtime.lastError = { message: 'Could not establish connection.' };
        cb(reply);
        chrome.runtime.lastError = undefined;
      }, 0);
    }
  };
  chrome.action = {
    setBadgeText(d) { badges.push(d); return Promise.resolve(); },
    setTitle() { return Promise.resolve(); }
  };
  chrome.badges = badges;
  window.chrome = chrome;
  new vm.Script(readExtensionFile('popup.js'), { filename: 'popup.js' }).runInContext(dom.getInternalVMContext());
  await new Promise((resolve) => setTimeout(resolve, 10));
  return { dom, window, chrome };
}

module.exports = {
  EXTENSION_DIR, readExtensionFile, loadKeyboardLayouts, createChromeStub, loadContentScript, loadPopup, waitFor
};
