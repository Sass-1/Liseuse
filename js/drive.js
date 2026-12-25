// Connexion Google (OAuth par redirection, compatible PWA iPhone) + accès à l'API Google Drive.
import { CONFIG } from './config.js';

const SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly', // lire le dossier de livres
  'https://www.googleapis.com/auth/drive.appdata',  // fichier caché de progression
].join(' ');

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const TOKEN_KEY = 'l27.token';
const STATE_KEY = 'l27.oauthState';
const SIGNED_KEY = 'l27.signedIn';

export class AuthError extends Error {}

export function isConfigured() {
  return !!CONFIG.CLIENT_ID && !CONFIG.CLIENT_ID.startsWith('REMPLACE');
}

// URL de l'app (le dossier qui contient index.html) — à déclarer dans Google Cloud.
export function redirectUri() {
  return location.origin + location.pathname.replace(/[^/]*$/, '');
}

function randomState() {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** À appeler au démarrage : récupère le jeton renvoyé par Google dans l'URL. */
export function handleRedirect() {
  const hash = location.hash;
  if (!hash.includes('access_token=') && !hash.includes('error=')) return null;
  const p = new URLSearchParams(hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search);
  const expected = localStorage.getItem(STATE_KEY);
  localStorage.removeItem(STATE_KEY);

  if (p.get('error')) return { error: p.get('error') };
  if (!expected || p.get('state') !== expected) return { error: 'state_mismatch' };
  const granted = p.get('scope') || '';
  if (!granted.includes('drive.readonly') || !granted.includes('drive.appdata')) {
    return { error: 'scope_missing' };
  }
  const expiresIn = Number(p.get('expires_in')) || 3600;
  localStorage.setItem(TOKEN_KEY, JSON.stringify({
    value: p.get('access_token'),
    exp: Date.now() + expiresIn * 1000,
  }));
  localStorage.setItem(SIGNED_KEY, '1');
  return { ok: true };
}

export function signIn() {
  const state = randomState();
  localStorage.setItem(STATE_KEY, state);
  const params = new URLSearchParams({
    client_id: CONFIG.CLIENT_ID,
    redirect_uri: redirectUri(),
    response_type: 'token',
    scope: SCOPES,
    include_granted_scopes: 'true',
    state,
  });
  location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + params);
}

export function signOut() {
  const t = token();
  if (t) {
    fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(t), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    }).catch(() => {});
  }
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(SIGNED_KEY);
  progressFileId = null;
}

function token() {
  try {
    const t = JSON.parse(localStorage.getItem(TOKEN_KEY));
    if (t && t.exp - 60_000 > Date.now()) return t.value;
  } catch { /* ignore */ }
  return null;
}

export const hasSession = () => !!token();
export const wasSignedIn = () => localStorage.getItem(SIGNED_KEY) === '1';

async function gfetch(url, opts = {}) {
  const t = token();
  if (!t) throw new AuthError('Pas de session');
  const res = await fetch(url, {
    ...opts,
    headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + t },
  });
  if (res.status === 401) {
    localStorage.removeItem(TOKEN_KEY);
    throw new AuthError('Session expirée');
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(`Drive ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return res;
}

async function listAll(q, fields, spaces) {
  const files = [];
  let pageToken;
  do {
    const p = new URLSearchParams({ q, fields: `nextPageToken, files(${fields})`, pageSize: '1000' });
    if (spaces) p.set('spaces', spaces);
    if (pageToken) p.set('pageToken', pageToken);
    const json = await (await gfetch(`${API}/files?${p}`)).json();
    files.push(...(json.files || []));
    pageToken = json.nextPageToken;
  } while (pageToken);
  return files;
}

const q = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

/** Liste les PDF du dossier de livres. */
export async function listBooks() {
  const folders = await listAll(
    `name='${q(CONFIG.FOLDER_NAME)}' and mimeType='application/vnd.google-apps.folder' and trashed=false`,
    'id',
  );
  if (!folders.length) {
    const e = new Error('Dossier introuvable');
    e.code = 'NO_FOLDER';
    throw e;
  }
  const parents = folders.map((f) => `'${f.id}' in parents`).join(' or ');
  return listAll(
    `(${parents}) and mimeType='application/pdf' and trashed=false`,
    'id,name,size,modifiedTime',
  );
}

/** Télécharge un PDF, avec progression (0–100). */
export async function downloadBook(id, size, onProgress) {
  const res = await gfetch(`${API}/files/${encodeURIComponent(id)}?alt=media`);
  if (!res.body || !size || !onProgress) return res.arrayBuffer();
  const reader = res.body.getReader();
  const out = new Uint8Array(size);
  let received = 0;
  const extra = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (received + value.length <= size) out.set(value, received);
    else extra.push(value);
    received += value.length;
    onProgress(Math.min(99, Math.round((received / size) * 100)));
  }
  if (!extra.length && received === size) return out.buffer;
  // Taille différente de celle annoncée : on reconstruit proprement.
  return new Blob([out.subarray(0, Math.min(received, size)), ...extra]).arrayBuffer();
}

// ---- Progression : fichier caché "progress.json" dans l'espace privé de l'app ----
let progressFileId = null;

export async function readRemoteState() {
  const files = await listAll(`name='progress.json'`, 'id', 'appDataFolder');
  if (!files.length) { progressFileId = null; return null; }
  progressFileId = files[0].id;
  return (await gfetch(`${API}/files/${progressFileId}?alt=media`)).json();
}

export async function writeRemoteState(state) {
  const body = JSON.stringify(state);
  if (progressFileId) {
    await gfetch(`${UPLOAD}/files/${progressFileId}?uploadType=media`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    return;
  }
  const boundary = 'liseuse' + randomState();
  const meta = { name: 'progress.json', parents: ['appDataFolder'], mimeType: 'application/json' };
  const multipart =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${boundary}--`;
  const res = await gfetch(`${UPLOAD}/files?uploadType=multipart&fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: multipart,
  });
  progressFileId = (await res.json()).id;
}
