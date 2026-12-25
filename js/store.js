// Progression de lecture et statistiques, sauvegardées sur le téléphone
// et synchronisées dans Google Drive (fusion appareil par appareil).
import * as drive from './drive.js';

const KEY = 'l27.state';
const DAY_MIN_SECONDS = 60; // une journée compte pour la série à partir d'1 minute

const deviceId = localStorage.getItem('l27.device') || (() => {
  const id = 'd' + Math.random().toString(36).slice(2, 10);
  localStorage.setItem('l27.device', id);
  return id;
})();

function empty() {
  return { v: 1, books: {}, daily: {}, settings: { goal: null, updated: 0 } };
}

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && s.v === 1) return { ...empty(), ...s };
  } catch { /* ignore */ }
  return empty();
}

export function dayKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function merge(local, remote) {
  if (!remote || remote.v !== 1) return local;
  const out = empty();
  // Livres : la version modifiée le plus récemment gagne
  const ids = new Set([...Object.keys(local.books), ...Object.keys(remote.books || {})]);
  for (const id of ids) {
    const a = local.books[id], b = remote.books?.[id];
    out.books[id] = !a ? b : !b ? a : (b.updated || 0) > (a.updated || 0) ? b : a;
  }
  // Temps de lecture : séparé par appareil, on garde le maximum de chaque journée
  for (const src of [remote.daily || {}, local.daily]) {
    for (const [dev, days] of Object.entries(src)) {
      const target = (out.daily[dev] ||= {});
      for (const [d, sec] of Object.entries(days)) target[d] = Math.max(target[d] || 0, sec);
    }
  }
  const rs = remote.settings || {};
  out.settings = (rs.updated || 0) > (local.settings.updated || 0) ? rs : local.settings;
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

export const store = {
  get syncStatus() { return syncStatus; },
  book: (id) => state.books[id],
  get goal() { return state.settings.goal; },

  setPage(id, name, page, pages) {
    const b = (state.books[id] ||= { status: 'toread' });
    b.name = name;
    b.page = page;
    b.pages = pages;
    if (b.status === 'toread') {
      b.status = 'reading';
      b.startedAt ||= Date.now();
    }
    b.updated = Date.now();
    changed();
  },

  setStatus(id, name, status) {
    const b = (state.books[id] ||= {});
    b.name = name;
    b.status = status;
    if (status === 'finished') b.finishedAt = Date.now();
    else b.finishedAt = null;
    if (status === 'toread') { b.page = 1; b.startedAt = null; }
    if (status === 'reading') b.startedAt ||= Date.now();
    b.updated = Date.now();
    changed();
  },

  addSeconds(sec) {
    if (sec <= 0) return;
    const days = (state.daily[deviceId] ||= {});
    const d = dayKey();
    days[d] = (days[d] || 0) + sec;
    changed();
  },

  setGoal(n) {
    state.settings = { goal: n > 0 ? Math.round(n) : null, updated: Date.now() };
    changed();
  },

  stats() {
    const year = new Date().getFullYear();
    const finished = Object.values(state.books)
      .filter((b) => b.status === 'finished' && b.finishedAt && new Date(b.finishedAt).getFullYear() === year)
      .length;

    const perDay = {};
    for (const days of Object.values(state.daily)) {
      for (const [d, sec] of Object.entries(days)) perDay[d] = (perDay[d] || 0) + sec;
    }
    const at = (offset) => { const d = new Date(); d.setDate(d.getDate() - offset); return d; };

    const week = [];
    for (let i = 6; i >= 0; i--) {
      const d = at(i);
      week.push({ label: 'DLMMJVS'[d.getDay()], seconds: perDay[dayKey(d)] || 0, today: i === 0 });
    }

    let streak = 0;
    let i = (perDay[dayKey()] || 0) >= DAY_MIN_SECONDS ? 0 : 1; // aujourd'hui n'est pas encore « raté »
    while ((perDay[dayKey(at(i))] || 0) >= DAY_MIN_SECONDS) { streak++; i++; }

    return {
      year,
      finished,
      goal: state.settings.goal,
      today: perDay[dayKey()] || 0,
      week,
      weekTotal: week.reduce((s, d) => s + d.seconds, 0),
      streak,
    };
  },

  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  onSync(fn) { syncListeners.add(fn); return () => syncListeners.delete(fn); },

  /** Récupère la progression du Drive, fusionne, puis renvoie le résultat au Drive. */
  sync() {
    if (!drive.hasSession()) { setSync(drive.wasSignedIn() ? 'auth' : 'idle'); return Promise.resolve(); }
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
