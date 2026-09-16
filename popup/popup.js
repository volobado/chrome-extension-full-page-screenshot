/**
 * Screenshotilka - Popup Script
 */

// Kept in sync with the same check in the service worker.
function isRestrictedUrl(url) {
  if (!url) return false;
  return (
    /^(chrome|edge|browser|about|opera|vivaldi|brave|devtools|view-source|chrome-extension|moz-extension|chrome-search|chrome-untrusted|file):/i.test(url) ||
    /^https?:\/\/chrome\.google\.com\/webstore/i.test(url) ||
    /^https?:\/\/chromewebstore\.google\.com/i.test(url) ||
    /^https?:\/\/microsoftedge\.microsoft\.com\/addons/i.test(url)
  );
}

document.addEventListener('DOMContentLoaded', async () => {
  const selectDefaultAction = document.getElementById('select-default-action');
  const delayedToggle = document.getElementById('delayed-toggle');
  const delayedBody = document.getElementById('delayed-body');
  const restrictedWarning = document.getElementById('restricted-warning');
  const timerChips = document.querySelectorAll('.timer-chip');
  let selectedTimerSec = 3;

  // Tell the user up front when nothing can work on this tab, instead of
  // letting the click do nothing.
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const restricted = isRestrictedUrl(activeTab?.url);
  if (restricted) {
    restrictedWarning.style.display = 'flex';
    document.querySelectorAll('.menu-group').forEach((group) => {
      if (group.dataset.mode === 'screen') return;
      group.classList.add('disabled');
    });
    document.querySelectorAll('.delayed-section').forEach((el) => el.classList.add('disabled'));
  }

  function blocked(mode) {
    return restricted && mode !== 'screen';
  }

  // Load saved default action preference
  const settings = await chrome.storage.sync.get({ defaultAction: 'edit' });
  if (selectDefaultAction) {
    selectDefaultAction.value = settings.defaultAction || 'edit';
    selectDefaultAction.addEventListener('change', () => {
      chrome.storage.sync.set({ defaultAction: selectDefaultAction.value });
    });
  }

  // Handle main menu item clicks (uses current default action)
  document.querySelectorAll('.menu-item-main').forEach((item) => {
    item.addEventListener('click', () => {
      // Avoid conflict with specific buttons
      // Capturing all tabs still works from a restricted tab: the other tabs
      // are ordinary pages, this one is simply skipped.
      if (item.id === 'btn-capture-all-tabs') {
        chrome.runtime.sendMessage({ action: 'CAPTURE_ALL_TABS' });
        window.close();
        return;
      }

      const mode = item.dataset.mode;
      if (!mode || blocked(mode)) return;

      chrome.runtime.sendMessage({
        action: 'START_CAPTURE',
        mode,
        targetAction: selectDefaultAction ? selectDefaultAction.value : 'edit'
      });
      window.close();
    });
  });

  // Handle sub-action buttons (Edit, PNG, JPG, PDF, Copy, Print)
  document.querySelectorAll('.sub-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const mode = btn.dataset.mode;
      if (blocked(mode)) return;
      chrome.runtime.sendMessage({
        action: 'START_CAPTURE',
        mode,
        targetAction: btn.dataset.action
      });
      window.close();
    });
  });

  // Handle Delayed Capture accordion
  if (delayedToggle && delayedBody) {
    delayedToggle.addEventListener('click', () => {
      delayedBody.classList.toggle('open');
      const arrow = delayedToggle.querySelector('.arrow-icon');
      if (arrow) {
        arrow.textContent = delayedBody.classList.contains('open') ? '▴' : '▾';
      }
    });
  }

  timerChips.forEach((chip) => {
    chip.addEventListener('click', () => {
      timerChips.forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      selectedTimerSec = parseInt(chip.dataset.sec, 10) || 3;
    });
  });

  document.querySelectorAll('.timer-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.mode;
      if (blocked(mode)) return;
      chrome.runtime.sendMessage({
        action: 'START_CAPTURE',
        mode,
        targetAction: selectDefaultAction ? selectDefaultAction.value : 'edit',
        delay: selectedTimerSec
      });
      window.close();
    });
  });

  // Open Options Page
  const openOptions = () => {
    if (chrome.runtime.openOptionsPage) {
      chrome.runtime.openOptionsPage();
    } else {
      window.open(chrome.runtime.getURL('options/options.html'));
    }
  };

  document.getElementById('btn-open-options')?.addEventListener('click', openOptions);
  document.getElementById('link-options')?.addEventListener('click', (e) => {
    e.preventDefault();
    openOptions();
  });

  document.getElementById('link-shortcuts')?.addEventListener('click', (e) => {
    e.preventDefault();
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  });
});
