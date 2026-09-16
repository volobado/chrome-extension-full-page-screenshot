/**
 * Screenshotilka - Service Worker (Background Script)
 * Manages capture workflows, context menus, shortcuts, and storage.
 */

// Chrome hard-limits chrome.tabs.captureVisibleTab to 2 calls per second.
// Everything above that fails with MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND.
const CAPTURE_MIN_INTERVAL_MS = 600;
const CAPTURE_MAX_RETRIES = 4;
const SESSION_TTL_MS = 15 * 60 * 1000;

let lastCaptureAt = 0;
// Captures are serialized: the rate limit is global, so two concurrent
// callers (a full-page run plus a hotkey press) would both see the interval
// as elapsed and fire at once.
let captureQueue = Promise.resolve();

// Install & initialize context menus
chrome.runtime.onInstalled.addListener(() => {
  // onInstalled also fires on update / reload of an unpacked extension,
  // where the items already exist and create() would throw on duplicate id.
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'screenshotilka-root',
      title: 'Screenshotilka',
      contexts: ['all']
    });

    chrome.contextMenus.create({
      parentId: 'screenshotilka-root',
      id: 'menu-capture-entire',
      title: '📄 Захватить всю страницу целиком',
      contexts: ['all']
    });

    chrome.contextMenus.create({
      parentId: 'screenshotilka-root',
      id: 'menu-capture-visible',
      title: '👁️ Захватить видимую область',
      contexts: ['all']
    });

    chrome.contextMenus.create({
      parentId: 'screenshotilka-root',
      id: 'menu-capture-selection',
      title: '✂️ Захватить выделенную область',
      contexts: ['all']
    });

    chrome.contextMenus.create({
      parentId: 'screenshotilka-root',
      id: 'menu-capture-screen',
      title: '🖥️ Захватить окно / экран',
      contexts: ['all']
    });

    chrome.contextMenus.create({
      parentId: 'screenshotilka-root',
      id: 'menu-separator',
      type: 'separator',
      contexts: ['all']
    });

    chrome.contextMenus.create({
      parentId: 'screenshotilka-root',
      id: 'menu-options',
      title: '⚙️ Настройки',
      contexts: ['all']
    });
  });
});

// Handle Context Menu clicks
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'menu-capture-entire') {
    startCapture({ mode: 'entire', targetAction: 'edit', tab });
  } else if (info.menuItemId === 'menu-capture-visible') {
    startCapture({ mode: 'visible', targetAction: 'edit', tab });
  } else if (info.menuItemId === 'menu-capture-selection') {
    startCapture({ mode: 'selection', targetAction: 'edit', tab });
  } else if (info.menuItemId === 'menu-capture-screen') {
    startCapture({ mode: 'screen', targetAction: 'edit', tab });
  } else if (info.menuItemId === 'menu-options') {
    chrome.runtime.openOptionsPage();
  }
});

// Handle Keyboard Shortcuts
chrome.commands.onCommand.addListener(async (command) => {
  const tab = await getActiveTab();
  if (!tab) {
    notify('Не удалось определить активную вкладку');
    return;
  }

  if (command === 'capture-visible') {
    startCapture({ mode: 'visible', targetAction: 'edit', tab });
  } else if (command === 'capture-entire') {
    startCapture({ mode: 'entire', targetAction: 'edit', tab });
  } else if (command === 'capture-selection') {
    startCapture({ mode: 'selection', targetAction: 'edit', tab });
  } else if (command === 'capture-screen') {
    startCapture({ mode: 'screen', targetAction: 'edit', tab });
  }
});

// Communication from popup and content scripts
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'CAPTURE_ACTIVE_TAB') {
    captureForSender(sender)
      .then((dataUrl) => sendResponse({ dataUrl }))
      .catch((err) => sendResponse({ dataUrl: null, error: err.message }));
    return true; // async
  }

  if (request.action === 'START_CAPTURE') {
    getActiveTab().then((tab) => {
      if (!tab) {
        notify('Не удалось определить активную вкладку');
        return;
      }
      startCapture({
        mode: request.mode,
        targetAction: request.targetAction || 'edit',
        delay: request.delay || 0,
        tab
      });
    });
    sendResponse({ status: 'STARTED' });
    return true;
  }

  if (request.action === 'CAPTURE_SELECTION_RECT') {
    handleSelectionRect(request, sender.tab);
    sendResponse({ status: 'PROCESSING' });
    return true;
  }

  if (request.action === 'CAPTURE_ALL_TABS') {
    handleCaptureAllTabs();
    sendResponse({ status: 'STARTED' });
    return true;
  }

});

/**
 * captureVisibleTab always grabs whatever tab is active right now. During a
 * full-page run the user may switch tabs, which would silently splice frames
 * of a different page into the stitch - so verify the asking tab is still the
 * one on screen.
 */
async function captureForSender(sender) {
  const senderTab = sender.tab;
  if (!senderTab) throw new Error('неизвестная вкладка');

  const current = await getActiveTab();
  if (!current || current.id !== senderTab.id) {
    throw new Error('вы переключились на другую вкладку, захват остановлен');
  }

  return captureVisibleThrottled(senderTab.windowId);
}

/**
 * User-visible error reporting. Without this every failure looks like
 * "I clicked and nothing happened".
 */
function notify(message, title = 'Screenshotilka') {
  const text = String(message || 'Неизвестная ошибка');
  console.warn('Screenshotilka:', text);

  try {
    // A fixed id replaces the previous message instead of stacking up.
    chrome.notifications.create('screenshotilka-status', {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title,
      message: text
    });
  } catch (e) {
    console.error('Notification failed:', e);
  }

  // System notifications can be muted at the OS level, so also flag the
  // toolbar icon - that one is always visible.
  try {
    chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
    chrome.action.setBadgeText({ text: '!' });
    chrome.action.setTitle({ title: 'Screenshotilka: ' + text });
  } catch (e) {
    /* action API unavailable */
  }
}

/** The badge is cleared when the next capture starts, not on a timer: a
 *  service worker can be shut down long before any timeout would fire. */
function clearErrorBadge() {
  try {
    chrome.action.setBadgeText({ text: '' });
    chrome.action.setTitle({ title: 'Screenshotilka' });
  } catch (e) {
    /* action API unavailable */
  }
}

/**
 * Pages the browser forbids extensions from touching.
 */
function isRestrictedUrl(url) {
  if (!url) return false;
  return (
    /^(chrome|edge|browser|about|opera|vivaldi|brave|devtools|view-source|chrome-extension|moz-extension|chrome-search|chrome-untrusted|file):/i.test(url) ||
    /^https?:\/\/chrome\.google\.com\/webstore/i.test(url) ||
    /^https?:\/\/chromewebstore\.google\.com/i.test(url) ||
    /^https?:\/\/microsoftedge\.microsoft\.com\/addons/i.test(url)
  );
}

async function getActiveTab() {
  let [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) {
    // A service worker has no "current window" of its own; fall back explicitly.
    [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  }
  return tab || null;
}

/**
 * Rate-limited wrapper around captureVisibleTab with retries, serialized so
 * concurrent callers cannot blow through the per-second quota together.
 */
function captureVisibleThrottled(windowId) {
  const run = captureQueue.then(
    () => captureOnce(windowId),
    () => captureOnce(windowId)
  );
  // Keep the chain alive regardless of this call's outcome.
  captureQueue = run.catch(() => {});
  return run;
}

async function captureOnce(windowId) {
  for (let attempt = 0; attempt <= CAPTURE_MAX_RETRIES; attempt++) {
    const wait = CAPTURE_MIN_INTERVAL_MS - (Date.now() - lastCaptureAt);
    if (wait > 0) await sleep(wait);

    try {
      const dataUrl = await new Promise((resolve, reject) => {
        chrome.tabs.captureVisibleTab(
          windowId ?? null,
          { format: 'png' },
          (result) => {
            lastCaptureAt = Date.now();
            if (chrome.runtime.lastError) {
              reject(new Error(chrome.runtime.lastError.message));
            } else if (!result) {
              reject(new Error('Браузер вернул пустой снимок'));
            } else {
              resolve(result);
            }
          }
        );
      });
      return dataUrl;
    } catch (err) {
      const msg = err.message || '';
      const transient =
        msg.includes('MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND') ||
        msg.includes('Tabs cannot be edited') ||
        msg.includes('пустой снимок');
      if (!transient || attempt === CAPTURE_MAX_RETRIES) throw err;
      await sleep(CAPTURE_MIN_INTERVAL_MS + 150);
    }
  }
  throw new Error('Не удалось получить снимок вкладки');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Sessions carry multi-megabyte data URLs. They are dropped by the editor on
 * load; this sweeps whatever was orphaned by a crash or a closed tab.
 */
async function cleanupOldSessions() {
  try {
    // The age lives in the key itself ("session_<timestamp>"), so there is no
    // need to pull tens of megabytes of image data into memory to check it.
    const keys = await listStorageKeys();
    const stale = keys.filter((key) => {
      if (!key.startsWith('session_')) return false;
      const createdAt = parseInt(key.slice('session_'.length), 10);
      return !Number.isFinite(createdAt) || Date.now() - createdAt > SESSION_TTL_MS;
    });
    if (stale.length > 0) await chrome.storage.local.remove(stale);
  } catch (e) {
    console.warn('Session cleanup failed:', e);
  }
}

async function listStorageKeys() {
  if (typeof chrome.storage.local.getKeys === 'function') {
    return chrome.storage.local.getKeys();
  }
  return Object.keys(await chrome.storage.local.get(null));
}

async function saveSession(sessionId, payload) {
  try {
    await chrome.storage.local.set({ [sessionId]: payload });
    return true;
  } catch (err) {
    notify(
      'Не хватило места для снимка. Откройте настройки и очистите незакрытые сессии, либо перезапустите браузер.'
    );
    console.error('Session save failed:', err);
    return false;
  }
}

function openEditor(sessionId, targetAction, extraParams = '') {
  chrome.tabs.create({
    url: chrome.runtime.getURL(
      `editor/editor.html?session=${sessionId}&action=${targetAction}${extraParams}`
    )
  });
}

/**
 * Main Capture Dispatcher
 */
async function startCapture({ mode, targetAction, delay = 0, tab }) {
  if (!tab || !tab.id) {
    notify('Не удалось определить активную вкладку');
    return;
  }

  clearErrorBadge();
  await cleanupOldSessions();

  // Screen capture happens inside the editor and does not touch the page.
  if (mode !== 'screen' && isRestrictedUrl(tab.url)) {
    notify(
      'Эту страницу браузер защищает от расширений (служебная страница или магазин дополнений). Откройте обычный сайт и повторите.'
    );
    return;
  }

  // Handle countdown if specified
  if (delay > 0 && mode !== 'screen') {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['content/capture-helper.js']
      });
      await chrome.tabs.sendMessage(tab.id, { action: 'START_COUNTDOWN', seconds: delay });
    } catch (e) {
      notify('Не удалось показать отсчёт на этой странице: ' + e.message);
    }
  }

  if (mode === 'visible') {
    try {
      const dataUrl = await captureVisibleThrottled(tab.windowId);
      await processCaptureResult(dataUrl, targetAction, {
        title: tab.title || 'Screenshot',
        url: tab.url || '',
        mode: 'visible'
      });
    } catch (err) {
      notify('Снимок не удался: ' + err.message);
    }
  } else if (mode === 'entire') {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['content/capture-helper.js']
      });

      const settings = await getStoredSettings();
      const captureData = await chrome.tabs.sendMessage(tab.id, {
        action: 'PREPARE_FULL_PAGE',
        options: {
          scrollDelay: Math.max(CAPTURE_MIN_INTERVAL_MS, settings.scrollDelay || CAPTURE_MIN_INTERVAL_MS),
          hideFixedElements: settings.hideFixedElements !== false,
          waitForLazyImages: settings.waitForLazyImages !== false
        }
      });

      if (!captureData) {
        notify('Страница не ответила. Обновите её (F5) и повторите.');
        return;
      }
      if (captureData.error) {
        notify('Захват прерван: ' + captureData.error);
        return;
      }
      if (!captureData.slices || captureData.slices.length === 0) {
        notify('Не удалось снять ни одного фрагмента страницы.');
        return;
      }

      const sessionId = 'session_' + Date.now();
      const saved = await saveSession(sessionId, {
        type: 'full_page_slices',
        data: captureData,
        targetAction,
        createdAt: Date.now()
      });
      if (saved) openEditor(sessionId, targetAction);
    } catch (err) {
      notify('Захват страницы целиком не удался: ' + err.message);
    }
  } else if (mode === 'selection') {
    try {
      await chrome.scripting.insertCSS({
        target: { tabId: tab.id },
        files: ['content/selection-overlay.css']
      });
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['content/selection-overlay.js']
      });
      await chrome.tabs.sendMessage(tab.id, {
        action: 'ARM_SELECTION',
        targetAction
      });
    } catch (err) {
      notify('Не удалось включить выделение на этой странице: ' + err.message);
    }
  } else if (mode === 'screen') {
    const sessionId = 'session_' + Date.now();
    const saved = await saveSession(sessionId, {
      type: 'screen_capture_trigger',
      targetAction,
      createdAt: Date.now()
    });
    if (saved) openEditor(sessionId, targetAction, '&mode=screen');
  }
}

/**
 * Handle crop and dispatch for Selection Mode
 */
async function handleSelectionRect(request, tab) {
  const { rect, targetAction, title, url } = request;
  try {
    const dataUrl = await captureVisibleThrottled(tab ? tab.windowId : undefined);

    const sessionId = 'session_' + Date.now();
    const saved = await saveSession(sessionId, {
      type: 'crop_rect',
      dataUrl,
      rect,
      title,
      url,
      targetAction,
      createdAt: Date.now()
    });
    if (saved) openEditor(sessionId, targetAction);
  } catch (err) {
    notify('Снимок выделения не удался: ' + err.message);
  }
}

/**
 * Handle batch capture for All Tabs
 */
async function handleCaptureAllTabs() {
  clearErrorBadge();
  await cleanupOldSessions();

  let tabs = await chrome.tabs.query({ currentWindow: true });
  if (tabs.length === 0) {
    // A service worker has no window of its own to be "current" in.
    tabs = await chrome.tabs.query({ lastFocusedWindow: true });
  }
  if (tabs.length === 0) {
    notify('Не удалось получить список вкладок');
    return;
  }
  const originalActive = tabs.find((t) => t.active);
  const captured = [];
  const skipped = [];

  for (const t of tabs) {
    if (isRestrictedUrl(t.url)) {
      skipped.push(t.title || t.url);
      continue;
    }
    try {
      await chrome.tabs.update(t.id, { active: true });
      await sleep(250);
      const dataUrl = await captureVisibleThrottled(t.windowId);
      captured.push({
        title: t.title || 'Вкладка',
        url: t.url,
        dataUrl
      });
    } catch (e) {
      skipped.push(t.title || t.url);
      console.warn('Error capturing tab:', t.url, e);
    }
  }

  // Put the user back where they started.
  if (originalActive) {
    try {
      await chrome.tabs.update(originalActive.id, { active: true });
    } catch (e) {
      /* tab may be gone */
    }
  }

  if (captured.length === 0) {
    notify('Не удалось снять ни одной вкладки.');
    return;
  }

  const sessionId = 'session_' + Date.now();
  const saved = await saveSession(sessionId, {
    type: 'all_tabs_gallery',
    tabs: captured,
    skipped,
    createdAt: Date.now()
  });
  if (saved) openEditor(sessionId, 'edit', '&mode=gallery');
}

/**
 * Process single image capture result
 */
async function processCaptureResult(dataUrl, targetAction, meta) {
  const sessionId = 'session_' + Date.now();
  const saved = await saveSession(sessionId, {
    type: 'single_image',
    dataUrl,
    meta,
    targetAction,
    createdAt: Date.now()
  });
  if (saved) openEditor(sessionId, targetAction);
}

async function getStoredSettings() {
  return chrome.storage.sync.get({
    scrollDelay: CAPTURE_MIN_INTERVAL_MS,
    hideFixedElements: true,
    waitForLazyImages: true,
    defaultFormat: 'png',
    jpegQuality: 0.92,
    filenameTemplate: 'Screenshotilka_{domain}_{date}_{time}'
  });
}
