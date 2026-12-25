import * as drive from './drive.js';
import { store } from './store.js';
import { idb } from './db.js';
import { Reader, loadPdfjs } from './reader.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const titleOf = (name) => name.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').trim();

const ICON = {
  more: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>',
  download: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14"/></svg>',
  share: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M8 7l4-4 4 4M6 11H5v10h14V11h-1"/></svg>',
  addSquare: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 8v8M8 12h8"/></svg>',
  offline: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14"/></svg>',
};

const APP_VERSION = '6'; // à garder identique à VERSION dans sw.js

// Code du script à coller dans script.google.com
const SCRIPT_CODE_URL = 'https://github.com/Sass-1/Liseuse/blob/main/apps-script/Code.gs';

const COVER_COLORS = ['#7A4E3A', '#3E5C4A', '#4A5578', '#8A6A2F', '#6B4466', '#3F6B70', '#8C4A3C', '#55604A'];
const coverColor = (s) => {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COVER_COLORS[h % COVER_COLORS.length];
};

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
let refreshing = false;
let pendingReload = null;
let cachedIds = new Set();
const covers = new Map();
const downloading = new Map();

const reader = new Reader({
  onPage: (book, page, pages) => store.setPage(book.id, book.name, page, pages),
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
    syncing: 'Synchro…', offline: 'Hors ligne', error: 'Synchro en échec', auth: 'Clé refusée',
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
  if (!library.length) {
    return `
      <section class="card notice">
        <h2>Ta bibliothèque est vide</h2>
        <p>Ajoute des PDF dans le dossier <strong>« ${esc(drive.folderName())} »</strong> de ton Drive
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
      <p>Liseuse a besoin d’iOS 15 ou plus récent pour ouvrir les PDF.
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

function renderHome() {
  renderSync();
  $('#installBtn').hidden = isStandalone();
  if (!$('#reader').hidden) return;
  const main = $('#main');
  const top = (tooOld ? oldDeviceCard() : '');
  if (!drive.isConfigured()) {
    main.innerHTML = top + installCard() + `
      <section class="welcome">
        <div class="welcome-art" aria-hidden="true"></div>
        <h2>Lis davantage, une page à la fois.</h2>
        <p>Relie Liseuse à ton Google Drive : tes PDF apparaîtront ici, et ta progression te suivra partout.</p>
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
  if (!rec && !navigator.onLine) {
    toast('Hors ligne : ce livre n’est pas encore téléchargé');
    return;
  }
  const book = { id, name: file.name, title: titleOf(file.name) };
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
  await reader.open(book, rec.data, store.book(id)?.page || 1);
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
  if (!cachedIds.has(id) && !downloading.has(id)) items.push(['download', 'Télécharger pour lire hors ligne']);
  if (cachedIds.has(id)) items.push(['uncache', 'Retirer du téléphone (reste sur le Drive)']);
  openSheet(titleOf(file.name),
    items.map(([a, l]) => `<button class="sheet-item ${a === 'uncache' ? 'danger' : ''}" data-sheet="${a}">${l}</button>`).join(''),
    async (action, close) => {
      close();
      if (action === 'finished') finishBook(id, file.name);
      else if (action === 'download') {
        try { await download(file); toast('Disponible hors ligne'); }
        catch (e) { toast('Téléchargement impossible. ' + drive.explain(e)); }
      }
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
    <div class="info">Dossier Drive : <strong>${esc(drive.folderName())}</strong></div>
    ${storage ? `<div class="info">${storage}</div>` : ''}
    <div class="info">Version ${APP_VERSION}${iosVersion ? ` · iOS ${iosVersion}` : ''}</div>
    ${drive.isConfigured() ? `
    <button class="sheet-item" data-sheet="connection">Modifier la connexion au Drive</button>
    <button class="sheet-item danger" data-sheet="disconnect">Déconnecter ce téléphone</button>` : ''}`;
  openSheet('Réglages', body, (action, close) => {
    if (action === 'goal') {
      store.setGoal(Number($('#goalInput').value) || 0);
      close();
      toast('Objectif enregistré');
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
  const more = e.target.closest('[data-more]');
  if (more) { e.stopPropagation(); bookMenu(more.dataset.more); return; }
  const open = e.target.closest('[data-open]');
  if (open) { openBook(open.dataset.open); return; }
  const action = e.target.closest('[data-action]')?.dataset.action;
  if (action === 'install') showInstall();
  else if (action === 'refresh') { refreshLibrary(); store.sync(); }
  else if (action === 'settings') settingsMenu();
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
