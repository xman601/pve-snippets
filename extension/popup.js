(function() {
  'use strict';

  const SNIPPETS_KEY = 'pmx_snippets_v1';
  const PASTE_DRAFT_KEY = 'pmx_paste_draft';
  const POPUP_DEFAULT_TAB_KEY = 'pmx_popup_default_tab';
  const UPDATE_NOTICE_KEY = 'pmx_update_notice';
  const GITHUB_AUTO_SELECT_SYNC_KEY = 'pmx_github_auto_select_sync';
  // Sites where the floating console panel and Ctrl+V are turned on. Only extension pages
  // (this popup and Settings) write it, so a web page can never turn itself on.
  const APPROVED_HOSTS_KEY = 'pmx_approved_hosts';
  const MAX_SNIPPETS = 200;

  // Off by default (Settings -> Backup -> "Sync new snippets by default") -- gists are
  // unlisted, not private, so a brand-new snippet only starts opted in to Gist sync if the
  // user explicitly turned this preference on.
  function getAutoSelectSync() {
    return new Promise(function (resolve) {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.get([GITHUB_AUTO_SELECT_SYNC_KEY], function (res) {
          resolve(Boolean(res[GITHUB_AUTO_SELECT_SYNC_KEY]));
        });
        return;
      }
      resolve(false);
    });
  }

  const popupSendBtn = document.getElementById('popup-send-btn');
  const popupPasteText = document.getElementById('pmx-textarea');
  const popupPasteHint = document.getElementById('popup-paste-hint');
  const tabPaste = document.getElementById('tab-paste');
  const tabSnippets = document.getElementById('tab-snippets');
  const viewPaste = document.getElementById('view-paste');
  const viewSnippets = document.getElementById('view-snippets');
  const cpSettingsBtn = document.getElementById('cp-settings-btn');
  const cpSearchInput = document.getElementById('cp-search-input');

  function getSnippets() {
    return new Promise(function(resolve) {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
          chrome.storage.local.get([SNIPPETS_KEY], function(res) {
            const raw = res[SNIPPETS_KEY];
            resolve(Array.isArray(raw) ? raw : []);
          });
          return;
        }
      } catch (_) { }
      resolve([]);
    });
  }

  function downloadJson(data, filename) {
    const str = JSON.stringify(data, null, 2);
    const blob = new Blob([str], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  function getPasteDraft() {
    return new Promise(function(resolve) {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
          chrome.storage.local.get([PASTE_DRAFT_KEY], function(res) {
            resolve(typeof res[PASTE_DRAFT_KEY] === 'string' ? res[PASTE_DRAFT_KEY] : '');
          });
          return;
        }
      } catch (_) { }
      resolve('');
    });
  }

  function storageGet(key) {
    return new Promise(function(resolve) {
      try {
        const api = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local
          ? chrome.storage.local
          : typeof browser !== 'undefined' && browser.storage && browser.storage.local
            ? browser.storage.local
            : null;
        if (api) {
          api.get([key], function(res) { resolve(res[key]); });
          return;
        }
      } catch (_) { }
      resolve(undefined);
    });
  }

  // Settings (not snippets) sync via chrome.storage.sync, falling back to local storage
  // when sync is unavailable or has no value yet (pre-existing local-only value from
  // before sync support -- migrated up on read).
  function syncGet(key) {
    return new Promise(function(resolve) {
      try {
        const api = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.sync
          ? chrome.storage.sync
          : typeof browser !== 'undefined' && browser.storage && browser.storage.sync
            ? browser.storage.sync
            : null;
        if (api) {
          api.get([key], function(res) {
            if (res && res[key] !== undefined) { resolve(res[key]); return; }
            storageGet(key).then(function(localVal) {
              if (localVal !== undefined) api.set({ [key]: localVal });
              resolve(localVal);
            });
          });
          return;
        }
      } catch (_) { }
      storageGet(key).then(resolve);
    });
  }

  function setPasteDraft(text) {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({ [PASTE_DRAFT_KEY]: text });
      }
    } catch (_) { }
  }

  function storageSet(key, value) {
    try {
      const api = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local
        ? chrome.storage.local
        : typeof browser !== 'undefined' && browser.storage && browser.storage.local
          ? browser.storage.local
          : null;
      if (api) api.set({ [key]: value });
    } catch (_) { }
  }

  if (popupPasteText) {
    getPasteDraft().then(function(draft) {
      popupPasteText.value = draft;
    });
    var pasteDraftTimeout;
    popupPasteText.addEventListener('input', function() {
      clearTimeout(pasteDraftTimeout);
      pasteDraftTimeout = setTimeout(function() {
        setPasteDraft(popupPasteText.value || '');
      }, 300);
    });
  }

  const api = typeof chrome !== 'undefined' && chrome.runtime ? chrome : typeof browser !== 'undefined' && browser.runtime ? browser : null;
  const settingsUrl = api ? api.runtime.getURL('settings.html') : '#';
  if (cpSettingsBtn) {
    cpSettingsBtn.href = settingsUrl;
    cpSettingsBtn.target = '_blank';
    cpSettingsBtn.rel = 'noopener noreferrer';
  }

  function sendToContentScript(message) {
    return new Promise(function(resolve) {
      if (typeof chrome === 'undefined' || !chrome.tabs || !chrome.runtime) {
        resolve({ ok: false, error: 'Not supported' });
        return;
      }
      chrome.tabs.query({ active: true, currentWindow: true }, function(tabs) {
        const tab = tabs && tabs[0];
        if (!tab || !tab.id) {
          resolve({ ok: false, error: 'No tab' });
          return;
        }
        // The message reaches every frame in the tab, so it carries the tab's own site (from
        // the browser, not the page). Only frames on that site act on it; embedded frames from
        // other sites (ads, widgets) ignore it and never see the text.
        const origin = webOrigin(tab.url);
        if (!origin) {
          resolve({ ok: false, error: 'PVE Snippets can only send to web pages (http or https).' });
          return;
        }
        chrome.tabs.sendMessage(tab.id, Object.assign({}, message, { origin: origin }), function(response) {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(response || { ok: false, error: 'No response' });
        });
      });
    });
  }

  function setPasteHint(msg, isError) {
    if (popupPasteHint) {
      popupPasteHint.textContent = msg;
      popupPasteHint.style.color = isError ? 'var(--pmx-accent)' : 'var(--pmx-textMuted)';
    }
  }

  function setSnippets(snippets) {
    return new Promise(function(resolve, reject) {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
          chrome.storage.local.set({ [SNIPPETS_KEY]: snippets }, resolve);
          return;
        }
      } catch (e) { reject(e); }
      resolve();
    });
  }

  function saveSnippet(payload) {
    const id = payload.id;
    const name = String(payload.name || '').trim();
    const text = String(payload.text || '').trim();
    if (!name) return Promise.resolve({ ok: false, reason: 'no_name' });
    if (!text) return Promise.resolve({ ok: false, reason: 'no_text' });
    return Promise.all([getSnippets(), getAutoSelectSync()]).then(function(vals) {
      const snippets = vals[0];
      const autoSync = vals[1];
      const now = Date.now();
      if (id) {
        const idx = snippets.findIndex(function(s) { return s.id === id; });
        if (idx >= 0) {
          // Editing an existing snippet -- preserve its current syncToGist as-is, don't
          // let the "new snippet" default override a choice already made for it.
          snippets[idx] = { ...snippets[idx], name: name, text: text, updatedAt: now };
        } else {
          snippets.unshift({ id: id, name: name, text: text, syncToGist: autoSync, updatedAt: now });
        }
      } else {
        const newId = 's_' + now + '_' + Math.random().toString(16).slice(2);
        snippets.unshift({ id: newId, name: name, text: text, syncToGist: autoSync, updatedAt: now });
      }
      return setSnippets(snippets.slice(0, MAX_SNIPPETS)).then(function() { return { ok: true }; });
    });
  }

  function deleteSnippet(id) {
    return getSnippets().then(function(snippets) {
      return setSnippets(snippets.filter(function(s) { return s.id !== id; }));
    });
  }

  function reorderSnippets(fromIndex, toIndex) {
    if (fromIndex === toIndex) return Promise.resolve();
    return getSnippets().then(function(snippets) {
      if (fromIndex < 0 || fromIndex >= snippets.length || toIndex < 0 || toIndex >= snippets.length) return;
      const copy = snippets.slice();
      const item = copy.splice(fromIndex, 1)[0];
      copy.splice(toIndex, 0, item);
      return setSnippets(copy);
    });
  }

  const popupSnippetList = document.getElementById('popup-snippet-list');
  const popupNewSnippetBtn = document.getElementById('popup-new-snippet-btn');
  const popupSnippetForm = document.getElementById('popup-snippet-form');
  const popupSnippetName = document.getElementById('popup-snippet-name');
  const popupSnippetText = document.getElementById('popup-snippet-text');
  const popupSnippetFormCancel = document.getElementById('popup-snippet-form-cancel');
  const popupSnippetFormSave = document.getElementById('popup-snippet-form-save');

  let editingSnippetId = null;

  function showSnippetForm(snippet) {
    editingSnippetId = snippet ? snippet.id : null;
    popupSnippetName.value = snippet ? (snippet.name || '') : '';
    popupSnippetText.value = snippet ? (snippet.text || '') : '';
    if (popupSnippetForm) popupSnippetForm.classList.add('open');
    if (popupNewSnippetBtn) popupNewSnippetBtn.style.display = 'none';
    if (popupSnippetName) popupSnippetName.focus();
  }

  function hideSnippetForm() {
    editingSnippetId = null;
    if (popupSnippetForm) popupSnippetForm.classList.remove('open');
    if (popupNewSnippetBtn) popupNewSnippetBtn.style.display = '';
    if (popupSnippetName) popupSnippetName.value = '';
    if (popupSnippetText) popupSnippetText.value = '';
  }

  const GRIP_SVG = '<svg width="10" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.5"/><circle cx="15" cy="6" r="1.5"/><circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/><circle cx="9" cy="18" r="1.5"/><circle cx="15" cy="18" r="1.5"/></svg>';

  function renderSnippetList() {
    if (!popupSnippetList) return;
    const q = (cpSearchInput && cpSearchInput.value || '').trim().toLowerCase();
    getSnippets().then(function(snippets) {
      const filtered = q
        ? snippets.filter(function(s) {
            return (s.name || '').toLowerCase().includes(q) || (s.text || '').toLowerCase().includes(q);
          })
        : snippets;
      const canReorder = !q;
      popupSnippetList.innerHTML = '';
      if (filtered.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'pmx-snip-empty';
        empty.textContent = q ? 'No snippets match.' : 'No snippets yet. Add one below or open Settings to import.';
        popupSnippetList.appendChild(empty);
        return;
      }
      filtered.forEach(function(s, idx) {
        const row = document.createElement('div');
        row.className = 'pmx-snip-row';
        row.dataset.id = s.id;
        if (canReorder) row.dataset.snippetIndex = String(idx);
        const info = document.createElement('div');
        info.className = 'pmx-snip-info';
        const nameEl = document.createElement('div');
        nameEl.className = 'pmx-snip-name';
        nameEl.textContent = s.name || '(unnamed)';
        const preview = document.createElement('div');
        preview.className = 'pmx-snip-preview';
        const previewText = (s.text || '').replace(/\r?\n/g, ' ').trim();
        preview.textContent = previewText.length > 52 ? previewText.slice(0, 49) + '\u2026' : previewText;
        info.appendChild(nameEl);
        info.appendChild(preview);
        const actions = document.createElement('div');
        actions.className = 'pmx-snip-actions';
        const runBtn = document.createElement('button');
        runBtn.type = 'button';
        runBtn.className = 'pmx-snip-send';
        runBtn.textContent = 'Send';
        runBtn.addEventListener('click', function() {
          if (!s.text) return;
          sendToContentScript({ action: 'sendText', text: s.text }).then(function(r) {
            if (r.ok) setPasteHint('Sent "' + (s.name || 'snippet') + '" to tab.');
            else setPasteHint(r.error || 'Could not send.', true);
          });
        });
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'pmx-snip-edit';
        editBtn.innerHTML = '<svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>';
        editBtn.title = 'Edit';
        editBtn.addEventListener('click', function() {
          showSnippetForm(s);
        });
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'pmx-snip-del';
        delBtn.textContent = '\u2715';
        delBtn.title = 'Delete';
        delBtn.addEventListener('click', function() {
          deleteSnippet(s.id).then(function() { renderSnippetList(); });
        });
        const actionsExtra = document.createElement('div');
        actionsExtra.className = 'pmx-snip-actions-extra';
        actionsExtra.appendChild(delBtn);
        actionsExtra.appendChild(editBtn);
        actions.appendChild(actionsExtra);
        actions.appendChild(runBtn);
        row.addEventListener('mouseenter', function() { row.classList.add('active'); });
        row.addEventListener('mouseleave', function() { row.classList.remove('active'); });
        if (canReorder) {
          const dragHandle = document.createElement('div');
          dragHandle.className = 'pmx-snip-drag-handle';
          dragHandle.innerHTML = GRIP_SVG;
          dragHandle.title = 'Drag to reorder';
          dragHandle.draggable = true;
          dragHandle.addEventListener('dragstart', function(e) {
            e.dataTransfer.setData('text/plain', String(idx));
            e.dataTransfer.effectAllowed = 'move';
            row.classList.add('dragging');
          });
          dragHandle.addEventListener('dragend', function() {
            popupSnippetList.querySelectorAll('.pmx-snip-row').forEach(function(r) {
              r.classList.remove('dragging');
              r.classList.remove('drag-over');
            });
          });
          row.addEventListener('dragover', function(e) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            if (!row.classList.contains('dragging')) row.classList.add('drag-over');
          });
          row.addEventListener('dragleave', function(e) {
            if (!row.contains(e.relatedTarget)) row.classList.remove('drag-over');
          });
          row.addEventListener('drop', function(e) {
            e.preventDefault();
            row.classList.remove('drag-over');
            const fromIndex = parseInt(e.dataTransfer.getData('text/plain'), 10);
            const toIndex = parseInt(row.dataset.snippetIndex, 10);
            reorderSnippets(fromIndex, toIndex).then(function() { renderSnippetList(); });
          });
          row.appendChild(dragHandle);
        }
        row.appendChild(info);
        row.appendChild(actions);
        popupSnippetList.appendChild(row);
      });
    });
  }

  if (popupNewSnippetBtn) {
    popupNewSnippetBtn.addEventListener('click', function() {
      showSnippetForm(null);
    });
  }
  if (popupSnippetFormCancel) {
    popupSnippetFormCancel.addEventListener('click', hideSnippetForm);
  }
  if (popupSnippetFormSave) {
    popupSnippetFormSave.addEventListener('click', function() {
      saveSnippet({
        id: editingSnippetId,
        name: popupSnippetName.value,
        text: popupSnippetText.value
      }).then(function(result) {
        if (result && result.ok) {
          hideSnippetForm();
          renderSnippetList();
        }
      });
    });
  }

  renderSnippetList();

  const popupClearBtn = document.getElementById('popup-clear-btn');
  if (popupClearBtn && popupPasteText) {
    popupClearBtn.addEventListener('click', function() {
      popupPasteText.value = '';
      setPasteDraft('');
      setPasteHint('');
    });
  }

  const popupSaveAsSnippetBtn = document.getElementById('popup-save-as-snippet-btn');
  if (popupSaveAsSnippetBtn && popupPasteText) {
    popupSaveAsSnippetBtn.addEventListener('click', function() {
      const text = (popupPasteText.value || '').trim();
      if (!text) {
        setPasteHint('Type or paste text above first, then click Save as snippet.', true);
        return;
      }
      setTab('snippets'); // form lives in Snippets view – switch so it’s visible
      showSnippetForm({ id: null, name: '', text: text });
      setPasteHint('Name the snippet and click Save.');
    });
  }

  if (popupSendBtn && popupPasteText) {
    popupSendBtn.addEventListener('click', function() {
      const text = (popupPasteText.value || '').trim();
      if (!text) {
        setPasteHint('Enter or paste text above, then click Send.', true);
        return;
      }
      setPasteHint('Pasting…');
      sendToContentScript({ action: 'sendText', text: text }).then(function(r) {
        if (r.ok) {
          setPasteHint('Pasted ' + text.length + ' characters.');
        } else {
          const err = r.error || 'Could not paste.';
          const hint = err.indexOf('Receiving end') !== -1 || err.indexOf('establish connection') !== -1
            ? 'Reload the tab and try again.'
            : err;
          setPasteHint(hint, true);
        }
      });
    });
  }

  function setTab(tab) {
    const isPaste = tab === 'paste';
    if (tabPaste) tabPaste.classList.toggle('active', isPaste);
    if (tabSnippets) tabSnippets.classList.toggle('active', !isPaste);
    if (viewPaste) viewPaste.classList.toggle('active', isPaste);
    if (viewSnippets) viewSnippets.classList.toggle('active', !isPaste);
    if (!isPaste && cpSearchInput) cpSearchInput.focus();
  }

  if (tabPaste) tabPaste.addEventListener('click', function() { setTab('paste'); });
  if (tabSnippets) tabSnippets.addEventListener('click', function() { setTab('snippets'); });

  syncGet(POPUP_DEFAULT_TAB_KEY).then(function(tab) {
    setTab(tab === 'snippets' ? 'snippets' : 'paste');
  });

  if (cpSearchInput) {
    cpSearchInput.addEventListener('input', function() { renderSnippetList(); });
  }

  const versionEl = document.getElementById('version-label');
  if (versionEl && typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getManifest) {
    const manifest = chrome.runtime.getManifest();
    versionEl.textContent = 'v' + (manifest.version || '');
  }

  const updateBanner = document.getElementById('pmx-update-banner');
  const updateText = document.getElementById('pmx-update-text');
  const updateDismiss = document.getElementById('pmx-update-dismiss');

  function clearUpdateBadge() {
    try {
      if (typeof chrome !== 'undefined' && chrome.action && chrome.action.setBadgeText) {
        chrome.action.setBadgeText({ text: '' });
      }
    } catch (_) { }
  }

  function dismissUpdateBanner(notice) {
    if (updateBanner) updateBanner.classList.remove('open');
    if (notice) storageSet(UPDATE_NOTICE_KEY, Object.assign({}, notice, { seen: true }));
    clearUpdateBadge();
  }

  if (updateBanner && updateText) {
    storageGet(UPDATE_NOTICE_KEY).then(function (notice) {
      if (!notice || notice.seen) return;
      updateText.textContent = 'Updated to v' + notice.to;
      updateBanner.classList.add('open');
      if (updateDismiss) updateDismiss.addEventListener('click', function () { dismissUpdateBanner(notice); });
      storageSet(UPDATE_NOTICE_KEY, Object.assign({}, notice, { seen: true }));
      clearUpdateBadge();
    });
  }

  // ── Floating panel on/off for the current site ──
  // The in-page panel and Ctrl+V only run on sites turned on here or in Settings. Offer
  // "Turn on" when a frame on the tab's own site reports a PVE console, and "Turn off" on a
  // site that is already on. The origin always comes from the tab's URL, never the page.
  const siteBanner = document.getElementById('pmx-site-banner');
  const siteText = document.getElementById('pmx-site-text');
  const siteBtn = document.getElementById('pmx-site-btn');

  function webOrigin(url) {
    try {
      const u = new URL(url);
      return (u.protocol === 'https:' || u.protocol === 'http:') ? u.origin : null;
    } catch (_) {
      return null;
    }
  }

  function getActiveTab() {
    return new Promise(function (resolve) {
      if (typeof chrome === 'undefined' || !chrome.tabs) { resolve(null); return; }
      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        resolve((tabs && tabs[0]) || null);
      });
    });
  }

  function getApprovedOrigins() {
    return storageGet(APPROVED_HOSTS_KEY).then(function (list) {
      return Array.isArray(list) ? list.filter(function (o) { return typeof o === 'string'; }) : [];
    });
  }

  function setApprovedOrigins(list) {
    return new Promise(function (resolve) {
      try {
        chrome.storage.local.set({ [APPROVED_HOSTS_KEY]: list }, function () { resolve(); });
      } catch (_) {
        resolve();
      }
    });
  }

  // Does a frame on this site show a PVE console? Frames from other sites stay silent.
  function tabShowsConsole(tabId, origin) {
    return new Promise(function (resolve) {
      try {
        chrome.tabs.sendMessage(tabId, { action: 'pmx_site_status', origin: origin }, function (resp) {
          if (chrome.runtime.lastError) { resolve(false); return; }
          resolve(Boolean(resp && resp.console && resp.origin === origin));
        });
      } catch (_) {
        resolve(false);
      }
    });
  }

  function resetTabBadge(tabId) {
    try {
      if (!chrome.action || !chrome.action.setBadgeText) return;
      // null hands the tab back to the global badge (e.g. the update dot).
      Promise.resolve(chrome.action.setBadgeText({ tabId: tabId, text: null })).catch(function () {
        chrome.action.setBadgeText({ tabId: tabId, text: '' });
      });
      if (chrome.action.setTitle) chrome.action.setTitle({ tabId: tabId, title: 'PVE Snippets' });
    } catch (_) { }
  }

  function showSiteBanner(origin, isOn, tab) {
    if (!siteBanner || !siteText || !siteBtn) return;
    const host = new URL(origin).host;
    siteText.textContent = '';
    siteText.appendChild(document.createTextNode(isOn ? 'Console panel on for ' : 'Console panel off for '));
    const hostEl = document.createElement('span');
    hostEl.className = 'pmx-site-host';
    hostEl.textContent = host;
    siteText.appendChild(hostEl);
    siteText.title = origin;
    siteBtn.textContent = isOn ? 'Turn off' : 'Turn on';
    siteBtn.onclick = function () {
      getApprovedOrigins().then(function (list) {
        const next = list.filter(function (o) { return o !== origin; });
        if (!isOn) next.push(origin);
        return setApprovedOrigins(next);
      }).then(function () {
        if (!isOn) resetTabBadge(tab.id);
        showSiteBanner(origin, !isOn, tab);
      });
    };
    siteBanner.classList.toggle('off', !isOn);
    siteBanner.classList.add('open');
  }

  if (siteBanner) {
    getActiveTab().then(function (tab) {
      const origin = tab && webOrigin(tab.url);
      if (!origin) return;
      return getApprovedOrigins().then(function (list) {
        if (list.indexOf(origin) !== -1) { showSiteBanner(origin, true, tab); return; }
        return tabShowsConsole(tab.id, origin).then(function (isConsole) {
          if (isConsole) showSiteBanner(origin, false, tab);
        });
      });
    });
  }
})();
