// Liseuse PDF — deux modes :
//  • « scroll » : défilement vertical continu (par défaut)
//  • « pages »  : une page à la fois (tap à gauche/droite ou balayage)
// pdf.js 3.11 (version « legacy ») : compatible avec les anciens iPhone (iOS 15+).
// Il n'est chargé qu'à l'ouverture d'un livre, pour que l'app démarre toujours.
const base = (p) => new URL(p, import.meta.url).href;
let pdfjsPromise = null;
export function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = new Promise((resolve, reject) => {
      const done = () => {
        const lib = window.pdfjsLib;
        if (!lib) return reject(new Error('pdf.js introuvable'));
        lib.GlobalWorkerOptions.workerSrc = base('../vendor/pdfjs/pdf.worker.min.js');
        resolve(lib);
      };
      if (window.pdfjsLib) return done();
      const s = document.createElement('script');
      s.src = base('../vendor/pdfjs/pdf.min.js');
      s.onload = done;
      s.onerror = () => { pdfjsPromise = null; reject(new Error('Chargement de pdf.js impossible')); };
      document.head.appendChild(s);
    });
  }
  return pdfjsPromise;
}

const DOC_OPTS = {
  isEvalSupported: false,
  cMapUrl: base('../vendor/pdfjs/cmaps/'),
  cMapPacked: true,
  standardFontDataUrl: base('../vendor/pdfjs/standard_fonts/'),
};

const THEMES = ['light', 'sepia', 'dark'];
const THEME_LABELS = { light: 'Clair', sepia: 'Sépia', dark: 'Sombre' };
const MAX_CANVAS_PIXELS = 12_000_000; // mode page : limite mémoire d'un canvas sur iPhone
const MAX_SLOT_PIXELS = 5_000_000;    // mode défilement : plusieurs pages en mémoire, on reste sobre
const IDLE_MS = 5 * 60_000;           // au-delà de 5 min sans geste, on arrête de compter le temps

const ICON_SCROLL = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="2" width="12" height="8" rx="1.5"/><rect x="6" y="14" width="12" height="8" rx="1.5"/></svg>';
const ICON_PAGES = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="3" width="12" height="18" rx="1.5"/><path d="M2 12h2M20 12h2"/></svg>';

const $ = (id) => document.getElementById(id);

export class Reader {
  /**
   * cb: { onPage(book, page, pages), onClose(), onFinish(book), onSeconds(sec),
   *       isFinished(id), needsCover(id), onCover(id, dataUrl), onError(msg) }
   */
  constructor(cb) {
    this.cb = cb;
    this.el = $('reader');
    this.stage = $('rStage');
    this.pageEl = $('rPage');
    this.listEl = document.createElement('div');
    this.listEl.className = 'r-list';
    this.stage.appendChild(this.listEl);
    this.slider = $('rSlider');
    this.pdf = null;
    this.book = null;
    this.page = 1;
    this.pages = 1;
    this.zoom = 1;
    this.seq = 0;
    this.task = null;
    this.seconds = 0;
    this.mode = localStorage.getItem('l27.mode') === 'pages' ? 'pages' : 'scroll';
    this.theme = localStorage.getItem('l27.theme') || 'light';
    this.el.dataset.theme = this.theme;
    // mode défilement
    this.ratios = [];
    this.visible = new Set();
    this.queued = new Set();
    this.rendered = new Map();
    this.observer = null;
    this.bind();
    this.applyModeUI();
  }

  bind() {
    $('rBack').addEventListener('click', () => this.close());
    $('rTheme').addEventListener('click', () => this.cycleTheme());
    $('rMode').addEventListener('click', () => this.toggleMode());
    $('rZoomIn').addEventListener('click', () => this.setZoom(this.zoom * 1.25));
    $('rZoomOut').addEventListener('click', () => this.setZoom(this.zoom / 1.25));
    $('rFinishBtn').addEventListener('click', () => {
      this.cb.onFinish(this.book);
      this.updateUI();
    });

    this.slider.addEventListener('input', () => {
      $('rPageNum').textContent = `${this.slider.value} / ${this.pages}`;
    });
    this.slider.addEventListener('change', () => this.goTo(Number(this.slider.value)));

    // Mode page : tap à gauche = précédente, à droite = suivante, au centre = menus.
    // Mode défilement : un tap affiche ou masque les menus.
    this.stage.addEventListener('click', (e) => {
      if (!this.pdf) return;
      if (this.mode === 'scroll') return this.toggleChrome();
      const x = e.clientX / window.innerWidth;
      if (x < 0.3) this.goTo(this.page - 1);
      else if (x > 0.7) this.goTo(this.page + 1);
      else this.toggleChrome();
    });

    // Balayage horizontal (mode page, sans zoom)
    let sx = 0, sy = 0;
    this.stage.addEventListener('touchstart', (e) => {
      this.activity();
      sx = e.touches[0].clientX;
      sy = e.touches[0].clientY;
    }, { passive: true });
    this.stage.addEventListener('touchend', (e) => {
      if (this.mode !== 'pages' || this.zoom > 1 || !this.pdf) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - sx, dy = t.clientY - sy;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        this.goTo(this.page + (dx < 0 ? 1 : -1));
      }
    }, { passive: true });

    let raf = 0;
    this.stage.addEventListener('scroll', () => {
      this.activity();
      if (this.mode !== 'scroll' || !this.pdf || raf) return;
      raf = requestAnimationFrame(() => { raf = 0; this.onScroll(); });
    }, { passive: true });

    document.addEventListener('keydown', (e) => {
      if (this.el.hidden || !this.pdf) return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown' && this.mode === 'pages' || e.key === ' ') { e.preventDefault(); this.goTo(this.page + 1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); this.goTo(this.page - 1); }
      else if (e.key === 'Escape') this.close();
    });

    let rt;
    window.addEventListener('resize', () => {
      if (!this.pdf) return;
      clearTimeout(rt);
      rt = setTimeout(() => (this.mode === 'scroll' ? this.relayout() : this.render()), 200);
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.flushTime();
    });
  }

  /** Affiche la liseuse tout de suite, avec un message, avant que le livre soit prêt. */
  showLoading(book, text) {
    this.teardown();
    this.book = book;
    this.el.hidden = false;
    document.body.classList.add('reading');
    $('rTitle').textContent = book.title;
    $('rPercent').textContent = '';
    this.setLoading(text);
    this.showChrome(true);
  }

  /** Vrai si la liseuse attend toujours ce livre (l'utilisateur n'est pas revenu en arrière). */
  isWaitingFor(id) {
    return !this.el.hidden && this.book?.id === id && !this.pdf;
  }

  setLoading(text) {
    const el = $('rLoading');
    el.textContent = text || '';
    el.hidden = !text;
  }

  async open(book, data, startPage) {
    if (this.book?.id !== book.id || this.el.hidden) this.showLoading(book, 'Ouverture…');
    else this.setLoading('Ouverture…');
    this.zoom = 1;

    try {
      const pdfjsLib = await loadPdfjs();
      this.pdf = await pdfjsLib.getDocument({ data: new Uint8Array(data.slice(0)), ...DOC_OPTS }).promise;
    } catch (e) {
      console.error(e);
      this.cb.onError('Impossible d’ouvrir ce PDF.');
      this.close();
      return;
    }
    this.pages = this.pdf.numPages;
    this.page = Math.min(Math.max(1, startPage || 1), this.pages);
    this.slider.max = this.pages;
    await this.startMode();
    this.setLoading('');
    this.updateUI();
    this.cb.onPage(this.book, this.page, this.pages);
    this.startTimer();

    if (this.cb.needsCover(book.id)) {
      this.makeCover().then((url) => url && this.cb.onCover(book.id, url)).catch(() => {});
    }
  }

  // ---- Modes ----
  applyModeUI() {
    this.stage.classList.toggle('scroll-mode', this.mode === 'scroll');
    const btn = $('rMode');
    // Le bouton montre le mode vers lequel on peut basculer
    btn.innerHTML = this.mode === 'scroll' ? ICON_PAGES : ICON_SCROLL;
    btn.setAttribute('aria-label', this.mode === 'scroll' ? 'Passer en mode page par page' : 'Passer en mode défilement');
  }

  async startMode() {
    this.applyModeUI();
    if (this.mode === 'scroll') await this.buildScroll();
    else await this.render(true);
  }

  stopMode() {
    this.seq++;
    if (this.task) { this.task.cancel(); this.task = null; }
    this.releaseCanvas();
    this.destroyScroll();
  }

  async toggleMode() {
    this.mode = this.mode === 'scroll' ? 'pages' : 'scroll';
    localStorage.setItem('l27.mode', this.mode);
    if (!this.pdf) { this.applyModeUI(); return; }
    this.stopMode();
    this.zoom = 1;
    await this.startMode();
    this.updateUI();
  }

  // ---- Mode page ----
  async render(resetScroll = false) {
    if (!this.pdf || this.mode !== 'pages') return;
    const seq = ++this.seq;
    if (this.task) { this.task.cancel(); this.task = null; }

    const page = await this.pdf.getPage(this.page);
    if (seq !== this.seq) return;

    // Adapté à la largeur de l'écran (le plus lisible sur téléphone), puis zoom
    const unit = page.getViewport({ scale: 1 });
    const scale = (this.stage.clientWidth / unit.width) * this.zoom;
    const vp = page.getViewport({ scale });
    const { canvas, dpr } = makeCanvas(vp, MAX_CANVAS_PIXELS, 3);

    const prevW = this.stage.scrollWidth, prevH = this.stage.scrollHeight;
    const relX = prevW ? (this.stage.scrollLeft + this.stage.clientWidth / 2) / prevW : 0.5;
    const relY = prevH ? (this.stage.scrollTop + this.stage.clientHeight / 2) / prevH : 0;

    this.task = page.render({
      canvasContext: canvas.getContext('2d'),
      viewport: vp,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
    });
    try {
      await this.task.promise;
    } catch (e) {
      if (e?.name === 'RenderingCancelledException') return;
      throw e;
    } finally {
      if (seq === this.seq) this.task = null;
    }
    if (seq !== this.seq) { canvas.width = canvas.height = 0; return; }

    this.releaseCanvas();
    this.pageEl.appendChild(canvas);
    if (resetScroll) {
      this.stage.scrollTo(0, 0);
    } else {
      this.stage.scrollLeft = relX * this.stage.scrollWidth - this.stage.clientWidth / 2;
      this.stage.scrollTop = relY * this.stage.scrollHeight - this.stage.clientHeight / 2;
    }
  }

  releaseCanvas() {
    for (const c of this.pageEl.querySelectorAll('canvas')) { c.width = c.height = 0; c.remove(); }
  }

  // ---- Mode défilement ----
  async buildScroll() {
    const first = await this.pdf.getPage(1);
    const unit = first.getViewport({ scale: 1 });
    const ratio = unit.height / unit.width;
    this.ratios = new Array(this.pages + 1).fill(ratio);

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

    this.scrollToPage(this.page);
    this.scrollStart = this.stage.scrollTop;
  }

  destroyScroll() {
    if (this.observer) { this.observer.disconnect(); this.observer = null; }
    for (const n of [...this.rendered.keys()]) this.releaseSlot(n);
    this.visible.clear();
    this.queued.clear();
    this.listEl.replaceChildren();
  }

  slotWidth() {
    return Math.floor(this.stage.clientWidth * this.zoom);
  }

  layoutSlots() {
    const w = this.slotWidth();
    for (const slot of this.listEl.children) {
      const n = Number(slot.dataset.page);
      slot.style.width = w + 'px';
      slot.style.height = Math.round(w * this.ratios[n]) + 'px';
    }
  }

  /** Recalcule la mise en page (zoom, rotation) en restant sur la même page. */
  relayout() {
    if (this.mode !== 'scroll' || !this.pdf) return;
    const keep = this.page;
    const slot = this.slot(keep);
    const within = slot ? (this.stage.scrollTop - slot.offsetTop) / slot.offsetHeight : 0;
    this.seq++;
    for (const n of [...this.rendered.keys()]) this.releaseSlot(n);
    this.layoutSlots();
    const s = this.slot(keep);
    if (s) this.stage.scrollTop = s.offsetTop + within * s.offsetHeight;
    for (const n of this.visible) this.queue(n);
  }

  slot(n) {
    return this.listEl.children[n - 1] || null;
  }

  scrollToPage(n) {
    const s = this.slot(n);
    if (s) this.stage.scrollTop = Math.max(0, s.offsetTop - 64); // sous la barre de titre
  }

  onScroll() {
    // Page courante : celle qui se trouve au tiers supérieur de l'écran
    const y = this.stage.scrollTop + this.stage.clientHeight * 0.33;
    let lo = 1, hi = this.pages;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.slot(mid).offsetTop <= y) lo = mid; else hi = mid - 1;
    }
    if (lo !== this.page) {
      this.page = lo;
      this.updateUI();
      this.cb.onPage(this.book, this.page, this.pages);
    }
    if (!this.turned && Math.abs(this.stage.scrollTop - this.scrollStart) > 60) {
      this.turned = true;
      this.showChrome(false);
    }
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
        // On dessine d'abord les pages les plus proches de la page courante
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
    const unit = page.getViewport({ scale: 1 });
    this.updateRatio(n, unit.height / unit.width);

    const vp = page.getViewport({ scale: this.slotWidth() / unit.width });
    const { canvas, dpr } = makeCanvas(vp, MAX_SLOT_PIXELS, 2);
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    const task = page.render({
      canvasContext: canvas.getContext('2d'),
      viewport: vp,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
    });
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

  /** Une page n'a pas les mêmes proportions que la première : on corrige sans faire sauter la lecture. */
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
  goTo(n) {
    if (!this.pdf) return;
    n = Math.min(Math.max(1, n), this.pages);
    this.activity();
    if (this.mode === 'scroll') {
      this.scrollToPage(n);
      return; // onScroll met à jour la page courante
    }
    if (n === this.page) return;
    this.page = n;
    this.render(true);
    this.updateUI();
    this.cb.onPage(this.book, this.page, this.pages);
    if (!this.turned) { this.turned = true; this.showChrome(false); }
  }

  setZoom(z) {
    this.zoom = Math.min(4, Math.max(1, z));
    if (Math.abs(this.zoom - 1) < 0.05) this.zoom = 1;
    this.activity();
    if (this.mode === 'scroll') this.relayout();
    else this.render(false);
    this.updateUI();
  }

  updateUI() {
    if (!this.book) return;
    this.slider.value = this.page;
    $('rPageNum').textContent = `${this.page} / ${this.pages}`;
    $('rPercent').textContent = Math.round((this.page / this.pages) * 100) + ' %';
    $('rZoomOut').disabled = this.zoom <= 1;
    $('rZoomIn').disabled = this.zoom >= 4;
    $('rFinish').hidden = !(this.page === this.pages && !this.cb.isFinished(this.book.id));
  }

  showChrome(show) {
    this.el.classList.toggle('chrome-hidden', !show);
  }

  toggleChrome() {
    this.showChrome(this.el.classList.contains('chrome-hidden'));
  }

  cycleTheme() {
    this.theme = THEMES[(THEMES.indexOf(this.theme) + 1) % THEMES.length];
    this.el.dataset.theme = this.theme;
    localStorage.setItem('l27.theme', this.theme);
    $('rTheme').setAttribute('aria-label', 'Thème : ' + THEME_LABELS[this.theme]);
  }

  // ---- Temps de lecture ----
  activity() { this.lastActivity = Date.now(); }

  startTimer() {
    this.activity();
    clearInterval(this.timer);
    this.timer = setInterval(() => {
      if (document.visibilityState === 'visible' && Date.now() - this.lastActivity < IDLE_MS) {
        this.seconds++;
        if (this.seconds >= 30) this.flushTime();
      }
    }, 1000);
  }

  flushTime() {
    if (this.seconds > 0) {
      this.cb.onSeconds(this.seconds);
      this.seconds = 0;
    }
  }

  async makeCover() {
    if (!this.pdf) return null;
    const page = await this.pdf.getPage(1);
    const unit = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: 240 / unit.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    const url = canvas.toDataURL('image/jpeg', 0.72);
    canvas.width = canvas.height = 0;
    return url;
  }

  teardown() {
    this.flushTime();
    clearInterval(this.timer);
    this.stopMode();
    if (this.pdf) { this.pdf.destroy(); this.pdf = null; }
    this.book = null;
    this.turned = false;
  }

  close() {
    this.teardown();
    this.setLoading('');
    this.el.hidden = true;
    document.body.classList.remove('reading');
    this.cb.onClose();
  }
}

function makeCanvas(vp, maxPixels, maxDpr) {
  let dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
  if (vp.width * vp.height * dpr * dpr > maxPixels) dpr = Math.sqrt(maxPixels / (vp.width * vp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(vp.width * dpr);
  canvas.height = Math.floor(vp.height * dpr);
  canvas.style.width = Math.floor(vp.width) + 'px';
  canvas.style.height = Math.floor(vp.height) + 'px';
  return { canvas, dpr };
}
