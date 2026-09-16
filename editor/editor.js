/**
 * Screenshotilka - Editor & Export Engine
 */

const DEFAULT_SETTINGS = {
  defaultAction: 'edit',
  defaultFormat: 'png',
  downloadSubfolder: 'Screenshotilka',
  saveAsDialog: false,
  filenameTemplate: 'Screenshotilka_{domain}_{date}_{time}',
  jpegQuality: 0.92,
  pdfMode: 'single',
  scrollDelay: 600,
  hideFixedElements: true,
  waitForLazyImages: true
};

const MAX_HISTORY_STATES = 25;

// Chrome refuses to back a canvas larger than these; it reports no error and
// simply renders nothing.
const MAX_CANVAS_SIDE = 32767;
const MAX_CANVAS_AREA = 268435456;

// Windows caps a path at 260 characters, and a {title} tag can be long.
const MAX_FILENAME_LENGTH = 120;

const GALLERY_THUMB_WIDTH = 264;

document.addEventListener('DOMContentLoaded', async () => {
  const urlParams = new URLSearchParams(window.location.search);
  const sessionId = urlParams.get('session');
  const initialAction = urlParams.get('action');

  // DOM Elements
  const mainCanvas = document.getElementById('main-canvas');
  const overlayCanvas = document.getElementById('overlay-canvas');
  const mainCtx = mainCanvas.getContext('2d', { willReadFrequently: true });
  const overlayCtx = overlayCanvas.getContext('2d');
  const canvasContainer = document.getElementById('canvas-container');
  const canvasViewport = document.getElementById('canvas-viewport');

  const inputFilename = document.getElementById('input-filename');
  const labelExt = document.getElementById('label-ext');
  const dimensionsBadge = document.getElementById('dimensions-badge');
  const zoomLevelText = document.getElementById('zoom-level-text');

  const btnZoomIn = document.getElementById('btn-zoom-in');
  const btnZoomOut = document.getElementById('btn-zoom-out');
  const btnZoomFit = document.getElementById('btn-zoom-fit');

  const btnSavePng = document.getElementById('btn-save-png');
  const btnSaveJpg = document.getElementById('btn-save-jpg');
  const btnSavePdf = document.getElementById('btn-save-pdf');
  const pdfMenu = document.getElementById('pdf-menu');
  const btnPdfSingle = document.getElementById('btn-pdf-single');
  const btnPdfA4 = document.getElementById('btn-pdf-a4');
  const btnCopyClipboard = document.getElementById('btn-copy-clipboard');
  const btnPrint = document.getElementById('btn-print');
  const btnOpenOptions = document.getElementById('btn-open-options');

  const toolBtns = document.querySelectorAll('.tool-btn');
  const colorSwatches = document.querySelectorAll('.color-swatch');
  const customColorPicker = document.getElementById('custom-color-picker');
  const selectStrokeWidth = document.getElementById('select-stroke-width');
  const selectFontSize = document.getElementById('select-font-size');
  const propFontSizeGroup = document.getElementById('prop-font-size');
  const propFillGroup = document.getElementById('prop-fill-group');
  const checkFill = document.getElementById('check-fill');

  const btnUndo = document.getElementById('btn-undo');
  const btnRedo = document.getElementById('btn-redo');
  const btnDelete = document.getElementById('btn-delete');
  const btnClearAll = document.getElementById('btn-clear-all');

  const cropActionsBar = document.getElementById('crop-actions-bar');
  const btnCropConfirm = document.getElementById('btn-crop-confirm');
  const btnCropCancel = document.getElementById('btn-crop-cancel');
  const cropBox = document.getElementById('crop-box');
  const cropDimensionsBadge = document.getElementById('crop-dimensions-badge');

  const toastNotice = document.getElementById('toast-notice');

  const startOverlay = document.getElementById('start-overlay');
  const btnStartScreen = document.getElementById('btn-start-screen');
  const startHint = document.getElementById('start-hint');
  const galleryStrip = document.getElementById('gallery-strip');
  const galleryItems = document.getElementById('gallery-items');
  const galleryLabel = document.getElementById('gallery-label');

  // Application State
  let settings = { ...DEFAULT_SETTINGS };
  let captureMeta = { title: '', url: '' };
  let baseImage = null; // HTMLImageElement
  let annotations = []; // Array of drawn objects
  let history = []; // Undo stack
  let redoStack = []; // Redo stack
  let activeTool = 'select';
  let currentColor = '#ef4444';
  let currentStrokeWidth = 4;
  let currentFontSize = 28;
  let isFill = false;
  let zoom = 1.0;
  let stepNumber = 1;
  let selectedAnnotationIndex = -1;

  // Interaction State
  let isDrawing = false;
  let drawStartX = 0, drawStartY = 0;
  let currentMouseX = 0, currentMouseY = 0;
  let currentPenPoints = [];
  let isDraggingAnnotation = false;
  let dragAnnotationOffsetX = 0, dragAnnotationOffsetY = 0;

  // Crop State
  let isCropping = false;
  let cropRect = { x: 0, y: 0, w: 0, h: 0 };

  // --- 1. Load Screenshot Data ---
  settings = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  setExtLabel(settings.defaultFormat || 'png');
  await initSessionData();

  async function initSessionData() {
    if (!sessionId) {
      showToast('Нет данных сессии скриншота');
      return;
    }

    const sessionObj = await chrome.storage.local.get(sessionId);
    const session = sessionObj[sessionId];
    if (!session) {
      showToast('Сессия не найдена или устарела');
      return;
    }

    // Screenshots are multi-megabyte data URLs; keeping them around would
    // fill chrome.storage.local within a handful of captures.
    chrome.storage.local.remove(sessionId);

    captureMeta = {
      title: session.meta?.title || session.title || 'Screenshot',
      url: session.meta?.url || session.url || (session.data && session.data.url) || ''
    };
    if (session.data?.title) captureMeta.title = session.data.title;

    inputFilename.value = buildFilename();

    try {
      if (session.type === 'single_image') {
        await loadBaseImage(session.dataUrl);
      } else if (session.type === 'crop_rect') {
        await cropAndLoadImage(session.dataUrl, session.rect);
      } else if (session.type === 'full_page_slices') {
        await stitchAndLoadSlices(session.data);
      } else if (session.type === 'screen_capture_trigger') {
        // getDisplayMedia needs a real user gesture inside this page.
        startOverlay.style.display = 'flex';
        return;
      } else if (session.type === 'all_tabs_gallery') {
        await renderAllTabsGallery(session.tabs, session.skipped);
      }
    } catch (err) {
      showToast('Не удалось собрать снимок: ' + err.message);
      return;
    }

    await runInitialAction();
  }

  /**
   * Runs the action the user picked in the popup, but only once the image is
   * genuinely on the canvas - a timer here used to export blank files.
   */
  async function runInitialAction() {
    if (!initialAction || initialAction === 'edit') return;
    if (!baseImage) return;
    await executeDirectAction(initialAction);
  }

  function buildFilename() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const time = `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;

    let domain = 'page';
    if (captureMeta.url) {
      try {
        domain = new URL(captureMeta.url).hostname.replace(/^www\./, '') || 'page';
      } catch (e) {
        /* keep fallback */
      }
    }

    const title = (captureMeta.title || 'Screenshot').slice(0, 60);
    const template = settings.filenameTemplate || DEFAULT_SETTINGS.filenameTemplate;

    return sanitizeFilename(
      template
        .replace(/\{domain\}/g, domain)
        .replace(/\{date\}/g, date)
        .replace(/\{time\}/g, time)
        .replace(/\{title\}/g, title)
    );
  }

  /**
   * chrome.downloads rejects a name with reserved characters, control
   * characters or a trailing dot, and Windows caps the whole path anyway.
   */
  function sanitizeFilename(name) {
    return (
      stripControlChars(name)
        .replace(/[/\\?%*:|"<>]/g, '_')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/[. ]+$/, '')
        .slice(0, MAX_FILENAME_LENGTH)
        .trim() || 'Screenshotilka_capture'
    );
  }

  /** Control characters cannot appear in the source as escapes without making
   *  this file binary, so they are filtered by code point instead. */
  function stripControlChars(value) {
    return Array.from(String(value))
      .filter((ch) => {
        const code = ch.charCodeAt(0);
        return code > 31 && code !== 127;
      })
      .join('');
  }

  function setExtLabel(ext) {
    if (labelExt) labelExt.textContent = '.' + ext;
  }

  function loadImageElement(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('изображение не загрузилось'));
      img.src = src;
    });
  }

  async function loadBaseImage(dataUrl, pushHistory = true) {
    const img = await loadImageElement(dataUrl);
    baseImage = img;
    resizeCanvas(img.naturalWidth, img.naturalHeight);
    redrawAll();
    if (pushHistory) saveHistory();
    fitToWidth();
  }

  async function cropAndLoadImage(dataUrl, rect) {
    const fullImg = await loadImageElement(dataUrl);

    const dpr = rect.dpr || 1;
    const cropX = Math.max(0, Math.round(rect.x * dpr));
    const cropY = Math.max(0, Math.round(rect.y * dpr));
    const cropW = Math.min(fullImg.naturalWidth - cropX, Math.round(rect.w * dpr));
    const cropH = Math.min(fullImg.naturalHeight - cropY, Math.round(rect.h * dpr));

    if (cropW <= 0 || cropH <= 0) throw new Error('область выделения оказалась пустой');

    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = cropW;
    tempCanvas.height = cropH;
    const ctx = tempCanvas.getContext('2d');
    ctx.drawImage(fullImg, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);

    await loadBaseImage(tempCanvas.toDataURL('image/png'));
  }

  /**
   * Each slice carries the scroll offset it was actually taken at, so the last
   * (short) row and any horizontal columns land in the right place without
   * special-casing overlaps - later slices simply paint over earlier ones.
   */
  async function stitchAndLoadSlices(data) {
    const { slices, fullWidth, fullHeight, dpr } = data;
    const rawW = Math.round(fullWidth * dpr);
    const rawH = Math.round(fullHeight * dpr);

    // A canvas past the browser's limits is created without error but stays
    // blank, which would hand the user a silently black screenshot.
    const scale = Math.min(
      1,
      MAX_CANVAS_SIDE / rawW,
      MAX_CANVAS_SIDE / rawH,
      Math.sqrt(MAX_CANVAS_AREA / (rawW * rawH))
    );

    const stitchCanvas = document.createElement('canvas');
    stitchCanvas.width = Math.floor(rawW * scale);
    stitchCanvas.height = Math.floor(rawH * scale);
    const ctx = stitchCanvas.getContext('2d');
    if (scale < 1) ctx.scale(scale, scale);

    for (const slice of slices) {
      const sliceImg = await loadImageElement(slice.dataUrl);
      ctx.drawImage(sliceImg, Math.round(slice.x * dpr), Math.round(slice.y * dpr));
    }

    await loadBaseImage(stitchCanvas.toDataURL('image/png'));

    if (scale < 1) {
      showToast(
        `Страница слишком длинная для холста браузера — снимок уменьшен до ${Math.round(scale * 100)}%`
      );
    }
  }

  async function triggerScreenCapture() {
    startHint.textContent = '';
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'monitor' },
        audio: false
      });

      const video = document.createElement('video');
      video.srcObject = stream;
      video.muted = true;

      // videoWidth stays 0 until metadata arrives, and the first frame is not
      // painted the instant play() resolves.
      await new Promise((resolve, reject) => {
        video.addEventListener('loadedmetadata', resolve, { once: true });
        video.addEventListener('error', () => reject(new Error('поток не открылся')), { once: true });
        setTimeout(() => reject(new Error('браузер не отдал кадр')), 5000);
      });
      await video.play();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

      const tempCanvas = document.createElement('canvas');
      tempCanvas.width = video.videoWidth;
      tempCanvas.height = video.videoHeight;
      if (!tempCanvas.width || !tempCanvas.height) {
        throw new Error('браузер не отдал кадр');
      }
      tempCanvas.getContext('2d').drawImage(video, 0, 0);

      await loadBaseImage(tempCanvas.toDataURL('image/png'));
      startOverlay.style.display = 'none';
      await runInitialAction();
    } catch (e) {
      const cancelled = e.name === 'NotAllowedError' || e.name === 'AbortError';
      startHint.textContent = cancelled
        ? 'Захват отменён. Нажмите кнопку ещё раз.'
        : 'Не получилось: ' + (e.message || e.name);
    } finally {
      if (stream) stream.getTracks().forEach((t) => t.stop());
    }
  }

  btnStartScreen.addEventListener('click', triggerScreenCapture);

  async function renderAllTabsGallery(tabs, skipped = []) {
    if (!tabs || tabs.length === 0) throw new Error('ни одной вкладки не снято');

    galleryStrip.style.display = 'block';
    galleryLabel.textContent =
      `Снято вкладок: ${tabs.length}` +
      (skipped && skipped.length ? ` · пропущено служебных: ${skipped.length}` : '') +
      ' · нажмите миниатюру, чтобы открыть';

    for (const [index, tab] of tabs.entries()) {
      const item = document.createElement('div');
      item.className = 'gallery-item' + (index === 0 ? ' active' : '');
      item.title = tab.title || '';

      const img = document.createElement('img');
      // Full-size data URLs in the DOM would mean dozens of megabytes of
      // decoded bitmaps for a strip of 130px thumbnails.
      img.src = await makeThumbnail(tab.dataUrl);
      const caption = document.createElement('span');
      caption.textContent = tab.title || 'Вкладка';

      item.append(img, caption);
      item.addEventListener('click', async () => {
        galleryItems.querySelectorAll('.gallery-item').forEach((el) => el.classList.remove('active'));
        item.classList.add('active');
        annotations = [];
        selectedAnnotationIndex = -1;
        history = [];
        redoStack = [];
        stepNumber = 1;
        captureMeta = { title: tab.title || '', url: tab.url || '' };
        inputFilename.value = buildFilename();
        await loadBaseImage(tab.dataUrl);
        showToast(`Открыта вкладка: ${tab.title || 'без названия'}`);
      });

      galleryItems.appendChild(item);
    }

    captureMeta = { title: tabs[0].title || '', url: tabs[0].url || '' };
    inputFilename.value = buildFilename();
    await loadBaseImage(tabs[0].dataUrl);
  }

  async function makeThumbnail(dataUrl) {
    try {
      const img = await loadImageElement(dataUrl);
      const scale = Math.min(1, GALLERY_THUMB_WIDTH / img.naturalWidth);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.7);
    } catch (e) {
      return dataUrl;
    }
  }

  function resizeCanvas(w, h) {
    mainCanvas.width = w;
    mainCanvas.height = h;
    overlayCanvas.width = w;
    overlayCanvas.height = h;

    dimensionsBadge.textContent = `${w} × ${h} px`;
  }

  // --- 2. Canvas Redraw & Rendering ---
  function redrawAll() {
    if (!baseImage) return;

    // Redraw main canvas
    mainCtx.clearRect(0, 0, mainCanvas.width, mainCanvas.height);
    mainCtx.drawImage(baseImage, 0, 0);

    // Redraw overlay canvas (annotations)
    overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);

    for (let i = 0; i < annotations.length; i++) {
      drawAnnotation(overlayCtx, annotations[i], i === selectedAnnotationIndex);
    }
  }

  function drawAnnotation(ctx, item, isSelected = false) {
    ctx.save();

    if (item.type === 'arrow') {
      drawArrow(ctx, item.x1, item.y1, item.x2, item.y2, item.color, item.strokeWidth);
    } else if (item.type === 'rect') {
      ctx.strokeStyle = item.color;
      ctx.lineWidth = item.strokeWidth;
      ctx.beginPath();
      ctx.rect(item.x, item.y, item.w, item.h);
      if (item.fill) {
        ctx.fillStyle = item.color;
        ctx.fill();
      }
      ctx.stroke();
    } else if (item.type === 'circle') {
      ctx.strokeStyle = item.color;
      ctx.lineWidth = item.strokeWidth;
      ctx.beginPath();
      ctx.ellipse(
        item.x + item.w / 2,
        item.y + item.h / 2,
        Math.abs(item.w / 2),
        Math.abs(item.h / 2),
        0,
        0,
        Math.PI * 2
      );
      if (item.fill) {
        ctx.fillStyle = item.color;
        ctx.fill();
      }
      ctx.stroke();
    } else if (item.type === 'line') {
      ctx.strokeStyle = item.color;
      ctx.lineWidth = item.strokeWidth;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(item.x1, item.y1);
      ctx.lineTo(item.x2, item.y2);
      ctx.stroke();
    } else if (item.type === 'pen') {
      if (item.points.length > 1) {
        ctx.strokeStyle = item.color;
        ctx.lineWidth = item.strokeWidth;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(item.points[0].x, item.points[0].y);
        for (let p = 1; p < item.points.length; p++) {
          ctx.lineTo(item.points[p].x, item.points[p].y);
        }
        ctx.stroke();
      }
    } else if (item.type === 'highlighter') {
      if (item.points.length > 1) {
        ctx.strokeStyle = item.color;
        ctx.lineWidth = item.strokeWidth * 3;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.globalAlpha = 0.4;
        ctx.beginPath();
        ctx.moveTo(item.points[0].x, item.points[0].y);
        for (let p = 1; p < item.points.length; p++) {
          ctx.lineTo(item.points[p].x, item.points[p].y);
        }
        ctx.stroke();
      }
    } else if (item.type === 'text') {
      ctx.font = `bold ${item.fontSize}px -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif`;
      ctx.textBaseline = 'top';

      // Background pill for readability
      const lines = item.text.split('\n');
      let maxW = 0;
      lines.forEach((line) => {
        const w = ctx.measureText(line).width;
        if (w > maxW) maxW = w;
      });
      const lineHeight = item.fontSize * 1.3;
      const totalH = lines.length * lineHeight;

      ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
      ctx.fillRect(item.x - 6, item.y - 4, maxW + 12, totalH + 8);

      ctx.fillStyle = item.color;
      lines.forEach((line, idx) => {
        ctx.fillText(line, item.x, item.y + idx * lineHeight);
      });
    } else if (item.type === 'step') {
      const radius = 18;
      ctx.shadowColor = 'rgba(0,0,0,0.4)';
      ctx.shadowBlur = 6;
      ctx.shadowOffsetY = 2;

      ctx.fillStyle = item.color;
      ctx.beginPath();
      ctx.arc(item.x, item.y, radius, 0, Math.PI * 2);
      ctx.fill();

      ctx.shadowColor = 'transparent';
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 15px -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(item.number, item.x, item.y);
    }

    // Draw selection outline if selected
    if (isSelected) {
      const b = getAnnotationBounds(item);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(b.x - 4, b.y - 4, b.w + 8, b.h + 8);
      ctx.setLineDash([]);
    }

    ctx.restore();
  }

  function drawArrow(ctx, x1, y1, x2, y2, color, width) {
    const headlen = Math.max(16, width * 3.5);
    const angle = Math.atan2(y2 - y1, x2 - x1);

    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';

    // Draw line
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    // Draw arrow head
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(
      x2 - headlen * Math.cos(angle - Math.PI / 6),
      y2 - headlen * Math.sin(angle - Math.PI / 6)
    );
    ctx.lineTo(
      x2 - headlen * Math.cos(angle + Math.PI / 6),
      y2 - headlen * Math.sin(angle + Math.PI / 6)
    );
    ctx.closePath();
    ctx.fill();
  }

  /**
   * Pixelation is destructive: it is baked into the base image. The new base
   * must be installed before anything redraws, otherwise the next redrawAll()
   * paints the untouched original back over it and the blur silently vanishes.
   */
  async function applyPixelate(x, y, w, h) {
    if (w <= 0 || h <= 0) return;
    const rx = Math.max(0, Math.round(x));
    const ry = Math.max(0, Math.round(y));
    const rw = Math.min(mainCanvas.width - rx, Math.round(w));
    const rh = Math.min(mainCanvas.height - ry, Math.round(h));
    if (rw <= 0 || rh <= 0) return;

    const blockSize = Math.max(8, Math.round(Math.min(rw, rh) / 10));
    const imgData = mainCtx.getImageData(rx, ry, rw, rh);
    const data = imgData.data;

    for (let py = 0; py < rh; py += blockSize) {
      for (let px = 0; px < rw; px += blockSize) {
        let r = 0, g = 0, b = 0, count = 0;
        const bw = Math.min(blockSize, rw - px);
        const bh = Math.min(blockSize, rh - py);

        for (let subY = 0; subY < bh; subY++) {
          for (let subX = 0; subX < bw; subX++) {
            const idx = ((py + subY) * rw + (px + subX)) * 4;
            r += data[idx];
            g += data[idx + 1];
            b += data[idx + 2];
            count++;
          }
        }

        r = Math.round(r / count);
        g = Math.round(g / count);
        b = Math.round(b / count);

        for (let subY = 0; subY < bh; subY++) {
          for (let subX = 0; subX < bw; subX++) {
            const idx = ((py + subY) * rw + (px + subX)) * 4;
            data[idx] = r;
            data[idx + 1] = g;
            data[idx + 2] = b;
          }
        }
      }
    }

    mainCtx.putImageData(imgData, rx, ry);
    baseImage = await loadImageElement(mainCanvas.toDataURL('image/png'));
    saveHistory();
    redrawAll();
  }

  // --- 3. Pointer & Drawing Events ---
  function getCanvasCoords(e) {
    const rect = overlayCanvas.getBoundingClientRect();
    const scaleX = overlayCanvas.width / rect.width;
    const scaleY = overlayCanvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY
    };
  }

  overlayCanvas.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const coords = getCanvasCoords(e);
    drawStartX = coords.x;
    drawStartY = coords.y;
    currentMouseX = coords.x;
    currentMouseY = coords.y;

    if (activeTool === 'select') {
      // Hit testing annotations
      const hitIdx = hitTestAnnotations(coords.x, coords.y);
      if (hitIdx !== -1) {
        selectedAnnotationIndex = hitIdx;
        isDraggingAnnotation = true;
        const b = getAnnotationBounds(annotations[hitIdx]);
        dragAnnotationOffsetX = coords.x - b.x;
        dragAnnotationOffsetY = coords.y - b.y;
        redrawAll();
      } else {
        selectedAnnotationIndex = -1;
        redrawAll();
      }
      return;
    }

    if (activeTool === 'crop') {
      isCropping = true;
      cropRect = { x: coords.x, y: coords.y, w: 0, h: 0 };
      showCropBox(coords.x, coords.y, 0, 0);
      return;
    }

    if (activeTool === 'text') {
      createInlineTextInput(coords.x, coords.y);
      return;
    }

    if (activeTool === 'step') {
      annotations.push({
        type: 'step',
        x: coords.x,
        y: coords.y,
        number: stepNumber++,
        color: currentColor
      });
      saveHistory();
      redrawAll();
      return;
    }

    isDrawing = true;
    if (activeTool === 'pen' || activeTool === 'highlighter') {
      currentPenPoints = [{ x: coords.x, y: coords.y }];
    }
  });

  window.addEventListener('mousemove', (e) => {
    const coords = getCanvasCoords(e);
    currentMouseX = coords.x;
    currentMouseY = coords.y;

    if (isDraggingAnnotation && selectedAnnotationIndex !== -1) {
      const item = annotations[selectedAnnotationIndex];
      moveAnnotationTo(item, coords.x - dragAnnotationOffsetX, coords.y - dragAnnotationOffsetY);
      redrawAll();
      return;
    }

    if (isCropping) {
      const w = coords.x - drawStartX;
      const h = coords.y - drawStartY;
      const rx = w < 0 ? coords.x : drawStartX;
      const ry = h < 0 ? coords.y : drawStartY;
      cropRect = { x: rx, y: ry, w: Math.abs(w), h: Math.abs(h) };
      showCropBox(cropRect.x, cropRect.y, cropRect.w, cropRect.h);
      return;
    }

    if (!isDrawing) return;

    if (activeTool === 'pen' || activeTool === 'highlighter') {
      currentPenPoints.push({ x: coords.x, y: coords.y });
      redrawAll();
      // Render in-progress stroke
      drawAnnotation(overlayCtx, {
        type: activeTool,
        points: currentPenPoints,
        color: currentColor,
        strokeWidth: currentStrokeWidth
      });
    } else {
      redrawAll();
      // Render in-progress shape
      renderPreviewShape(overlayCtx, activeTool, drawStartX, drawStartY, coords.x, coords.y);
    }
  });

  window.addEventListener('mouseup', async () => {
    if (isDraggingAnnotation) {
      isDraggingAnnotation = false;
      saveHistory();
    }

    if (isCropping) {
      isCropping = false;
      if (cropRect.w > 20 && cropRect.h > 20) {
        cropActionsBar.style.display = 'flex';
      }
      return;
    }

    if (!isDrawing) return;
    isDrawing = false;

    // Finalize shape
    if (activeTool === 'pen' || activeTool === 'highlighter') {
      if (currentPenPoints.length > 1) {
        annotations.push({
          type: activeTool,
          points: [...currentPenPoints],
          color: currentColor,
          strokeWidth: currentStrokeWidth
        });
        saveHistory();
      }
      currentPenPoints = [];
    } else if (activeTool === 'arrow') {
      if (Math.hypot(currentMouseX - drawStartX, currentMouseY - drawStartY) > 5) {
        annotations.push({
          type: 'arrow',
          x1: drawStartX,
          y1: drawStartY,
          x2: currentMouseX,
          y2: currentMouseY,
          color: currentColor,
          strokeWidth: currentStrokeWidth
        });
        saveHistory();
      }
    } else if (activeTool === 'rect') {
      const rx = Math.min(drawStartX, currentMouseX);
      const ry = Math.min(drawStartY, currentMouseY);
      const rw = Math.abs(currentMouseX - drawStartX);
      const rh = Math.abs(currentMouseY - drawStartY);
      if (rw > 4 && rh > 4) {
        annotations.push({
          type: 'rect',
          x: rx,
          y: ry,
          w: rw,
          h: rh,
          color: currentColor,
          strokeWidth: currentStrokeWidth,
          fill: isFill
        });
        saveHistory();
      }
    } else if (activeTool === 'circle') {
      const rx = Math.min(drawStartX, currentMouseX);
      const ry = Math.min(drawStartY, currentMouseY);
      const rw = Math.abs(currentMouseX - drawStartX);
      const rh = Math.abs(currentMouseY - drawStartY);
      if (rw > 4 && rh > 4) {
        annotations.push({
          type: 'circle',
          x: rx,
          y: ry,
          w: rw,
          h: rh,
          color: currentColor,
          strokeWidth: currentStrokeWidth,
          fill: isFill
        });
        saveHistory();
      }
    } else if (activeTool === 'line') {
      if (Math.hypot(currentMouseX - drawStartX, currentMouseY - drawStartY) > 5) {
        annotations.push({
          type: 'line',
          x1: drawStartX,
          y1: drawStartY,
          x2: currentMouseX,
          y2: currentMouseY,
          color: currentColor,
          strokeWidth: currentStrokeWidth
        });
        saveHistory();
      }
    } else if (activeTool === 'blur') {
      const rx = Math.min(drawStartX, currentMouseX);
      const ry = Math.min(drawStartY, currentMouseY);
      const rw = Math.abs(currentMouseX - drawStartX);
      const rh = Math.abs(currentMouseY - drawStartY);
      if (rw > 5 && rh > 5) {
        await applyPixelate(rx, ry, rw, rh);
        return; // applyPixelate already redrew with the new base image
      }
    }

    redrawAll();
  });

  function renderPreviewShape(ctx, tool, x1, y1, x2, y2) {
    ctx.save();
    if (tool === 'arrow') {
      drawArrow(ctx, x1, y1, x2, y2, currentColor, currentStrokeWidth);
    } else if (tool === 'rect') {
      ctx.strokeStyle = currentColor;
      ctx.lineWidth = currentStrokeWidth;
      const rx = Math.min(x1, x2);
      const ry = Math.min(y1, y2);
      const rw = Math.abs(x2 - x1);
      const rh = Math.abs(y2 - y1);
      if (isFill) {
        ctx.fillStyle = currentColor;
        ctx.fillRect(rx, ry, rw, rh);
      }
      ctx.strokeRect(rx, ry, rw, rh);
    } else if (tool === 'circle') {
      ctx.strokeStyle = currentColor;
      ctx.lineWidth = currentStrokeWidth;
      const rx = Math.min(x1, x2);
      const ry = Math.min(y1, y2);
      const rw = Math.abs(x2 - x1);
      const rh = Math.abs(y2 - y1);
      ctx.beginPath();
      ctx.ellipse(rx + rw / 2, ry + rh / 2, rw / 2, rh / 2, 0, 0, Math.PI * 2);
      if (isFill) {
        ctx.fillStyle = currentColor;
        ctx.fill();
      }
      ctx.stroke();
    } else if (tool === 'line') {
      ctx.strokeStyle = currentColor;
      ctx.lineWidth = currentStrokeWidth;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    } else if (tool === 'blur') {
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      const rx = Math.min(x1, x2);
      const ry = Math.min(y1, y2);
      const rw = Math.abs(x2 - x1);
      const rh = Math.abs(y2 - y1);
      ctx.fillStyle = 'rgba(56, 189, 248, 0.2)';
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx, ry, rw, rh);
    }
    ctx.restore();
  }

  // --- 4. Text Tool Implementation ---
  function createInlineTextInput(canvasX, canvasY) {
    const input = document.createElement('textarea');
    input.className = 'canvas-inline-text';
    input.placeholder = 'Введите текст...';
    input.style.position = 'absolute';
    input.style.left = `${canvasX.toFixed(0)}px`;
    input.style.top = `${canvasY.toFixed(0)}px`;
    input.style.fontSize = `${currentFontSize}px`;
    input.style.color = currentColor;
    input.style.background = 'rgba(15, 23, 42, 0.85)';
    input.style.border = '1px solid #38bdf8';
    input.style.borderRadius = '4px';
    input.style.padding = '4px 8px';
    input.style.outline = 'none';
    input.style.zIndex = '50';
    input.style.minWidth = '140px';
    input.style.minHeight = '36px';

    canvasContainer.appendChild(input);
    input.focus();

    let committed = false;
    function commit() {
      if (committed) return;
      committed = true;
      const text = input.value.trim();
      input.remove();
      if (text.length > 0) {
        annotations.push({
          type: 'text',
          x: canvasX,
          y: canvasY,
          text,
          color: currentColor,
          fontSize: currentFontSize
        });
        saveHistory();
        redrawAll();
      }
    }

    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        commit();
      } else if (e.key === 'Escape') {
        committed = true;
        input.remove();
      }
    });

    input.addEventListener('blur', commit);
  }

  // --- 5. Hit Testing & Movement ---
  function hitTestAnnotations(x, y) {
    for (let i = annotations.length - 1; i >= 0; i--) {
      const b = getAnnotationBounds(annotations[i]);
      if (x >= b.x - 6 && x <= b.x + b.w + 6 && y >= b.y - 6 && y <= b.y + b.h + 6) {
        return i;
      }
    }
    return -1;
  }

  function getAnnotationBounds(item) {
    if (item.type === 'rect' || item.type === 'circle') {
      return { x: item.x, y: item.y, w: item.w, h: item.h };
    } else if (item.type === 'arrow' || item.type === 'line') {
      const minX = Math.min(item.x1, item.x2);
      const minY = Math.min(item.y1, item.y2);
      return {
        x: minX,
        y: minY,
        w: Math.max(Math.abs(item.x2 - item.x1), 10),
        h: Math.max(Math.abs(item.y2 - item.y1), 10)
      };
    } else if (item.type === 'step') {
      return { x: item.x - 18, y: item.y - 18, w: 36, h: 36 };
    } else if (item.type === 'text') {
      const lines = item.text.split('\n');
      overlayCtx.save();
      overlayCtx.font = `bold ${item.fontSize}px -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif`;
      const maxW = Math.max(...lines.map((line) => overlayCtx.measureText(line).width));
      overlayCtx.restore();
      return {
        x: item.x,
        y: item.y,
        w: maxW,
        h: lines.length * item.fontSize * 1.3
      };
    } else if (item.type === 'pen' || item.type === 'highlighter') {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      item.points.forEach((p) => {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      });
      return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
    }
    return { x: 0, y: 0, w: 0, h: 0 };
  }

  function moveAnnotationTo(item, newX, newY) {
    const b = getAnnotationBounds(item);
    const dx = newX - b.x;
    const dy = newY - b.y;

    if (item.type === 'rect' || item.type === 'circle') {
      item.x += dx;
      item.y += dy;
    } else if (item.type === 'arrow' || item.type === 'line') {
      item.x1 += dx;
      item.y1 += dy;
      item.x2 += dx;
      item.y2 += dy;
    } else if (item.type === 'step' || item.type === 'text') {
      item.x += dx;
      item.y += dy;
    } else if (item.type === 'pen' || item.type === 'highlighter') {
      item.points.forEach((p) => {
        p.x += dx;
        p.y += dy;
      });
    }
  }

  // --- 6. Crop Handling ---
  function showCropBox(x, y, w, h) {
    cropBox.style.display = 'block';
    cropBox.style.left = `${x}px`;
    cropBox.style.top = `${y}px`;
    cropBox.style.width = `${w}px`;
    cropBox.style.height = `${h}px`;
    cropDimensionsBadge.textContent = `${Math.round(w)} × ${Math.round(h)} px`;
  }

  btnCropConfirm.addEventListener('click', async () => {
    if (cropRect.w < 10 || cropRect.h < 10) return;

    const compCanvas = getCompositeCanvas();
    const croppedCanvas = document.createElement('canvas');
    croppedCanvas.width = Math.round(cropRect.w);
    croppedCanvas.height = Math.round(cropRect.h);
    const cctx = croppedCanvas.getContext('2d');

    cctx.drawImage(
      compCanvas,
      Math.round(cropRect.x),
      Math.round(cropRect.y),
      croppedCanvas.width,
      croppedCanvas.height,
      0,
      0,
      croppedCanvas.width,
      croppedCanvas.height
    );

    cropBox.style.display = 'none';
    cropActionsBar.style.display = 'none';
    annotations = []; // Baked into new cropped base image
    selectedAnnotationIndex = -1;

    await loadBaseImage(croppedCanvas.toDataURL('image/png'));
    setTool('select');
    showToast('Обрезка применена. Ctrl+Z вернёт как было');
  });

  btnCropCancel.addEventListener('click', () => {
    cropBox.style.display = 'none';
    cropActionsBar.style.display = 'none';
    setTool('select');
  });

  // --- 7. History (Undo / Redo) ---
  function saveHistory() {
    history.push({
      annotations: JSON.parse(JSON.stringify(annotations)),
      baseImageSrc: baseImage ? baseImage.src : null
    });
    // Each entry can hold a full-page data URL, so the stack is capped.
    if (history.length > MAX_HISTORY_STATES) history.shift();
    redoStack = [];
    updateHistoryButtons();
  }

  /**
   * Restores both annotations and the base image, so destructive operations
   * (crop, pixelate) are undoable too.
   */
  async function applyHistoryState(state) {
    annotations = JSON.parse(JSON.stringify(state.annotations));
    selectedAnnotationIndex = -1;

    if (state.baseImageSrc && (!baseImage || baseImage.src !== state.baseImageSrc)) {
      baseImage = await loadImageElement(state.baseImageSrc);
      resizeCanvas(baseImage.naturalWidth, baseImage.naturalHeight);
    }

    redrawAll();
    updateHistoryButtons();
  }

  async function undo() {
    if (history.length <= 1) return;
    redoStack.push(history.pop());
    await applyHistoryState(history[history.length - 1]);
  }

  async function redo() {
    if (redoStack.length === 0) return;
    const next = redoStack.pop();
    history.push(next);
    await applyHistoryState(next);
  }

  function updateHistoryButtons() {
    btnUndo.disabled = history.length <= 1;
    btnRedo.disabled = redoStack.length === 0;
  }

  btnUndo.addEventListener('click', undo);
  btnRedo.addEventListener('click', redo);

  btnDelete.addEventListener('click', () => {
    if (selectedAnnotationIndex !== -1) {
      annotations.splice(selectedAnnotationIndex, 1);
      selectedAnnotationIndex = -1;
      saveHistory();
      redrawAll();
    }
  });

  btnClearAll.addEventListener('click', () => {
    if (annotations.length > 0) {
      annotations = [];
      selectedAnnotationIndex = -1;
      stepNumber = 1;
      saveHistory();
      redrawAll();
    }
  });

  // --- 8. Tool Palette & Properties Selection ---
  function setTool(toolName) {
    activeTool = toolName;
    toolBtns.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tool === toolName);
    });

    overlayCanvas.style.cursor = toolName === 'select' ? 'default' : 'crosshair';
    if (toolName !== 'crop') {
      cropBox.style.display = 'none';
      cropActionsBar.style.display = 'none';
    }

    propFontSizeGroup.style.display = toolName === 'text' ? 'flex' : 'none';
    propFillGroup.style.display = toolName === 'rect' || toolName === 'circle' ? 'flex' : 'none';
  }

  toolBtns.forEach((btn) => {
    btn.addEventListener('click', () => setTool(btn.dataset.tool));
  });

  colorSwatches.forEach((swatch) => {
    swatch.addEventListener('click', () => {
      colorSwatches.forEach((s) => s.classList.remove('active'));
      swatch.classList.add('active');
      currentColor = swatch.dataset.color;
      customColorPicker.value = currentColor;
      if (selectedAnnotationIndex !== -1) {
        annotations[selectedAnnotationIndex].color = currentColor;
        saveHistory();
        redrawAll();
      }
    });
  });

  customColorPicker.addEventListener('input', (e) => {
    colorSwatches.forEach((s) => s.classList.remove('active'));
    currentColor = e.target.value;
    if (selectedAnnotationIndex !== -1) {
      annotations[selectedAnnotationIndex].color = currentColor;
      saveHistory();
      redrawAll();
    }
  });

  selectStrokeWidth.addEventListener('change', (e) => {
    currentStrokeWidth = parseInt(e.target.value, 10);
    if (selectedAnnotationIndex !== -1) {
      annotations[selectedAnnotationIndex].strokeWidth = currentStrokeWidth;
      saveHistory();
      redrawAll();
    }
  });

  selectFontSize.addEventListener('change', (e) => {
    currentFontSize = parseInt(e.target.value, 10);
    if (selectedAnnotationIndex !== -1 && annotations[selectedAnnotationIndex].type === 'text') {
      annotations[selectedAnnotationIndex].fontSize = currentFontSize;
      saveHistory();
      redrawAll();
    }
  });

  checkFill.addEventListener('change', (e) => {
    isFill = e.target.checked;
    if (
      selectedAnnotationIndex !== -1 &&
      (annotations[selectedAnnotationIndex].type === 'rect' ||
        annotations[selectedAnnotationIndex].type === 'circle')
    ) {
      annotations[selectedAnnotationIndex].fill = isFill;
      saveHistory();
      redrawAll();
    }
  });

  // --- 9. Zooming & Viewport ---
  function updateZoom(newZoom) {
    zoom = Math.max(0.1, Math.min(3.0, newZoom));
    canvasContainer.style.transform = `scale(${zoom})`;
    zoomLevelText.textContent = `${Math.round(zoom * 100)}%`;
  }

  function fitToWidth() {
    if (!mainCanvas.width) return;
    const padding = 60;
    const availableW = canvasViewport.clientWidth - padding;
    if (availableW > 0 && mainCanvas.width > 0) {
      const fitZoom = Math.min(1.0, availableW / mainCanvas.width);
      updateZoom(fitZoom);
    }
  }

  btnZoomIn.addEventListener('click', () => updateZoom(zoom + 0.15));
  btnZoomOut.addEventListener('click', () => updateZoom(zoom - 0.15));
  btnZoomFit.addEventListener('click', fitToWidth);

  // Ctrl + MouseWheel zoom
  canvasViewport.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey) {
        e.preventDefault();
        const delta = e.deltaY < 0 ? 0.1 : -0.1;
        updateZoom(zoom + delta);
      }
    },
    { passive: false }
  );

  // --- 10. Export Functions (PNG, JPG, PDF, Clipboard, Print) ---
  function getCompositeCanvas() {
    const compCanvas = document.createElement('canvas');
    compCanvas.width = mainCanvas.width;
    compCanvas.height = mainCanvas.height;
    const ctx = compCanvas.getContext('2d');

    // Draw main image
    ctx.drawImage(mainCanvas, 0, 0);

    // Draw all annotations
    for (let i = 0; i < annotations.length; i++) {
      drawAnnotation(ctx, annotations[i], false);
    }

    return compCanvas;
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('браузер не смог закодировать изображение'))),
        type,
        quality
      );
    });
  }

  function getCleanFilename(ext) {
    return `${sanitizeFilename(inputFilename.value)}.${ext}`;
  }

  async function downloadBlob(blob, filename) {
    let targetPath = filename;
    const subfolder = (settings.downloadSubfolder || '').trim();
    if (subfolder) {
      const clean = subfolder.replace(/^[/\\]+/, '').replace(/[/\\]+$/, '');
      if (clean) targetPath = `${clean}/${filename}`;
    }

    const url = URL.createObjectURL(blob);

    if (chrome?.downloads?.download) {
      chrome.downloads.download(
        {
          url,
          filename: targetPath,
          saveAs: Boolean(settings.saveAsDialog)
        },
        () => {
          if (chrome.runtime.lastError) {
            console.warn('chrome.downloads error, fallback to <a>:', chrome.runtime.lastError.message);
            // fallbackDownload owns the URL from here, including revoking it.
            fallbackDownload(url, filename);
          } else {
            setTimeout(() => URL.revokeObjectURL(url), 5000);
            showToast(`Файл сохранён: ${filename}`);
          }
        }
      );
    } else {
      fallbackDownload(url, filename);
    }
  }

  function fallbackDownload(url, filename) {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    showToast(`Файл сохранён: ${filename}`);
  }

  function requireImage() {
    if (!baseImage) {
      showToast('Сначала нужно получить снимок');
      return false;
    }
    return true;
  }

  async function saveAsPng() {
    if (!requireImage()) return;
    try {
      setExtLabel('png');
      const blob = await canvasToBlob(getCompositeCanvas(), 'image/png');
      await downloadBlob(blob, getCleanFilename('png'));
    } catch (err) {
      showToast('Не удалось сохранить PNG: ' + err.message);
    }
  }

  async function saveAsJpg() {
    if (!requireImage()) return;
    try {
      setExtLabel('jpg');
      const quality = parseFloat(settings.jpegQuality) || 0.92;
      const blob = await canvasToBlob(getCompositeCanvas(), 'image/jpeg', quality);
      await downloadBlob(blob, getCleanFilename('jpg'));
    } catch (err) {
      showToast('Не удалось сохранить JPG: ' + err.message);
    }
  }

  async function saveAsPdf(mode) {
    if (!requireImage()) return;
    const pdfMode = mode || settings.pdfMode || 'single';
    try {
      setExtLabel('pdf');
      const compCanvas = getCompositeCanvas();
      const title = inputFilename.value.trim();
      const quality = parseFloat(settings.jpegQuality) || 0.92;

      let pdfBlob;
      if (pdfMode === 'single') {
        const blob = await canvasToBlob(compCanvas, 'image/jpeg', quality);
        const jpegBytes = new Uint8Array(await blob.arrayBuffer());
        pdfBlob = PdfGenerator.createSinglePagePdf(jpegBytes, compCanvas.width, compCanvas.height, title);
      } else {
        showToast('Генерация страниц А4...');
        pdfBlob = await PdfGenerator.createMultiPageA4Pdf(compCanvas, title, quality);
      }

      await downloadBlob(pdfBlob, getCleanFilename('pdf'));
    } catch (err) {
      showToast('Не удалось собрать PDF: ' + err.message);
    }
  }

  async function copyToClipboard() {
    if (!requireImage()) return;
    try {
      if (!document.hasFocus()) {
        window.focus();
      }
      const blob = await canvasToBlob(getCompositeCanvas(), 'image/png');
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      showToast('✓ Скриншот скопирован в буфер обмена');
    } catch (err) {
      showToast(
        err.name === 'NotAllowedError'
          ? 'Буфер обмена недоступен: кликните по странице редактора и нажмите Ctrl+C'
          : 'Ошибка копирования: ' + err.message
      );
      console.error(err);
    }
  }

  btnSavePng.addEventListener('click', saveAsPng);
  btnSaveJpg.addEventListener('click', saveAsJpg);
  btnCopyClipboard.addEventListener('click', copyToClipboard);
  btnPrint.addEventListener('click', () => window.print());

  btnSavePdf.addEventListener('click', (e) => {
    e.stopPropagation();
    pdfMenu.classList.toggle('show');
  });

  btnPdfSingle.addEventListener('click', () => {
    pdfMenu.classList.remove('show');
    saveAsPdf('single');
  });

  btnPdfA4.addEventListener('click', () => {
    pdfMenu.classList.remove('show');
    saveAsPdf('a4');
  });

  window.addEventListener('click', (e) => {
    if (!e.target.closest('.pdf-dropdown-wrap')) {
      pdfMenu.classList.remove('show');
    }
  });

  btnOpenOptions.addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });

  async function executeDirectAction(action) {
    if (action === 'save-png') await saveAsPng();
    else if (action === 'save-jpg') await saveAsJpg();
    else if (action === 'save-pdf') await saveAsPdf();
    else if (action === 'copy') await copyToClipboard();
    else if (action === 'print') window.print();
  }

  // --- 11. Toast Notifications ---
  let toastTimer = null;
  function showToast(message) {
    if (toastTimer) clearTimeout(toastTimer);
    toastNotice.textContent = message;
    toastNotice.classList.add('show');
    toastTimer = setTimeout(() => {
      toastNotice.classList.remove('show');
    }, 3200);
  }

  // --- 12. Global Keyboard Shortcuts ---
  window.addEventListener('keydown', (e) => {
    // If typing in input or textarea, ignore tool shortcuts
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

    if (e.ctrlKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      const format = settings.defaultFormat || 'png';
      if (format === 'jpg') saveAsJpg();
      else if (format === 'pdf') saveAsPdf();
      else saveAsPng();
    } else if (e.ctrlKey && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      copyToClipboard();
    } else if (e.ctrlKey && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      undo();
    } else if (e.ctrlKey && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      redo();
    } else if (e.ctrlKey) {
      return; // leave other browser shortcuts alone
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (selectedAnnotationIndex !== -1) {
        annotations.splice(selectedAnnotationIndex, 1);
        selectedAnnotationIndex = -1;
        saveHistory();
        redrawAll();
      }
    } else if (e.key === 'Escape') {
      if (cropBox.style.display !== 'none') {
        cropBox.style.display = 'none';
        cropActionsBar.style.display = 'none';
      }
      setTool('select');
    } else {
      const k = e.key.toLowerCase();
      if (k === 'v') setTool('select');
      else if (k === 'c') setTool('crop');
      else if (k === 'a') setTool('arrow');
      else if (k === 'r') setTool('rect');
      else if (k === 'o') setTool('circle');
      else if (k === 'l') setTool('line');
      else if (k === 'p') setTool('pen');
      else if (k === 'h') setTool('highlighter');
      else if (k === 't') setTool('text');
      else if (k === 'b') setTool('blur');
      else if (k === 's') setTool('step');
    }
  });

  // Keep the editor honest if the user changes settings in another tab.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    Object.keys(changes).forEach((key) => {
      if (key in settings) settings[key] = changes[key].newValue;
    });
  });
});
