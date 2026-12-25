// Moteur EPUB (epub.js 0.3 + JSZip, compatibles iOS 15+).
// Le texte s'adapte à l'écran : taille et police réglables, défilement ou pages.
import { loadScript } from './engine-pdf.js';

const base = (p) => new URL(p, import.meta.url).href;

let epubPromise = null;
function loadEpubjs() {
  if (!epubPromise) {
    epubPromise = loadScript(base('../vendor/epubjs/jszip.min.js'), () => window.JSZip)
      .then(() => loadScript(base('../vendor/epubjs/epub.min.js'), () => window.ePub))
      .catch((e) => { epubPromise = null; throw e; });
  }
  return epubPromise;
}

const THEMES = {
  light: { body: { color: '#2A2420 !important', background: '#FFFDF8 !important' }, a: { color: '#A8502A !important' } },
  sepia: { body: { color: '#3B2F22 !important', background: '#F4EAD5 !important' }, a: { color: '#8C4A2A !important' } },
  dark: { body: { color: '#E6DED2 !important', background: '#161514 !important' }, a: { color: '#E08B5E !important' } },
};
const FONTS = {
  serif: 'ui-serif, "New York", "Iowan Old Style", Georgia, serif',
  sans: '-apple-system, BlinkMacSystemFont, system-ui, sans-serif',
};
const CHARS_PER_PAGE = 1500; // une « page » ≈ 1 500 caractères, pour la pagination et les statistiques

export class EpubEngine {
  constructor(host, book) {
    this.host = host;
    this.bookInfo = book;
    this.el = host.epubEl;
    this.book = null;
    this.rendition = null;
    this.toc_ = [];
    this.loc = null;
    this.size = Number(localStorage.getItem('l27.epubSize')) || 100;
    this.family = localStorage.getItem('l27.epubFont') === 'sans' ? 'sans' : 'serif';
    this.paginating = false;
  }

  async open(data, start = {}) {
    const ePub = await loadEpubjs();
    this.book = ePub(data.slice(0));
    await this.book.ready;
    const nav = await this.book.loaded.navigation.catch(() => null);
    this.toc_ = flatten(nav?.toc || []);
    await this.render(start.cfi);
    this.loadLocations();
  }

  destroy() {
    try { this.rendition?.destroy(); } catch { /* ignore */ }
    try { this.book?.destroy(); } catch { /* ignore */ }
    this.rendition = null;
    this.book = null;
    this.el.replaceChildren();
  }

  async render(target) {
    try { this.rendition?.destroy(); } catch { /* ignore */ }
    this.el.replaceChildren();
    const scroll = this.host.mode === 'scroll';
    this.rendition = this.book.renderTo(this.el, {
      width: '100%',
      height: '100%',
      flow: scroll ? 'scrolled' : 'paginated',
      manager: scroll ? 'continuous' : 'default',
      spread: 'none',
      allowScriptedContent: false,
    });
    const r = this.rendition;
    r.themes.default({
      body: { 'line-height': '1.6 !important', padding: scroll ? '0 18px !important' : '0 6px !important' },
      p: { 'line-height': '1.6 !important' },
      img: { 'max-width': '100% !important', height: 'auto !important' },
    });
    for (const [name, rules] of Object.entries(THEMES)) r.themes.register(name, rules);
    this.applyStyle();
    r.on('relocated', (loc) => this.onRelocated(loc));
    r.on('click', () => this.host.onTap('center'));
    r.on('touchstart', () => this.host.activity());
    r.on('keyup', (e) => {
      if (e.key === 'ArrowRight') this.next();
      else if (e.key === 'ArrowLeft') this.prev();
    });
    await r.display(target || undefined);
  }

  applyStyle() {
    const r = this.rendition;
    if (!r) return;
    r.themes.select(this.host.theme);
    r.themes.fontSize(this.size + '%');
    r.themes.font(FONTS[this.family]);
  }

  // ---- Pagination (calculée une fois, puis gardée sur le téléphone) ----
  async loadLocations() {
    const key = 'loc:' + this.bookInfo.id + ':' + CHARS_PER_PAGE;
    const book = this.book;
    const cached = await this.host.meta.get(key).catch(() => null);
    if (this.book !== book) return;
    if (cached) {
      book.locations.load(cached);
    } else {
      this.paginating = true;
      this.report();
      try { await book.locations.generate(CHARS_PER_PAGE); } catch { /* ignore */ }
      if (this.book !== book) return;
      this.paginating = false;
      this.host.meta.set(key, book.locations.save()).catch(() => {});
    }
    if (this.rendition?.location) this.onRelocated(this.rendition.location);
  }

  hasLocations() {
    return !!this.book && this.book.locations.length() > 0;
  }

  onRelocated(loc) {
    if (!loc?.start) return;
    this.loc = loc;
    this.report();
  }

  chapterOf(href) {
    if (!href) return '';
    const clean = (h) => (h || '').split('#')[0];
    let found = '';
    for (const it of this.toc_) if (clean(it.ref).endsWith(clean(href)) || clean(href).endsWith(clean(it.ref))) found = it.label;
    return found;
  }

  report() {
    const l = this.loc;
    if (!l) return;
    const cfi = l.start.cfi;
    let percent = null, page = null, pages = null;
    if (this.hasLocations()) {
      const idx = this.book.locations.locationFromCfi(cfi);
      pages = this.book.locations.length();
      page = Math.min(pages, Math.max(1, (typeof idx === 'number' ? idx : 0) + 1));
      percent = this.book.locations.percentageFromCfi(cfi);
      if (l.atEnd) { page = pages; percent = 1; }
    }
    const chapter = this.chapterOf(l.start.href);
    this.host.onLocation({
      kind: 'epub',
      cfi,
      percent: percent != null ? Math.round(percent * 1000) / 1000 : undefined,
      page: page || undefined,
      pages: pages || undefined,
      loc: page || undefined,
      chapter,
      label: chapter || (page ? `Page ${page}` : 'Position'),
      paginating: this.paginating,
    });
  }

  // ---- Modes et affichage ----
  async setMode() {
    const cfi = this.loc?.start?.cfi;
    await this.render(cfi);
  }

  setTheme() { this.applyStyle(); }

  resize() {
    try { this.rendition?.resize(); } catch { /* ignore */ }
  }

  next() { this.rendition?.next(); this.host.activity(); }
  prev() { this.rendition?.prev(); this.host.activity(); }
  atEnd() { return !!this.loc?.atEnd; }

  // Les boutons − / + changent la taille du texte
  canZoomIn() { return this.size < 200; }
  canZoomOut() { return this.size > 70; }
  zoomIn() { this.setSize(this.size + 10); }
  zoomOut() { this.setSize(this.size - 10); }
  setSize(s) {
    this.size = Math.min(200, Math.max(70, s));
    localStorage.setItem('l27.epubSize', String(this.size));
    this.applyStyle();
  }

  sliderInfo() {
    if (!this.hasLocations() || !this.loc) return null;
    const pages = this.book.locations.length();
    const idx = this.book.locations.locationFromCfi(this.loc.start.cfi);
    return { max: pages, value: Math.min(pages, Math.max(1, (idx || 0) + 1)) };
  }

  sliderGo(v) {
    if (!this.hasLocations()) return;
    const cfi = this.book.locations.cfiFromLocation(Math.max(0, v - 1));
    if (cfi) this.rendition.display(cfi);
  }

  // ---- Sommaire et marque-pages ----
  async toc() { return this.toc_; }
  async goToToc(item) { if (item?.ref) await this.rendition.display(item.ref); }

  bookmarkData(loc) {
    const pct = loc.percent != null ? ` · ${Math.round(loc.percent * 100)} %` : '';
    return { cfi: loc.cfi, loc: loc.loc || null, percent: loc.percent ?? null, label: (loc.chapter || 'Position') + pct };
  }

  sameSpot(bm, loc) {
    if (bm.loc && loc.loc) return bm.loc === loc.loc;
    return bm.cfi === loc.cfi;
  }

  goToBookmark(bm) { if (bm.cfi) this.rendition.display(bm.cfi); }

  panelHtml(seg) {
    return `
      <div class="field"><span>Taille du texte</span>
        <div class="seg">
          <button class="seg-btn" data-sheet="size:-" ${this.canZoomOut() ? '' : 'disabled'}>A−</button>
          <span class="seg-val">${this.size} %</span>
          <button class="seg-btn" data-sheet="size:+" ${this.canZoomIn() ? '' : 'disabled'}>A+</button>
        </div>
      </div>
      <div class="field"><span>Police</span>${seg('font', [['serif', 'Avec empattements'], ['sans', 'Sans empattements']], this.family)}</div>`;
  }

  async panelAction(key, value) {
    if (key === 'size') this.setSize(this.size + (value === '+' ? 10 : -10));
    if (key === 'font') {
      this.family = value === 'sans' ? 'sans' : 'serif';
      localStorage.setItem('l27.epubFont', this.family);
      this.applyStyle();
    }
  }

  async cover() {
    const url = await this.book.coverUrl().catch(() => null);
    if (!url) return null;
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = 240;
    canvas.height = Math.round((240 * img.naturalHeight) / img.naturalWidth) || 360;
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const out = canvas.toDataURL('image/jpeg', 0.75);
    canvas.width = canvas.height = 0;
    return out;
  }
}

function flatten(items, depth = 0, out = []) {
  for (const it of items) {
    out.push({ label: (it.label || '').trim() || 'Sans titre', depth, ref: it.href });
    if (it.subitems?.length && depth < 3) flatten(it.subitems, depth + 1, out);
  }
  return out;
}
