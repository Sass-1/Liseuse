// Connexion au Drive via ton script Google Apps Script personnel.
// L'adresse du script et la clé restent uniquement sur ce téléphone.

const URL_KEY = 'l27.scriptUrl';
const SECRET_KEY = 'l27.scriptKey';
const FOLDER_KEY = 'l27.folderName';

export class AuthError extends Error {}

export function getConnection() {
  return {
    url: localStorage.getItem(URL_KEY) || '',
    key: localStorage.getItem(SECRET_KEY) || '',
  };
}

export const isConfigured = () => {
  const c = getConnection();
  return !!(c.url && c.key);
};

export const folderName = () => localStorage.getItem(FOLDER_KEY) || 'Livres';

/** Message lisible pour une erreur de connexion. */
export function explain(e) {
  const m = e?.message || '';
  if (e instanceof AuthError || m === 'BAD_KEY') return 'Clé secrète incorrecte.';
  if (m === 'SECRET_NOT_SET') return 'Dans le script, remplace CHANGE_MOI par ta clé, puis redéploie.';
  if (m === 'BAD_URL') return 'L’adresse doit commencer par https://script.google.com/ et finir par /exec.';
  if (m === 'NOT_JSON' || e instanceof TypeError) {
    return navigator.onLine
      ? 'Le script ne répond pas. Vérifie l’adresse et que « Qui a accès » est sur « Tout le monde ».'
      : 'Pas de connexion internet.';
  }
  return 'Erreur du script : ' + m;
}

async function call(action, { params = {}, body = null, conn = getConnection() } = {}) {
  if (!conn.url || !conn.key) throw new AuthError('NOT_CONFIGURED');
  let res;
  if (body) {
    // text/plain évite la requête préalable CORS, que Apps Script ne gère pas
    res = await fetch(conn.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, key: conn.key, ...params, ...body }),
    });
  } else {
    const q = new URLSearchParams({ action, key: conn.key, ...params });
    res = await fetch(conn.url + (conn.url.includes('?') ? '&' : '?') + q);
  }
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { throw new Error('NOT_JSON'); }
  if (json.error === 'BAD_KEY') throw new AuthError('BAD_KEY');
  if (json.error) throw new Error(json.error);
  return json;
}

/** Vérifie l'adresse et la clé, puis les enregistre sur le téléphone. */
export async function connect(url, key) {
  url = url.trim();
  key = key.trim();
  if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(url.split('?')[0])) throw new Error('BAD_URL');
  const r = await call('ping', { conn: { url, key } });
  localStorage.setItem(URL_KEY, url);
  localStorage.setItem(SECRET_KEY, key);
  localStorage.setItem(FOLDER_KEY, r.folder || 'Livres');
  return r;
}

export function disconnect() {
  localStorage.removeItem(URL_KEY);
  localStorage.removeItem(SECRET_KEY);
}

export async function listBooks() {
  return (await call('list')).files || [];
}

const b64ToBytes = async (b64) =>
  new Uint8Array(await (await fetch('data:application/octet-stream;base64,' + b64)).arrayBuffer());

/** Télécharge un PDF par morceaux, avec progression (0–100). */
export async function downloadBook(id, size, onProgress) {
  const parts = [];
  let offset = 0;
  let total = size || 0;
  for (;;) {
    const r = await call('chunk', { params: { id, offset: String(offset) } });
    total = r.size;
    parts.push(await b64ToBytes(r.data));
    if (r.next == null) break;
    offset = r.next;
    onProgress?.(Math.min(99, Math.round((offset / total) * 100)));
  }
  onProgress?.(100);
  if (parts.length === 1) return parts[0].buffer;
  return new Blob(parts).arrayBuffer();
}

export async function readRemoteState() {
  return (await call('getProgress')).state || null;
}

export async function writeRemoteState(state) {
  await call('saveProgress', { body: { state } });
}
