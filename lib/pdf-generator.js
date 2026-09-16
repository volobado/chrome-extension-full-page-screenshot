/**
 * Screenshotilka - Pure JS Zero-Dependency PDF Generator
 * Creates valid PDF 1.4 documents from image data (single page or multi-page A4).
 */

class PdfGenerator {
  /**
   * Helper: create a single-page PDF where the page size exactly fits the image.
   * @param {Uint8Array} jpegBytes 
   * @param {number} imgWidthPx 
   * @param {number} imgHeightPx 
   * @param {string} title 
   * @returns {Blob}
   */
  static createSinglePagePdf(jpegBytes, imgWidthPx, imgHeightPx, title = 'Screenshot') {
    const ptW = (imgWidthPx * 72) / 96;
    const ptH = (imgHeightPx * 72) / 96;

    const chunks = [];
    const offsets = [];
    let byteCount = 0;

    function write(data) {
      if (typeof data === 'string') {
        const enc = new TextEncoder();
        const buf = enc.encode(data);
        chunks.push(buf);
        byteCount += buf.length;
      } else if (data instanceof Uint8Array) {
        chunks.push(data);
        byteCount += data.length;
      }
    }

    function startObj(num) {
      offsets[num] = byteCount;
      write(num + ' 0 obj\n');
    }

    function endObj() {
      write('\nendobj\n');
    }

    // PDF Header. The binary marker must be raw bytes: passing it as a string
    // would be re-encoded as multi-byte UTF-8 and stop marking the file binary.
    write('%PDF-1.4\n');
    write(PdfGenerator.BINARY_MARKER);

    // 1: Catalog
    startObj(1);
    write('<< /Type /Catalog /Pages 2 0 R >>');
    endObj();

    // 2: Pages
    startObj(2);
    write('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
    endObj();

    // 3: Page
    startObj(3);
    write(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' +
        ptW.toFixed(2) +
        ' ' +
        ptH.toFixed(2) +
        '] /Contents 4 0 R /Resources << /XObject << /Im1 5 0 R >> >> >>'
    );
    endObj();

    // 4: Content Stream
    const contentStream =
      'q\n' +
      ptW.toFixed(2) +
      ' 0 0 ' +
      ptH.toFixed(2) +
      ' 0 0 cm\n/Im1 Do\nQ\n';
    startObj(4);
    const enc = new TextEncoder();
    const streamLen = enc.encode(contentStream).length;
    write('<< /Length ' + streamLen + ' >>\nstream\n' + contentStream + 'endstream');
    endObj();

    // 5: Image XObject
    startObj(5);
    write(
      '<< /Type /XObject /Subtype /Image /Width ' +
        imgWidthPx +
        ' /Height ' +
        imgHeightPx +
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' +
        jpegBytes.length +
        ' >>\nstream\n'
    );
    write(jpegBytes);
    write('\nendstream');
    endObj();

    // 6: Info
    startObj(6);
    const safeTitle = (title || 'Screenshot').replace(/[()\\]/g, '');
    write('<< /Title (' + safeTitle + ') /Producer (Screenshotilka) /CreationDate (D:' + this.getPdfDate() + ') >>');
    endObj();

    // Cross-reference table
    const xrefOffset = byteCount;
    write('xref\n0 7\n0000000000 65535 f \n');
    for (let i = 1; i <= 6; i++) {
      const offsetStr = String(offsets[i]).padStart(10, '0');
      write(offsetStr + ' 00000 n \n');
    }

    // Trailer
    write('trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n' + xrefOffset + '\n%%EOF\n');

    return new Blob(chunks, { type: 'application/pdf' });
  }

  /**
   * Helper: create a multi-page A4 PDF by slicing a tall canvas into standard A4 pages.
   * @param {HTMLCanvasElement} canvas 
   * @param {string} title 
   * @returns {Promise<Blob>}
   */
  static async createMultiPageA4Pdf(canvas, title = 'Screenshot', quality = 0.92) {
    // A4 dimensions in pt: 595.28 x 841.89
    const a4W = 595.28;
    const a4H = 841.89;
    const margin = 20; // pt margin
    const contentW = a4W - margin * 2;
    const contentH = a4H - margin * 2;

    const scale = contentW / ((canvas.width * 72) / 96);
    const sliceHeightPx = Math.floor((contentH / scale) * (96 / 72));

    const totalSlices = Math.ceil(canvas.height / sliceHeightPx);
    const slices = [];

    for (let i = 0; i < totalSlices; i++) {
      const sy = i * sliceHeightPx;
      const sh = Math.min(sliceHeightPx, canvas.height - sy);

      const sliceCanvas = document.createElement('canvas');
      sliceCanvas.width = canvas.width;
      sliceCanvas.height = sh;
      const ctx = sliceCanvas.getContext('2d');
      ctx.drawImage(canvas, 0, sy, canvas.width, sh, 0, 0, canvas.width, sh);

      const blob = await new Promise((resolve, reject) =>
        sliceCanvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('страница PDF не закодировалась'))),
          'image/jpeg',
          quality
        )
      );
      const arrayBuffer = await blob.arrayBuffer();
      const jpegBytes = new Uint8Array(arrayBuffer);

      const renderedH = ((sh * 72) / 96) * scale;
      slices.push({
        jpegBytes,
        w: canvas.width,
        h: sh,
        renderedW: contentW,
        renderedH: renderedH,
        pageIndex: i + 1,
        total: totalSlices
      });
    }

    // Build PDF with N pages
    const chunks = [];
    const offsets = [];
    let byteCount = 0;

    function write(data) {
      if (typeof data === 'string') {
        const enc = new TextEncoder();
        const buf = enc.encode(data);
        chunks.push(buf);
        byteCount += buf.length;
      } else if (data instanceof Uint8Array) {
        chunks.push(data);
        byteCount += data.length;
      }
    }

    function startObj(num) {
      offsets[num] = byteCount;
      write(num + ' 0 obj\n');
    }

    function endObj() {
      write('\nendobj\n');
    }

    write('%PDF-1.4\n');
    write(PdfGenerator.BINARY_MARKER);

    // 1: Catalog
    startObj(1);
    write('<< /Type /Catalog /Pages 2 0 R >>');
    endObj();

    // Calculate object numbers:
    // Pages obj = 2
    // Kids: Page 1, Page 2...
    // For each page i (from 1 to N):
    //   pageObjNum = 2 + (i - 1)*3 + 1
    //   contentObjNum = pageObjNum + 1
    //   imageObjNum = pageObjNum + 2
    // After pages: Info obj

    const pageCount = slices.length;
    const pageObjNums = [];
    for (let i = 0; i < pageCount; i++) {
      pageObjNums.push(3 + i * 3);
    }

    // 2: Pages
    startObj(2);
    write('<< /Type /Pages /Kids [' + pageObjNums.map((n) => n + ' 0 R').join(' ') + '] /Count ' + pageCount + ' >>');
    endObj();

    for (let i = 0; i < pageCount; i++) {
      const slice = slices[i];
      const pageObjNum = 3 + i * 3;
      const contentObjNum = pageObjNum + 1;
      const imgObjNum = pageObjNum + 2;

      // Page
      startObj(pageObjNum);
      write(
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' +
          a4W.toFixed(2) +
          ' ' +
          a4H.toFixed(2) +
          '] /Contents ' +
          contentObjNum +
          ' 0 R /Resources << /XObject << /Im' +
          (i + 1) +
          ' ' +
          imgObjNum +
          ' 0 R >> >> >>'
      );
      endObj();

      // Content stream
      const posX = margin;
      const posY = a4H - margin - slice.renderedH;
      const contentStream =
        'q\n' +
        slice.renderedW.toFixed(2) +
        ' 0 0 ' +
        slice.renderedH.toFixed(2) +
        ' ' +
        posX.toFixed(2) +
        ' ' +
        posY.toFixed(2) +
        ' cm\n/Im' +
        (i + 1) +
        ' Do\nQ\n';

      startObj(contentObjNum);
      const enc = new TextEncoder();
      write('<< /Length ' + enc.encode(contentStream).length + ' >>\nstream\n' + contentStream + 'endstream');
      endObj();

      // Image XObject
      startObj(imgObjNum);
      write(
        '<< /Type /XObject /Subtype /Image /Width ' +
          slice.w +
          ' /Height ' +
          slice.h +
          ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' +
          slice.jpegBytes.length +
          ' >>\nstream\n'
      );
      write(slice.jpegBytes);
      write('\nendstream');
      endObj();
    }

    const infoObjNum = 3 + pageCount * 3;
    startObj(infoObjNum);
    const safeTitle = (title || 'Screenshot').replace(/[()\\]/g, '');
    write('<< /Title (' + safeTitle + ') /Producer (Screenshotilka) /CreationDate (D:' + this.getPdfDate() + ') >>');
    endObj();

    // xref
    const totalObjs = infoObjNum;
    const xrefOffset = byteCount;
    write('xref\n0 ' + (totalObjs + 1) + '\n0000000000 65535 f \n');
    for (let i = 1; i <= totalObjs; i++) {
      const offsetStr = String(offsets[i]).padStart(10, '0');
      write(offsetStr + ' 00000 n \n');
    }

    write('trailer\n<< /Size ' + (totalObjs + 1) + ' /Root 1 0 R /Info ' + infoObjNum + ' 0 R >>\nstartxref\n' + xrefOffset + '\n%%EOF\n');

    return new Blob(chunks, { type: 'application/pdf' });
  }

  /** "%" + four high bytes + newline, as required for binary PDF files. */
  static get BINARY_MARKER() {
    return new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]);
  }

  static getPdfDate() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return (
      d.getFullYear() +
      pad(d.getMonth() + 1) +
      pad(d.getDate()) +
      pad(d.getHours()) +
      pad(d.getMinutes()) +
      pad(d.getSeconds())
    );
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = PdfGenerator;
}
