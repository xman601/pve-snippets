(function () {
  'use strict';

  const SNIPPETS_KEY = 'pmx_snippets_v1';
  const AUTO_ENTER_KEY = 'pmx_auto_enter';
  const KEYSTROKE_DELAY_KEY = 'pmx_keystroke_delay_ms';
  const FIRST_CHAR_DELAY_KEY = 'pmx_first_char_delay_ms';
  const ENTER_DELAY_KEY = 'pmx_enter_delay_ms';
  const SHORTCUT_PASTE_ENABLED_KEY = 'pmx_shortcut_paste_enabled';
  const POPUP_DEFAULT_TAB_KEY = 'pmx_popup_default_tab';
  const PANEL_OPEN_KEY = 'pmx_panel_open_by_default';
  const PANEL_POSITION_KEY = 'pmx_panel_position';
  const COMPAT_MODE_KEY = 'pmx_compat_mode';
  const KEYBOARD_LAYOUT_KEY = 'pmx_keyboard_layout';
  const KEYBOARD_LAYOUT_USER_SET_KEY = 'pmx_keyboard_layout_user_set';
  // Sites where the console panel and Ctrl+V run. Added only from the popup (which a web
  // page can't frame); this page can only remove them.
  const APPROVED_HOSTS_KEY = 'pmx_approved_hosts';
  // KEYBOARD_LAYOUTS/KEYBOARD_LAYOUT_LABELS/guessKeyboardLayoutFromLocale come from
  // keyboard-layouts.js, loaded before this file (see settings.html) -- the same source
  // content.js and dev/mock-console.js use, so the dropdown below and the auto-detect
  // guess can't drift from what the extension actually supports.
  const MAX_SNIPPETS = 200;
  const DEFAULT_KEYSTROKE_DELAY_MS = 20;
  const DEFAULT_FIRST_CHAR_DELAY_MS = 40;
  const DEFAULT_ENTER_DELAY_MS = 0;

  const fileInput = document.getElementById('file');
  const statusEl = document.getElementById('status');
  const settingsAutoEnter = document.getElementById('settings-auto-enter');
  const settingsKeystrokeDelay = document.getElementById('settings-keystroke-delay');
  const settingsFirstCharDelay = document.getElementById('settings-first-char-delay');
  const settingsEnterDelay = document.getElementById('settings-enter-delay');
  const settingsCompatMode = document.getElementById('settings-compat-mode');
  const settingsShortcutPaste = document.getElementById('settings-shortcut-paste');
  const settingsPopupDefaultTab = document.getElementById('settings-popup-default-tab');
  const settingsPanelOpen = document.getElementById('settings-panel-open');
  const settingsPanelPosition = document.getElementById('settings-panel-position');
  const settingsKeyboardLayout = document.getElementById('settings-keyboard-layout');
  const settingsKeyboardLayoutNote = document.getElementById('settings-keyboard-layout-note');
  // Populated from KEYBOARD_LAYOUT_LABELS (keyboard-layouts.js) so a new layout added
  // there shows up here automatically, with no separate option list to keep in sync.
  if (settingsKeyboardLayout) {
    Object.keys(KEYBOARD_LAYOUTS).forEach(function (code) {
      const opt = document.createElement('option');
      opt.value = code;
      opt.textContent = KEYBOARD_LAYOUT_LABELS[code] || code;
      settingsKeyboardLayout.appendChild(opt);
    });
  }
  function storageGet(key) {
    return new Promise(function (resolve) {
      try {
        const api = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local
          ? chrome.storage.local
          : typeof browser !== 'undefined' && browser.storage && browser.storage.local
            ? browser.storage.local
            : null;
        if (api) {
          api.get([key], function (res) { resolve(res[key]); });
          return;
        }
      } catch (_) {}
      resolve(undefined);
    });
  }

  function storageSet(key, value) {
    return new Promise(function (resolve) {
      try {
        const api = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local
          ? chrome.storage.local
          : typeof browser !== 'undefined' && browser.storage && browser.storage.local
            ? browser.storage.local
            : null;
        if (api) {
          api.set({ [key]: value }, resolve);
          return;
        }
      } catch (_) {}
      resolve();
    });
  }

  // Settings sync via chrome.storage.sync (falls back to local storage when sync is
  // unavailable -- e.g. Firefox without Sync signed in, or sync disabled by policy/quota).
  // Snippets are never synced (chrome.storage.sync's 8KB-per-item / 100KB-total quota
  // is far too small for a snippet list) -- those stay on storageGet/storageSet + local.
  function getSyncApi() {
    try {
      return typeof chrome !== 'undefined' && chrome.storage && chrome.storage.sync
        ? chrome.storage.sync
        : typeof browser !== 'undefined' && browser.storage && browser.storage.sync
          ? browser.storage.sync
          : null;
    } catch (_) { return null; }
  }

  function syncGet(key) {
    return new Promise(function (resolve) {
      const api = getSyncApi();
      if (!api) { storageGet(key).then(resolve); return; }
      try {
        api.get([key], function (res) {
          const err = typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.lastError;
          if (err || res[key] === undefined) {
            // Not synced yet -- fall back to (and migrate up) any pre-existing local value.
            storageGet(key).then(function (localVal) {
              if (!err && localVal !== undefined) syncSet(key, localVal);
              resolve(localVal);
            });
            return;
          }
          resolve(res[key]);
        });
      } catch (_) { storageGet(key).then(resolve); }
    });
  }

  function syncSet(key, value) {
    return new Promise(function (resolve) {
      const api = getSyncApi();
      if (!api) { storageSet(key, value).then(resolve); return; }
      try {
        api.set({ [key]: value }, function () {
          const err = typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.lastError;
          if (err) { storageSet(key, value).then(resolve); return; }
          resolve();
        });
      } catch (_) { storageSet(key, value).then(resolve); }
    });
  }

  // More accurate than locale, but Chrome/Edge only: inspects which characters the
  // physical keys actually produce on the current OS keyboard layout. Only layouts with a
  // single, distinctive key are checked here -- Italian/Portuguese/Dutch are left to the
  // locale guess rather than adding a shaky single-key heuristic for each.
  function detectLayoutFromKeyboardMap() {
    if (!navigator.keyboard || !navigator.keyboard.getLayoutMap) return Promise.resolve(null);
    return navigator.keyboard.getLayoutMap().then(function (map) {
      if (map.get('KeyQ') === 'a') return 'fr';
      if (map.get('KeyY') === 'z') return 'de';
      if (map.get('Semicolon') === 'ñ') return 'es';
      if (map.get('Semicolon') === 'æ') return 'da';
      if (map.get('Backslash') === '#') return 'uk';
      return 'us';
    }).catch(function () { return null; });
  }

  function loadSettings() {
    Promise.all([
      syncGet(AUTO_ENTER_KEY),
      syncGet(KEYSTROKE_DELAY_KEY),
      syncGet(FIRST_CHAR_DELAY_KEY),
      syncGet(ENTER_DELAY_KEY),
      syncGet(COMPAT_MODE_KEY),
      syncGet(SHORTCUT_PASTE_ENABLED_KEY),
      syncGet(POPUP_DEFAULT_TAB_KEY),
      syncGet(PANEL_OPEN_KEY),
      syncGet(PANEL_POSITION_KEY),
      syncGet(KEYBOARD_LAYOUT_KEY),
      syncGet(KEYBOARD_LAYOUT_USER_SET_KEY)
    ]).then(function (results) {
      if (settingsAutoEnter) settingsAutoEnter.checked = Boolean(results[0]);
      if (settingsKeystrokeDelay) {
        const n = Number(results[1]);
        const ms = Number.isFinite(n) && n >= 0 ? Math.min(500, n) : DEFAULT_KEYSTROKE_DELAY_MS;
        settingsKeystrokeDelay.value = String(ms);
      }
      if (settingsFirstCharDelay) {
        const n = Number(results[2]);
        const ms = Number.isFinite(n) && n >= 0 ? Math.min(1000, n) : DEFAULT_FIRST_CHAR_DELAY_MS;
        settingsFirstCharDelay.value = String(ms);
      }
      if (settingsEnterDelay) {
        const n = Number(results[3]);
        const ms = Number.isFinite(n) && n >= 0 ? Math.min(300, n) : DEFAULT_ENTER_DELAY_MS;
        settingsEnterDelay.value = String(ms);
      }
      if (settingsCompatMode) settingsCompatMode.checked = Boolean(results[4]);
      if (settingsShortcutPaste) settingsShortcutPaste.checked = results[5] !== false;
      if (settingsPopupDefaultTab) settingsPopupDefaultTab.value = (results[6] === 'snippets' ? 'snippets' : 'paste');
      if (settingsPanelOpen) settingsPanelOpen.checked = Boolean(results[7]);
      if (settingsPanelPosition) {
        const pos = results[8];
        const v = (pos === 'bottom-left' || pos === 'top-right' || pos === 'top-left') ? pos : 'bottom-right';
        settingsPanelPosition.value = v;
      }
      if (settingsKeyboardLayout) {
        const layout = results[9];
        const userSet = Boolean(results[10]);
        settingsKeyboardLayout.value = Object.prototype.hasOwnProperty.call(KEYBOARD_LAYOUTS, layout) ? layout : 'us';
        if (settingsKeyboardLayoutNote) settingsKeyboardLayoutNote.style.display = (!userSet && layout) ? 'block' : 'none';
        if (!userSet) {
          detectLayoutFromKeyboardMap().then(function (detected) {
            if (!detected || detected === settingsKeyboardLayout.value) return;
            settingsKeyboardLayout.value = detected;
            syncSet(KEYBOARD_LAYOUT_KEY, detected);
            if (settingsKeyboardLayoutNote) settingsKeyboardLayoutNote.style.display = 'block';
          });
        }
      }
    });
  }

  if (settingsAutoEnter) {
    settingsAutoEnter.addEventListener('change', function () {
      syncSet(AUTO_ENTER_KEY, settingsAutoEnter.checked);
    });
  }
  if (settingsKeystrokeDelay) {
    settingsKeystrokeDelay.addEventListener('change', function () {
      const val = Math.max(0, Math.min(500, Number(settingsKeystrokeDelay.value) || DEFAULT_KEYSTROKE_DELAY_MS));
      syncSet(KEYSTROKE_DELAY_KEY, val);
      settingsKeystrokeDelay.value = String(val);
    });
    settingsKeystrokeDelay.addEventListener('input', function () {
      const val = Math.max(0, Math.min(500, Number(settingsKeystrokeDelay.value) || DEFAULT_KEYSTROKE_DELAY_MS));
      syncSet(KEYSTROKE_DELAY_KEY, val);
    });
  }
  if (settingsFirstCharDelay) {
    settingsFirstCharDelay.addEventListener('change', function () {
      const val = Math.max(0, Math.min(1000, Number(settingsFirstCharDelay.value) || DEFAULT_FIRST_CHAR_DELAY_MS));
      syncSet(FIRST_CHAR_DELAY_KEY, val);
      settingsFirstCharDelay.value = String(val);
    });
    settingsFirstCharDelay.addEventListener('input', function () {
      const val = Math.max(0, Math.min(1000, Number(settingsFirstCharDelay.value) || DEFAULT_FIRST_CHAR_DELAY_MS));
      syncSet(FIRST_CHAR_DELAY_KEY, val);
    });
  }
  if (settingsEnterDelay) {
    settingsEnterDelay.addEventListener('change', function () {
      const val = Math.max(0, Math.min(300, Number(settingsEnterDelay.value) || DEFAULT_ENTER_DELAY_MS));
      syncSet(ENTER_DELAY_KEY, val);
      settingsEnterDelay.value = String(val);
    });
    settingsEnterDelay.addEventListener('input', function () {
      const val = Math.max(0, Math.min(300, Number(settingsEnterDelay.value) || DEFAULT_ENTER_DELAY_MS));
      syncSet(ENTER_DELAY_KEY, val);
    });
  }
  if (settingsCompatMode) {
    settingsCompatMode.addEventListener('change', function () {
      syncSet(COMPAT_MODE_KEY, settingsCompatMode.checked);
    });
  }
  if (settingsShortcutPaste) {
    settingsShortcutPaste.addEventListener('change', function () {
      syncSet(SHORTCUT_PASTE_ENABLED_KEY, settingsShortcutPaste.checked);
    });
  }
  if (settingsPopupDefaultTab) {
    settingsPopupDefaultTab.addEventListener('change', function () {
      syncSet(POPUP_DEFAULT_TAB_KEY, settingsPopupDefaultTab.value);
    });
  }
  if (settingsPanelOpen) {
    settingsPanelOpen.addEventListener('change', function () {
      syncSet(PANEL_OPEN_KEY, settingsPanelOpen.checked);
    });
  }
  if (settingsPanelPosition) {
    settingsPanelPosition.addEventListener('change', function () {
      syncSet(PANEL_POSITION_KEY, settingsPanelPosition.value);
    });
  }
  if (settingsKeyboardLayout) {
    settingsKeyboardLayout.addEventListener('change', function () {
      syncSet(KEYBOARD_LAYOUT_KEY, settingsKeyboardLayout.value);
      syncSet(KEYBOARD_LAYOUT_USER_SET_KEY, true);
      if (settingsKeyboardLayoutNote) settingsKeyboardLayoutNote.style.display = 'none';
    });
  }
  loadSettings();

  const siteList = document.getElementById('settings-site-list');
  const siteEmpty = document.getElementById('settings-site-empty');

  function renderSiteList() {
    if (!siteList) return;
    storageGet(APPROVED_HOSTS_KEY).then(function (raw) {
      const list = Array.isArray(raw) ? raw.filter(function (o) { return typeof o === 'string'; }) : [];
      siteList.textContent = '';
      if (siteEmpty) siteEmpty.style.display = list.length ? 'none' : 'block';
      list.forEach(function (origin) {
        const li = document.createElement('li');
        const label = document.createElement('span');
        label.className = 'site-origin';
        label.textContent = origin;
        label.title = origin;
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'btn-secondary';
        remove.textContent = 'Remove';
        remove.addEventListener('click', function () {
          storageGet(APPROVED_HOSTS_KEY).then(function (cur) {
            const next = (Array.isArray(cur) ? cur : []).filter(function (o) { return o !== origin; });
            return storageSet(APPROVED_HOSTS_KEY, next);
          }).then(renderSiteList);
        });
        li.appendChild(label);
        li.appendChild(remove);
        siteList.appendChild(li);
      });
    });
  }
  renderSiteList();
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area === 'local' && changes[APPROVED_HOSTS_KEY]) renderSiteList();
    });
  }

  // The footer status line doubles as a transient action-feedback toast and, when idle, a
  // description of where data currently goes -- so it must stay honest about auto-sync
  // being on, not just show whatever the last message happened to be forever (see
  // statusBaseline, referenced below once ghAutoSync exists).
  let statusRevertTimer = null;
  function statusBaseline() {
    const autoSyncing = Boolean(ghAutoSync && !ghAutoSync.disabled && ghAutoSync.checked);
    return autoSyncing ? 'Auto-syncing snippets to GitHub Gist' : 'Data stays on this device';
  }
  function setStatus(msg, isError) {
    if (!statusEl) return;
    if (statusRevertTimer) { clearTimeout(statusRevertTimer); statusRevertTimer = null; }
    if (!msg) {
      statusEl.textContent = statusBaseline();
      statusEl.className = '';
      return;
    }
    statusEl.textContent = msg;
    statusEl.className = isError ? 'error' : 'success';
    if (!isError) {
      statusRevertTimer = setTimeout(function () {
        statusEl.textContent = statusBaseline();
        statusEl.className = '';
        statusRevertTimer = null;
      }, 5000);
    }
  }

  function getSnippets() {
    return new Promise(function (resolve) {
      try {
        const api = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local
          ? chrome.storage.local
          : typeof browser !== 'undefined' && browser.storage && browser.storage.local
            ? browser.storage.local
            : null;
        if (api) {
          api.get([SNIPPETS_KEY], function (res) {
            const raw = res[SNIPPETS_KEY];
            resolve(Array.isArray(raw) ? raw : []);
          });
          return;
        }
      } catch (_) {}
      resolve([]);
    });
  }

  function setSnippets(snippets) {
    return new Promise(function (resolve, reject) {
      try {
        const api = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local
          ? chrome.storage.local
          : typeof browser !== 'undefined' && browser.storage && browser.storage.local
            ? browser.storage.local
            : null;
        if (api) {
          const obj = {};
          obj[SNIPPETS_KEY] = snippets;
          api.set(obj, resolve);
          return;
        }
      } catch (e) {
        reject(e);
        return;
      }
      resolve();
    });
  }

  function normalizeSnippet(item) {
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    const text = typeof item.text === 'string' ? item.text : '';
    if (!name && !text) return null;
    const now = Date.now();
    return {
      id: typeof item.id === 'string' && item.id ? item.id : 's_' + now + '_' + Math.random().toString(16).slice(2),
      name: name || 'Imported',
      text: text,
      // Off by default -- a JSON file could come from anywhere, so importing one doesn't
      // imply its snippets are OK to re-upload to a Gist. Preserved if the file already
      // carried the flag (e.g. re-importing your own previously-exported backup).
      syncToGist: item.syncToGist === true,
      updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : now
    };
  }

  // Merge freshly-imported snippets into existing ones by id, newest-first, capped at
  // MAX_SNIPPETS. Shared by the JSON-file import and the GitHub Gist import below.
  function mergeAndSaveSnippets(normalized) {
    return getSnippets().then(function (existing) {
      const byId = {};
      existing.forEach(function (s) { byId[s.id] = s; });
      normalized.forEach(function (s) { byId[s.id] = s; });
      const merged = Object.keys(byId).map(function (id) { return byId[id]; });
      merged.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
      const capped = merged.slice(0, MAX_SNIPPETS);
      return setSnippets(capped).then(function () { return capped; });
    });
  }

  var dropZone = document.getElementById('dropZone');
  if (dropZone && fileInput) {
    dropZone.addEventListener('drop', function (e) {
      e.preventDefault();
      dropZone.classList.remove('drag-over');
      var file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!file || !file.name.toLowerCase().endsWith('.json')) return;
      var dt = new DataTransfer();
      dt.items.add(file);
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  if (fileInput) {
    fileInput.addEventListener('change', function () {
      const file = fileInput.files[0];
      fileInput.value = '';
      if (!file) return;

      setStatus('Reading file…');
      const reader = new FileReader();
      reader.onload = function () {
        let list;
        try {
          const data = JSON.parse(reader.result);
          list = Array.isArray(data) ? data : (data && Array.isArray(data.snippets) ? data.snippets : null);
        } catch (_) {
          setStatus('Import failed: invalid JSON.', true);
          return;
        }
        if (!list || list.length === 0) {
          setStatus('Import failed: no snippets in file.', true);
          return;
        }

        const normalized = list.map(normalizeSnippet).filter(Boolean);
        if (normalized.length === 0) {
          setStatus('Import failed: no valid snippets.', true);
          return;
        }

        mergeAndSaveSnippets(normalized).then(function (capped) {
          setStatus('Imported ' + normalized.length + ' snippet(s). Total: ' + capped.length + '.');
        });
      };
      reader.onerror = function () {
        setStatus('Import failed: could not read file.', true);
      };
      reader.readAsText(file, 'utf-8');
    });
  }

  // ── GitHub Gist backup ──────────────────────────────────────────
  // Token, linked Gist ID, and the auto-sync preference are all local-only
  // (chrome.storage.local), never synced -- a GitHub token is a real secret and
  // sync would hand it to the browser vendor's account infrastructure along with
  // everything else that gets synced. Auto-sync itself is pushed by background.js,
  // which reacts to snippet changes even when this settings page isn't open.
  const GITHUB_TOKEN_KEY = 'pmx_github_token';
  const GITHUB_GIST_ID_KEY = 'pmx_github_gist_id';
  const GITHUB_AUTO_SYNC_KEY = 'pmx_github_auto_sync';
  const GITHUB_AUTO_SELECT_SYNC_KEY = 'pmx_github_auto_select_sync';
  const GITHUB_LAST_SYNC_KEY = 'pmx_github_last_sync';
  const GIST_FILENAME = 'pve-snippets.json';
  const GITHUB_API = 'https://api.github.com';

  const ghTokenInput = document.getElementById('gh-token');
  const ghGistIdInput = document.getElementById('gh-gist-id');
  const ghExportBtn = document.getElementById('gh-export-btn');
  const ghImportBtn = document.getElementById('gh-import-btn');
  const ghForgetBtn = document.getElementById('gh-forget-btn');
  const ghAutoSync = document.getElementById('gh-auto-sync');
  const ghAutoSyncNote = document.getElementById('gh-auto-sync-note');
  const ghSyncStatus = document.getElementById('gh-sync-status');
  const ghImportPrompt = document.getElementById('gh-import-prompt');
  const ghImportPromptYes = document.getElementById('gh-import-prompt-yes');
  const ghImportPromptNo = document.getElementById('gh-import-prompt-no');
  const ghNoTokenWarning = document.getElementById('gh-no-token-warning');
  const ghAutoSelectSync = document.getElementById('gh-auto-select-sync');
  const ghAutoSelectSyncRow = document.getElementById('gh-auto-select-sync-row');

  // Export/auto-sync write to the Gist and always need a token; import only reads, and
  // GitHub's API allows unauthenticated reads of public gists -- so a token is optional
  // for import (e.g. pulling a public template someone shared), but Export stays disabled
  // without one since there's no way to write anonymously.
  function updateTokenDependentUI() {
    const hasToken = Boolean(ghTokenInput && (ghTokenInput.value || '').trim());
    if (ghExportBtn) ghExportBtn.disabled = !hasToken;
    if (ghNoTokenWarning) ghNoTokenWarning.style.display = hasToken ? 'none' : 'block';
    // Same condition the Snippets panel uses to show its own per-snippet "Sync to Gist"
    // checkbox -- this row only matters once that checkbox exists to have a default for.
    if (ghAutoSelectSyncRow) ghAutoSelectSyncRow.style.display = hasToken ? 'flex' : 'none';
  }

  if (ghAutoSelectSync) {
    storageGet(GITHUB_AUTO_SELECT_SYNC_KEY).then(function (val) { ghAutoSelectSync.checked = Boolean(val); });
    ghAutoSelectSync.addEventListener('change', function () {
      storageSet(GITHUB_AUTO_SELECT_SYNC_KEY, ghAutoSelectSync.checked);
    });
  }

  if (ghTokenInput) {
    storageGet(GITHUB_TOKEN_KEY).then(function (token) {
      if (token) ghTokenInput.value = token;
      updateTokenDependentUI();
    });
    ghTokenInput.addEventListener('input', updateTokenDependentUI);
    // Persist on blur, not just after a successful Export/Import -- the Snippets panel's
    // "Sync to Gist" checkbox (a separate script) needs to see the token exists in storage
    // to offer opting a snippet in *before* the first export, which is what actually
    // creates the Gist. Without this, there's no way to opt anything in to make that first
    // export succeed at all.
    ghTokenInput.addEventListener('blur', function () {
      const token = (ghTokenInput.value || '').trim();
      if (token) storageSet(GITHUB_TOKEN_KEY, token);
    });
  } else {
    updateTokenDependentUI();
  }
  if (ghGistIdInput) {
    storageGet(GITHUB_GIST_ID_KEY).then(function (id) { if (id) ghGistIdInput.value = id; });
  }

  function githubRequest(token, path, method, body) {
    const headers = { 'Accept': 'application/vnd.github+json', 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = 'Bearer ' + token;
    return fetch(GITHUB_API + path, {
      method: method || 'GET',
      headers: headers,
      body: body ? JSON.stringify(body) : undefined
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error((data && data.message) || ('GitHub API error (' + res.status + ')'));
        return data;
      });
    });
  }

  function doGistExport(token, explicitGistId) {
    return Promise.all([getSnippets(), explicitGistId ? Promise.resolve(explicitGistId) : storageGet(GITHUB_GIST_ID_KEY)])
      .then(function (vals) {
        // Only snippets explicitly opted in (see the "Sync to Gist" checkbox in the
        // Snippets panel) get uploaded -- gists are unlisted, not private. Guard against
        // silently wiping an existing Gist to empty if nothing is currently opted in.
        const snippets = vals[0].filter(function (s) { return s.syncToGist === true; });
        const gistId = vals[1];
        if (snippets.length === 0) {
          throw new Error('No snippets are marked "Sync to Gist" -- check the box on a snippet in the Snippets panel first.');
        }
        const body = {
          description: 'PVE Snippets backup',
          public: false,
          files: { [GIST_FILENAME]: { content: JSON.stringify(snippets, null, 2) } }
        };
        const req = gistId
          ? githubRequest(token, '/gists/' + gistId, 'PATCH', body)
          : githubRequest(token, '/gists', 'POST', body);
        return req.then(function (gist) {
          storageSet(GITHUB_TOKEN_KEY, token);
          storageSet(GITHUB_GIST_ID_KEY, gist.id);
          storageSet(GITHUB_LAST_SYNC_KEY, { time: Date.now(), ok: true });
          if (ghGistIdInput) ghGistIdInput.value = gist.id;
          return snippets.length;
        });
      });
  }

  function doGistImport(token, explicitGistId) {
    return (explicitGistId ? Promise.resolve(explicitGistId) : storageGet(GITHUB_GIST_ID_KEY)).then(function (gistId) {
      if (!gistId) throw new Error('Enter a Gist ID to import from, or export once first to link one.');
      return githubRequest(token, '/gists/' + gistId, 'GET').then(function (gist) {
        const file = gist.files && gist.files[GIST_FILENAME];
        if (!file || !file.content) throw new Error('Gist has no ' + GIST_FILENAME + ' file.');
        let list;
        try { list = JSON.parse(file.content); } catch (_) { throw new Error('Gist content is not valid JSON.'); }
        if (!Array.isArray(list)) throw new Error('Gist content is not a snippet list.');
        const normalized = list.map(normalizeSnippet).filter(Boolean);
        // Only "link" this Gist as the device's export/auto-sync target when a token was
        // used -- an anonymous pull from someone else's public template (e.g. a shared
        // starter set) shouldn't silently become the destination a later Export writes to.
        // For the same reason, only mark these snippets as sync-enabled in that linking
        // case: they're already sitting in the Gist this device now syncs to, so keeping
        // them opted in just reflects reality, whereas a template pulled from someone
        // else's public Gist should stay local-only until the user opts it in themselves.
        if (token) normalized.forEach(function (s) { s.syncToGist = true; });
        return mergeAndSaveSnippets(normalized).then(function (capped) {
          if (token) {
            storageSet(GITHUB_TOKEN_KEY, token);
            storageSet(GITHUB_GIST_ID_KEY, gistId);
            if (ghGistIdInput) ghGistIdInput.value = gistId;
          }
          return capped.length;
        });
      });
    });
  }

  function formatSyncStatus(info) {
    if (!info || !info.time) return 'Last synced: never';
    const mins = Math.floor((Date.now() - info.time) / 60000);
    const when = mins < 1 ? 'just now' : mins < 60 ? mins + 'm ago' : Math.floor(mins / 60) + 'h ago';
    return info.ok === false ? ('Last sync failed (' + when + '): ' + (info.error || 'unknown error')) : ('Last synced: ' + when);
  }

  function refreshSyncStatus() {
    if (!ghSyncStatus) return;
    storageGet(GITHUB_LAST_SYNC_KEY).then(function (info) {
      ghSyncStatus.textContent = formatSyncStatus(info);
    });
  }

  function updateAutoSyncAvailability() {
    if (!ghAutoSync) return Promise.resolve();
    return Promise.all([storageGet(GITHUB_TOKEN_KEY), storageGet(GITHUB_GIST_ID_KEY), storageGet(GITHUB_AUTO_SYNC_KEY)])
      .then(function (vals) {
        const linked = Boolean(vals[0] && vals[1]);
        ghAutoSync.disabled = !linked;
        ghAutoSync.checked = linked && Boolean(vals[2]);
        if (ghAutoSyncNote) ghAutoSyncNote.style.display = linked ? 'none' : 'block';
        refreshSyncStatus();
      });
  }
  updateAutoSyncAvailability().then(function () { setStatus(); });

  if (ghExportBtn) {
    ghExportBtn.addEventListener('click', function () {
      const token = (ghTokenInput.value || '').trim();
      if (!token) { setStatus('Enter a GitHub token first.', true); return; }
      const explicitGistId = (ghGistIdInput.value || '').trim();
      setStatus('Exporting to Gist…');
      doGistExport(token, explicitGistId)
        .then(function (count) {
          setStatus('Exported ' + count + ' snippet(s) to Gist.');
          updateAutoSyncAvailability();
        })
        .catch(function (err) { setStatus('Export failed: ' + err.message, true); });
    });
  }

  if (ghImportBtn) {
    ghImportBtn.addEventListener('click', function () {
      const token = (ghTokenInput.value || '').trim();
      const explicitGistId = (ghGistIdInput.value || '').trim();
      setStatus('Importing from Gist…');
      doGistImport(token, explicitGistId)
        .then(function (total) {
          setStatus('Imported from Gist. Total: ' + total + '.');
          updateAutoSyncAvailability();
          if (ghImportPrompt) ghImportPrompt.style.display = 'none';
        })
        .catch(function (err) { setStatus('Import failed: ' + err.message, true); });
    });
  }

  if (ghForgetBtn) {
    ghForgetBtn.addEventListener('click', function () {
      try {
        const api = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local
          ? chrome.storage.local
          : typeof browser !== 'undefined' && browser.storage && browser.storage.local
            ? browser.storage.local
            : null;
        if (api) api.remove([GITHUB_TOKEN_KEY, GITHUB_GIST_ID_KEY, GITHUB_AUTO_SYNC_KEY, GITHUB_AUTO_SELECT_SYNC_KEY, GITHUB_LAST_SYNC_KEY]);
      } catch (_) {}
      if (ghTokenInput) ghTokenInput.value = '';
      if (ghGistIdInput) ghGistIdInput.value = '';
      if (ghAutoSelectSync) ghAutoSelectSync.checked = false;
      setStatus('GitHub token forgotten.');
      updateAutoSyncAvailability();
      updateTokenDependentUI();
    });
  }

  if (ghAutoSync) {
    ghAutoSync.addEventListener('change', function () {
      const checked = ghAutoSync.checked;
      storageSet(GITHUB_AUTO_SYNC_KEY, checked);
      if (!checked) { setStatus('Auto-sync disabled.'); return; }
      // Sync immediately on enable so turning the toggle on has visible effect right away,
      // rather than waiting for the next snippet edit to trigger background.js's auto-sync.
      Promise.all([storageGet(GITHUB_TOKEN_KEY), storageGet(GITHUB_GIST_ID_KEY)]).then(function (vals) {
        if (!vals[0] || !vals[1]) return;
        setStatus('Syncing…');
        doGistExport(vals[0], vals[1])
          .then(function () { setStatus('Auto-sync enabled.'); refreshSyncStatus(); })
          .catch(function (err) { setStatus('Auto-sync enable failed: ' + err.message, true); });
      });
    });
  }

  // Live-update the "last synced" status if background.js auto-syncs while this page is open.
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area === 'local' && changes[GITHUB_LAST_SYNC_KEY]) refreshSyncStatus();
    });
  }

  // Offer to import when starting from zero snippets but a Gist is already linked on this
  // device (e.g. a fresh profile/reinstall where the token+gist ID survived but snippets didn't).
  if (ghImportPrompt) {
    Promise.all([getSnippets(), storageGet(GITHUB_TOKEN_KEY), storageGet(GITHUB_GIST_ID_KEY)]).then(function (vals) {
      if (vals[0].length === 0 && vals[1] && vals[2]) ghImportPrompt.style.display = 'flex';
    });
    if (ghImportPromptYes) {
      ghImportPromptYes.addEventListener('click', function () {
        const token = (ghTokenInput.value || '').trim();
        setStatus('Importing from Gist…');
        doGistImport(token, (ghGistIdInput.value || '').trim())
          .then(function (total) {
            setStatus('Imported from Gist. Total: ' + total + '.');
            ghImportPrompt.style.display = 'none';
            updateAutoSyncAvailability();
          })
          .catch(function (err) { setStatus('Import failed: ' + err.message, true); });
      });
    }
    if (ghImportPromptNo) {
      ghImportPromptNo.addEventListener('click', function () { ghImportPrompt.style.display = 'none'; });
    }
  }

  // Sidebar nav: switch settings panel
  const PANEL_IDS = ['paste', 'backup', 'snippets'];
  function showPanel(panelId) {
    if (panelId === 'panel') panelId = 'paste';
    if (!PANEL_IDS.includes(panelId)) panelId = 'paste';
    document.querySelectorAll('.settings-nav-item').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-panel') === panelId);
      btn.setAttribute('aria-current', btn.classList.contains('active') ? 'page' : null);
    });
    document.querySelectorAll('.settings-panel').forEach(function (el) {
      el.classList.toggle('active', el.id === 'panel-' + panelId);
    });
    try {
      window.history.replaceState(null, '', '#' + panelId);
    } catch (_) {}
  }
  document.querySelectorAll('.settings-nav-item').forEach(function (btn) {
    btn.addEventListener('click', function () {
      showPanel(btn.getAttribute('data-panel') || 'paste');
    });
  });
  var hash = (window.location.hash || '').replace(/^#/, '');
  if (hash) showPanel(hash);

  const versionEl = document.getElementById('version-label');
  const runtime = typeof chrome !== 'undefined' && chrome.runtime ? chrome.runtime : typeof browser !== 'undefined' && browser.runtime ? browser.runtime : null;
  if (versionEl && runtime && runtime.getManifest) {
    const manifest = runtime.getManifest();
    versionEl.textContent = (manifest.version || '');
  }

  // Click-to-show tooltips for .setting-info
  (function () {
    var popover = document.createElement('div');
    popover.className = 'setting-info-popover';
    popover.setAttribute('role', 'tooltip');
    document.body.appendChild(popover);

    function hidePopover() {
      popover.classList.remove('visible');
    }

    function showPopover(text, anchor) {
      popover.textContent = text;
      popover.classList.add('visible');
      var rect = anchor.getBoundingClientRect();
      var popRect = popover.getBoundingClientRect();
      var gap = 6;
      var left = rect.left;
      var top = rect.bottom + gap;
      if (left + popRect.width > window.innerWidth) left = window.innerWidth - popRect.width - 8;
      if (left < 8) left = 8;
      if (top + popRect.height > window.innerHeight - 8) {
        top = rect.top - popRect.height - gap;
      }
      if (top < 8) top = 8;
      popover.style.left = left + 'px';
      popover.style.top = top + 'px';
    }

    document.querySelectorAll('.setting-info').forEach(function (el) {
      el.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        var text = el.getAttribute('title') || '';
        if (!text) return;
        if (popover.classList.contains('visible') && popover.textContent === text) {
          hidePopover();
          return;
        }
        showPopover(text, el);
      });
    });

    document.addEventListener('click', function () {
      hidePopover();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') hidePopover();
    });
  })();
})();
