// Liseuse PDF : une page à la fois, adaptée à la largeur du téléphone.
// pdf.js 3.11 (version « legacy ») : compatible avec les anciens iPhone (iOS 15+).
// Il n'est chargé qu'à l'ouverture d'un livre, pour que l'app démarre toujours.
const base = (p) => new URL(p, import.meta.url).href;
let pdfjsPromise = null;
function loadPdfjs() {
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
const MAX_CANVAS_PIXELS = 12_000_000; // limite mémoire des canvas sur iPhone
const IDLE_MS = 5 * 60_000; // au-delà de 5 min sans geste, on arrête de compter le temps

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
    this.slider = $('rSlider');
    this.pdf = null;
    this.book = null;
    this.page = 1;
    this.pages = 1;
    this.zoom = 1;
    this.seq = 0;
    this.task = null;
    this.seconds = 0;
    this.theme = localStorage.getItem('l27.theme') || 'light';
    this.el.dataset.theme = this.theme;
    this.bind();
  }

  bind() {
    $('rBack').addEventListener('click', () => this.close());
    $('rTheme').addEventListener('click', () => this.cycleTheme());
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

    // Zones de tap : gauche = page précédente, droite = suivante, centre = menus
    this.stage.addEventListener('click', (e) => {
      if (!this.pdf) return;
      const x = e.clientX / window.innerWidth;
      if (x < 0.3) this.goTo(this.page - 1);
      else if (x > 0.7) this.goTo(this.page + 1);
      else this.toggleChrome();
    });

    // Balayage horizontal (quand on n'est pas zoomé)
    let sx = 0, sy = 0;
    this.stage.addEventListener('touchstart', (e) => {
      this.activity();
      sx = e.touches[0].clientX;
      sy = e.touches[0].clientY;
    }, { passive: true });
    this.stage.addEventListener('touchend', (e) => {
      if (this.zoom > 1 || !this.pdf) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - sx, dy = t.clientY - sy;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        this.goTo(this.page + (dx < 0 ? 1 : -1));
      }
    }, { passive: true });
    this.stage.addEventListener('scroll', () => this.activity(), { passive: true });

    document.addEventListener('keydown', (e) => {
      if (this.el.hidden || !this.pdf) return;
      if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); this.goTo(this.page + 1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); this.goTo(this.page - 1); }
      else if (e.key === 'Escape') this.close();
    });

    let rt;
    window.addEventListener('resize', () => {
      if (!this.pdf) return;
      clearTimeout(rt);
      rt = setTimeout(() => this.render(), 200);
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.flushTime();
    });
  }

  async open(book, data, startPage) {
    this.teardown();
    this.book = book;
    this.zoom = 1;
    this.el.hidden = false;
    document.body.classList.add('reading');
    $('rTitle').textContent = book.title;
    $('rLoading').hidden = false;
    this.showChrome(true);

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
    await this.render(true);
    $('rLoading').hidden = true;
    this.updateUI();
    this.cb.onPage(this.book, this.page, this.pages);
    this.startTimer();

    if (this.cb.needsCover(book.id)) {
      this.makeCover().then((url) => url && this.cb.onCover(book.id, url)).catch(() => {});
    }
  }

  async render(resetScroll = false) {
    if (!this.pdf) return;
    const seq = ++this.seq;
    if (this.task) { this.task.cancel(); this.task = null; }

    const page = await this.pdf.getPage(this.page);
    if (seq !== this.seq) return;

    // Adapté à la largeur de l'écran (le plus lisible sur téléphone), puis zoom
    const unit = page.getViewport({ scale: 1 });
    const scale = (this.stage.clientWidth / unit.width) * this.zoom;
    const vp = page.getViewport({ scale });

    let dpr = Math.min(window.devicePixelRatio || 1, 3);
    if (vp.width * vp.height * dpr * dpr > MAX_CANVAS_PIXELS) {
      dpr = Math.sqrt(MAX_CANVAS_PIXELS / (vp.width * vp.height));
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(vp.width * dpr);
    canvas.height = Math.floor(vp.height * dpr);
    canvas.style.width = Math.floor(vp.width) + 'px';
    canvas.style.height = Math.floor(vp.height) + 'px';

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

  goTo(n) {
    if (!this.pdf) return;
    n = Math.min(Math.max(1, n), this.pages);
    if (n === this.page) return;
    this.page = n;
    this.activity();
    this.render(true);
    this.updateUI();
    this.cb.onPage(this.book, this.page, this.pages);
    if (!this.turned) { this.turned = true; this.showChrome(false); }
  }

  setZoom(z) {
    this.zoom = Math.min(4, Math.max(1, z));
    if (Math.abs(this.zoom - 1) < 0.05) this.zoom = 1;
    this.activity();
    this.render(false);
    this.updateUI();
  }

  updateUI() {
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
    this.seq++;
    if (this.task) { this.task.cancel(); this.task = null; }
    if (this.pdf) { this.pdf.destroy(); this.pdf = null; }
    this.releaseCanvas();
    this.turned = false;
  }

  close() {
    this.teardown();
    this.el.hidden = true;
    document.body.classList.remove('reading');
    this.cb.onClose();
  }
}
