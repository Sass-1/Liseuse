import * as drive from './drive.js';
import { store, dayKey } from './store.js';
import { idb } from './db.js';
import { Reader, loadPdfjs } from './reader.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const titleOf = (name) => name.replace(/\.(pdf|epub)$/i, '').replace(/[_]+/g, ' ').trim();
const kindOf = (f) => f.kind || (/\.epub$/i.test(f.name) ? 'epub' : 'pdf');
const plural = (n, one, many) => (n > 1 ? many : one);

const ICON = {
  more: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>',
  download: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14"/></svg>',
  share: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M8 7l4-4 4 4M6 11H5v10h14V11h-1"/></svg>',
  addSquare: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 8v8M8 12h8"/></svg>',
  offline: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14"/></svg>',
  back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
  chevL: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>',
  chevR: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
};

const APP_VERSION = '7'; // à garder identique à VERSION dans sw.js
const SCRIPT_VERSION = 2; // version de apps-script/Code.gs

// Code du script à coller dans script.google.com
const SCRIPT_CODE_URL = 'https://github.com/Sass-1/Liseuse/blob/main/apps-script/Code.gs';

const COVER_COLORS = ['#7A4E3A', '#3E5C4A', '#4A5578', '#8A6A2F', '#6B4466', '#3F6B70', '#8C4A3C', '#55604A'];
const coverColor = (s) => {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COVER_COLORS[h % COVER_COLORS.length];
};
const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const MONTH_INITIALS = 'JFMAMJJASOND';

// ---- Installation et compatibilité ----
const isStandalone = () => window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const iosVersion = Number((navigator.userAgent.match(/OS (\d+)_\d+/) || [])[1]) || null;
const tooOld = isIOS && iosVersion && iosVersion < 15;
let installPrompt = null; // Android / Chrome : invite d'installation native
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; renderHome(); });
window.addEventListener('appinstalled', () => { installPrompt = null; renderHome(); });

// ---- État de l'interface ----
let library = JSON.parse(localStorage.getItem('l27.library') || '[]');
let collection = localStorage.getItem('l27.collection') || '';
let view = 'home';
let recapYear = new Date().getFullYear();
let refreshing = false;
let pendingReload = null;
let cachedIds = new Set();
let scriptVersion = Number(localStorage.getItem('l27.scriptVersion')) || null;
const covers = new Map();
const downloading = new Map();

const reader = new Reader({
  onPosition: (book, loc) => store.setPosition(book.id, book.name, loc),
  onFinish: (book) => finishBook(book.id, book.name),
  onSeconds: (sec) => store.addSeconds(sec),
  onClose: () => {
    $('#home').hidden = false;
    renderHome();
    store.sync().finally(() => pendingReload?.());
  },
  isFinished: (id) => store.book(id)?.status === 'finished',
  needsCover: (id) => !covers.has(id),
  onCover: (id, url) => { covers.set(id, url); idb.set('covers', id, url).catch(() => {}); },
  onError: (msg) => toast(msg),
  toast: (msg) => toast(msg),
  sheet: (title, html, onAction) => openSheet(title, html, onAction),
  closeSheet: () => closeSheet(),
  bookmarks: (id) => store.book(id)?.bookmarks || [],
  addBookmark: (id, name, bm) => store.addBookmark(id, name, bm),
  removeBookmark: (id, created) => store.removeBookmark(id, created),
  meta: { get: (k) => idb.get('meta', k), set: (k, v) => idb.set('meta', k, v) },
});

// ---- Formats ----
function fmtDuration(sec) {
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${String(m % 60).padStart(2, '0')}`;
}

const stars = (n) => (n ? `<span class="stars-inline" aria-label="${n} sur 5">${'★'.repeat(n)}<span class="off">${'★'.repeat(5 - n)}</span></span>` : '');

function progressOf(b) {
  if (!b) return 0;
  if (typeof b.percent === 'number') return Math.round(b.percent * 100);
  return b.pages ? Math.round((b.page / b.pages) * 100) : 0;
}

// ---- Rendu ----
function renderSync() {
  const el = $('#syncBadge');
  const labels = { syncing: 'Synchro…', offline: 'Hors ligne', error: 'Synchro en échec', auth: 'Clé refusée' };
  const s = navigator.onLine ? store.syncStatus : 'offline';
  el.textContent = labels[s] || '';
  el.dataset.state = s;
  $('[data-action="refresh"]')?.classList.toggle('spin', refreshing);
}

function cover(file, size = '') {
  const url = covers.get(file.id);
  const inner = url ? `<img src="${url}" alt="">` : `<span class="cover-title">${esc(titleOf(file.name))}</span>`;
  const dl = downloading.has(file.id) ? `<span class="cover-dl"><i style="width:${downloading.get(file.id)}%"></i></span>` : '';
  const off = cachedIds.has(file.id) ? `<span class="cover-badge" title="Disponible hors ligne">${ICON.offline}</span>` : '';
  const kind = kindOf(file) === 'epub' ? '<span class="cover-kind">EPUB</span>' : '';
  return `<div class="cover ${size}" style="--c:${coverColor(file.name)}">${inner}${kind}${off}${dl}</div>`;
}

function ring(value, goal) {
  const p = Math.min(1, goal ? value / goal : 0);
  const r = 15, c = 2 * Math.PI * r;
  return `<svg class="ring" viewBox="0 0 36 36" aria-hidden="true">
    <circle cx="18" cy="18" r="${r}" class="ring-bg"/>
    ${p > 0 ? `<circle cx="18" cy="18" r="${r}" class="ring-fg ${p >= 1 ? 'done' : ''}" stroke-dasharray="${(p * c).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 18 18)"/>` : ''}
  </svg>`;
}

function statsSection() {
  const s = store.stats();
  const goalLine = s.goal
    ? `<div class="goal-num"><strong>${s.finished}</strong> / ${s.goal}</div>
       <div class="goal-label">livres terminés en ${s.year}</div>
       <div class="bar big"><i style="width:${Math.min(100, (s.finished / s.goal) * 100)}%"></i></div>`
    : `<div class="goal-num"><strong>${s.finished}</strong></div>
       <div class="goal-label">${plural(s.finished, 'livre terminé', 'livres terminés')} en ${s.year}
       · <button class="link" data-action="settings">fixer un objectif</button></div>`;
  const max = Math.max(...s.week.map((d) => d.seconds), (s.dailyGoal || 10) * 60);
  const bars = s.week.map((d) => `
      <div class="wk ${d.today ? 'today' : ''}" data-tip="${esc(d.date.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }))} : ${fmtDuration(d.seconds)}">
        <div class="wk-bar"><i style="height:${Math.round((d.seconds / max) * 100)}%"></i></div>
        <span>${d.label}</span>
      </div>`).join('');
  const goalLineY = s.dailyGoal ? `<div class="wk-goal" style="bottom:calc(${((s.dailyGoal * 60) / max) * 44}px + 19px)" aria-hidden="true"></div>` : '';
  const todayTile = s.dailyGoal
    ? `<div class="tile tile-ring">${ring(s.today, s.dailyGoal * 60)}
         <div><b>${Math.floor(s.today / 60)}<small> / ${s.dailyGoal} min</small></b><span>aujourd’hui</span></div></div>`
    : `<div class="tile"><b>${fmtDuration(s.today)}</b><span>aujourd’hui</span></div>`;
  return `
    <section class="card stats">
      <div class="goal">${goalLine}</div>
      <div class="tiles">
        ${todayTile}
        <div class="tile"><b>${fmtDuration(s.weekTotal)}</b><span>7 derniers j.</span></div>
        <div class="tile"><b>${s.streak} j</b><span>série</span></div>
      </div>
      <div class="week-wrap">${goalLineY}<div class="week">${bars}</div></div>
      <button class="recap-link" data-action="recap">Voir mon bilan ${s.year} ${ICON.chevR}</button>
    </section>`;
}

function collectionsOf(list) {
  return [...new Set(list.map((f) => f.collection || '').filter(Boolean))].sort((a, b) => a.localeCompare(b, 'fr'));
}

function librarySections() {
  let html = '';
  if (scriptVersion && scriptVersion < SCRIPT_VERSION) {
    html += `<div class="banner"><span>Nouveau : EPUB et collections. Mets à jour ton script Google pour en profiter.</span>
      <button class="btn small" data-action="script-help">Comment ?</button></div>`;
  }
  if (!library.length) {
    return html + `
      <section class="card notice">
        <h2>Ta bibliothèque est vide</h2>
        <p>Ajoute des livres (PDF ou EPUB) dans le dossier <strong>« ${esc(drive.folderName())} »</strong> de ton Drive
        (depuis l’app Google Drive : <em>+ → Importer</em>), puis actualise.</p>
        <p class="muted">Livres gratuits et légaux : Gallica (BnF), Wikisource, ebooksgratuits.com, Project Gutenberg.</p>
        <button class="btn" data-action="refresh">Actualiser</button>
      </section>` + wishSection();
  }

  const cols = collectionsOf(library);
  if (collection && !cols.includes(collection)) collection = '';
  if (cols.length) {
    const chip = (value, label) => `<button class="chip ${collection === value ? 'on' : ''}" data-collection="${esc(value)}" aria-pressed="${collection === value}">${esc(label)}</button>`;
    html += `<div class="chips" role="toolbar" aria-label="Collections">${chip('', 'Tout')}${cols.map((c) => chip(c, c)).join('')}</div>`;
  }
  const shown = collection ? library.filter((f) => (f.collection || '') === collection) : library;

  const statusOf = (f) => store.book(f.id)?.status || 'toread';
  const reading = shown.filter((f) => statusOf(f) === 'reading')
    .sort((a, b) => (store.book(b.id).updated || 0) - (store.book(a.id).updated || 0));
  const toread = shown.filter((f) => statusOf(f) === 'toread')
    .sort((a, b) => titleOf(a.name).localeCompare(titleOf(b.name), 'fr'));
  const finished = shown.filter((f) => statusOf(f) === 'finished')
    .sort((a, b) => (store.book(b.id).finishedAt || 0) - (store.book(a.id).finishedAt || 0));

  const row = (f) => {
    const b = store.book(f.id);
    const pct = progressOf(b);
    const where = kindOf(f) === 'epub'
      ? (b?.pages ? `Page ${b.page} sur ${b.pages}` : 'En cours')
      : `Page ${b?.page || 1}${b?.pages ? ' sur ' + b.pages : ''}`;
    return `
      <div class="row" data-open="${esc(f.id)}" role="button" tabindex="0">
        ${cover(f, 'small')}
        <div class="row-info">
          <div class="row-title">${esc(titleOf(f.name))}</div>
          <div class="row-meta">${where} · ${pct} %</div>
          <div class="bar"><i style="width:${pct}%"></i></div>
        </div>
        <button class="icon-btn" data-more="${esc(f.id)}" aria-label="Options">${ICON.more}</button>
      </div>`;
  };
  const tile = (f) => {
    const b = store.book(f.id);
    return `
      <div class="tile-book" data-open="${esc(f.id)}" role="button" tabindex="0">
        ${cover(f)}
        <div class="tile-title">${esc(titleOf(f.name))}</div>
        ${b?.status === 'finished' && b.rating ? `<div class="tile-stars">${stars(b.rating)}</div>` : ''}
        <button class="icon-btn tile-more" data-more="${esc(f.id)}" aria-label="Options">${ICON.more}</button>
      </div>`;
  };

  if (reading.length) html += `<h2 class="section">En cours</h2><div class="rows">${reading.map(row).join('')}</div>`;
  if (toread.length) html += `<h2 class="section">À lire <span class="count">${toread.length}</span></h2><div class="grid">${toread.map(tile).join('')}</div>`;
  if (finished.length) html += `<h2 class="section">Terminés <span class="count">${finished.length}</span></h2><div class="grid">${finished.map(tile).join('')}</div>`;
  if (!shown.length) html += '<p class="muted center">Aucun livre dans cette collection.</p>';
  return html + wishSection();
}

function wishSection() {
  const wishes = store.wishes();
  const list = wishes.length
    ? `<div class="wish-list">${wishes.map((w) => `
        <button class="wish" data-wish="${esc(w.id)}">
          <span class="wish-title">${esc(w.title)}</span>
          ${w.author ? `<span class="wish-author">${esc(w.author)}</span>` : ''}
          ${w.note ? `<span class="wish-note">${esc(w.note)}</span>` : ''}
        </button>`).join('')}</div>`
    : '<p class="muted wish-empty">Note ici les livres que tu aimerais lire : un conseil, un titre vu en librairie…</p>';
  return `
    <h2 class="section">Envies ${wishes.length ? `<span class="count">${wishes.length}</span>` : ''}
      <button class="section-action" data-action="wish-add">${ICON.plus} Ajouter</button></h2>
    ${list}`;
}

// ---- Bilan de l'année ----
function heatLevel(sec, dailyGoal) {
  if (sec < 60) return 0;
  const min = sec / 60;
  if (dailyGoal) return min < dailyGoal * 0.5 ? 1 : min < dailyGoal ? 2 : min < dailyGoal * 1.5 ? 3 : 4;
  return min < 10 ? 1 : min < 20 ? 2 : min < 40 ? 3 : 4;
}

function recapView() {
  const r = store.recap(recapYear);
  const thisYear = new Date().getFullYear();
  const maxMonth = Math.max(1, ...r.perMonth);
  const monthBars = r.perMonth.map((n, i) => `
    <div class="mbar" data-tip="${MONTHS[i]} ${r.year} : ${n} ${plural(n, 'livre terminé', 'livres terminés')}">
      <span class="mbar-val">${n || ''}</span>
      <div class="mbar-track"><i style="height:${(n / maxMonth) * 100}%"></i></div>
      <span class="mbar-lab">${MONTH_INITIALS[i]}</span>
    </div>`).join('');

  // Calendrier : une colonne par semaine (lundi en haut)
  const first = r.days[0].date;
  const offset = (first.getDay() + 6) % 7;
  const cells = [];
  for (let i = 0; i < offset; i++) cells.push('<i class="hc empty"></i>');
  const todayKey = dayKey();
  for (const d of r.days) {
    const lvl = heatLevel(d.seconds, r.dailyGoal);
    const label = `${d.date.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'long' })} : ${fmtDuration(d.seconds)}${d.pages ? ` · ${d.pages} ${plural(d.pages, 'page', 'pages')}` : ''}`;
    cells.push(`<i class="hc l${lvl} ${d.key === todayKey ? 'today' : ''}" data-tip="${esc(label)}"></i>`);
  }
  const weeks = Math.ceil(cells.length / 7);
  const monthLabels = [];
  for (let m = 0; m < 12; m++) {
    const d = new Date(r.year, m, 1);
    const idx = offset + Math.round((d - first) / 86400000);
    monthLabels.push(`<span style="grid-column:${Math.floor(idx / 7) + 1}">${MONTHS[m].replace('.', '')}</span>`);
  }

  const finishedList = r.finishedBooks.length
    ? r.finishedBooks.slice().reverse().map((b) => `
        <button class="done-row" data-review="${esc(b.id)}">
          <span class="done-title">${esc(titleOf(b.name || 'Livre'))}</span>
          <span class="done-meta">${new Date(b.finishedAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}
            ${b.rating ? ' · ' + stars(b.rating) : ' · <em>noter</em>'}</span>
          ${b.review ? `<span class="done-review">« ${esc(b.review)} »</span>` : ''}
        </button>`).join('')
    : '<p class="muted">Aucun livre terminé pour l’instant. Le premier est le plus important !</p>';

  return `
    <div class="recap-head">
      <button class="icon-btn" data-action="home" aria-label="Retour à la bibliothèque">${ICON.back}</button>
      <h2>Bilan</h2>
      <div class="year-switch">
        <button class="icon-btn" data-year="${r.year - 1}" aria-label="Année précédente">${ICON.chevL}</button>
        <span>${r.year}</span>
        <button class="icon-btn" data-year="${r.year + 1}" ${r.year >= thisYear ? 'disabled' : ''} aria-label="Année suivante">${ICON.chevR}</button>
      </div>
    </div>

    <section class="card recap-hero">
      <div class="goal-num"><strong>${r.finishedBooks.length}</strong>${r.goal && r.year === thisYear ? ` / ${r.goal}` : ''}</div>
      <div class="goal-label">${plural(r.finishedBooks.length, 'livre terminé', 'livres terminés')} en ${r.year}</div>
      ${r.goal && r.year === thisYear ? `<div class="bar big"><i style="width:${Math.min(100, (r.finishedBooks.length / r.goal) * 100)}%"></i></div>` : ''}
      <div class="tiles two">
        <div class="tile"><b>${fmtDuration(r.seconds)}</b><span>de lecture</span></div>
        <div class="tile"><b>${r.pages}</b><span>${plural(r.pages, 'page lue', 'pages lues')}</span></div>
        <div class="tile"><b>${r.daysRead}</b><span>${plural(r.daysRead, 'jour de lecture', 'jours de lecture')}</span></div>
        <div class="tile"><b>${r.bestStreak} j</b><span>meilleure série</span></div>
      </div>
      ${r.daysRead ? `<p class="muted small center">En moyenne ${fmtDuration(r.avgPerDay)} les jours où tu lis.</p>` : ''}
    </section>

    <section class="card">
      <h3 class="card-title">Livres terminés par mois</h3>
      <div class="months" role="img" aria-label="Livres terminés par mois en ${r.year} : ${r.perMonth.map((n, i) => `${MONTHS[i]} ${n}`).join(', ')}">${monthBars}</div>
    </section>

    <section class="card">
      <h3 class="card-title">Calendrier de lecture</h3>
      <div class="heat-scroll" id="heatScroll">
        <div class="heat-months" style="grid-template-columns:repeat(${weeks}, 13px)">${monthLabels.join('')}</div>
        <div class="heat" style="grid-template-columns:repeat(${weeks}, 13px)">${cells.join('')}</div>
      </div>
      <div class="heat-legend" aria-hidden="true">Moins <i class="hc l0"></i><i class="hc l1"></i><i class="hc l2"></i><i class="hc l3"></i><i class="hc l4"></i> Plus</div>
      <p class="muted small">${r.dailyGoal ? `Le plus foncé : objectif de ${r.dailyGoal} min dépassé de moitié.` : 'Touche une case pour voir le détail du jour.'}</p>
    </section>

    <section class="card">
      <h3 class="card-title">Mon carnet de lecture</h3>
      <div class="done-list">${finishedList}</div>
    </section>`;
}

// ---- Écrans ----
function setupForm(conn = drive.getConnection()) {
  return `
    <form class="setup" data-form="connect">
      <label class="field">
        <span>Adresse du script (finit par /exec)</span>
        <input name="url" type="url" inputmode="url" required placeholder="https://script.google.com/macros/s/…/exec"
          value="${esc(conn.url)}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">
      </label>
      <label class="field">
        <span>Clé secrète</span>
        <input name="key" type="text" required value="${esc(conn.key)}"
          autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">
      </label>
      <p class="form-error" hidden></p>
      <button class="btn primary wide" type="submit">Connecter</button>
    </form>`;
}

function oldDeviceCard() {
  return `
    <section class="card notice">
      <h2>iOS ${iosVersion} est trop ancien</h2>
      <p>Liseuse a besoin d’iOS 15 ou plus récent pour ouvrir les livres.
      Mets ton iPhone à jour dans <em>Réglages → Général → Mise à jour logicielle</em>.</p>
    </section>`;
}

function installCard() {
  if (isStandalone()) return '';
  return `
    <section class="card install">
      <div class="install-head">
        <img src="icons/icon-192.png" alt="" class="install-icon">
        <div>
          <h3 class="card-title">Installe Liseuse sur ton téléphone</h3>
          <p class="muted">Elle s’ouvrira en plein écran depuis ton écran d’accueil, comme une vraie app, même hors ligne.</p>
        </div>
      </div>
      ${isIOS && !drive.isConfigured() ? '<p class="install-note">Installe-la <strong>avant</strong> de te connecter : sur iPhone, l’app installée ne partage pas les données de Safari.</p>' : ''}
      <button class="btn primary wide" data-action="install">${ICON.download} Installer l’app</button>
    </section>`;
}

function showInstall() {
  if (installPrompt) {
    installPrompt.prompt();
    installPrompt.userChoice.finally(() => { installPrompt = null; renderHome(); });
    return;
  }
  const body = isIOS ? `
    <ol class="steps install-steps">
      <li>Ouvre cette page dans <strong>Safari</strong>.</li>
      <li>Appuie sur <strong>Partager</strong> <span class="inline-ico">${ICON.share}</span>
        (en bas de l’écran sur iPhone, en haut sur iPad).</li>
      <li>Fais défiler et choisis <strong>Sur l’écran d’accueil</strong> <span class="inline-ico">${ICON.addSquare}</span>.</li>
      <li>Appuie sur <strong>Ajouter</strong>, puis ouvre Liseuse depuis ton écran d’accueil.</li>
    </ol>` : `
    <ol class="steps install-steps">
      <li>Ouvre le menu du navigateur (<strong>⋮</strong> ou <strong>…</strong>).</li>
      <li>Choisis <strong>Installer l’application</strong> ou <strong>Ajouter à l’écran d’accueil</strong>.</li>
      <li>Ouvre Liseuse depuis ton écran d’accueil.</li>
    </ol>`;
  openSheet('Installer Liseuse', body, () => {});
}

function scriptHelp() {
  openSheet('Mettre à jour le script', `
    <ol class="steps install-steps">
      <li>Sur un ordinateur, ouvre ton projet <strong>Liseuse</strong> sur <strong>script.google.com</strong>.</li>
      <li>Remplace tout le code par <a href="${SCRIPT_CODE_URL}" target="_blank" rel="noopener">la nouvelle version</a>,
        puis remets <strong>ta clé secrète</strong> à la place de <code>CHANGE_MOI</code>. Enregistre.</li>
      <li><strong>Déployer → Gérer les déploiements</strong> → ✏️ → Version : <strong>Nouvelle version</strong> → <strong>Déployer</strong>.</li>
      <li>L’adresse ne change pas : reviens ici et touche ↻.</li>
    </ol>`, () => {});
}

function renderHome() {
  renderSync();
  $('#installBtn').hidden = isStandalone();
  if (!$('#reader').hidden) return;
  const main = $('#main');
  const top = tooOld ? oldDeviceCard() : '';
  if (!drive.isConfigured()) {
    main.innerHTML = top + installCard() + `
      <section class="welcome">
        <div class="welcome-art" aria-hidden="true"></div>
        <h2>Lis davantage, une page à la fois.</h2>
        <p>Relie Liseuse à ton Google Drive : tes livres apparaîtront ici, et ta progression te suivra partout.</p>
      </section>
      <section class="card">
        <h3 class="card-title">Connexion à ton Drive</h3>
        <ol class="steps">
          <li>Sur un ordinateur, ouvre <strong>script.google.com</strong> → <em>Nouveau projet</em>.</li>
          <li>Colle-y <a href="${SCRIPT_CODE_URL}" target="_blank" rel="noopener">le code du script</a>
            et remplace <code>CHANGE_MOI</code> par ta clé secrète.</li>
          <li><em>Déployer → Nouveau déploiement → Application Web</em><br>
            Exécuter en tant que : <strong>Moi</strong> · Qui a accès : <strong>Tout le monde</strong>.</li>
          <li>Envoie-toi l’adresse obtenue (…/exec) par message ou e-mail, puis colle-la ici avec ta clé.</li>
        </ol>
        ${setupForm()}
      </section>`;
    return;
  }
  if (view === 'recap') {
    main.innerHTML = recapView();
    // Le calendrier s'ouvre sur la semaine en cours
    const hs = $('#heatScroll');
    const today = hs?.querySelector('.today');
    if (hs) hs.scrollLeft = today ? today.offsetLeft - hs.clientWidth + 40 : hs.scrollWidth;
    return;
  }
  main.innerHTML = top + statsSection() + librarySections();
}

// ---- Actions ----
async function refreshLibrary() {
  if (!drive.isConfigured()) { renderHome(); return; }
  if (!navigator.onLine) { toast('Hors ligne'); return; }
  refreshing = true;
  renderSync();
  try {
    library = await drive.listBooks();
    localStorage.setItem('l27.library', JSON.stringify(library));
    // Un script à jour renvoie le type de chaque fichier ; sinon, c'est l'ancienne version
    if (library.length) {
      scriptVersion = library.some((f) => f.kind) ? SCRIPT_VERSION : 1;
      localStorage.setItem('l27.scriptVersion', String(scriptVersion));
    }
  } catch (e) {
    console.error(e);
    toast(drive.explain(e));
  } finally {
    refreshing = false;
    renderHome();
  }
}

async function download(file, onProgress) {
  downloading.set(file.id, 0);
  renderHome();
  try {
    const data = await drive.downloadBook(file.id, Number(file.size) || 0, (p) => {
      downloading.set(file.id, p);
      onProgress?.(p);
      document.querySelectorAll(`[data-open="${CSS.escape(file.id)}"] .cover-dl i`)
        .forEach((i) => { i.style.width = p + '%'; });
    });
    const rec = { data, modifiedTime: file.modifiedTime, kind: kindOf(file) };
    await idb.set('files', file.id, rec);
    cachedIds.add(file.id);
    navigator.storage?.persist?.().catch(() => {});
    return rec;
  } finally {
    downloading.delete(file.id);
    renderHome();
  }
}

async function openBook(id) {
  const file = library.find((f) => f.id === id);
  if (!file || downloading.has(id)) return;
  let rec = await idb.get('files', id);
  const outdated = rec && file.modifiedTime && rec.modifiedTime !== file.modifiedTime;
  if (!rec && !navigator.onLine) {
    toast('Hors ligne : ce livre n’est pas encore téléchargé');
    return;
  }
  const book = { id, name: file.name, title: titleOf(file.name), kind: kindOf(file) };
  // On ouvre la liseuse tout de suite, pour que le tap réagisse immédiatement
  $('#home').hidden = true;
  if (!rec || (outdated && navigator.onLine)) {
    reader.showLoading(book, 'Téléchargement depuis ton Drive…');
    try {
      rec = await download(file, (p) => {
        if (reader.isWaitingFor(id)) reader.setLoading(`Téléchargement depuis ton Drive… ${p} %`);
      });
    } catch (e) {
      console.error(e);
      if (!rec) {
        if (reader.isWaitingFor(id)) reader.close();
        toast('Téléchargement impossible. ' + drive.explain(e));
        return;
      }
    }
    if (!reader.isWaitingFor(id)) return; // retour à la bibliothèque pendant le téléchargement
  }
  const b = store.book(id);
  await reader.open(book, rec.data, { page: b?.page || 1, pos: b?.pos || 0, cfi: b?.cfi || null });
}

function finishBook(id, name) {
  store.setStatus(id, name, 'finished');
  reviewSheet(id, name, true);
}

// ---- Avis ----
function reviewSheet(id, name, celebrate = false) {
  const b = store.book(id) || {};
  let rating = b.rating || 0;
  const s = store.stats();
  const cheer = s.goal
    ? `${s.finished} / ${s.goal} livres en ${s.year}. Continue comme ça !`
    : `${s.finished} ${plural(s.finished, 'livre terminé', 'livres terminés')} en ${s.year}.`;
  openSheet(celebrate ? 'Bravo, livre terminé !' : 'Mon avis', `
    <p class="review-book">${esc(titleOf(name || b.name || 'Livre'))}</p>
    ${celebrate ? `<p class="muted">${cheer}</p>` : ''}
    <div class="stars" role="radiogroup" aria-label="Ma note">
      ${[1, 2, 3, 4, 5].map((n) => `<button class="star ${n <= rating ? 'on' : ''}" data-sheet="star:${n}" role="radio" aria-checked="${n === rating}" aria-label="${n} sur 5">★</button>`).join('')}
    </div>
    <label class="field">
      <span>Ce que j’en ai pensé (facultatif)</span>
      <textarea id="reviewText" rows="4" placeholder="Un passage marquant, une impression…">${esc(b.review || '')}</textarea>
    </label>
    <button class="btn primary wide" data-sheet="save">Enregistrer</button>`,
  (action, close) => {
    if (action.startsWith('star:')) {
      const n = Number(action.slice(5));
      rating = rating === n ? 0 : n;
      document.querySelectorAll('#sheetBody .star').forEach((el, i) => {
        el.classList.toggle('on', i < rating);
        el.setAttribute('aria-checked', String(i + 1 === rating));
      });
    } else if (action === 'save') {
      store.setReview(id, name || b.name, rating, $('#reviewText').value);
      close();
      toast('Avis enregistré');
    }
  });
}

// ---- Envies ----
function wishSheet(id) {
  const w = id ? store.wishes().find((x) => x.id === id) : null;
  openSheet(w ? 'Mon envie' : 'Nouvelle envie', `
    <label class="field"><span>Titre</span><input id="wTitle" type="text" value="${esc(w?.title || '')}" placeholder="Titre du livre"></label>
    <label class="field"><span>Auteur·rice (facultatif)</span><input id="wAuthor" type="text" value="${esc(w?.author || '')}"></label>
    <label class="field"><span>Note (facultatif)</span><input id="wNote" type="text" value="${esc(w?.note || '')}" placeholder="Conseillé par…, vu à…"></label>
    <button class="btn primary wide" data-sheet="save">Enregistrer</button>
    ${w ? `<button class="sheet-item" data-sheet="got">Je l’ai ! Retirer de la liste</button>
           <button class="sheet-item danger" data-sheet="delete">Supprimer</button>` : ''}`,
  (action, close) => {
    if (action === 'save') {
      const title = $('#wTitle').value.trim();
      if (!title) { $('#wTitle').focus(); toast('Indique au moins un titre'); return; }
      store.saveWish(id, { title, author: $('#wAuthor').value.trim(), note: $('#wNote').value.trim() });
      close();
    } else if (action === 'got' || action === 'delete') {
      store.deleteWish(id);
      close();
      toast(action === 'got' ? 'Bonne lecture ! Ajoute le livre dans ton dossier Drive.' : 'Envie supprimée');
    }
  });
  if (!w) setTimeout(() => $('#wTitle')?.focus(), 250);
}

// ---- Feuilles (menus du bas) ----
function openSheet(title, bodyHtml, onAction) {
  const sheet = $('#sheet');
  $('#sheetTitle').textContent = title;
  $('#sheetBody').innerHTML = bodyHtml;
  sheet.hidden = false;
  requestAnimationFrame(() => sheet.classList.add('open'));
  sheet.onclick = (e) => {
    if (e.target === sheet || e.target.closest('[data-close]')) return closeSheet();
    const btn = e.target.closest('[data-sheet]');
    if (btn && !btn.disabled) onAction(btn.dataset.sheet, closeSheet);
  };
}

function closeSheet() {
  const sheet = $('#sheet');
  sheet.classList.remove('open');
  setTimeout(() => {
    if (sheet.classList.contains('open')) return;
    sheet.hidden = true;
    renderHome(); // les changements faits pendant que le menu était ouvert
  }, 200);
}

function bookMenu(id) {
  const file = library.find((f) => f.id === id);
  if (!file) return;
  const b = store.book(id);
  const status = b?.status || 'toread';
  const items = [];
  if (status !== 'finished') items.push(['finished', 'Marquer comme terminé']);
  if (status === 'finished') items.push(['review', b?.rating || b?.review ? 'Modifier mon avis' : 'Noter ce livre']);
  if (status !== 'reading') items.push(['reading', status === 'finished' ? 'Remettre en cours' : 'Marquer en cours']);
  if (status !== 'toread') items.push(['toread', 'Remettre dans « À lire »']);
  if (!cachedIds.has(id) && !downloading.has(id)) items.push(['download', 'Télécharger pour lire hors ligne']);
  if (cachedIds.has(id)) items.push(['uncache', 'Retirer du téléphone (reste sur le Drive)']);
  openSheet(titleOf(file.name),
    items.map(([a, l]) => `<button class="sheet-item ${a === 'uncache' ? 'danger' : ''}" data-sheet="${a}">${l}</button>`).join(''),
    async (action, close) => {
      if (action === 'review') { reviewSheet(id, file.name); return; }
      if (action === 'finished') { finishBook(id, file.name); return; }
      close();
      if (action === 'download') {
        try { await download(file); toast('Disponible hors ligne'); }
        catch (e) { toast('Téléchargement impossible. ' + drive.explain(e)); }
      } else if (action === 'uncache') {
        await idb.del('files', id);
        cachedIds.delete(id);
        toast('Livre retiré du téléphone');
      } else store.setStatus(id, file.name, action);
      renderHome();
    });
}

async function settingsMenu() {
  let storage = '';
  try {
    const est = await navigator.storage?.estimate?.();
    if (est) storage = `${(est.usage / 1e6).toFixed(0)} Mo utilisés sur le téléphone`;
  } catch { /* ignore */ }
  const body = `
    <label class="field">
      <span>Objectif de livres pour ${new Date().getFullYear()}</span>
      <div class="field-row">
        <input id="goalInput" type="number" inputmode="numeric" min="0" max="999" placeholder="Aucun" value="${store.goal || ''}">
        <button class="btn small" data-sheet="goal">Enregistrer</button>
      </div>
    </label>
    <label class="field">
      <span>Objectif quotidien (minutes de lecture)</span>
      <div class="field-row">
        <input id="dailyInput" type="number" inputmode="numeric" min="0" max="600" placeholder="Aucun" value="${store.dailyGoal || ''}">
        <button class="btn small" data-sheet="daily">Enregistrer</button>
      </div>
    </label>
    <div class="info">Dossier Drive : <strong>${esc(drive.folderName())}</strong></div>
    ${storage ? `<div class="info">${storage}</div>` : ''}
    <div class="info">Version ${APP_VERSION}${iosVersion ? ` · iOS ${iosVersion}` : ''}${scriptVersion ? ` · script v${scriptVersion}` : ''}</div>
    ${scriptVersion && scriptVersion < SCRIPT_VERSION ? '<button class="sheet-item" data-sheet="script">Mettre à jour le script (EPUB, collections)</button>' : ''}
    ${drive.isConfigured() ? `
    <button class="sheet-item" data-sheet="connection">Modifier la connexion au Drive</button>
    <button class="sheet-item danger" data-sheet="disconnect">Déconnecter ce téléphone</button>` : ''}`;
  openSheet('Réglages', body, (action, close) => {
    if (action === 'goal') {
      store.setGoal(Number($('#goalInput').value) || 0);
      close();
      toast('Objectif enregistré');
    } else if (action === 'daily') {
      store.setDailyGoal(Number($('#dailyInput').value) || 0);
      close();
      toast('Objectif quotidien enregistré');
    } else if (action === 'script') {
      scriptHelp();
    } else if (action === 'connection') {
      openSheet('Connexion au Drive', setupForm(), () => {});
    } else if (action === 'disconnect') {
      drive.disconnect();
      close();
      renderHome();
      toast('Téléphone déconnecté. Ta progression reste dans ton Drive.');
    }
  });
}

// ---- Toast ----
let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

// ---- Événements ----
document.addEventListener('click', (e) => {
  if (e.target.closest('#sheet') || e.target.closest('#reader')) return;
  const more = e.target.closest('[data-more]');
  if (more) { e.stopPropagation(); bookMenu(more.dataset.more); return; }
  const open = e.target.closest('[data-open]');
  if (open) { openBook(open.dataset.open); return; }
  const tip = e.target.closest('[data-tip]');
  if (tip) { toast(tip.dataset.tip); return; }
  const col = e.target.closest('[data-collection]');
  if (col) {
    collection = col.dataset.collection;
    localStorage.setItem('l27.collection', collection);
    renderHome();
    return;
  }
  const wish = e.target.closest('[data-wish]');
  if (wish) { wishSheet(wish.dataset.wish); return; }
  const review = e.target.closest('[data-review]');
  if (review) { reviewSheet(review.dataset.review, store.book(review.dataset.review)?.name); return; }
  const year = e.target.closest('[data-year]');
  if (year && !year.disabled) { recapYear = Number(year.dataset.year); renderHome(); return; }
  const action = e.target.closest('[data-action]')?.dataset.action;
  if (action === 'install') showInstall();
  else if (action === 'refresh') { refreshLibrary(); store.sync(); }
  else if (action === 'settings') settingsMenu();
  else if (action === 'wish-add') wishSheet(null);
  else if (action === 'script-help') scriptHelp();
  else if (action === 'recap') { view = 'recap'; recapYear = new Date().getFullYear(); renderHome(); window.scrollTo(0, 0); }
  else if (action === 'home') { view = 'home'; renderHome(); window.scrollTo(0, 0); }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('[data-open]')) openBook(e.target.dataset.open);
});
document.addEventListener('submit', async (e) => {
  const form = e.target.closest('[data-form="connect"]');
  if (!form) return;
  e.preventDefault();
  const btn = form.querySelector('[type="submit"]');
  const err = form.querySelector('.form-error');
  btn.disabled = true;
  btn.textContent = 'Connexion…';
  err.hidden = true;
  try {
    const r = await drive.connect(form.elements.url.value, form.elements.key.value);
    scriptVersion = r.version || 1;
    localStorage.setItem('l27.scriptVersion', String(scriptVersion));
    if (!$('#sheet').hidden) closeSheet();
    toast(r.folderCreated
      ? `Connecté ! Le dossier « ${r.folder} » a été créé dans ton Drive.`
      : 'Connecté à ton Drive');
    renderHome();
    refreshLibrary();
    store.sync();
  } catch (ex) {
    console.warn(ex);
    err.textContent = drive.explain(ex);
    err.hidden = false;
    btn.disabled = false;
    btn.textContent = 'Connecter';
  }
});

store.subscribe(() => { if ($('#reader').hidden && $('#sheet').hidden) renderHome(); });
store.onSync(renderSync);
window.addEventListener('online', () => { renderSync(); store.sync(); });
window.addEventListener('offline', renderSync);
document.addEventListener('visibilitychange', () => {
  // En quittant l'app : on envoie la progression. En revenant : on récupère celle des autres appareils.
  store.sync();
  if (document.visibilityState === 'visible' && $('#reader').hidden) refreshLibrary();
});

// ---- Démarrage ----
async function start() {
  if ('serviceWorker' in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        // Cherche une mise à jour à chaque retour dans l'app
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') reg.update().catch(() => {});
        });
      })
      .catch((e) => console.warn('SW', e));
    // Nouvelle version installée : on recharge (sauf pendant la lecture)
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloaded) return;
      const reload = () => { reloaded = true; location.reload(); };
      if ($('#reader').hidden) reload();
      else { pendingReload = reload; toast('Nouvelle version prête : elle s’appliquera en quittant le livre.'); }
    });
  }

  try {
    cachedIds = new Set(await idb.keys('files'));
    for (const [id, url] of await idb.getAll('covers')) covers.set(id, url);
  } catch (e) { console.warn('IndexedDB', e); }

  renderHome();
  // Prépare le moteur PDF en arrière-plan : l'ouverture du premier livre sera plus rapide
  setTimeout(() => loadPdfjs().catch(() => {}), 1500);
  if (drive.isConfigured()) {
    refreshLibrary();
    store.sync();
  }
}

start();
