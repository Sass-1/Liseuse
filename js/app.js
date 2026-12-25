import * as drive from './drive.js';
import { store } from './store.js';
import { idb } from './db.js';
import { Reader } from './reader.js';
import { CONFIG } from './config.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const titleOf = (name) => name.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').trim();

const ICON = {
  more: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>',
  offline: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14"/></svg>',
};

const COVER_COLORS = ['#7A4E3A', '#3E5C4A', '#4A5578', '#8A6A2F', '#6B4466', '#3F6B70', '#8C4A3C', '#55604A'];
const coverColor = (s) => {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COVER_COLORS[h % COVER_COLORS.length];
};

// ---- État de l'interface ----
let library = JSON.parse(localStorage.getItem('l27.library') || '[]');
let libraryError = localStorage.getItem('l27.libraryError') || null;
let refreshing = false;
let cachedIds = new Set();
const covers = new Map();
const downloading = new Map();

const reader = new Reader({
  onPage: (book, page, pages) => store.setPage(book.id, book.name, page, pages),
  onFinish: (book) => finishBook(book.id, book.name),
  onSeconds: (sec) => store.addSeconds(sec),
  onClose: () => { $('#home').hidden = false; renderHome(); store.sync(); },
  isFinished: (id) => store.book(id)?.status === 'finished',
  needsCover: (id) => !covers.has(id),
  onCover: (id, url) => { covers.set(id, url); idb.set('covers', id, url).catch(() => {}); },
  onError: (msg) => toast(msg),
});

// ---- Rendu ----
function fmtDuration(sec) {
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${String(m % 60).padStart(2, '0')}`;
}

function renderSync() {
  const el = $('#syncBadge');
  const labels = {
    syncing: 'Synchro…', offline: 'Hors ligne', error: 'Synchro en échec', auth: 'Session expirée',
  };
  const s = navigator.onLine ? store.syncStatus : 'offline';
  el.textContent = labels[s] || '';
  el.dataset.state = s;
  $('[data-action="refresh"]')?.classList.toggle('spin', refreshing);
}

function cover(file, size = '') {
  const url = covers.get(file.id);
  const title = titleOf(file.name);
  const inner = url
    ? `<img src="${url}" alt="">`
    : `<span class="cover-title">${esc(title)}</span>`;
  const dl = downloading.has(file.id)
    ? `<span class="cover-dl"><i style="width:${downloading.get(file.id)}%"></i></span>` : '';
  const off = cachedIds.has(file.id) ? `<span class="cover-badge" title="Disponible hors ligne">${ICON.offline}</span>` : '';
  return `<div class="cover ${size}" style="--c:${coverColor(file.name)}">${inner}${off}${dl}</div>`;
}

function statsSection() {
  const s = store.stats();
  const goalLine = s.goal
    ? `<div class="goal-num"><strong>${s.finished}</strong> / ${s.goal}</div>
       <div class="goal-label">livres terminés en ${s.year}</div>
       <div class="bar big"><i style="width:${Math.min(100, (s.finished / s.goal) * 100)}%"></i></div>`
    : `<div class="goal-num"><strong>${s.finished}</strong></div>
       <div class="goal-label">livre${s.finished > 1 ? 's' : ''} terminé${s.finished > 1 ? 's' : ''} en ${s.year}
       · <button class="link" data-action="settings">fixer un objectif</button></div>`;
  const max = Math.max(...s.week.map((d) => d.seconds), 600);
  const bars = s.week.map((d) => `
      <div class="wk ${d.today ? 'today' : ''}" title="${fmtDuration(d.seconds)}">
        <div class="wk-bar"><i style="height:${Math.round((d.seconds / max) * 100)}%"></i></div>
        <span>${d.label}</span>
      </div>`).join('');
  return `
    <section class="card stats">
      <div class="goal">${goalLine}</div>
      <div class="tiles">
        <div class="tile"><b>${fmtDuration(s.today)}</b><span>aujourd’hui</span></div>
        <div class="tile"><b>${fmtDuration(s.weekTotal)}</b><span>7 derniers j.</span></div>
        <div class="tile"><b>${s.streak} j</b><span>série</span></div>
      </div>
      <div class="week">${bars}</div>
    </section>`;
}

function librarySections() {
  if (libraryError === 'NO_FOLDER') {
    return `
      <section class="card notice">
        <h2>Crée ton dossier de livres</h2>
        <p>Dans Google Drive, crée un dossier nommé <strong>« ${esc(CONFIG.FOLDER_NAME)} »</strong>
        et mets-y tes PDF. Ensuite, reviens ici et actualise.</p>
        <button class="btn" data-action="refresh">Actualiser</button>
      </section>`;
  }
  if (!library.length) {
    return `
      <section class="card notice">
        <h2>Ta bibliothèque est vide</h2>
        <p>Ajoute des PDF dans le dossier <strong>« ${esc(CONFIG.FOLDER_NAME)} »</strong> de ton Drive
        (depuis l’app Google Drive : <em>+ → Importer</em>), puis actualise.</p>
        <p class="muted">Des livres gratuits et légaux en PDF : Gallica (BnF), Wikisource, ebooksgratuits.com.</p>
        <button class="btn" data-action="refresh">Actualiser</button>
      </section>`;
  }

  const statusOf = (f) => store.book(f.id)?.status || 'toread';
  const reading = library.filter((f) => statusOf(f) === 'reading')
    .sort((a, b) => (store.book(b.id).updated || 0) - (store.book(a.id).updated || 0));
  const toread = library.filter((f) => statusOf(f) === 'toread')
    .sort((a, b) => titleOf(a.name).localeCompare(titleOf(b.name), 'fr'));
  const finished = library.filter((f) => statusOf(f) === 'finished')
    .sort((a, b) => (store.book(b.id).finishedAt || 0) - (store.book(a.id).finishedAt || 0));

  const row = (f) => {
    const b = store.book(f.id);
    const pct = b?.pages ? Math.round((b.page / b.pages) * 100) : 0;
    return `
      <div class="row" data-open="${esc(f.id)}" role="button" tabindex="0">
        ${cover(f, 'small')}
        <div class="row-info">
          <div class="row-title">${esc(titleOf(f.name))}</div>
          <div class="row-meta">Page ${b?.page || 1}${b?.pages ? ' sur ' + b.pages : ''} · ${pct} %</div>
          <div class="bar"><i style="width:${pct}%"></i></div>
        </div>
        <button class="icon-btn" data-more="${esc(f.id)}" aria-label="Options">${ICON.more}</button>
      </div>`;
  };
  const tile = (f) => `
      <div class="tile-book" data-open="${esc(f.id)}" role="button" tabindex="0">
        ${cover(f)}
        <div class="tile-title">${esc(titleOf(f.name))}</div>
        <button class="icon-btn tile-more" data-more="${esc(f.id)}" aria-label="Options">${ICON.more}</button>
      </div>`;

  let html = '';
  if (reading.length) html += `<h2 class="section">En cours</h2><div class="rows">${reading.map(row).join('')}</div>`;
  if (toread.length) html += `<h2 class="section">À lire <span class="count">${toread.length}</span></h2><div class="grid">${toread.map(tile).join('')}</div>`;
  if (finished.length) html += `<h2 class="section">Terminés <span class="count">${finished.length}</span></h2><div class="grid">${finished.map(tile).join('')}</div>`;
  return html;
}

function renderHome() {
  renderSync();
  if (!$('#reader').hidden) return;
  const main = $('#main');
  if (!drive.isConfigured()) {
    main.innerHTML = `
      <section class="card notice">
        <h2>Presque prêt</h2>
        <p>Il reste à ajouter ton identifiant Google dans <code>js/config.js</code>.
        Les étapes sont dans le fichier <code>README.md</code>.</p>
      </section>`;
    return;
  }
  if (!drive.hasSession() && !drive.wasSignedIn()) {
    main.innerHTML = `
      <section class="welcome">
        <div class="welcome-art" aria-hidden="true"></div>
        <h2>Lis davantage, une page à la fois.</h2>
        <p>Connecte ton Google Drive : les PDF du dossier <strong>« ${esc(CONFIG.FOLDER_NAME)} »</strong>
        apparaîtront ici, et ta progression te suivra partout.</p>
        <button class="btn primary" data-action="signin">Se connecter avec Google</button>
      </section>`;
    return;
  }
  const banner = !drive.hasSession()
    ? `<div class="banner">
         <span>Session Google expirée. Ta progression reste enregistrée sur le téléphone.</span>
         <button class="btn small" data-action="signin">Reconnecter</button>
       </div>` : '';
  main.innerHTML = banner + statsSection() + librarySections();
}

// ---- Actions ----
async function refreshLibrary() {
  if (!drive.hasSession()) { renderHome(); return; }
  if (!navigator.onLine) { toast('Hors ligne'); return; }
  refreshing = true;
  renderSync();
  try {
    library = await drive.listBooks();
    libraryError = null;
  } catch (e) {
    if (e.code === 'NO_FOLDER') { library = []; libraryError = 'NO_FOLDER'; }
    else if (e instanceof drive.AuthError) { /* bandeau "session expirée" */ }
    else { console.error(e); toast('Impossible de lire ton Drive pour le moment'); }
  } finally {
    refreshing = false;
    localStorage.setItem('l27.library', JSON.stringify(library));
    if (libraryError) localStorage.setItem('l27.libraryError', libraryError);
    else localStorage.removeItem('l27.libraryError');
    renderHome();
  }
}

async function download(file) {
  downloading.set(file.id, 0);
  renderHome();
  try {
    const data = await drive.downloadBook(file.id, Number(file.size) || 0, (p) => {
      downloading.set(file.id, p);
      document.querySelectorAll(`[data-open="${CSS.escape(file.id)}"] .cover-dl i`)
        .forEach((i) => { i.style.width = p + '%'; });
    });
    const rec = { data, modifiedTime: file.modifiedTime };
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
  if (!rec || outdated) {
    if (drive.hasSession() && navigator.onLine) {
      try { rec = await download(file); }
      catch (e) {
        console.error(e);
        if (!rec) { toast('Le téléchargement a échoué'); return; }
      }
    } else if (!rec) {
      toast(navigator.onLine ? 'Reconnecte-toi à Google pour télécharger ce livre' : 'Hors ligne : ce livre n’est pas encore téléchargé');
      return;
    }
  }
  $('#home').hidden = true;
  await reader.open({ id, name: file.name, title: titleOf(file.name) }, rec.data, store.book(id)?.page || 1);
}

function finishBook(id, name) {
  store.setStatus(id, name, 'finished');
  const s = store.stats();
  toast(s.goal
    ? `Bravo ! ${s.finished} / ${s.goal} livres en ${s.year}`
    : `Bravo ! ${s.finished} livre${s.finished > 1 ? 's' : ''} terminé${s.finished > 1 ? 's' : ''} en ${s.year}`);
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
    if (btn) onAction(btn.dataset.sheet, closeSheet);
  };
}

function closeSheet() {
  const sheet = $('#sheet');
  sheet.classList.remove('open');
  setTimeout(() => { sheet.hidden = true; }, 200);
}

function bookMenu(id) {
  const file = library.find((f) => f.id === id);
  if (!file) return;
  const status = store.book(id)?.status || 'toread';
  const items = [];
  if (status !== 'finished') items.push(['finished', 'Marquer comme terminé']);
  if (status !== 'reading') items.push(['reading', status === 'finished' ? 'Remettre en cours' : 'Marquer en cours']);
  if (status !== 'toread') items.push(['toread', 'Remettre dans « À lire »']);
  if (cachedIds.has(id)) items.push(['uncache', 'Retirer du téléphone (reste sur le Drive)']);
  openSheet(titleOf(file.name),
    items.map(([a, l]) => `<button class="sheet-item ${a === 'uncache' ? 'danger' : ''}" data-sheet="${a}">${l}</button>`).join(''),
    async (action, close) => {
      close();
      if (action === 'finished') finishBook(id, file.name);
      else if (action === 'uncache') {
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
  const goal = store.goal || '';
  const body = `
    <label class="field">
      <span>Objectif de livres pour ${new Date().getFullYear()}</span>
      <div class="field-row">
        <input id="goalInput" type="number" inputmode="numeric" min="0" max="999" placeholder="Aucun" value="${goal}">
        <button class="btn small" data-sheet="goal">Enregistrer</button>
      </div>
    </label>
    <div class="info">Dossier Drive : <strong>${esc(CONFIG.FOLDER_NAME)}</strong></div>
    ${storage ? `<div class="info">${storage}</div>` : ''}
    ${drive.hasSession() || drive.wasSignedIn()
      ? '<button class="sheet-item danger" data-sheet="signout">Se déconnecter de Google</button>'
      : '<button class="sheet-item" data-sheet="signin">Se connecter avec Google</button>'}`;
  openSheet('Réglages', body, (action, close) => {
    if (action === 'goal') {
      store.setGoal(Number($('#goalInput').value) || 0);
      close();
      toast('Objectif enregistré');
    } else if (action === 'signout') {
      drive.signOut();
      close();
      renderHome();
    } else if (action === 'signin') {
      drive.signIn();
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
  const more = e.target.closest('[data-more]');
  if (more) { e.stopPropagation(); bookMenu(more.dataset.more); return; }
  const open = e.target.closest('[data-open]');
  if (open) { openBook(open.dataset.open); return; }
  const action = e.target.closest('[data-action]')?.dataset.action;
  if (action === 'signin') drive.signIn();
  else if (action === 'refresh') { refreshLibrary(); store.sync(); }
  else if (action === 'settings') settingsMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('[data-open]')) openBook(e.target.dataset.open);
});

store.subscribe(() => { if ($('#reader').hidden) renderHome(); });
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
  const r = drive.handleRedirect();
  if (r?.error === 'scope_missing') toast('Coche bien l’accès à Google Drive lors de la connexion');
  else if (r?.error && r.error !== 'access_denied') toast('Connexion Google impossible (' + r.error + ')');

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW', e));
  }

  try {
    cachedIds = new Set(await idb.keys('files'));
    for (const [id, url] of await idb.getAll('covers')) covers.set(id, url);
  } catch (e) { console.warn('IndexedDB', e); }

  renderHome();
  if (drive.hasSession()) {
    refreshLibrary();
    store.sync();
  }
}

start();
