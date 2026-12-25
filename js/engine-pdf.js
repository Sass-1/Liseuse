// Moteur PDF (pdf.js 3.11 « legacy », compatible iOS 15+).
// Modes : défilement continu ou page par page. Recadrage automatique des marges blanches.
const base = (p) => new URL(p, import.meta.url).href;

let pdfjsPromise = null;
export function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = loadScript(base('../vendor/pdfjs/pdf.min.js'), () => window.pdfjsLib)
      .then((lib) => {
        lib.GlobalWorkerOptions.workerSrc = base('../vendor/pdfjs/pdf.worker.min.js');
        return lib;
      })
      .catch((e) => { pdfjsPromise = null; throw e; });
  }
  return pdfjsPromise;
}

export function loadScript(src, getGlobal) {
  return new Promise((resolve, reject) => {
    if (getGlobal()) return resolve(getGlobal());
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => (getGlobal() ? resolve(getGlobal()) : reject(new Error('Script incomplet : ' + src)));
    s.onerror = () => reject(new Error('Chargement impossible : ' + src));
    document.head.appendChild(s);
  });
}

const DOC_OPTS = {
  isEvalSupported: false,
  cMapUrl: base('../vendor/pdfjs/cmaps/'),
  cMapPacked: true,
  standardFontDataUrl: base('../vendor/pdfjs/standard_fonts/'),
};
const MAX_CANVAS_PIXELS = 12_000_000; // mode page : limite mémoire d'un canvas sur iPhone
const MAX_SLOT_PIXELS = 5_000_000;    // mode défilement : plusieurs pages en mémoire, on reste sobre
const TOP_BAR = 64;                   // hauteur de la barre de titre (px)
const FULL = { x0: 0, y0: 0, x1: 1, y1: 1 };

export class PdfEngine {
  constructor(host, book) {
    this.host = host;
    this.book = book;
    this.stage = host.stage;
    this.pageEl = host.pageEl;
    this.listEl = document.createElement('div');
    this.listEl.className = 'r-list';
    this.stage.appendChild(this.listEl);
    this.pdf = null;
    this.page = 1;
    this.pages = 1;
    this.pos = 0;
    this.zoom = 1;
    this.seq = 0;
    this.task = null;
    this.crop = null;
    this.cropOn = localStorage.getItem('l27.crop') !== 'off';
    this.ratios = [];
    this.visible = new Set();
    this.queued = new Set();
    this.rendered = new Map();
    this.observer = null;
    this.handlers = [];
    this.bind();
  }

  on(el, type, fn, opts) {
    el.addEventListener(type, fn, opts);
    this.handlers.push(() => el.removeEventListener(type, fn, opts));
  }

  bind() {
    // Mode page : tap à gauche/droite pour tourner ; ailleurs (et en défilement) : menus
    this.on(this.stage, 'click', (e) => {
      if (!this.pdf) return;
      if (this.host.mode === 'scroll') return this.host.onTap('center');
      const x = e.clientX / window.innerWidth;
      this.host.onTap(x < 0.3 ? 'left' : x > 0.7 ? 'right' : 'center');
    });
    let sx = 0, sy = 0;
    this.on(this.stage, 'touchstart', (e) => {
      this.host.activity();
      sx = e.touches[0].clientX;
      sy = e.touches[0].clientY;
    }, { passive: true });
    this.on(this.stage, 'touchend', (e) => {
      if (this.host.mode !== 'pages' || this.zoom > 1 || !this.pdf) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - sx, dy = t.clientY - sy;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) (dx < 0 ? this.next() : this.prev());
    }, { passive: true });
    let raf = 0;
    this.on(this.stage, 'scroll', () => {
      this.host.activity();
      if (this.host.mode !== 'scroll' || !this.pdf || raf) return;
      raf = requestAnimationFrame(() => { raf = 0; this.onScroll(); });
    }, { passive: true });
  }

  async open(data, start = {}) {
    const lib = await loadPdfjs();
    this.pdf = await lib.getDocument({ data: new Uint8Array(data.slice(0)), ...DOC_OPTS }).promise;
    this.pages = this.pdf.numPages;
    this.page = Math.min(Math.max(1, start.page || 1), this.pages);
    this.pos = start.pos || 0;
    this.crop = (await this.host.meta.get('crop:' + this.book.id).catch(() => null)) || null;
    await this.startMode();
    this.report();
    if (!this.crop) this.detectCrop(); // en arrière-plan, la première fois seulement
  }

  destroy() {
    this.stopMode();
    this.handlers.forEach((off) => off());
    this.listEl.remove();
    if (this.pdf) { this.pdf.destroy(); this.pdf = null; }
  }

  // ---- Recadrage des marges ----
  activeCrop() {
    return this.cropOn && this.crop && this.crop !== 'none' ? this.crop : FULL;
  }

  /** Repère la zone imprimée sur quelques pages, et en déduit un recadrage commun à tout le livre. */
  async detectCrop() {
    const pdf = this.pdf;
    const n = this.pages;
    const sample = new Set();
    if (n <= 3) for (let p = 1; p <= n; p++) sample.add(p);
    else for (let k = 0; k < 8; k++) sample.add(2 + Math.round((k * (n - 2)) / 7));
    let box = null;
    for (const p of sample) {
      if (this.pdf !== pdf) return;
      try {
        const b = await inkBox(await pdf.getPage(p));
        if (b) box = box ? { x0: Math.min(box.x0, b.x0), y0: Math.min(box.y0, b.y0), x1: Math.max(box.x1, b.x1), y1: Math.max(box.y1, b.y1) } : b;
      } catch { /* page illisible : ignorée */ }
    }
    if (this.pdf !== pdf) return;
    let crop = 'none';
    if (box) {
      const pad = 0.025;
      const c = { x0: Math.max(0, box.x0 - pad), y0: Math.max(0, box.y0 - pad), x1: Math.min(1, box.x1 + pad), y1: Math.min(1, box.y1 + pad) };
      const w = c.x1 - c.x0;
      // Utile seulement si on gagne de la place, et sans couper n'importe quoi
      if (w < 0.94 && w > 0.45 && c.y1 - c.y0 > 0.45) crop = c;
    }
    this.crop = crop;
    this.host.meta.set('crop:' + this.book.id, crop).catch(() => {});
    if (crop !== 'none' && this.cropOn) this.relayout();
  }

  // ---- Modes ----
  async startMode() {
    if (this.host.mode === 'scroll') await this.buildScroll();
    else await this.renderPage(true);
  }

  stopMode() {
    this.seq++;
    if (this.task) { this.task.cancel(); this.task = null; }
    this.releasePage();
    this.destroyScroll();
  }

  async setMode() {
    this.stopMode();
    this.zoom = 1;
    await this.startMode();
    this.report();
  }

  setTheme() { /* les thèmes sont appliqués en CSS sur les pages */ }

  resize() {
    if (this.host.mode === 'scroll') this.relayout();
    else this.renderPage(false);
  }

  relayout() {
    if (!this.pdf) return;
    if (this.host.mode === 'pages') { this.renderPage(false); return; }
    const keepPage = this.page, keepPos = this.pos;
    this.seq++;
    for (const n of [...this.rendered.keys()]) this.releaseSlot(n);
    this.layoutSlots();
    this.scrollToPage(keepPage, keepPos);
    for (const n of this.visible) this.queue(n);
  }

  // ---- Mode page ----
  async renderPage(resetScroll = false) {
    if (!this.pdf || this.host.mode !== 'pages') return;
    const seq = ++this.seq;
    if (this.task) { this.task.cancel(); this.task = null; }
    const page = await this.pdf.getPage(this.page);
    if (seq !== this.seq) return;

    const prevW = this.stage.scrollWidth, prevH = this.stage.scrollHeight;
    const relX = prevW ? (this.stage.scrollLeft + this.stage.clientWidth / 2) / prevW : 0.5;
    const relY = prevH ? (this.stage.scrollTop + this.stage.clientHeight / 2) / prevH : 0;

    const { canvas, task } = drawPage(page, this.stage.clientWidth * this.zoom, this.activeCrop(), MAX_CANVAS_PIXELS, 3);
    this.task = task;
    try {
      await task.promise;
    } catch (e) {
      canvas.width = canvas.height = 0;
      if (e?.name === 'RenderingCancelledException') return;
      throw e;
    } finally {
      if (seq === this.seq) this.task = null;
    }
    if (seq !== this.seq) { canvas.width = canvas.height = 0; return; }
    this.releasePage();
    this.pageEl.appendChild(canvas);
    if (resetScroll) this.stage.scrollTo(0, 0);
    else {
      this.stage.scrollLeft = relX * this.stage.scrollWidth - this.stage.clientWidth / 2;
      this.stage.scrollTop = relY * this.stage.scrollHeight - this.stage.clientHeight / 2;
    }
  }

  releasePage() {
    for (const c of this.pageEl.querySelectorAll('canvas')) { c.width = c.height = 0; c.remove(); }
  }

  // ---- Mode défilement ----
  async buildScroll() {
    const first = await this.pdf.getPage(1);
    const unit = first.getViewport({ scale: 1 });
    this.ratios = new Array(this.pages + 1).fill(this.ratioOf(unit));
    const frag = document.createDocumentFragment();
    for (let n = 1; n <= this.pages; n++) {
      const slot = document.createElement('div');
      slot.className = 'r-slot';
      slot.dataset.page = n;
      frag.appendChild(slot);
    }
    this.listEl.replaceChildren(frag);
    this.layoutSlots();
    this.observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const n = Number(e.target.dataset.page);
        if (e.isIntersecting) { this.visible.add(n); this.queue(n); }
        else { this.visible.delete(n); this.queued.delete(n); this.releaseSlot(n); }
      }
    }, { root: this.stage, rootMargin: '120% 0px' });
    for (const slot of this.listEl.children) this.observer.observe(slot);
    this.scrollToPage(this.page, this.pos);
  }

  destroyScroll() {
    if (this.observer) { this.observer.disconnect(); this.observer = null; }
    for (const n of [...this.rendered.keys()]) this.releaseSlot(n);
    this.visible.clear();
    this.queued.clear();
    this.listEl.replaceChildren();
  }

  ratioOf(unit) {
    const c = this.activeCrop();
    return ((c.y1 - c.y0) * unit.height) / ((c.x1 - c.x0) * unit.width);
  }

  slotWidth() { return Math.floor(this.stage.clientWidth * this.zoom); }
  slot(n) { return this.listEl.children[n - 1] || null; }
  refY() { return this.stage.clientHeight * 0.33; }

  layoutSlots() {
    const w = this.slotWidth();
    for (const slot of this.listEl.children) {
      slot.style.width = w + 'px';
      slot.style.height = Math.round(w * this.ratios[Number(slot.dataset.page)]) + 'px';
    }
  }

  scrollToPage(n, pos = 0) {
    const s = this.slot(n);
    if (!s) return;
    this.stage.scrollTop = pos > 0
      ? s.offsetTop + pos * s.offsetHeight - this.refY()
      : Math.max(0, s.offsetTop - TOP_BAR);
    this.onScroll();
  }

  onScroll() {
    if (!this.listEl.children.length) return;
    const y = this.stage.scrollTop + this.refY();
    let lo = 1, hi = this.pages;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.slot(mid).offsetTop <= y) lo = mid; else hi = mid - 1;
    }
    const s = this.slot(lo);
    this.page = lo;
    this.pos = Math.min(1, Math.max(0, (y - s.offsetTop) / s.offsetHeight));
    this.report();
  }

  queue(n) {
    if (this.rendered.has(n) || this.queued.has(n)) return;
    this.queued.add(n);
    this.pump();
  }

  async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queued.size && this.pdf) {
        let best = null;
        for (const n of this.queued) if (best === null || Math.abs(n - this.page) < Math.abs(best - this.page)) best = n;
        this.queued.delete(best);
        if (this.visible.has(best) && !this.rendered.has(best)) {
          try { await this.renderSlot(best); } catch (e) { console.warn('page', best, e); }
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  async renderSlot(n) {
    const seq = this.seq;
    const page = await this.pdf.getPage(n);
    if (seq !== this.seq || !this.visible.has(n)) return;
    this.updateRatio(n, this.ratioOf(page.getViewport({ scale: 1 })));
    const { canvas, task } = drawPage(page, this.slotWidth(), this.activeCrop(), MAX_SLOT_PIXELS, 2);
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    try {
      await task.promise;
    } catch (e) {
      canvas.width = canvas.height = 0;
      if (e?.name === 'RenderingCancelledException') return;
      throw e;
    }
    if (seq !== this.seq || !this.visible.has(n)) { canvas.width = canvas.height = 0; return; }
    const slot = this.slot(n);
    slot.replaceChildren(canvas);
    slot.classList.add('ready');
    this.rendered.set(n, canvas);
  }

  updateRatio(n, ratio) {
    if (Math.abs(ratio - this.ratios[n]) < 0.01) return;
    this.ratios[n] = ratio;
    const slot = this.slot(n);
    const oldH = slot.offsetHeight;
    const newH = Math.round(this.slotWidth() * ratio);
    const above = slot.offsetTop + oldH <= this.stage.scrollTop;
    slot.style.height = newH + 'px';
    if (above) this.stage.scrollTop += newH - oldH;
  }

  releaseSlot(n) {
    const c = this.rendered.get(n);
    if (!c) return;
    c.width = c.height = 0;
    c.remove();
    this.slot(n)?.classList.remove('ready');
    this.rendered.delete(n);
  }

  // ---- Navigation ----
  report() {
    this.host.onLocation({
      kind: 'pdf',
      page: this.page,
      pages: this.pages,
      percent: this.page / this.pages,
      pos: this.host.mode === 'scroll' ? Math.round(this.pos * 1000) / 1000 : 0,
      loc: this.page,
      label: `Page ${this.page}`,
    });
  }

  goTo(n, pos = 0) {
    if (!this.pdf) return;
    n = Math.min(Math.max(1, n), this.pages);
    this.host.activity();
    if (this.host.mode === 'scroll') { this.scrollToPage(n, pos); return; }
    if (n === this.page) return;
    this.page = n;
    this.pos = 0;
    this.renderPage(true);
    this.report();
  }

  next() { this.goTo(this.page + 1); }
  prev() { this.goTo(this.page - 1); }
  atEnd() { return this.page === this.pages; }

  canZoomIn() { return this.zoom < 4; }
  canZoomOut() { return this.zoom > 1; }
  zoomIn() { this.setZoom(this.zoom * 1.25); }
  zoomOut() { this.setZoom(this.zoom / 1.25); }
  setZoom(z) {
    this.zoom = Math.min(4, Math.max(1, z));
    if (Math.abs(this.zoom - 1) < 0.05) this.zoom = 1;
    this.relayout();
  }

  sliderInfo() { return { max: this.pages, value: this.page }; }
  sliderGo(v) { this.goTo(v); }

  // ---- Sommaire et marque-pages ----
  async toc() {
    const outline = await this.pdf.getOutline().catch(() => null);
    const out = [];
    const walk = (items, depth) => {
      for (const it of items || []) {
        out.push({ label: (it.title || '').trim() || 'Sans titre', depth, ref: it.dest });
        if (depth < 3) walk(it.items, depth + 1);
      }
    };
    walk(outline, 0);
    return out;
  }

  async goToToc(item) {
    try {
      const dest = typeof item.ref === 'string' ? await this.pdf.getDestination(item.ref) : item.ref;
      if (!dest) return;
      const ref = dest[0];
      const index = typeof ref === 'number' ? ref : await this.pdf.getPageIndex(ref);
      this.goTo(index + 1);
    } catch (e) { console.warn('sommaire', e); }
  }

  bookmarkData(loc) {
    return { page: loc.page, pos: loc.pos || 0, percent: loc.percent, label: `Page ${loc.page}` };
  }

  sameSpot(bm, loc) { return bm.page === loc.page; }
  goToBookmark(bm) { this.goTo(bm.page, bm.pos || 0); }

  // ---- Réglages d'affichage propres au PDF ----
  panelHtml(seg) {
    const note = this.crop === 'none' ? '<p class="muted small">Ce PDF n’a pas de grandes marges à recadrer.</p>' : '';
    return `<div class="field"><span>Marges blanches</span>${seg('crop', [['on', 'Recadrées'], ['off', 'Originales']], this.cropOn ? 'on' : 'off')}${note}</div>`;
  }

  async panelAction(key, value) {
    if (key !== 'crop') return;
    this.cropOn = value === 'on';
    localStorage.setItem('l27.crop', value);
    if (this.host.mode === 'scroll') {
      const first = await this.pdf.getPage(1);
      this.ratios.fill(this.ratioOf(first.getViewport({ scale: 1 })));
    }
    this.relayout();
  }

  async cover() {
    const page = await this.pdf.getPage(1);
    const { canvas, task } = drawPage(page, 240, FULL, 400_000, 1);
    await task.promise;
    const url = canvas.toDataURL('image/jpeg', 0.72);
    canvas.width = canvas.height = 0;
    return url;
  }
}

/** Dessine une page à une largeur donnée, en ne gardant que la zone « crop » (fractions 0–1). */
function drawPage(page, cssWidth, crop, maxPixels, maxDpr) {
  const unit = page.getViewport({ scale: 1 });
  const scale = cssWidth / ((crop.x1 - crop.x0) * unit.width);
  const vp = page.getViewport({ scale });
  const w = (crop.x1 - crop.x0) * vp.width;
  const h = (crop.y1 - crop.y0) * vp.height;
  let dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
  if (w * h * dpr * dpr > maxPixels) dpr = Math.sqrt(maxPixels / (w * h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(w * dpr);
  canvas.height = Math.floor(h * dpr);
  canvas.style.width = Math.floor(w) + 'px';
  canvas.style.height = Math.floor(h) + 'px';
  const task = page.render({
    canvasContext: canvas.getContext('2d'),
    viewport: vp,
    transform: [dpr, 0, 0, dpr, -crop.x0 * vp.width * dpr, -crop.y0 * vp.height * dpr],
  });
  return { canvas, task };
}

/** Zone contenant de l'encre sur une page (fractions 0–1), à partir d'un rendu miniature. */
async function inkBox(page) {
  const unit = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: 140 / unit.width });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(vp.width);
  canvas.height = Math.ceil(vp.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (data[i] + data[i + 1] + data[i + 2] < 690) { // pixel nettement plus foncé que le blanc
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  canvas.width = canvas.height = 0;
  if (x1 < 0) return null;
  return { x0: x0 / width, y0: y0 / height, x1: (x1 + 1) / width, y1: (y1 + 1) / height };
}
