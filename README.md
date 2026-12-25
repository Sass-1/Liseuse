# 📚 Liseuse — ma PWA de lecture

Liseuse PDF pour iPhone, synchronisée avec un dossier Google Drive.

- **Bibliothèque** : tous les PDF du dossier Drive `Livres` apparaissent dans l'app.
- **Lecture** : une page à la fois, tap à droite/gauche ou balayage pour tourner, zoom, thèmes clair/sépia/sombre.
- **Progression** : l'app reprend où tu t'étais arrêté·e ; statuts « À lire / En cours / Terminés ».
- **Statistiques** : livres terminés dans l'année (avec objectif facultatif), temps de lecture du jour et des 7 derniers jours, série de jours consécutifs.
- **Hors ligne** : un livre ouvert une fois reste disponible sans réseau.
- **Synchronisation** : la progression est enregistrée dans un fichier caché de ton Drive. Tu la retrouveras sur ta future tablette.

Aucun serveur : c'est un site statique hébergé gratuitement sur GitHub Pages.

---

## Mise en route (≈ 20 minutes, une seule fois)

### 1. Mettre l'app sur GitHub Pages

```bash
cd ~/Desktop/dd
git init && git add . && git commit -m "Liseuse"
git branch -M main
git remote add origin https://github.com/TON_PSEUDO/liseuse.git
git push -u origin main
```

Sur GitHub, crée d'abord le dépôt **liseuse** (public), vide. Ensuite :
**Settings → Pages → Source : Deploy from a branch → main / (root) → Save**.

Après une minute, l'app est en ligne sur `https://TON_PSEUDO.github.io/liseuse/`.

### 2. Créer l'accès Google Drive (Google Cloud Console)

1. Va sur <https://console.cloud.google.com/> et crée un projet (par ex. « Liseuse »).
2. **API et services → Bibliothèque** : cherche **Google Drive API**, puis clique sur **Activer**.
3. **API et services → Écran de consentement OAuth** (ou « Google Auth Platform ») :
   - Type d'utilisateur : **Externe**
   - Nom de l'app : Liseuse, avec ton e-mail comme contact
   - **Audience / Utilisateurs test** : ajoute **ton adresse Gmail**. Seul ce compte pourra se connecter.
   - Laisse l'app en mode **« Test »**. Aucune validation Google n'est nécessaire.
4. **Identifiants → Créer des identifiants → ID client OAuth** :
   - Type : **Application Web**
   - **Origines JavaScript autorisées** :
     - `https://TON_PSEUDO.github.io`
     - `http://localhost:5500` (pour tester sur l'ordinateur)
   - **URI de redirection autorisés** (avec le `/` final !) :
     - `https://TON_PSEUDO.github.io/liseuse/`
     - `http://localhost:5500/`
5. Copie l'**ID client**, qui ressemble à `1234-abcd.apps.googleusercontent.com`.

### 3. Coller l'ID client dans l'app

Ouvre `js/config.js` et remplace `REMPLACE_MOI.apps.googleusercontent.com` par ton ID client. Ensuite :

```bash
git commit -am "Config Google" && git push
```

### 4. Préparer le Drive

Dans Google Drive, crée un dossier nommé **`Livres`** et mets-y tes PDF. Sur l'iPhone, depuis l'app Google Drive : **+ → Importer**.

### 5. Installer sur l'iPhone

1. Ouvre `https://TON_PSEUDO.github.io/liseuse/` dans **Safari** (pas Chrome).
2. Appuie sur **Partager** ⎋, puis **Sur l'écran d'accueil**.
3. Lance **Liseuse** depuis l'écran d'accueil, puis **Se connecter avec Google**.
   - Google affiche « Google n'a pas validé cette application ». C'est normal, c'est ton app : **Continuer**.
   - **Coche les deux cases** d'accès à Google Drive.

---

## Bon à savoir

- **Session Google** : par sécurité, Google donne un accès valable environ 1 heure. Quand il expire, un bandeau « Reconnecter » apparaît ; un tap suffit. Entre-temps, tu peux continuer à lire les livres déjà téléchargés : la progression est gardée sur le téléphone et envoyée au Drive à la reconnexion.
- **Accès demandés** : lecture seule de ton Drive (l'app ne peut rien modifier ni supprimer dans tes fichiers), plus un petit espace caché réservé à l'app pour `progress.json`.
- **Sous-dossiers** : seuls les PDF placés directement dans `Livres` sont lus.
- **Renommer le dossier** : change `FOLDER_NAME` dans `js/config.js`.
- **Modifier l'app** : après un changement, incrémente `VERSION` dans `sw.js` (`v1` → `v2`), puis fais un push. L'iPhone prend la nouvelle version au lancement suivant (parfois au deuxième).
- **Tester sur l'ordinateur** : `python3 -m http.server 5500`, puis ouvre <http://localhost:5500>.

Livres gratuits et légaux en PDF : [Gallica](https://gallica.bnf.fr), [Wikisource](https://fr.wikisource.org) (bouton « Télécharger » → PDF), [ebooksgratuits.com](https://www.ebooksgratuits.com).

## Structure

```
index.html            page unique de l'app
css/style.css         styles
js/config.js          ⚙️ ID client Google + nom du dossier
js/app.js             bibliothèque, statistiques, réglages
js/reader.js          liseuse PDF (pdf.js)
js/drive.js           connexion Google + API Drive
js/store.js           progression, statistiques, synchronisation
js/db.js              stockage des PDF sur le téléphone (IndexedDB)
sw.js                 fonctionnement hors ligne
vendor/pdfjs/         pdf.js 4.10 (Mozilla, licence Apache 2.0)
```
