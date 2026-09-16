/**
 * Screenshotilka - Selection Overlay Content Script
 * Provides an interactive area selection tool on the active webpage.
 */

// Registered once per page, independent of the overlay's lifecycle.
if (!window.__screenshotilkaSelectionListener) {
  window.__screenshotilkaSelectionListener = true;
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'ARM_SELECTION') {
      if (typeof window.__screenshotilkaSetSelectionAction === 'function') {
        window.__screenshotilkaSetSelectionAction(request.targetAction || 'edit');
      }
      sendResponse({ status: 'ARMED' });
      return true;
    }
  });
}

(function () {
  if (window.__screenshotilkaSelectionActive) return;
  window.__screenshotilkaSelectionActive = true;

  let startX = 0, startY = 0;
  let currentX = 0, currentY = 0;
  let isSelecting = false;
  let isDragging = false;
  let isResizing = false;
  let resizeHandle = null;
  let dragOffsetX = 0, dragOffsetY = 0;
  let defaultAction = 'edit';

  let rect = { x: 0, y: 0, w: 0, h: 0 };

  // Lets the background script pre-select the action chosen in the popup,
  // so Enter / double click does exactly what the user asked for.
  window.__screenshotilkaSetSelectionAction = (action) => {
    defaultAction = action || 'edit';
    toolbar.querySelectorAll('.ss-toolbar-btn').forEach((b) => {
      b.classList.toggle('primary', b.dataset.action === defaultAction);
    });
  };

  // Backdrop
  const backdrop = document.createElement('div');
  backdrop.id = 'screenshotilka-selection-backdrop';

  // Instructions Header
  const headerHint = document.createElement('div');
  headerHint.id = 'screenshotilka-header-hint';
  headerHint.innerHTML = `
    <span>🎯 <strong>Screenshotilka</strong>: Выделите нужную область</span>
    <span><kbd>Enter</kbd> Захват</span>
    <span><kbd>Esc</kbd> Отмена</span>
  `;

  // Selection Box
  const box = document.createElement('div');
  box.id = 'screenshotilka-selection-box';

  const badge = document.createElement('div');
  badge.className = 'ss-dimension-badge';
  box.appendChild(badge);

  // Resize handles
  const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
  handles.forEach((h) => {
    const handleEl = document.createElement('div');
    handleEl.className = `ss-resize-handle ss-handle-${h}`;
    handleEl.dataset.handle = h;
    box.appendChild(handleEl);
  });

  // Action toolbar
  const toolbar = document.createElement('div');
  toolbar.id = 'screenshotilka-action-toolbar';
  toolbar.innerHTML = `
    <button class="ss-toolbar-btn primary" data-action="edit" title="Открыть в редакторе">✏️ Редактор</button>
    <button class="ss-toolbar-btn" data-action="save-png" title="Скачать PNG">💾 PNG</button>
    <button class="ss-toolbar-btn" data-action="save-jpg" title="Скачать JPG">💾 JPG</button>
    <button class="ss-toolbar-btn" data-action="save-pdf" title="Сохранить PDF">📄 PDF</button>
    <button class="ss-toolbar-btn" data-action="copy" title="Скопировать в буфер">📋 Буфер</button>
    <button class="ss-toolbar-btn cancel" data-action="cancel" title="Отменить (Esc)">✕</button>
  `;
  box.appendChild(toolbar);

  document.body.appendChild(backdrop);
  document.body.appendChild(headerHint);
  document.body.appendChild(box);

  function updateBox() {
    box.style.display = 'block';
    box.style.left = `${rect.x}px`;
    box.style.top = `${rect.y}px`;
    box.style.width = `${rect.w}px`;
    box.style.height = `${rect.h}px`;

    badge.textContent = `${Math.round(rect.w)} × ${Math.round(rect.h)} px`;

    // Flip toolbar if close to bottom
    if (rect.y + rect.h + 60 > window.innerHeight) {
      toolbar.classList.add('toolbar-top');
    } else {
      toolbar.classList.remove('toolbar-top');
    }
  }

  // Pointer down on backdrop
  backdrop.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    startX = e.clientX;
    startY = e.clientY;
    currentX = startX;
    currentY = startY;
    rect = { x: startX, y: startY, w: 0, h: 0 };
    isSelecting = true;
    updateBox();
    toolbar.style.display = 'none';
  });

  // Pointer down on box (drag or resize)
  box.addEventListener('mousedown', (e) => {
    if (e.target.closest('#screenshotilka-action-toolbar')) return;
    if (e.button !== 0) return;

    const handle = e.target.dataset.handle;
    if (handle) {
      isResizing = true;
      resizeHandle = handle;
      startX = e.clientX;
      startY = e.clientY;
    } else {
      isDragging = true;
      dragOffsetX = e.clientX - rect.x;
      dragOffsetY = e.clientY - rect.y;
    }
    toolbar.style.display = 'none';
    e.stopPropagation();
  });

  window.addEventListener('mousemove', (e) => {
    if (isSelecting) {
      currentX = e.clientX;
      currentY = e.clientY;
      rect.x = Math.min(startX, currentX);
      rect.y = Math.min(startY, currentY);
      rect.w = Math.abs(currentX - startX);
      rect.h = Math.abs(currentY - startY);
      updateBox();
    } else if (isDragging) {
      rect.x = Math.max(0, Math.min(window.innerWidth - rect.w, e.clientX - dragOffsetX));
      rect.y = Math.max(0, Math.min(window.innerHeight - rect.h, e.clientY - dragOffsetY));
      updateBox();
    } else if (isResizing) {
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;

      if (resizeHandle.includes('e')) rect.w = Math.max(20, rect.w + dx);
      if (resizeHandle.includes('s')) rect.h = Math.max(20, rect.h + dy);
      if (resizeHandle.includes('w')) {
        const newW = Math.max(20, rect.w - dx);
        rect.x += rect.w - newW;
        rect.w = newW;
      }
      if (resizeHandle.includes('n')) {
        const newH = Math.max(20, rect.h - dy);
        rect.y += rect.h - newH;
        rect.h = newH;
      }
      startX = e.clientX;
      startY = e.clientY;
      updateBox();
    }
  });

  window.addEventListener('mouseup', () => {
    if (isSelecting || isDragging || isResizing) {
      isSelecting = false;
      isDragging = false;
      isResizing = false;
      if (rect.w > 10 && rect.h > 10) {
        toolbar.style.display = 'flex';
      }
    }
  });

  // Action clicks
  toolbar.addEventListener('click', (e) => {
    const btn = e.target.closest('.ss-toolbar-btn');
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'cancel') {
      cleanup();
    } else {
      executeCapture(action);
    }
  });

  // Double click inside selection to trigger capture
  box.addEventListener('dblclick', (e) => {
    if (e.target.closest('#screenshotilka-action-toolbar')) return;
    executeCapture(defaultAction);
  });

  // Keyboard navigation
  function handleKeyDown(e) {
    if (e.key === 'Escape') {
      cleanup();
    } else if (e.key === 'Enter') {
      if (rect.w > 10 && rect.h > 10) {
        executeCapture(defaultAction);
      }
    }
  }
  window.addEventListener('keydown', handleKeyDown);

  function nextFrame() {
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }

  async function executeCapture(targetAction) {
    if (rect.w < 5 || rect.h < 5) {
      cleanup();
      return;
    }

    const captureRect = { ...rect, dpr: window.devicePixelRatio || 1 };

    // Hide our own chrome, and let the browser actually paint that change
    // before the tab is captured.
    backdrop.style.display = 'none';
    headerHint.style.display = 'none';
    box.style.display = 'none';
    await nextFrame();
    await new Promise((resolve) => setTimeout(resolve, 80));

    chrome.runtime.sendMessage(
      {
        action: 'CAPTURE_SELECTION_RECT',
        rect: captureRect,
        targetAction: targetAction || 'edit',
        title: document.title || 'Screenshot',
        url: window.location.href
      },
      () => cleanup()
    );
  }

  function cleanup() {
    window.removeEventListener('keydown', handleKeyDown);
    backdrop.remove();
    headerHint.remove();
    box.remove();
    delete window.__screenshotilkaSetSelectionAction;
    window.__screenshotilkaSelectionActive = false;
  }
})();
