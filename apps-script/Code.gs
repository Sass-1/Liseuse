/**
 * Liseuse — script de connexion à Google Drive
 * =============================================
 * À coller dans un projet sur https://script.google.com (voir README.md).
 *
 * 1. Remplace CHANGE_MOI par une clé secrète de ton choix (pas d'espace).
 * 2. Déployer → Nouveau déploiement → Application Web
 *    - Exécuter en tant que : Moi
 *    - Qui a accès : Tout le monde
 * 3. Copie l'URL de l'application Web (…/exec) et colle-la dans Liseuse avec ta clé.
 *
 * Ce que fait ce script : il LIT les PDF du dossier « Livres » de ton Drive
 * (il le crée s'il n'existe pas) et y enregistre un petit fichier de progression.
 * Il ne supprime et ne modifie jamais tes livres.
 */

const SECRET = 'CHANGE_MOI';
const FOLDER_NAME = 'Livres';

// ---------------------------------------------------------------------------
const PROGRESS_FILE = '_liseuse-progression.json';
const CHUNK_BYTES = 6 * 1024 * 1024; // les PDF sont envoyés par morceaux de 6 Mo
const VERSION = 1;

// doGet / doPost sont appelées par l'app. Pour tester dans l'éditeur, lance plutôt « test ».
function doGet(e) {
  return handle_((e && e.parameter) || {});
}

function doPost(e) {
  let p = {};
  try { p = JSON.parse(e.postData.contents); } catch (err) { /* ignore */ }
  return handle_(p);
}

function handle_(p) {
  try {
    if (!SECRET || SECRET === 'CHANGE_MOI') return out_({ error: 'SECRET_NOT_SET' });
    if (p.key !== SECRET) return out_({ error: 'BAD_KEY' });

    switch (p.action) {
      case 'ping':
        return out_({ ok: true, version: VERSION, folder: FOLDER_NAME, folderCreated: !findFolder_() && !!folder_() });
      case 'list':
        return out_({ files: listBooks_() });
      case 'chunk':
        return out_(chunk_(String(p.id), Number(p.offset) || 0));
      case 'getProgress':
        return out_({ state: readProgress_() });
      case 'saveProgress':
        writeProgress_(p.state);
        return out_({ ok: true });
      default:
        return out_({ error: 'UNKNOWN_ACTION' });
    }
  } catch (err) {
    return out_({ error: String((err && err.message) || err) });
  }
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function findFolder_() {
  const it = DriveApp.getFoldersByName(FOLDER_NAME);
  return it.hasNext() ? it.next() : null;
}

function folder_() {
  return findFolder_() || DriveApp.createFolder(FOLDER_NAME);
}

function listBooks_() {
  const files = [];
  const it = folder_().getFilesByType(MimeType.PDF);
  while (it.hasNext()) {
    const f = it.next();
    if (f.isTrashed()) continue;
    files.push({
      id: f.getId(),
      name: f.getName(),
      size: f.getSize(),
      modifiedTime: f.getLastUpdated().toISOString(),
    });
  }
  return files;
}

function chunk_(id, offset) {
  const file = DriveApp.getFileById(id);
  // Sécurité : seuls les PDF du dossier de livres sont accessibles
  const folderId = folder_().getId();
  let allowed = false;
  const parents = file.getParents();
  while (parents.hasNext()) if (parents.next().getId() === folderId) { allowed = true; break; }
  if (!allowed || file.getMimeType() !== MimeType.PDF) throw new Error('FORBIDDEN');

  const bytes = file.getBlob().getBytes();
  const end = Math.min(offset + CHUNK_BYTES, bytes.length);
  return {
    size: bytes.length,
    data: Utilities.base64Encode(bytes.slice(offset, end)),
    next: end < bytes.length ? end : null,
  };
}

function progressFile_() {
  const it = folder_().getFilesByName(PROGRESS_FILE);
  return it.hasNext() ? it.next() : null;
}

function readProgress_() {
  const f = progressFile_();
  if (!f) return null;
  try { return JSON.parse(f.getBlob().getDataAsString()); } catch (err) { return null; }
}

function writeProgress_(state) {
  if (!state || typeof state !== 'object') throw new Error('BAD_STATE');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const content = JSON.stringify(state);
    const f = progressFile_();
    if (f) f.setContent(content);
    else folder_().createFile(PROGRESS_FILE, content, 'application/json');
  } finally {
    lock.releaseLock();
  }
}

/** Pour tester dans l'éditeur : sélectionne « test » puis Exécuter. */
function test() {
  Logger.log('Dossier : ' + folder_().getName());
  Logger.log('Livres trouvés : ' + listBooks_().length);
}
