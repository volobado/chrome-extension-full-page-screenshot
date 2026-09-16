/**
 * Screenshotilka - Content Script: Full Page Scroller & Helper
 */

(function () {
  if (window.__screenshotilkaLoaded) return;
  window.__screenshotilkaLoaded = true;

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'PING') {
      sendResponse({ status: 'PONG' });
      return true;
    }

    if (request.action === 'START_COUNTDOWN') {
      runCountdown(request.seconds || 3).then(() => {
        sendResponse({ completed: true });
      });
      return true;
    }

    if (request.action === 'PREPARE_FULL_PAGE') {
      prepareFullPage(request.options || {})
        .then((result) => sendResponse(result))
        .catch((err) => {
          restorePage();
          sendResponse({ error: err.message || String(err) });
        });
      return true;
    }

    if (request.action === 'RESTORE_PAGE') {
      restorePage();
      sendResponse({ status: 'OK' });
      return true;
    }
  });

  let originalScrollX = 0;
  let originalScrollY = 0;
  let originalHtmlOverflow = '';
  let originalBodyOverflow = '';
  let hiddenFixedElements = [];
  let progressEl = null;
  let aborted = false;

  function showProgress(percent, text = 'Захват страницы...') {
    if (!progressEl) {
      progressEl = document.createElement('div');
      progressEl.id = 'screenshotilka-progress-toast';
      progressEl.innerHTML = `
        <div class="ss-toast-card">
          <div class="ss-toast-header">
            <span class="ss-toast-dot"></span>
            <strong>Screenshotilka</strong>
            <span class="ss-toast-percent">0%</span>
          </div>
          <div class="ss-toast-bar-track">
            <div class="ss-toast-bar-fill" style="width: 0%"></div>
          </div>
          <div class="ss-toast-status">${text}</div>
          <div class="ss-toast-hint">Esc — прервать</div>
        </div>
      `;
      injectToastStyles();
      document.body.appendChild(progressEl);
    }
    const percentEl = progressEl.querySelector('.ss-toast-percent');
    const fillEl = progressEl.querySelector('.ss-toast-bar-fill');
    const statusEl = progressEl.querySelector('.ss-toast-status');
    if (percentEl) percentEl.textContent = `${percent}%`;
    if (fillEl) fillEl.style.width = `${percent}%`;
    if (statusEl) statusEl.textContent = text;
  }

  // The toast must never end up baked into the screenshot itself.
  function setProgressVisible(visible) {
    if (progressEl) progressEl.style.display = visible ? 'block' : 'none';
  }

  function removeProgress() {
    if (progressEl) {
      progressEl.remove();
      progressEl = null;
    }
  }

  function injectToastStyles() {
    if (document.getElementById('screenshotilka-toast-style')) return;
    const style = document.createElement('style');
    style.id = 'screenshotilka-toast-style';
    style.textContent = `
      #screenshotilka-progress-toast {
        position: fixed !important;
        top: 24px !important;
        right: 24px !important;
        z-index: 2147483647 !important;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif !important;
        pointer-events: none !important;
      }
      .ss-toast-card {
        background: rgba(15, 23, 42, 0.95) !important;
        backdrop-filter: blur(12px) !important;
        color: #fff !important;
        padding: 14px 18px !important;
        border-radius: 12px !important;
        box-shadow: 0 10px 25px -5px rgba(0,0,0,0.4), 0 0 0 1px rgba(255,255,255,0.15) !important;
        min-width: 240px !important;
      }
      .ss-toast-header {
        display: flex !important;
        align-items: center !important;
        justify-content: space-between !important;
        margin-bottom: 8px !important;
        font-size: 13px !important;
      }
      .ss-toast-dot {
        width: 8px !important;
        height: 8px !important;
        border-radius: 50% !important;
        background: #38bdf8 !important;
        box-shadow: 0 0 8px #38bdf8 !important;
        display: inline-block !important;
        margin-right: 6px !important;
      }
      .ss-toast-percent {
        font-weight: 700 !important;
        color: #38bdf8 !important;
      }
      .ss-toast-bar-track {
        height: 6px !important;
        background: rgba(255, 255, 255, 0.15) !important;
        border-radius: 3px !important;
        overflow: hidden !important;
        margin-bottom: 6px !important;
      }
      .ss-toast-bar-fill {
        height: 100% !important;
        background: linear-gradient(90deg, #38bdf8, #6366f1) !important;
        transition: width 0.15s ease !important;
      }
      .ss-toast-status {
        font-size: 11px !important;
        color: #94a3b8 !important;
      }
      .ss-toast-hint {
        font-size: 10px !important;
        color: #64748b !important;
        margin-top: 4px !important;
      }
      .ss-countdown-backdrop {
        position: fixed !important;
        inset: 0 !important;
        z-index: 2147483646 !important;
        display: flex !important;
        align-items: center !important;
        justify-content: center !important;
        pointer-events: none !important;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif !important;
      }
      .ss-countdown-pill {
        background: rgba(15, 23, 42, 0.9) !important;
        backdrop-filter: blur(12px) !important;
        border: 2px solid #38bdf8 !important;
        border-radius: 40px !important;
        padding: 16px 36px !important;
        color: #fff !important;
        font-size: 28px !important;
        font-weight: 800 !important;
        display: flex !important;
        align-items: center !important;
        gap: 14px !important;
        box-shadow: 0 20px 40px rgba(0,0,0,0.5) !important;
        animation: ss-pulse 1s infinite alternate !important;
      }
      @keyframes ss-pulse {
        from { transform: scale(1); }
        to { transform: scale(1.05); }
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  async function runCountdown(seconds) {
    injectToastStyles();
    const overlay = document.createElement('div');
    overlay.className = 'ss-countdown-backdrop';
    document.body.appendChild(overlay);

    for (let i = seconds; i > 0; i--) {
      overlay.innerHTML = `
        <div class="ss-countdown-pill">
          <span>📸</span>
          <span>Снимок через: <strong>${i}</strong> сек</span>
        </div>
      `;
      await sleep(1000);
    }
    overlay.remove();
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function nextFrame() {
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }

  function onAbortKey(e) {
    if (e.key === 'Escape') aborted = true;
  }

  /**
   * Scroll through the whole page once so lazy-loaded images start fetching,
   * then give them a moment to arrive.
   */
  async function warmUpLazyContent(viewportHeight, maxScrollY) {
    const step = Math.max(200, Math.round(viewportHeight * 0.9));
    for (let y = 0; y <= maxScrollY; y += step) {
      if (aborted) return;
      window.scrollTo(0, y);
      await sleep(60);
    }
    window.scrollTo(0, 0);
    await sleep(350);

    // Give already-requested images a chance to decode.
    const pending = Array.from(document.images).filter((img) => !img.complete);
    if (pending.length > 0) {
      await Promise.race([
        Promise.all(
          pending.map(
            (img) =>
              new Promise((resolve) => {
                img.addEventListener('load', resolve, { once: true });
                img.addEventListener('error', resolve, { once: true });
              })
          )
        ),
        sleep(2500)
      ]);
    }
  }

  /**
   * Fixed headers/footers would repeat on every slice, so they are hidden.
   * Sticky elements are ordinary content that happens to stick, so they are
   * demoted to static instead - hiding them would cut real content out.
   */
  function neutralizeOverlays() {
    const all = document.querySelectorAll('body *');
    const limit = Math.min(all.length, 15000);
    for (let i = 0; i < limit; i++) {
      const el = all[i];
      if (el.id === 'screenshotilka-progress-toast' || el.closest('#screenshotilka-progress-toast')) continue;
      const position = window.getComputedStyle(el).position;
      if (position === 'fixed') {
        hiddenFixedElements.push({ el, prop: 'visibility', original: el.style.visibility });
        el.style.setProperty('visibility', 'hidden', 'important');
      } else if (position === 'sticky') {
        hiddenFixedElements.push({ el, prop: 'position', original: el.style.position });
        el.style.setProperty('position', 'static', 'important');
      }
    }
  }

  async function prepareFullPage(options) {
    aborted = false;
    window.addEventListener('keydown', onAbortKey, true);

    originalScrollX = window.scrollX;
    originalScrollY = window.scrollY;
    originalHtmlOverflow = document.documentElement.style.overflow;
    originalBodyOverflow = document.body.style.overflow;

    const viewportHeight = window.innerHeight;
    const viewportWidth = window.innerWidth;
    const dpr = window.devicePixelRatio || 1;
    const delay = Math.max(600, options.scrollDelay || 600);
    const hideOverlays = options.hideFixedElements !== false;

    try {
      if (options.waitForLazyImages !== false) {
        showProgress(0, 'Прогрев страницы (ленивые картинки)...');
        const roughHeight = Math.max(
          document.body.scrollHeight,
          document.documentElement.scrollHeight
        );
        await warmUpLazyContent(viewportHeight, Math.max(0, roughHeight - viewportHeight));
      }

      if (aborted) throw new Error('отменено пользователем');

      // Measure only after lazy content settled - the page usually grew.
      const fullHeight = Math.max(
        document.body.scrollHeight,
        document.documentElement.scrollHeight,
        document.body.offsetHeight,
        document.documentElement.offsetHeight,
        document.documentElement.clientHeight
      );
      const fullWidthRaw = Math.max(
        document.body.scrollWidth,
        document.documentElement.scrollWidth,
        document.documentElement.clientWidth
      );

      const maxScrollY = Math.max(0, fullHeight - viewportHeight);
      const maxScrollX = Math.max(0, fullWidthRaw - viewportWidth);
      // Only claim extra width when the page can actually be scrolled sideways.
      const fullWidth = maxScrollX > 0 ? fullWidthRaw : viewportWidth;

      // Suppress scrollbars so they do not appear in the middle of the stitch.
      document.documentElement.style.overflow = 'hidden';
      document.body.style.overflow = 'hidden';

      // Build the scroll grid (columns x rows).
      const targets = [];
      for (let y = 0; ; y += viewportHeight) {
        const ty = Math.min(y, maxScrollY);
        for (let x = 0; ; x += viewportWidth) {
          targets.push({ x: Math.min(x, maxScrollX), y: ty });
          if (x + viewportWidth >= maxScrollX) break;
        }
        if (y + viewportHeight >= maxScrollY) break;
      }

      showProgress(0, 'Подготовка к захвату...');

      const capturedSlices = [];
      for (let i = 0; i < targets.length; i++) {
        if (aborted) throw new Error('отменено пользователем');

        window.scrollTo(targets[i].x, targets[i].y);
        await nextFrame();
        await sleep(delay);

        const percent = Math.round(((i + 1) / targets.length) * 100);
        showProgress(percent, `Захват фрагмента ${i + 1} из ${targets.length}...`);

        // Read back the real offsets: the last slice lands short of the target.
        const actualX = window.scrollX;
        const actualY = window.scrollY;

        setProgressVisible(false);
        await nextFrame();
        const captureResult = await new Promise((resolve) => {
          chrome.runtime.sendMessage({ action: 'CAPTURE_ACTIVE_TAB' }, resolve);
        });
        setProgressVisible(true);

        if (!captureResult || !captureResult.dataUrl) {
          throw new Error(
            (captureResult && captureResult.error) || 'браузер отказался снимать вкладку'
          );
        }

        capturedSlices.push({
          x: actualX,
          y: actualY,
          viewportHeight,
          viewportWidth,
          dataUrl: captureResult.dataUrl
        });

        // Only after the first frame: the site header belongs at the top of
        // the screenshot, it just must not repeat on every following slice.
        if (hideOverlays && i === 0) neutralizeOverlays();
      }

      return {
        fullWidth,
        fullHeight,
        viewportWidth,
        viewportHeight,
        dpr,
        title: document.title || 'Screenshot',
        url: window.location.href,
        slices: capturedSlices
      };
    } finally {
      window.removeEventListener('keydown', onAbortKey, true);
      restorePage();
    }
  }

  function restorePage() {
    if (hiddenFixedElements.length > 0) {
      hiddenFixedElements.forEach((item) => {
        if (item.original) {
          item.el.style.setProperty(item.prop, item.original);
        } else {
          item.el.style.removeProperty(item.prop);
        }
      });
      hiddenFixedElements = [];
    }

    document.documentElement.style.overflow = originalHtmlOverflow;
    document.body.style.overflow = originalBodyOverflow;
    window.scrollTo(originalScrollX, originalScrollY);

    removeProgress();
  }
})();
