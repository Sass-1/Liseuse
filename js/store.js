// Progression de lecture, statistiques, marque-pages, avis et envies.
// Sauvegardé sur le téléphone et synchronisé dans Google Drive (fusion appareil par appareil).
import * as drive from './drive.js';

const KEY = 'l27.state';
const DAY_MIN_SECONDS = 60; // une journée compte pour la série à partir d'1 minute

const deviceId = localStorage.getItem('l27.device') || (() => {
  const id = 'd' + Math.random().toString(36).slice(2, 10);
  localStorage.setItem('l27.device', id);
  return id;
})();

function empty() {
  return {
    v: 1,
    books: {},     // id -> { name, kind, status, page, pages, percent, pos, cfi, maxLoc, bookmarks, rating, review, … }
    daily: {},     // appareil -> { 'AAAA-MM-JJ': secondes }
    pagesDaily: {}, // appareil -> { 'AAAA-MM-JJ': pages lues }
    wishlist: {},  // id -> { title, author, note, created, updated, deleted }
    settings: { goal: null, dailyGoal: null, updated: 0 },
  };
}

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && s.v === 1) {
      const e = empty();
      return { ...e, ...s, settings: { ...e.settings, ...(s.settings || {}) } };
    }
  } catch { /* ignore */ }
  return empty();
}

export function dayKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const newer = (a, b) => (!a ? b : !b ? a : (b.updated || 0) > (a.updated || 0) ? b : a);

function mergePerDevice(target, ...sources) {
  for (const src of sources) {
    for (const [dev, days] of Object.entries(src || {})) {
      const t = (target[dev] ||= {});
      for (const [d, n] of Object.entries(days)) t[d] = Math.max(t[d] || 0, n);
    }
  }
  return target;
}

function merge(local, remote) {
  if (!remote || remote.v !== 1) return local;
  const out = empty();
  // Livres et envies : la version modifiée le plus récemment gagne
  for (const key of ['books', 'wishlist']) {
    const ids = new Set([...Object.keys(local[key] || {}), ...Object.keys(remote[key] || {})]);
    for (const id of ids) out[key][id] = newer(local[key]?.[id], remote[key]?.[id]);
  }
  // Temps et pages : séparés par appareil, on garde le maximum de chaque journée
  mergePerDevice(out.daily, remote.daily, local.daily);
  mergePerDevice(out.pagesDaily, remote.pagesDaily, local.pagesDaily);
  out.settings = { ...empty().settings, ...newer(local.settings, remote.settings) };
  return out;
}

let state = load();
const listeners = new Set();
const syncListeners = new Set();
let syncStatus = 'idle';
let syncing = null;
let pushTimer = null;

function saveLocal() {
  localStorage.setItem(KEY, JSON.stringify(state));
}

function changed() {
  saveLocal();
  listeners.forEach((fn) => fn());
  schedulePush();
}

function setSync(s) {
  syncStatus = s;
  syncListeners.forEach((fn) => fn(s));
}

function schedulePush() {
  if (pushTimer) return; // au plus une synchro toutes les 15 s pendant la lecture
  pushTimer = setTimeout(() => { pushTimer = null; store.sync(); }, 15_000);
}

function bookRec(id, name) {
  const b = (state.books[id] ||= { status: 'toread' });
  if (name) b.name = name;
  return b;
}

function addToday(map, n) {
  const days = (map[deviceId] ||= {});
  const d = dayKey();
  days[d] = (days[d] || 0) + n;
}

function sumPerDay(map) {
  const perDay = {};
  for (const days of Object.values(map || {})) {
    for (const [d, n] of Object.entries(days)) perDay[d] = (perDay[d] || 0) + n;
  }
  return perDay;
}

function shiftDay(offset, from = new Date()) {
  const d = new Date(from);
  d.setDate(d.getDate() + offset);
  return d;
}

export const store = {
  get syncStatus() { return syncStatus; },
  book: (id) => state.books[id],
  get goal() { return state.settings.goal; },
  get dailyGoal() { return state.settings.dailyGoal; },

  /**
   * Position de lecture.
   * pos: { kind, page, pages, percent, pos (fraction dans la page), cfi (EPUB), loc (≈ numéro de page) }
   */
  setPosition(id, name, p) {
    const b = bookRec(id, name);
    // Pages lues : on compte l'avancée (au plus 3 pages d'un coup, pour ignorer les sauts)
    if (typeof p.loc === 'number') {
      if (typeof b.maxLoc === 'number' && p.loc > b.maxLoc) addToday(state.pagesDaily, Math.min(3, p.loc - b.maxLoc));
      b.maxLoc = Math.max(b.maxLoc || 0, p.loc);
    }
    for (const k of ['kind', 'page', 'pages', 'percent', 'pos', 'cfi']) if (p[k] !== undefined) b[k] = p[k];
    if (b.status === 'toread') {
      b.status = 'reading';
      b.startedAt ||= Date.now();
    }
    b.updated = Date.now();
    changed();
  },

  setStatus(id, name, status) {
    const b = bookRec(id, name);
    b.status = status;
    b.finishedAt = status === 'finished' ? Date.now() : null;
    if (status === 'toread') { b.page = 1; b.percent = 0; b.pos = 0; b.cfi = null; b.startedAt = null; }
    if (status === 'reading') b.startedAt ||= Date.now();
    b.updated = Date.now();
    changed();
  },

  setReview(id, name, rating, review) {
    const b = bookRec(id, name);
    b.rating = rating || null;
    b.review = (review || '').trim() || null;
    b.updated = Date.now();
    changed();
  },

  addBookmark(id, name, bm) {
    const b = bookRec(id, name);
    b.bookmarks = [...(b.bookmarks || []), { ...bm, created: Date.now() }];
    b.updated = Date.now();
    changed();
  },

  removeBookmark(id, created) {
    const b = state.books[id];
    if (!b?.bookmarks) return;
    b.bookmarks = b.bookmarks.filter((x) => x.created !== created);
    b.updated = Date.now();
    changed();
  },

  addSeconds(sec) {
    if (sec <= 0) return;
    addToday(state.daily, sec);
    changed();
  },

  setGoal(n) {
    state.settings = { ...state.settings, goal: n > 0 ? Math.round(n) : null, updated: Date.now() };
    changed();
  },

  setDailyGoal(min) {
    state.settings = { ...state.settings, dailyGoal: min > 0 ? Math.round(min) : null, updated: Date.now() };
    changed();
  },

  // ---- Envies (livres à se procurer) ----
  wishes() {
    return Object.entries(state.wishlist)
      .filter(([, w]) => w && !w.deleted)
      .map(([id, w]) => ({ id, ...w }))
      .sort((a, b) => (b.created || 0) - (a.created || 0));
  },

  saveWish(id, data) {
    const wid = id || 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const prev = state.wishlist[wid] || { created: Date.now() };
    state.wishlist[wid] = { ...prev, ...data, deleted: false, updated: Date.now() };
    changed();
    return wid;
  },

  deleteWish(id) {
    if (!state.wishlist[id]) return;
    // On garde une trace de la suppression pour que la synchro la propage
    state.wishlist[id] = { deleted: true, updated: Date.now() };
    changed();
  },

  // ---- Statistiques ----
  stats() {
    const year = new Date().getFullYear();
    const finished = Object.values(state.books)
      .filter((b) => b.status === 'finished' && b.finishedAt && new Date(b.finishedAt).getFullYear() === year)
      .length;
    const perDay = sumPerDay(state.daily);

    const week = [];
    for (let i = 6; i >= 0; i--) {
      const d = shiftDay(-i);
      week.push({ label: 'DLMMJVS'[d.getDay()], seconds: perDay[dayKey(d)] || 0, today: i === 0, date: d });
    }

    let streak = 0;
    let i = (perDay[dayKey()] || 0) >= DAY_MIN_SECONDS ? 0 : -1; // aujourd'hui n'est pas encore « raté »
    while ((perDay[dayKey(shiftDay(i))] || 0) >= DAY_MIN_SECONDS) { streak++; i--; }

    return {
      year,
      finished,
      goal: state.settings.goal,
      dailyGoal: state.settings.dailyGoal,
      today: perDay[dayKey()] || 0,
      week,
      weekTotal: week.reduce((s, d) => s + d.seconds, 0),
      streak,
    };
  },

  /** Bilan d'une année : totaux, livres par mois, calendrier, meilleure série. */
  recap(year = new Date().getFullYear()) {
    const perDay = sumPerDay(state.daily);
    const pagesPerDay = sumPerDay(state.pagesDaily);
    const prefix = year + '-';
    let seconds = 0, pages = 0, daysRead = 0;
    for (const [d, s] of Object.entries(perDay)) if (d.startsWith(prefix)) { seconds += s; if (s >= DAY_MIN_SECONDS) daysRead++; }
    for (const [d, n] of Object.entries(pagesPerDay)) if (d.startsWith(prefix)) pages += n;

    // Meilleure série de l'année
    let best = 0, run = 0;
    const days = [];
    for (let d = new Date(year, 0, 1); d.getFullYear() === year; d.setDate(d.getDate() + 1)) {
      const key = dayKey(d);
      const s = perDay[key] || 0;
      days.push({ key, date: new Date(d), seconds: s, pages: pagesPerDay[key] || 0 });
      run = s >= DAY_MIN_SECONDS ? run + 1 : 0;
      best = Math.max(best, run);
    }

    const finishedBooks = Object.entries(state.books)
      .filter(([, b]) => b.status === 'finished' && b.finishedAt && new Date(b.finishedAt).getFullYear() === year)
      .map(([id, b]) => ({ id, ...b }))
      .sort((a, b) => a.finishedAt - b.finishedAt);
    const perMonth = new Array(12).fill(0);
    for (const b of finishedBooks) perMonth[new Date(b.finishedAt).getMonth()]++;

    return {
      year, seconds, pages, daysRead, bestStreak: best, days, perMonth, finishedBooks,
      goal: state.settings.goal, dailyGoal: state.settings.dailyGoal,
      avgPerDay: daysRead ? Math.round(seconds / daysRead) : 0,
    };
  },

  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  onSync(fn) { syncListeners.add(fn); return () => syncListeners.delete(fn); },

  /** Récupère la progression du Drive, fusionne, puis renvoie le résultat au Drive. */
  sync() {
    if (!drive.isConfigured()) { setSync('idle'); return Promise.resolve(); }
    if (!navigator.onLine) { setSync('offline'); return Promise.resolve(); }
    if (syncing) return syncing;
    syncing = (async () => {
      try {
        setSync('syncing');
        const remote = await drive.readRemoteState();
        const before = JSON.stringify(state);
        if (remote) state = merge(state, remote);
        saveLocal();
        if (JSON.stringify(state) !== before) listeners.forEach((fn) => fn());
        await drive.writeRemoteState(state);
        setSync('ok');
      } catch (e) {
        console.warn('Synchro impossible', e);
        setSync(e instanceof drive.AuthError ? 'auth' : 'error');
      } finally {
        syncing = null;
      }
    })();
    return syncing;
  },
};
