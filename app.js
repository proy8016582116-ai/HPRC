function getPdfLib() {
    return typeof window.PDFLib !== 'undefined' ? window.PDFLib : null;
  }

  const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));

  let currentMode = '5in1';
  let currentLayout = 'side-by-side';
  let extractScope = 'combined';
  let fiveInOneRotation = 'right';
  let fiveInOneQuality = 'standard';
  let fiveInOnePrintLayout = 'a4-duplex';

  const PRINT_LAYOUT_LABELS = {
    'a4-duplex': 'A4 ডুপ্লেক্স',
    'a4-duplex-flip': 'A4 ডুপ্লেক্স (Flip)',
    'a4-single-grid': 'A4 সিঙ্গেল (৫-ইন-১)'
  };

  // Cached parsed PDFDocument per entry avoids re-parsing bytes on every run
  let fileEntries = []; // { id, file, name, pageCount, pdfDoc }
  let nextFileId = 1;

  // Instant result cache (Preview -> Download in 0ms if settings unchanged)
  let cachedOutput = null; // { key, url, pageCount, sizeBytes, filename }
  let activeDownloadName = 'HPRC.pdf';

  // DOM Elements
  const pdfInput = document.getElementById('pdfInput');
  const folderInput = document.getElementById('folderInput');
  const fileZone = document.getElementById('fileZone');
  const fileInfo = document.getElementById('fileInfo');
  const fileList = document.getElementById('fileList');
  const progressWrap = document.getElementById('progressWrap');
  const progressFill = document.getElementById('progressFill');
  const statusEl = document.getElementById('statusText');
  const previewBtn = document.getElementById('previewBtn');
  const createBtn = document.getElementById('createBtn');

  const layoutModal = document.getElementById('layoutModal');
  const printLayoutBtn = document.getElementById('printLayoutBtn');
  const printLayoutValue = document.getElementById('printLayoutValue');
  const layoutModalCloseBtn = document.getElementById('layoutModalCloseBtn');

  const previewModal = document.getElementById('previewModal');
  const previewScroll = document.getElementById('previewScroll');
  const previewIframe = document.getElementById('previewIframe');
  let activePdfJsDoc = null;
  let renderedPreviewPages = 0;
  const modalMeta = document.getElementById('modalMeta');
  const modalOpenTabBtn = document.getElementById('modalOpenTabBtn');
  const modalDownloadBtn = document.getElementById('modalDownloadBtn');
  const modalCloseBtn = document.getElementById('modalCloseBtn');

  function invalidateCache() {
    if (cachedOutput) {
      // Revoke only if not currently displayed in modal iframe
      if (previewModal.classList.contains('hidden')) {
        URL.revokeObjectURL(cachedOutput.url);
      }
      cachedOutput = null;
    }
  }

  function buildCacheKey() {
    const fileSig = fileEntries.map(e => `${e.id}:${e.pageCount}`).join(',');
    return JSON.stringify({
      fileSig,
      currentMode,
      currentLayout,
      extractScope,
      fiveInOneRotation,
      fiveInOneQuality,
      fiveInOnePrintLayout,
      pps: document.getElementById('pagesPerStudent').value,
      p1: document.getElementById('page1').value,
      p2: document.getElementById('page2').value,
      studentRange: document.getElementById('studentRange').value.trim(),
      cutLine2in1: document.getElementById('cutLine2in1').checked,
      fiveInOneRange: document.getElementById('fiveInOneRange').value.trim(),
      divider5in1: document.getElementById('divider5in1').checked,
      extractInput: document.getElementById('extractInput').value.trim()
    });
  }

  function setProgress(percent) {
    if (percent === null) {
      progressWrap.classList.add('hidden');
      progressFill.style.width = '0%';
    } else {
      progressWrap.classList.remove('hidden');
      progressFill.style.width = `${Math.max(4, Math.min(100, percent))}%`;
    }
  }

  function init() {
    const pps = document.getElementById('pagesPerStudent');
    const frag = document.createDocumentFragment();
    for (let i = 2; i <= 25; i++) {
      const opt = document.createElement('option');
      opt.value = i;
      opt.textContent = i;
      if (i === 6) opt.selected = true;
      frag.appendChild(opt);
    }
    pps.appendChild(frag);
    updatePageDropdowns();

    // General listeners
    document.getElementById('resetBtn').addEventListener('click', resetApp);
    document.getElementById('pagesPerStudent').addEventListener('change', () => { updatePageDropdowns(); invalidateCache(); });
    document.getElementById('page1').addEventListener('change', invalidateCache);
    document.getElementById('page2').addEventListener('change', invalidateCache);
    document.getElementById('swapBtn').addEventListener('click', () => { swapPages(); invalidateCache(); });
    document.getElementById('btnSideBySide').addEventListener('click', () => setLayout('side-by-side'));
    document.getElementById('btnSeparate').addEventListener('click', () => setLayout('separate'));
    document.getElementById('btnExtractCombined').addEventListener('click', () => setExtractScope('combined'));
    document.getElementById('btnExtractPerFile').addEventListener('click', () => setExtractScope('per-file'));
    previewBtn.addEventListener('click', () => processPDF(true));
    createBtn.addEventListener('click', () => processPDF(false));

    ['studentRange', 'fiveInOneRange', 'extractInput'].forEach(id => {
      document.getElementById(id).addEventListener('input', invalidateCache);
    });
    ['cutLine2in1', 'divider5in1'].forEach(id => {
      document.getElementById(id).addEventListener('change', invalidateCache);
    });

    document.querySelectorAll('.mode-btn').forEach(btn => {
      btn.addEventListener('click', () => setMode(btn.dataset.mode));
    });

    document.querySelectorAll('[data-rot]').forEach(btn => {
      btn.addEventListener('click', () => setFiveInOneRotation(btn.dataset.rot));
    });

    document.querySelectorAll('[data-quality]').forEach(btn => {
      btn.addEventListener('click', () => setFiveInOneQuality(btn.dataset.quality));
    });

    // Print layout modal
    printLayoutBtn.addEventListener('click', () => layoutModal.classList.remove('hidden'));
    layoutModalCloseBtn.addEventListener('click', () => layoutModal.classList.add('hidden'));
    layoutModal.addEventListener('click', (e) => {
      if (e.target === layoutModal) layoutModal.classList.add('hidden');
    });
    document.querySelectorAll('[data-print-layout]').forEach(btn => {
      btn.addEventListener('click', () => {
        setFiveInOnePrintLayout(btn.dataset.printLayout);
        layoutModal.classList.add('hidden');
      });
    });

    // File & Folder inputs
    pdfInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length) {
        addFiles(Array.from(e.target.files));
      }
      pdfInput.value = '';
    });

    folderInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length) {
        const pdfs = Array.from(e.target.files)
          .filter(f => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'))
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        if (pdfs.length) {
          addFiles(pdfs);
        } else {
          setStatus('নির্বাচিত ফোল্ডারে কোনো PDF ফাইল পাওয়া যায়নি।', 'error');
        }
      }
      folderInput.value = '';
    });

    // Drag & Drop
    fileZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      fileZone.classList.add('drag-over');
    });
    fileZone.addEventListener('dragleave', () => fileZone.classList.remove('drag-over'));
    fileZone.addEventListener('drop', (e) => {
      e.preventDefault();
      fileZone.classList.remove('drag-over');
      const dropped = Array.from(e.dataTransfer.files || []).filter(
        f => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
      );
      if (dropped.length) {
        addFiles(dropped);
      } else {
        setStatus('শুধুমাত্র PDF ফাইল আপলোড করা যাবে।', 'error');
      }
    });

    // Preview Modal controls
    modalCloseBtn.addEventListener('click', closePreviewModal);
    previewModal.addEventListener('click', (e) => {
      if (e.target === previewModal) closePreviewModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!previewModal.classList.contains('hidden')) closePreviewModal();
        if (!layoutModal.classList.contains('hidden')) layoutModal.classList.add('hidden');
      }
    });
    modalDownloadBtn.addEventListener('click', () => {
      if (!cachedOutput) return;
      triggerDownload(cachedOutput.url, activeDownloadName);
    });

    // Brand photo avatar loader & uploader
    const brandPhotoInput = document.getElementById('brandPhotoInput');
    const brandPhotoImg = document.getElementById('brandPhotoImg');
    const brandPhotoFallback = document.getElementById('brandPhotoFallback');

    function applyBrandPhoto(dataUrl) {
      if (dataUrl) {
        brandPhotoImg.src = dataUrl;
        brandPhotoImg.classList.remove('hidden');
        brandPhotoFallback.classList.add('hidden');
      } else {
        brandPhotoImg.removeAttribute('src');
        brandPhotoImg.classList.add('hidden');
        brandPhotoFallback.classList.remove('hidden');
      }
    }

    try {
      const savedPhoto = localStorage.getItem('hprc_brand_photo');
      if (savedPhoto) applyBrandPhoto(savedPhoto);
    } catch (_) {}

    brandPhotoInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        if (result) {
          applyBrandPhoto(result);
          try {
            localStorage.setItem('hprc_brand_photo', result);
          } catch (_) {}
          setStatus('আপনার ছবি সফলভাবে সেট হয়েছে।', 'success');
        }
      };
      reader.readAsDataURL(file);
      brandPhotoInput.value = '';
    });
  }

  function updatePageDropdowns() {
    const total = parseInt(document.getElementById('pagesPerStudent').value, 10);
    const p1 = document.getElementById('page1');
    const p2 = document.getElementById('page2');
    const oldP1 = parseInt(p1.value, 10) || 2;
    const oldP2 = parseInt(p2.value, 10) || 3;

    p1.innerHTML = '';
    p2.innerHTML = '';

    const f1 = document.createDocumentFragment();
    const f2 = document.createDocumentFragment();
    for (let i = 1; i <= total; i++) {
      f1.appendChild(new Option(i, i, false, i === Math.min(oldP1, total)));
      f2.appendChild(new Option(i, i, false, i === Math.min(oldP2, total)));
    }
    p1.appendChild(f1);
    p2.appendChild(f2);
  }

  function swapPages() {
    const p1 = document.getElementById('page1');
    const p2 = document.getElementById('page2');
    const temp = p1.value;
    p1.value = p2.value;
    p2.value = temp;
  }

  function setMode(mode) {
    currentMode = mode;
    document.querySelectorAll('.mode-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === mode);
    });
    document.getElementById('panel2in1').classList.toggle('hidden', mode !== '2in1');
    document.getElementById('panel5in1').classList.toggle('hidden', mode !== '5in1');
    document.getElementById('panelExtract').classList.toggle('hidden', mode !== 'extract');
    document.getElementById('panelCombine').classList.toggle('hidden', mode !== 'combine');
    invalidateCache();
    clearStatus();
  }

  function setLayout(layout) {
    currentLayout = layout;
    document.getElementById('btnSideBySide').classList.toggle('active', layout === 'side-by-side');
    document.getElementById('btnSeparate').classList.toggle('active', layout === 'separate');
    document.getElementById('cutLine2in1Wrap').classList.toggle('hidden', layout !== 'side-by-side');
    invalidateCache();
  }

  function setFiveInOneRotation(rot) {
    fiveInOneRotation = rot;
    document.querySelectorAll('[data-rot]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.rot === rot);
    });
    invalidateCache();
  }

  function setFiveInOneQuality(qual) {
    fiveInOneQuality = qual;
    document.querySelectorAll('[data-quality]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.quality === qual);
    });
    invalidateCache();
  }

  function setFiveInOnePrintLayout(layout) {
    fiveInOnePrintLayout = layout;
    printLayoutValue.textContent = PRINT_LAYOUT_LABELS[layout] || 'A4 ডুপ্লেক্স';
    document.querySelectorAll('[data-print-layout]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.printLayout === layout);
    });
    invalidateCache();
  }

  function setExtractScope(scope) {
    extractScope = scope;
    document.getElementById('btnExtractCombined').classList.toggle('active', scope === 'combined');
    document.getElementById('btnExtractPerFile').classList.toggle('active', scope === 'per-file');
    document.getElementById('extractHint').textContent = scope === 'combined'
      ? 'একাধিক PDF থাকলে সবগুলো পরপর যুক্ত করে মোট পেজ নম্বর অনুযায়ী এক্সট্র্যাক্ট হবে।'
      : 'একাধিক PDF থাকলে প্রতিটি ফাইল থেকেই উপরের নির্দিষ্ট পেজ নম্বরগুলো বের করে একসাথে যুক্ত করা হবে।';
    invalidateCache();
  }

  // Parallel file loading + cached PDFDocument parsing
  async function addFiles(files) {
    const lib = getPdfLib();
    if (!lib) {
      setStatus('PDF লাইব্রেরি লোড হয়নি। ইন্টারনেট সংযোগ চেক করে পেজটি রিলোড করুন।', 'error');
      return;
    }
    const { PDFDocument } = lib;
    setStatus(`${files.length}টি PDF দ্রুত লোড হচ্ছে...`, 'info');
    setProgress(25);
    await nextFrame();

    const results = await Promise.all(
      files.map(async (file) => {
        try {
          const bytes = await file.arrayBuffer();
          const pdfDoc = await PDFDocument.load(bytes, { updateMetadata: false });
          return {
            ok: true,
            entry: {
              id: nextFileId++,
              file,
              name: file.name,
              pageCount: pdfDoc.getPageCount(),
              pdfDoc
            }
          };
        } catch (err) {
          console.error(err);
          return { ok: false };
        }
      })
    );

    let failedCount = 0;
    for (const r of results) {
      if (r.ok) fileEntries.push(r.entry);
      else failedCount++;
    }

    invalidateCache();
    setProgress(null);
    renderFileList();
    if (failedCount > 0) {
      setStatus(`${failedCount}টি ফাইল পড়া যায়নি (সম্ভবত পাসওয়ার্ড-সুরক্ষিত বা ক্ষতিগ্রস্ত PDF)।`, 'error');
    } else {
      clearStatus();
    }
  }

  function renderFileList() {
    const hasFiles = fileEntries.length > 0;
    previewBtn.disabled = !hasFiles;
    createBtn.disabled = !hasFiles;
    fileList.classList.toggle('hidden', !hasFiles);

    if (!hasFiles) {
      fileInfo.textContent = 'কোনো ফাইল নির্বাচন করা হয়নি। ফাইলগুলো আপনার ডিভাইসেই নিরাপদ থাকে।';
      fileList.innerHTML = '';
      return;
    }

    const totalPages = fileEntries.reduce((sum, item) => sum + item.pageCount, 0);
    fileInfo.textContent = 'আরও PDF যোগ করতে উপরের বাটনে ক্লিক করুন বা ড্রপ করুন।';

    const frag = document.createDocumentFragment();
    fileEntries.forEach((entry, index) => {
      const item = document.createElement('div');
      item.className = 'file-item';

      const meta = document.createElement('div');
      meta.className = 'file-item-meta';

      const nameEl = document.createElement('div');
      nameEl.className = 'file-item-name';
      nameEl.textContent = `${index + 1}. ${entry.name}`;
      nameEl.title = entry.name;

      const pagesEl = document.createElement('div');
      pagesEl.className = 'file-item-pages';
      pagesEl.textContent = `${entry.pageCount} পেজ • ${(entry.file.size / 1024).toFixed(0)} KB`;

      meta.appendChild(nameEl);
      meta.appendChild(pagesEl);

      const actions = document.createElement('div');
      actions.className = 'file-item-actions';

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'mini-btn';
      upBtn.textContent = '↑';
      upBtn.title = 'উপরে তুলুন';
      upBtn.disabled = index === 0;
      upBtn.addEventListener('click', () => moveFile(index, -1));

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'mini-btn';
      downBtn.textContent = '↓';
      downBtn.title = 'নিচে নামান';
      downBtn.disabled = index === fileEntries.length - 1;
      downBtn.addEventListener('click', () => moveFile(index, 1));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'mini-btn remove';
      delBtn.textContent = '✕';
      delBtn.title = 'বাদ দিন';
      delBtn.addEventListener('click', () => removeFile(entry.id));

      actions.appendChild(upBtn);
      actions.appendChild(downBtn);
      actions.appendChild(delBtn);

      item.appendChild(meta);
      item.appendChild(actions);
      frag.appendChild(item);
    });

    const summary = document.createElement('div');
    summary.className = 'total-summary';
    summary.textContent = `মোট ${fileEntries.length}টি ফাইল • সর্বমোট ${totalPages} পেজ`;
    frag.appendChild(summary);

    fileList.innerHTML = '';
    fileList.appendChild(frag);
  }

  function moveFile(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= fileEntries.length) return;
    const temp = fileEntries[index];
    fileEntries[index] = fileEntries[target];
    fileEntries[target] = temp;
    invalidateCache();
    renderFileList();
  }

  function removeFile(id) {
    fileEntries = fileEntries.filter(f => f.id !== id);
    invalidateCache();
    renderFileList();
    clearStatus();
  }

  function setStatus(msg, type = 'info') {
    statusEl.textContent = msg;
    statusEl.className = `status show ${type}`;
  }

  function clearStatus() {
    statusEl.textContent = '';
    statusEl.className = 'status';
  }

  function resetApp() {
    fileEntries = [];
    pdfInput.value = '';
    folderInput.value = '';
    document.getElementById('studentRange').value = '';
    document.getElementById('fiveInOneRange').value = '';
    document.getElementById('extractInput').value = '';
    document.getElementById('cutLine2in1').checked = true;
    document.getElementById('divider5in1').checked = true;
    invalidateCache();
    setProgress(null);
    renderFileList();
    clearStatus();
    setMode('5in1');
    setLayout('side-by-side');
    setFiveInOneRotation('right');
    setFiveInOneQuality('standard');
    setFiveInOnePrintLayout('a4-duplex');
    setExtractScope('combined');
    document.getElementById('pagesPerStudent').value = 6;
    updatePageDropdowns();
    document.getElementById('page1').value = 2;
    document.getElementById('page2').value = 3;
    closePreviewModal();
    layoutModal.classList.add('hidden');
  }

  function parseRangeStrict(rangeStr, maxCount, labelName = 'পেজ') {
    const trimmed = (rangeStr || '').trim();
    if (!trimmed) {
      return {
        numbers: Array.from({ length: maxCount }, (_, i) => i + 1),
        error: null
      };
    }

    if (maxCount <= 0) {
      return { numbers: [], error: `কোনো বৈধ ${labelName} পাওয়া যায়নি।` };
    }

    const result = new Set();
    const invalidTokens = [];
    const outOfBounds = [];

    const parts = trimmed.split(',').map(p => p.trim()).filter(Boolean);
    if (!parts.length) {
      return { numbers: [], error: 'সঠিক রেঞ্জ দিন (যেমন: 1, 3, 5-8)।' };
    }

    for (const part of parts) {
      if (/^\d+$/.test(part)) {
        const num = parseInt(part, 10);
        if (num >= 1 && num <= maxCount) result.add(num);
        else outOfBounds.push(part);
      } else if (/^\d+\s*-\s*\d+$/.test(part)) {
        const [a, b] = part.split('-').map(n => parseInt(n.trim(), 10));
        if (a > b) {
          invalidTokens.push(part);
          continue;
        }
        if (b < 1 || a > maxCount) {
          outOfBounds.push(part);
          continue;
        }
        const start = Math.max(1, a);
        const end = Math.min(maxCount, b);
        for (let i = start; i <= end; i++) result.add(i);
      } else {
        invalidTokens.push(part);
      }
    }

    if (invalidTokens.length > 0) {
      return {
        numbers: [],
        error: `ভুল রেঞ্জ ফরম্যাট: "${invalidTokens.join(', ')}"। সঠিক উদাহরণ: 1, 3, 5-8`
      };
    }

    if (result.size === 0) {
      return {
        numbers: [],
        error: `নির্বাচিত রেঞ্জ (${outOfBounds.join(', ')}) সীমার বাইরে! সর্বোচ্চ বৈধ ${labelName} সংখ্যা: ${maxCount}।`
      };
    }

    return {
      numbers: Array.from(result).sort((a, b) => a - b),
      error: null
    };
  }

  function drawPageFitted(targetPage, emb, boxX, boxY, boxW, boxH, angleDeg, degreesFn) {
    const norm = ((angleDeg % 360) + 360) % 360;
    const isSideways = norm === 90 || norm === 270;
    const scale = isSideways
      ? Math.min(boxW / emb.height, boxH / emb.width)
      : Math.min(boxW / emb.width, boxH / emb.height);

    const w = emb.width * scale;
    const h = emb.height * scale;

    let x, y;
    if (norm === 0) {
      x = boxX + (boxW - w) / 2;
      y = boxY + (boxH - h) / 2;
    } else if (norm === 270) {
      x = boxX + (boxW - h) / 2;
      y = boxY + (boxH + w) / 2;
    } else if (norm === 90) {
      x = boxX + (boxW + h) / 2;
      y = boxY + (boxH - w) / 2;
    } else {
      x = boxX + (boxW + w) / 2;
      y = boxY + (boxH + h) / 2;
    }

    targetPage.drawPage(emb, {
      x,
      y,
      width: w,
      height: h,
      rotate: degreesFn(norm),
    });
  }

  function triggerDownload(url, filename) {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function renderMorePreviewPages(batchSize = 6) {
    if (!activePdfJsDoc) return;
    const oldBtn = document.getElementById('previewMoreBtn');
    if (oldBtn) oldBtn.remove();

    const total = activePdfJsDoc.numPages;
    const start = renderedPreviewPages + 1;
    const end = Math.min(total, renderedPreviewPages + batchSize);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const maxCssWidth = Math.min(previewScroll.clientWidth - 28 || 760, 780);

    for (let pageNum = start; pageNum <= end; pageNum++) {
      const page = await activePdfJsDoc.getPage(pageNum);
      const baseVp = page.getViewport({ scale: 1 });
      const cssScale = Math.min(1.35, maxCssWidth / baseVp.width);
      const viewport = page.getViewport({ scale: cssScale * dpr });

      const card = document.createElement('div');
      card.className = 'preview-page-card';

      const label = document.createElement('div');
      label.className = 'preview-page-label';
      label.innerHTML = `<span>পেজ ${pageNum} / ${total}</span><span>${Math.round(baseVp.width)} × ${Math.round(baseVp.height)} pt</span>`;

      const canvas = document.createElement('canvas');
      canvas.className = 'preview-page-canvas';
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${Math.floor(baseVp.width * cssScale)}px`;
      canvas.style.height = `${Math.floor(baseVp.height * cssScale)}px`;

      card.appendChild(label);
      card.appendChild(canvas);
      previewScroll.appendChild(card);

      const ctx = canvas.getContext('2d', { alpha: false });
      await page.render({ canvasContext: ctx, viewport }).promise;
      renderedPreviewPages = pageNum;
      await nextFrame();
    }

    if (renderedPreviewPages < total) {
      const moreBtn = document.createElement('button');
      moreBtn.id = 'previewMoreBtn';
      moreBtn.type = 'button';
      moreBtn.className = 'preview-more-btn';
      moreBtn.textContent = `আরও পেজ দেখান (${renderedPreviewPages}/${total} দেখানো হয়েছে)`;
      moreBtn.addEventListener('click', () => renderMorePreviewPages(6));
      previewScroll.appendChild(moreBtn);
    }
  }

  async function openPreviewModal(url, pageCount, sizeBytes, filename, pdfBytes) {
    activeDownloadName = filename;
    const sizeKB = sizeBytes / 1024;
    const sizeText = sizeKB >= 1024
      ? `${(sizeKB / 1024).toFixed(2)} MB`
      : `${sizeKB.toFixed(0)} KB`;

    modalMeta.textContent = `${filename} • মোট ${pageCount} পেজ • ${sizeText}`;
    modalOpenTabBtn.href = url;
    previewModal.classList.remove('hidden');

    if (activePdfJsDoc) {
      try { activePdfJsDoc.destroy(); } catch (_) {}
      activePdfJsDoc = null;
    }
    renderedPreviewPages = 0;

    // Render directly onto <canvas> via PDF.js so it works 100% inside Canvas & mobile browsers
    if (typeof window.pdfjsLib !== 'undefined' && pdfBytes) {
      previewIframe.classList.add('hidden');
      previewIframe.src = 'about:blank';
      previewScroll.classList.remove('hidden');
      previewScroll.innerHTML = '<div class="preview-loading">পেজ প্রিভিউ রেন্ডার হচ্ছে...</div>';
      await nextFrame();

      try {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc =
          'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
        try {
          activePdfJsDoc = await window.pdfjsLib.getDocument({
            data: pdfBytes.slice(),
            isEvalSupported: false
          }).promise;
        } catch (_) {
          // Fallback to main-thread rendering if worker is blocked in strict sandbox
          activePdfJsDoc = await window.pdfjsLib.getDocument({
            data: pdfBytes.slice(),
            disableWorker: true,
            isEvalSupported: false
          }).promise;
        }

        previewScroll.innerHTML = '';
        await renderMorePreviewPages(6);
        return;
      } catch (err) {
        console.error('PDF.js preview error:', err);
      }
    }

    // Fallback to native iframe if PDF.js unavailable
    previewScroll.classList.add('hidden');
    previewIframe.classList.remove('hidden');
    previewIframe.src = url;
  }

  function closePreviewModal() {
    previewModal.classList.add('hidden');
    previewIframe.src = 'about:blank';
    previewScroll.innerHTML = '';
    if (activePdfJsDoc) {
      try { activePdfJsDoc.destroy(); } catch (_) {}
      activePdfJsDoc = null;
    }
    renderedPreviewPages = 0;
  }

  async function processPDF(isPreview) {
    if (!fileEntries.length) return;
    const lib = getPdfLib();
    if (!lib) {
      setStatus('PDF লাইব্রেরি লোড হয়নি। ইন্টারনেট সংযোগ চেক করে পেজটি রিলোড করুন।', 'error');
      return;
    }

    // Instant cache hit: Preview -> Create PDF takes 0ms
    const currentKey = buildCacheKey();
    if (cachedOutput && cachedOutput.key === currentKey) {
      if (isPreview) {
        openPreviewModal(cachedOutput.url, cachedOutput.pageCount, cachedOutput.sizeBytes, cachedOutput.filename, cachedOutput.pdfBytes);
        setStatus(`প্রিভিউ তৈরি (${cachedOutput.pageCount} পেজ — ইনস্ট্যান্ট)।`, 'success');
      } else {
        triggerDownload(cachedOutput.url, cachedOutput.filename);
        setStatus(`PDF ডাউনলোড হয়েছে (${cachedOutput.pageCount} পেজ — ইনস্ট্যান্ট)!`, 'success');
      }
      return;
    }

    const { PDFDocument, PageSizes, rgb, degrees } = lib;
    const t0 = performance.now();

    setStatus('দ্রুত PDF প্রসেস করা হচ্ছে...', 'info');
    setProgress(10);
    previewBtn.disabled = true;
    createBtn.disabled = true;
    await nextFrame();

    try {
      const outPdf = await PDFDocument.create();
      const [a4H, a4W] = PageSizes.A4; // A4 Landscape: 841.89 x 595.28
      const totalFiles = fileEntries.length;

      if (currentMode === 'combine') {
        for (let fi = 0; fi < totalFiles; fi++) {
          const srcPdf = fileEntries[fi].pdfDoc;
          const copied = await outPdf.copyPages(srcPdf, srcPdf.getPageIndices());
          for (let k = 0; k < copied.length; k++) outPdf.addPage(copied[k]);
          setProgress(15 + ((fi + 1) / totalFiles) * 65);
          if (fi % 2 === 1) await nextFrame();
        }
      } else if (currentMode === 'extract') {
        const rawRange = document.getElementById('extractInput').value.trim();
        if (!rawRange) {
          setStatus('এক্সট্র্যাক্ট করার জন্য অন্তত একটি পেজ নম্বর বা রেঞ্জ লিখুন (যেমন: 1, 3, 5-8)।', 'error');
          return;
        }

        if (extractScope === 'combined') {
          // Single-pass direct page mapping (no intermediate merged PDF copy!)
          const totalPages = fileEntries.reduce((sum, e) => sum + e.pageCount, 0);
          const parsed = parseRangeStrict(rawRange, totalPages, 'পেজ');
          if (parsed.error) {
            setStatus(parsed.error, 'error');
            return;
          }

          // Group requested pages by source file in exact requested order
          const fileOffsets = [];
          let running = 0;
          for (const e of fileEntries) {
            fileOffsets.push({ start: running + 1, end: running + e.pageCount, entry: e });
            running += e.pageCount;
          }

          const batches = [];
          for (const globalNum of parsed.numbers) {
            const match = fileOffsets.find(f => globalNum >= f.start && globalNum <= f.end);
            if (!match) continue;
            const localIdx = globalNum - match.start;
            const last = batches[batches.length - 1];
            if (last && last.entry === match.entry) {
              last.indices.push(localIdx);
            } else {
              batches.push({ entry: match.entry, indices: [localIdx] });
            }
          }

          for (let bi = 0; bi < batches.length; bi++) {
            const b = batches[bi];
            const copied = await outPdf.copyPages(b.entry.pdfDoc, b.indices);
            for (let k = 0; k < copied.length; k++) outPdf.addPage(copied[k]);
            setProgress(20 + ((bi + 1) / batches.length) * 60);
          }
        } else {
          for (let fi = 0; fi < totalFiles; fi++) {
            const entry = fileEntries[fi];
            const parsed = parseRangeStrict(rawRange, entry.pageCount, 'পেজ');
            if (parsed.error) {
              setStatus(`"${entry.name}" ফাইলে সমস্যা: ${parsed.error}`, 'error');
              return;
            }
            const indices = parsed.numbers.map(p => p - 1);
            const copied = await outPdf.copyPages(entry.pdfDoc, indices);
            for (let k = 0; k < copied.length; k++) outPdf.addPage(copied[k]);
            setProgress(15 + ((fi + 1) / totalFiles) * 65);
          }
        }
      } else if (currentMode === '5in1') {
        // Batched single embedPages() per file -> 5x-10x faster & smaller output!
        const pps = 6;
        const rangeStr = document.getElementById('fiveInOneRange').value;
        const showDivider = document.getElementById('divider5in1').checked;
        const pad = fiveInOneQuality === 'filesize' ? 12 : 8;
        const baseRot65 = fiveInOneRotation === 'right' ? -90
          : fiveInOneRotation === 'left' ? 90
          : 0;
        const backFlipOffset = fiveInOnePrintLayout === 'a4-duplex-flip' ? 180 : 0;
        const dividerColor = rgb(0.55, 0.63, 0.61);

        for (let fi = 0; fi < totalFiles; fi++) {
          const entry = fileEntries[fi];
          const srcPdf = entry.pdfDoc;
          const totalStudents = Math.floor(entry.pageCount / pps);

          if (totalStudents === 0) {
            setStatus(
              `"${entry.name}" ফাইলে মোট ${entry.pageCount} পেজ আছে। 5-in-1 মোডের জন্য প্রতি ছাত্রের কমপক্ষে ৬ পেজ প্রয়োজন।`,
              'error'
            );
            return;
          }

          const parsed = parseRangeStrict(rangeStr, totalStudents, 'ছাত্র');
          if (parsed.error) {
            setStatus(`"${entry.name}" ফাইলে সমস্যা: ${parsed.error}`, 'error');
            return;
          }

          // Collect all needed pages for this file in ONE batch
          const srcPages = srcPdf.getPages();
          const neededPages = [];
          for (const s of parsed.numbers) {
            const baseIdx = (s - 1) * pps;
            neededPages.push(
              srcPages[baseIdx + 1],
              srcPages[baseIdx + 2],
              srcPages[baseIdx + 3],
              srcPages[baseIdx + 4],
              srcPages[baseIdx + 5]
            );
          }

          const embedded = await outPdf.embedPages(neededPages);
          setProgress(25 + ((fi + 0.5) / totalFiles) * 55);
          await nextFrame();

          const count = parsed.numbers.length;
          for (let i = 0; i < count; i++) {
            const o = i * 5;
            const emb2 = embedded[o];
            const emb3 = embedded[o + 1];
            const emb4 = embedded[o + 2];
            const emb5 = embedded[o + 3];
            const emb6 = embedded[o + 4];

            if (fiveInOnePrintLayout === 'a4-single-grid') {
              const sheet = outPdf.addPage([a4W, a4H]);
              const cellW = a4W / 3;
              const cellH = a4H / 2;

              drawPageFitted(sheet, emb2, pad, cellH + pad, cellW - pad * 2, cellH - pad * 2, 0, degrees);
              drawPageFitted(sheet, emb3, cellW + pad, cellH + pad, cellW - pad * 2, cellH - pad * 2, 0, degrees);
              drawPageFitted(sheet, emb4, cellW * 2 + pad, cellH + pad, cellW - pad * 2, cellH - pad * 2, 0, degrees);

              const bottomOffset = (a4W - 2 * cellW) / 2;
              drawPageFitted(sheet, emb6, bottomOffset + pad, pad, cellW - pad * 2, cellH - pad * 2, baseRot65, degrees);
              drawPageFitted(sheet, emb5, bottomOffset + cellW + pad, pad, cellW - pad * 2, cellH - pad * 2, baseRot65, degrees);

              if (showDivider) {
                sheet.drawLine({
                  start: { x: a4W / 2, y: 10 },
                  end: { x: a4W / 2, y: cellH - 10 },
                  thickness: 0.7,
                  color: dividerColor,
                  dashArray: [4, 3],
                });
              }
            } else {
              // Sheet 1 (Front): Left-Top = Page 6, Left-Bottom = Page 5, Right Full = Page 2
              const front = outPdf.addPage([a4W, a4H]);
              const halfW = a4W / 2;
              const halfH = a4H / 2;

              // Top-Left: Page 6
              drawPageFitted(front, emb6, pad, halfH + pad, halfW - pad * 2, halfH - pad * 2, baseRot65, degrees);
              // Bottom-Left: Page 5
              drawPageFitted(front, emb5, pad, pad, halfW - pad * 2, halfH - pad * 2, baseRot65, degrees);
              // Right Full: Page 2 (Upright)
              drawPageFitted(front, emb2, halfW + pad, pad, halfW - pad * 2, a4H - pad * 2, 0, degrees);

              if (showDivider) {
                front.drawLine({
                  start: { x: pad, y: halfH },
                  end: { x: halfW - pad, y: halfH },
                  thickness: 0.75,
                  color: dividerColor,
                });
              }

              // Sheet 2 (Back): Left Full = Page 3, Right Full = Page 4
              const back = outPdf.addPage([a4W, a4H]);
              if (backFlipOffset === 180) {
                // Short-edge flip: rotate entire back side 180° (Page 4 on left, Page 3 on right, both upside-down)
                drawPageFitted(back, emb4, pad, pad, halfW - pad * 2, a4H - pad * 2, 180, degrees);
                drawPageFitted(back, emb3, halfW + pad, pad, halfW - pad * 2, a4H - pad * 2, 180, degrees);
              } else {
                drawPageFitted(back, emb3, pad, pad, halfW - pad * 2, a4H - pad * 2, 0, degrees);
                drawPageFitted(back, emb4, halfW + pad, pad, halfW - pad * 2, a4H - pad * 2, 0, degrees);
              }
            }

            if (i > 0 && i % 40 === 0) await nextFrame();
          }

          setProgress(25 + ((fi + 1) / totalFiles) * 55);
        }
      } else if (currentMode === '2in1') {
        // Batched copyPages / embedPages per file
        const pps = parseInt(document.getElementById('pagesPerStudent').value, 10);
        const p1Num = parseInt(document.getElementById('page1').value, 10);
        const p2Num = parseInt(document.getElementById('page2').value, 10);
        const rangeStr = document.getElementById('studentRange').value;
        const showCutLine = document.getElementById('cutLine2in1').checked;
        const cutColor = rgb(0.6, 0.68, 0.66);

        for (let fi = 0; fi < totalFiles; fi++) {
          const entry = fileEntries[fi];
          const srcPdf = entry.pdfDoc;
          const totalStudents = Math.floor(entry.pageCount / pps);

          if (totalStudents === 0) {
            setStatus(
              `"${entry.name}" ফাইলে মোট ${entry.pageCount} পেজ আছে, যা প্রতি ছাত্রের ${pps} পেজের চেয়ে কম। সঠিক পেজ সংখ্যা বেছে নিন।`,
              'error'
            );
            return;
          }

          const parsed = parseRangeStrict(rangeStr, totalStudents, 'ছাত্র');
          if (parsed.error) {
            setStatus(`"${entry.name}" ফাইলে সমস্যা: ${parsed.error}`, 'error');
            return;
          }

          if (currentLayout === 'separate') {
            const indices = [];
            for (const s of parsed.numbers) {
              const baseIdx = (s - 1) * pps;
              const idx1 = baseIdx + (p1Num - 1);
              const idx2 = baseIdx + (p2Num - 1);
              if (idx1 < entry.pageCount) indices.push(idx1);
              if (idx2 < entry.pageCount) indices.push(idx2);
            }
            const copied = await outPdf.copyPages(srcPdf, indices);
            for (let k = 0; k < copied.length; k++) outPdf.addPage(copied[k]);
          } else {
            const srcPages = srcPdf.getPages();
            const neededPages = [];
            const pairs = [];
            for (const s of parsed.numbers) {
              const baseIdx = (s - 1) * pps;
              const idx1 = baseIdx + (p1Num - 1);
              const idx2 = baseIdx + (p2Num - 1);
              const e1 = idx1 < entry.pageCount ? neededPages.push(srcPages[idx1]) - 1 : -1;
              const e2 = idx2 < entry.pageCount ? neededPages.push(srcPages[idx2]) - 1 : -1;
              pairs.push([e1, e2]);
            }

            const embedded = await outPdf.embedPages(neededPages);
            const halfW = a4W / 2;

            for (let i = 0; i < pairs.length; i++) {
              const [e1, e2] = pairs[i];
              const page = outPdf.addPage([a4W, a4H]);
              if (e1 !== -1) drawPageFitted(page, embedded[e1], 8, 8, halfW - 16, a4H - 16, 0, degrees);
              if (e2 !== -1) drawPageFitted(page, embedded[e2], halfW + 8, 8, halfW - 16, a4H - 16, 0, degrees);
              if (showCutLine) {
                page.drawLine({
                  start: { x: halfW, y: 12 },
                  end: { x: halfW, y: a4H - 12 },
                  thickness: 0.7,
                  color: cutColor,
                  dashArray: [5, 4],
                });
              }
              if (i > 0 && i % 40 === 0) await nextFrame();
            }
          }

          setProgress(20 + ((fi + 1) / totalFiles) * 60);
        }
      }

      if (outPdf.getPageCount() === 0) {
        setStatus('তৈরি করা PDF-এ কোনো পেজ নেই। দয়া করে ফাইল ও রেঞ্জ চেক করুন।', 'error');
        return;
      }

      setProgress(88);
      await nextFrame();

      const saveOptions = currentMode === '5in1'
        ? {
            useObjectStreams: fiveInOneQuality !== 'best',
            updateFieldAppearances: false,
            objectsPerTick: fiveInOneQuality === 'filesize' ? 150 : 100,
          }
        : {
            useObjectStreams: true,
            updateFieldAppearances: false,
          };

      const pdfBytes = await outPdf.save(saveOptions);
      const blob = new Blob([pdfBytes], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const filename = `HPRC-${currentMode}.pdf`;
      const elapsed = ((performance.now() - t0) / 1000).toFixed(2);

      invalidateCache();
      cachedOutput = {
        key: currentKey,
        url,
        pageCount: outPdf.getPageCount(),
        sizeBytes: blob.size,
        filename,
        pdfBytes
      };

      setProgress(100);
      if (isPreview) {
        openPreviewModal(url, cachedOutput.pageCount, cachedOutput.sizeBytes, filename, pdfBytes);
        setStatus(`প্রিভিউ তৈরি হয়েছে (${cachedOutput.pageCount} পেজ • ${elapsed} সেকেন্ড)।`, 'success');
      } else {
        triggerDownload(url, filename);
        setStatus(`PDF তৈরি ও ডাউনলোড হয়েছে (${cachedOutput.pageCount} পেজ • ${elapsed} সেকেন্ড)!`, 'success');
      }
    } catch (err) {
      console.error(err);
      setStatus('PDF প্রসেস করতে সমস্যা হয়েছে। দয়া করে ফাইল ও পেজ সেটিংস চেক করুন।', 'error');
    } finally {
      setTimeout(() => setProgress(null), 400);
      const hasFiles = fileEntries.length > 0;
      previewBtn.disabled = !hasFiles;
      createBtn.disabled = !hasFiles;
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

// Register Service Worker for offline PWA support on GitHub Pages
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
