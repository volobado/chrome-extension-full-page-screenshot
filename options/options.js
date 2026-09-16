/**
 * Screenshotilka - Options / Settings Script
 */

// Chrome allows two captureVisibleTab calls per second; anything faster
// silently drops frames out of the full-page stitch.
const MIN_SCROLL_DELAY = 600;

document.addEventListener('DOMContentLoaded', async () => {
  const selectDefaultAction = document.getElementById('setting-default-action');
  const selectDefaultFormat = document.getElementById('setting-default-format');
  const inputSaveSubfolder = document.getElementById('setting-save-subfolder');
  const checkSaveAsDialog = document.getElementById('setting-save-as-dialog');
  const inputFilenameTemplate = document.getElementById('setting-filename-template');
  const rangeJpegQuality = document.getElementById('setting-jpeg-quality');
  const jpegQualityDisplay = document.getElementById('jpeg-quality-display');
  const selectPdfMode = document.getElementById('setting-pdf-mode');
  const rangeScrollDelay = document.getElementById('setting-scroll-delay');
  const scrollDelayDisplay = document.getElementById('scroll-delay-display');
  const checkHideFixed = document.getElementById('setting-hide-fixed');
  const checkWaitLazy = document.getElementById('setting-wait-lazy');

  const btnSaveTop = document.getElementById('btn-save-top');
  const btnConfigureShortcuts = document.getElementById('btn-configure-shortcuts');
  const btnOpenBrowserDownloads = document.getElementById('btn-open-browser-downloads');
  const btnClearSessions = document.getElementById('btn-clear-sessions');
  const storageUsage = document.getElementById('storage-usage');
  const optionsToast = document.getElementById('options-toast');
  const tagChips = document.querySelectorAll('.tag-chip');

  // Load saved settings
  const settings = await chrome.storage.sync.get({
    defaultAction: 'edit',
    defaultFormat: 'png',
    downloadSubfolder: 'Screenshotilka',
    saveAsDialog: false,
    filenameTemplate: 'Screenshotilka_{domain}_{date}_{time}',
    jpegQuality: 0.92,
    pdfMode: 'single',
    scrollDelay: MIN_SCROLL_DELAY,
    hideFixedElements: true,
    waitForLazyImages: true
  });

  selectDefaultAction.value = settings.defaultAction;
  selectDefaultFormat.value = settings.defaultFormat;
  if (inputSaveSubfolder) inputSaveSubfolder.value = settings.downloadSubfolder || 'Screenshotilka';
  if (checkSaveAsDialog) checkSaveAsDialog.checked = Boolean(settings.saveAsDialog);
  inputFilenameTemplate.value = settings.filenameTemplate;
  rangeJpegQuality.value = settings.jpegQuality;
  jpegQualityDisplay.textContent = `${Math.round(settings.jpegQuality * 100)}%`;
  selectPdfMode.value = settings.pdfMode;
  rangeScrollDelay.value = Math.max(MIN_SCROLL_DELAY, settings.scrollDelay);
  scrollDelayDisplay.textContent = `${rangeScrollDelay.value} мс`;
  checkHideFixed.checked = settings.hideFixedElements;
  if (checkWaitLazy) checkWaitLazy.checked = settings.waitForLazyImages !== false;

  // Range updates
  rangeJpegQuality.addEventListener('input', () => {
    jpegQualityDisplay.textContent = `${Math.round(rangeJpegQuality.value * 100)}%`;
  });
  rangeJpegQuality.addEventListener('change', saveSettings);

  rangeScrollDelay.addEventListener('input', () => {
    scrollDelayDisplay.textContent = `${rangeScrollDelay.value} мс`;
  });
  rangeScrollDelay.addEventListener('change', saveSettings);

  // Tag chip click to insert into filename input
  tagChips.forEach((chip) => {
    chip.addEventListener('click', () => {
      const tag = chip.dataset.tag;
      inputFilenameTemplate.value += tag;
      inputFilenameTemplate.focus();
      saveSettings();
    });
  });

  // Save handler
  async function saveSettings() {
    const updated = {
      defaultAction: selectDefaultAction.value,
      defaultFormat: selectDefaultFormat.value,
      downloadSubfolder: inputSaveSubfolder ? inputSaveSubfolder.value.trim() : 'Screenshotilka',
      saveAsDialog: checkSaveAsDialog ? checkSaveAsDialog.checked : false,
      filenameTemplate:
        inputFilenameTemplate.value.trim() || 'Screenshotilka_{domain}_{date}_{time}',
      jpegQuality: parseFloat(rangeJpegQuality.value),
      pdfMode: selectPdfMode.value,
      scrollDelay: Math.max(MIN_SCROLL_DELAY, parseInt(rangeScrollDelay.value, 10) || MIN_SCROLL_DELAY),
      hideFixedElements: checkHideFixed.checked,
      waitForLazyImages: checkWaitLazy ? checkWaitLazy.checked : true
    };

    await chrome.storage.sync.set(updated);
    showToast();
  }

  btnSaveTop.addEventListener('click', saveSettings);

  // Auto-save on dropdown/checkbox change
  [
    selectDefaultAction,
    selectDefaultFormat,
    selectPdfMode,
    checkHideFixed,
    checkWaitLazy,
    checkSaveAsDialog
  ].forEach((el) => {
    if (el) el.addEventListener('change', saveSettings);
  });
  if (inputSaveSubfolder) inputSaveSubfolder.addEventListener('change', saveSettings);
  inputFilenameTemplate.addEventListener('change', saveSettings);

  // Open shortcuts manager
  btnConfigureShortcuts.addEventListener('click', () => {
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  });

  // Open browser downloads settings
  if (btnOpenBrowserDownloads) {
    btnOpenBrowserDownloads.addEventListener('click', () => {
      chrome.tabs.create({ url: 'chrome://settings/downloads' });
    });
  }

  // --- Maintenance ---
  // Listing keys avoids pulling every stored screenshot into memory just to
  // count them.
  async function listSessionKeys() {
    const keys =
      typeof chrome.storage.local.getKeys === 'function'
        ? await chrome.storage.local.getKeys()
        : Object.keys(await chrome.storage.local.get(null));
    return keys.filter((k) => k.startsWith('session_'));
  }

  async function refreshStorageUsage() {
    if (!storageUsage) return;
    const sessions = await listSessionKeys();
    const bytes = await chrome.storage.local.getBytesInUse(null);
    const mb = (bytes / (1024 * 1024)).toFixed(1);
    storageUsage.textContent =
      sessions.length === 0
        ? `Незакрытых снимков нет. Занято: ${mb} МБ`
        : `Незакрытых снимков: ${sessions.length}. Занято: ${mb} МБ`;
  }

  if (btnClearSessions) {
    btnClearSessions.addEventListener('click', async () => {
      const sessions = await listSessionKeys();
      if (sessions.length > 0) await chrome.storage.local.remove(sessions);
      await refreshStorageUsage();
      showToast();
    });
  }

  refreshStorageUsage();

  let toastTimer = null;
  function showToast() {
    if (toastTimer) clearTimeout(toastTimer);
    optionsToast.classList.add('show');
    toastTimer = setTimeout(() => {
      optionsToast.classList.remove('show');
    }, 2500);
  }
});
