// Liseuse : interface commune (menus, sommaire, marque-pages, affichage, temps de lecture)
// au-dessus de deux moteurs : PDF (pdf.js) et EPUB (epub.js).
import { PdfEngine, loadPdfjs } from './engine-pdf.js';
import { EpubEngine } from './engine-epub.js';

export { loadPdfjs };

const IDLE_MS = 5 * 60_000; // au-delà de 5 min sans geste, on arrête de compter le temps
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const shortDate = (t) => new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });

export class Reader {
  /**
   * cb: { onPosition(book, loc), onClose(), onFinish(book), onSeconds(sec), isFinished(id),
   *       needsCover(id), onCover(id, url), onError(msg), toast(msg),
   *       sheet(title, html, onAction), closeSheet(),
   *       bookmarks(id), addBookmark(id, name, bm), removeBookmark(id, created),
   *       meta: { get(key), set(key, value) } }
   */
  constructor(cb) {
    this.cb = cb;
    this.el = $('reader');
    this.slider = $('rSlider');
    this.mode = localStorage.getItem('l27.mode') === 'pages' ? 'pages' : 'scroll';
    this.theme = localStorage.getItem('l27.theme') || 'light';
    this.el.dataset.theme = this.theme;
    this.engine = null;
    this.book = null;
    this.loc = null;
    this.seconds = 0;
    const self = this;
    this.host = {
      stage: $('rStage'),
      pageEl: $('rPage'),
      epubEl: $('rEpub'),
      get mode() { return self.mode; },
      get theme() { return self.theme; },
      onLocation: (loc) => self.onLocation(loc),
      onTap: (where) => self.onTap(where),
      activity: () => self.activity(),
      meta: cb.meta,
    };
    this.bind();
  }

  bind() {
    $('rBack').addEventListener('click', () => this.close());
    $('rTheme').addEventListener('click', () => this.panel());
    $('rToc').addEventListener('click', () => this.tocSheet());
    $('rMark').addEventListener('click', () => this.toggleBookmark());
    $('rZoomIn').addEventListener('click', () => { this.engine?.zoomIn(); this.updateUI(); });
    $('rZoomOut').addEventListener('click', () => { this.engine?.zoomOut(); this.updateUI(); });
    $('rZoneL').addEventListener('click', () => this.onTap('left'));
    $('rZoneR').addEventListener('click', () => this.onTap('right'));
    $('rFinishBtn').addEventListener('click', () => {
      this.flushPosition();
      this.cb.onFinish(this.book);
      this.updateUI();
    });
    this.slider.addEventListener('input', () => {
      this.sliding = true;
      $('rPageNum').textContent = `${this.slider.value} / ${this.slider.max}`;
    });
    this.slider.addEventListener('change', () => {
      this.sliding = false;
      this.engine?.sliderGo(Number(this.slider.value));
    });
    document.addEventListener('keydown', (e) => {
      if (this.el.hidden || !this.engine || !$('sheet').hidden) return;
      if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); this.engine.next(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); this.engine.prev(); }
      else if (e.key === 'Escape') this.close();
    });
    let rt;
    window.addEventListener('resize', () => {
      if (!this.engine) return;
      clearTimeout(rt);
      rt = setTimeout(() => this.engine?.resize(), 200);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { this.flushTime(); this.flushPosition(); }
    });
  }

  // ---- Ouverture ----
  /** Affiche la liseuse tout de suite, avec un message, avant que le livre soit prêt. */
  showLoading(book, text) {
    this.teardown();
    this.book = book;
    this.el.hidden = false;
    this.el.dataset.kind = book.kind || 'pdf';
    document.body.classList.add('reading');
    $('rTitle').textContent = book.title;
    $('rPercent').textContent = '';
    $('rPageNum').textContent = '';
    $('rFinish').hidden = true;
    this.setLoading(text);
    this.showChrome(true);
    this.applyMode();
  }

  setLoading(text) {
    const el = $('rLoading');
    el.textContent = text || '';
    el.hidden = !text;
  }

  /** Vrai si la liseuse attend toujours ce livre (l'utilisateur n'est pas revenu en arrière). */
  isWaitingFor(id) {
    return !this.el.hidden && this.book?.id === id && !this.engine;
  }

  async open(book, data, start) {
    if (this.book?.id !== book.id || this.el.hidden) this.showLoading(book, 'Ouverture…');
    else this.setLoading('Ouverture…');
    const Engine = book.kind === 'epub' ? EpubEngine : PdfEngine;
    const engine = new Engine(this.host, book);
    this.opening = engine;
    try {
      await engine.open(data, start || {});
    } catch (e) {
      console.error(e);
      engine.destroy();
      if (this.opening === engine) {
        this.opening = null;
        this.cb.onError(book.kind === 'epub' ? 'Impossible d’ouvrir cet EPUB.' : 'Impossible d’ouvrir ce PDF.');
        this.close();
      }
      return;
    }
    if (this.opening !== engine || this.book?.id !== book.id) { engine.destroy(); return; }
    this.engine = engine;
    this.opening = null;
    this.setLoading('');
    this.startKey = null;
    if (this.loc) this.onLocation(this.loc);
    this.updateUI();
    this.startTimer();
    if (this.cb.needsCover(book.id)) {
      engine.cover().then((url) => url && this.cb.onCover(book.id, url)).catch(() => {});
    }
  }

  // ---- Position ----
  onLocation(loc) {
    this.loc = loc;
    this.activity();
    if (!this.engine) return;
    this.updateUI();
    this.schedulePosition();
    // On masque les menus dès que la lecture avance
    const key = loc.cfi || loc.page;
    if (this.startKey == null) this.startKey = key;
    else if (!this.turned && key !== this.startKey) { this.turned = true; this.showChrome(false); }
  }

  schedulePosition() {
    if (this.posTimer) return;
    this.posTimer = setTimeout(() => { this.posTimer = null; this.flushPosition(); }, 800);
  }

  flushPosition() {
    clearTimeout(this.posTimer);
    this.posTimer = null;
    if (this.book && this.loc && this.engine) this.cb.onPosition(this.book, this.loc);
  }

  onTap(where) {
    if (!this.engine) return;
    if (where === 'left') this.engine.prev();
    else if (where === 'right') this.engine.next();
    else this.toggleChrome();
  }

  updateUI() {
    const e = this.engine, l = this.loc;
    if (!e || !this.book) return;
    $('rPercent').textContent = l?.percent != null
      ? Math.round(l.percent * 100) + ' %'
      : l?.paginating ? 'calcul des pages…' : '';
    const s = e.sliderInfo();
    this.slider.disabled = !s;
    if (s) {
      this.slider.max = s.max;
      if (!this.sliding) {
        this.slider.value = s.value;
        $('rPageNum').textContent = `${s.value} / ${s.max}`;
      }
    } else {
      $('rPageNum').textContent = l?.chapter || '';
    }
    $('rZoomOut').disabled = !e.canZoomOut();
    $('rZoomIn').disabled = !e.canZoomIn();
    $('rFinish').hidden = !(e.atEnd() && !this.cb.isFinished(this.book.id));
    $('rMark').classList.toggle('on', !!this.currentBookmark());
  }

  showChrome(show) { this.el.classList.toggle('chrome-hidden', !show); }
  toggleChrome() { this.showChrome(this.el.classList.contains('chrome-hidden')); }

  applyMode() {
    this.el.dataset.mode = this.mode;
    this.host.stage.classList.toggle('scroll-mode', this.mode === 'scroll');
  }

  // ---- Marque-pages ----
  currentBookmark() {
    if (!this.book || !this.loc || !this.engine) return null;
    return (this.cb.bookmarks(this.book.id) || []).find((b) => this.engine.sameSpot(b, this.loc)) || null;
  }

  toggleBookmark() {
    if (!this.engine || !this.loc) return;
    const cur = this.currentBookmark();
    if (cur) {
      this.cb.removeBookmark(this.book.id, cur.created);
      this.cb.toast('Marque-page retiré');
    } else {
      this.cb.addBookmark(this.book.id, this.book.name, this.engine.bookmarkData(this.loc));
      this.cb.toast('Marque-page ajouté');
    }
    this.updateUI();
  }

  // ---- Sommaire et marque-pages ----
  async tocSheet() {
    if (!this.engine) return;
    const engine = this.engine;
    const items = await engine.toc();
    const bms = (this.cb.bookmarks(this.book.id) || []).slice().sort((a, b) => (a.percent || 0) - (b.percent || 0));
    const bmHtml = bms.length
      ? bms.map((b) => `
          <div class="bm-row">
            <button class="sheet-item" data-sheet="bm:${b.created}">
              <span class="bm-ico" aria-hidden="true"></span>${esc(b.label)}
              <span class="muted small"> · ${shortDate(b.created)}</span>
            </button>
            <button class="icon-btn bm-del" data-sheet="bmdel:${b.created}" aria-label="Supprimer ce marque-page">✕</button>
          </div>`).join('')
      : '<p class="muted small sheet-empty">Aucun marque-page. Touche l’icône marque-page en haut de l’écran pour en ajouter un.</p>';
    const tocHtml = items.length
      ? items.map((it, i) => `<button class="sheet-item toc-item" style="padding-left:${6 + it.depth * 18}px" data-sheet="toc:${i}">${esc(it.label)}</button>`).join('')
      : '<p class="muted small sheet-empty">Ce livre n’a pas de sommaire intégré.</p>';
    this.cb.sheet('Sommaire', `
      <h4 class="sheet-sub">Marque-pages</h4>${bmHtml}
      <h4 class="sheet-sub">Chapitres</h4><div class="toc-list">${tocHtml}</div>`,
    async (action, close) => {
      const i = action.indexOf(':');
      const k = action.slice(0, i), v = action.slice(i + 1);
      if (k === 'toc') { close(); await engine.goToToc(items[Number(v)]); }
      else if (k === 'bm') { close(); const b = bms.find((x) => String(x.created) === v); if (b) engine.goToBookmark(b); }
      else if (k === 'bmdel') { this.cb.removeBookmark(this.book.id, Number(v)); this.updateUI(); this.tocSheet(); }
    });
  }

  // ---- Réglages d'affichage ----
  panel() {
    const seg = (key, options, current) => `<div class="seg">${options.map(([v, l]) =>
      `<button class="seg-btn ${v === current ? 'on' : ''}" data-sheet="${key}:${v}" aria-pressed="${v === current}">${l}</button>`).join('')}</div>`;
    const html = `
      <div class="field"><span>Thème</span>${seg('theme', [['light', 'Clair'], ['sepia', 'Sépia'], ['dark', 'Sombre']], this.theme)}</div>
      <div class="field"><span>Lecture</span>${seg('mode', [['scroll', 'Défilement'], ['pages', 'Page par page']], this.mode)}</div>
      ${this.engine?.panelHtml(seg) || ''}`;
    this.cb.sheet('Affichage', html, async (action) => {
      const i = action.indexOf(':');
      const k = action.slice(0, i), v = action.slice(i + 1);
      if (k === 'theme') this.setTheme(v);
      else if (k === 'mode') await this.setMode(v);
      else await this.engine?.panelAction(k, v);
      this.updateUI();
      this.panel();
    });
  }

  setTheme(t) {
    this.theme = t;
    this.el.dataset.theme = t;
    localStorage.setItem('l27.theme', t);
    this.engine?.setTheme(t);
  }

  async setMode(m) {
    if (m === this.mode) return;
    this.mode = m;
    localStorage.setItem('l27.mode', m);
    this.applyMode();
    await this.engine?.setMode(m);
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

  // ---- Fermeture ----
  teardown() {
    this.flushTime();
    this.flushPosition();
    clearInterval(this.timer);
    this.opening = null;
    if (this.engine) { this.engine.destroy(); this.engine = null; }
    this.book = null;
    this.loc = null;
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
