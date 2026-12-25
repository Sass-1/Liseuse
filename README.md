# 📚 Liseuse — ma PWA de lecture

Liseuse PDF pour iPhone, synchronisée avec un dossier Google Drive.

- **Bibliothèque** : tous les PDF du dossier Drive `Livres` apparaissent dans l'app.
- **Lecture** : défilement vertical continu (par défaut) ou page par page (tap à droite/gauche ou balayage), zoom, thèmes clair/sépia/sombre.
- **Progression** : l'app reprend où tu t'étais arrêté·e ; statuts « À lire / En cours / Terminés ».
- **Statistiques** : livres terminés dans l'année (avec objectif facultatif), temps de lecture du jour et des 7 derniers jours, série de jours consécutifs.
- **Hors ligne** : un livre ouvert une fois reste disponible sans réseau.
- **Synchronisation** : la progression est enregistrée dans ton Drive. Tu la retrouveras sur ta future tablette.

Aucun serveur ni Google Cloud : l'app est un site statique sur GitHub Pages, et chaque personne relie **son propre Drive** grâce à un petit script Google Apps Script personnel.
**Rien de personnel n'est stocké dans ce dépôt.**

---

## Mise en route

### 1. Mettre l'app en ligne (une seule fois, par la personne qui héberge)

Dépôt GitHub → **Settings → Pages → Deploy from a branch → main / (root) → Save**.
L'app est ensuite en ligne sur `https://sass-1.github.io/Liseuse/`.

### 2. Créer son script de connexion au Drive (chaque utilisateur·rice, ≈ 5 min, sur ordinateur)

1. Va sur <https://script.google.com>, connecté·e à ton compte Google, puis **Nouveau projet**.
2. Efface le contenu de l'éditeur et colle tout le code de [`apps-script/Code.gs`](apps-script/Code.gs). Sur GitHub, le bouton « Copy raw file » copie tout d'un coup.
3. Tout en haut du code, remplace `CHANGE_MOI` par une **clé secrète** de ton choix, sans espace et facile à taper sur téléphone, par exemple `tortue-violette-58`.
4. Clique sur 💾 **Enregistrer** et renomme le projet « Liseuse ».
5. **Déployer → Nouveau déploiement** → icône ⚙️ → **Application Web** :
   - Exécuter en tant que : **Moi**
   - Qui a accès : **Tout le monde**
   - Clique sur **Déployer**.
6. Google demande d'**autoriser l'accès** :
   - Choisis ton compte.
   - Au message « Google n'a pas validé cette application », clique sur **Paramètres avancés → Accéder à Liseuse (non sécurisé)**. C'est normal : c'est ton propre script.
   - Clique sur **Autoriser**.
7. Copie l'**URL de l'application Web**, qui se termine par `/exec`.

> Pour vérifier que le script fonctionne : dans l'éditeur, sélectionne la fonction `test`, puis **Exécuter**. Le journal affiche le nombre de livres trouvés.

### 3. Installer l'app sur l'iPhone

1. Envoie-toi l'URL `/exec` (Notes, e-mail, message…) pour pouvoir la copier sur l'iPhone.
2. Ouvre `https://sass-1.github.io/Liseuse/` dans **Safari** (pas Chrome).
3. Appuie sur **Partager** ⎋, puis **Sur l'écran d'accueil**.
4. Lance **Liseuse** depuis l'écran d'accueil, puis colle l'URL et ta clé et appuie sur **Connecter**.

> Fais la connexion **dans l'app installée** et non dans Safari : sur iPhone, les deux ne partagent pas leurs données.

### 4. Ajouter des livres

Mets tes PDF dans le dossier **`Livres`** de ton Drive. Le script le crée automatiquement s'il n'existe pas. Sur iPhone, depuis l'app Google Drive : **+ → Importer**. Ensuite, dans Liseuse, appuie sur ↻.

---

## Bon à savoir

- **Compatibilité** : iPhone sous **iOS 15 ou plus récent** (iPhone 6s et suivants), ainsi qu'Android avec Chrome. Pour connaître ta version : Réglages → Général → Informations.
- **Ce que le script peut faire** : lire les PDF du dossier `Livres` et y écrire le fichier `_liseuse-progression.json`. Il ne modifie et ne supprime jamais tes livres. Google affiche un accès « Drive » large, parce que c'est le seul proposé pour les scripts, mais le code se limite à cela.
- **Garde ton URL et ta clé pour toi** : quelqu'un qui aurait les deux pourrait lire les PDF de ton dossier `Livres`.
- **Changer de clé** : modifie `SECRET` dans le script, puis **Déployer → Gérer les déploiements → ✏️ → Version : Nouvelle version → Déployer**. L'URL ne change pas. Mets ensuite la nouvelle clé dans Liseuse → Réglages.
- **Renommer le dossier** : change `FOLDER_NAME` dans le script, puis redéploie de la même façon.
- **Sous-dossiers** : seuls les PDF placés directement dans `Livres` sont lus.
- **Gros PDF** : ils sont téléchargés par morceaux de 6 Mo, une seule fois, puis gardés sur le téléphone.
- **Modifier l'app** : après un changement, incrémente `VERSION` dans `sw.js` (par exemple `v2` → `v3`), puis fais un push. L'iPhone prend la nouvelle version au lancement suivant (parfois au deuxième).
- **Tester sur l'ordinateur** : `python3 -m http.server 5500`, puis ouvre <http://localhost:5500>.

Livres gratuits et légaux en PDF : [Gallica](https://gallica.bnf.fr), [Wikisource](https://fr.wikisource.org) (« Télécharger » → PDF), [ebooksgratuits.com](https://www.ebooksgratuits.com).

## Structure

```
index.html            page unique de l'app
css/style.css         styles
js/app.js             bibliothèque, statistiques, réglages, connexion
js/reader.js          liseuse PDF (pdf.js)
js/drive.js           dialogue avec le script Apps Script
js/store.js           progression, statistiques, synchronisation
js/db.js              stockage des PDF sur le téléphone (IndexedDB)
sw.js                 fonctionnement hors ligne
apps-script/Code.gs   script à coller dans script.google.com (un par utilisateur·rice)
vendor/pdfjs/         pdf.js 3.11 legacy (Mozilla, licence Apache 2.0)
```
