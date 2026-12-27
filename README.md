# NFL Gameday

Web app personnelle qui affiche les résultats des matchs NFL de la saison en cours. Pour chaque match, on trouve les statistiques des deux équipes et tous les joueurs qui ont joué, équipe par équipe :

- ses quarterbacks ;
- ses joueurs offensifs (courses, réceptions, yards, TD) et sa ligne offensive ;
- ses défenseurs (interceptions, sacks, passes défendues, QB hits, pressions, plaquages) ;
- son kicker.

L'app propose aussi un classement par division, l'effectif de chaque équipe et une page par joueur.

Les données viennent de [nflverse](https://github.com/nflverse), via le package Python [`nflreadpy`](https://pypi.org/project/nflreadpy/). **L'app ne fait pas de suivi en direct** : les matchs terminés apparaissent quelques heures après la fin de la rencontre, et les matchs à venir avec leur date et leur heure (heure de Paris).

## Deux façons de l'utiliser

| | Mode local | Mode statique (en ligne) |
|---|---|---|
| Lancement | `py -m uvicorn app.main:app --reload` | Site sur Vercel, accès réservé à ton compte |
| Données | API FastAPI (`/api/...`), cache local rafraîchi toutes les 6 h | Fichiers JSON (`/data/....json`) régénérés par une GitHub Action, dans les 3 h qui suivent chaque publication nflverse |
| Bouton « Actualiser » (en bas de page) | Retélécharge les données en quelques secondes | Lance la GitHub Action, environ 2 minutes, et affiche la date des données |
| Usage | Développement | Consultation depuis n'importe où (PC, téléphone) |

Le front est le même dans les deux cas. Il détecte le mode tout seul grâce au fichier `config.js`, que l'export statique remplace. Tu n'as rien à modifier.

## Installation sous Windows

Prérequis : Python 3.13 ou plus récent, lancé avec la commande `py`, et Git. Toutes les commandes ci-dessous sont à taper dans **PowerShell**.

```powershell
git clone <url-du-depot> nfl-gameday   # ou copier le dossier
cd nfl-gameday
py -m venv .venv
.venv\Scripts\Activate.ps1
py -m pip install -r requirements.txt
```

Si PowerShell refuse d'exécuter `Activate.ps1` (« l'exécution de scripts est désactivée sur ce système »), autorise les scripts locaux pour ton utilisateur, puis relance l'activation :

```powershell
Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned
```

Une fois le venv activé, la commande `py` utilise le Python du venv. Tu peux le vérifier avec `py -c "import sys; print(sys.executable)"`, qui doit afficher un chemin dans `.venv`.

## Lancement

```powershell
.venv\Scripts\Activate.ps1
py -m uvicorn app.main:app --reload
```

Ouvre ensuite <http://127.0.0.1:8000>.

Au tout premier lancement, l'app télécharge la saison, ce qui prend 5 à 10 secondes. Les lancements suivants lisent le cache local.

La documentation interactive de l'API se trouve à l'adresse <http://127.0.0.1:8000/docs>.

### Pages

| Page | Adresse | Contenu |
|---|---|---|
| Semaine | `#/week/8` | Les matchs de la semaine, groupés par jour (heure de Paris), avec le score final ou l'heure du coup d'envoi. Sélecteur Week 1 à 18, puis playoffs. Sur mobile, on change de semaine en glissant le doigt ou par la feuille « Semaines » ; sur bureau, par la bande des semaines ou les flèches ← et → du clavier. |
| Match | `#/game/2026_08_CAR_GB` | Score final et par quart-temps, stade, météo si elle est connue, statistiques d'équipe comparées, MVP, et tous les joueurs qui ont joué (un sélecteur Attaque / Défense, plus un sélecteur d'équipe sur mobile ; deux colonnes sur bureau ; le kicker est avec l'attaque). |
| Équipes | `#/standings`, `#/standings/conference` | Un sélecteur Division / Conférence. Par conférence : les 16 équipes à la suite, avec leur rang, selon leur bilan. Par division : bilan et différence de points, avec un symbole à côté du nom quand le sort d'une équipe est connu (voir « Symboles de playoffs »). Chaque équipe mène à son effectif. Sur bureau, les quatre divisions d'une conférence sont côte à côte ; sur mobile, un sélecteur AFC / NFC. L'ancienne adresse `#/rosters` ouvre la même page. |
| Effectif | `#/roster/HOU` | L'effectif d'une équipe, avec un sélecteur Attaque / Défense / Spéciales / Réserve (blessés et équipe d'entraînement), puis par poste, dans l'ordre du depth chart, titulaires marqués d'un point orange. Numéro, poste, âge, taille, poids, université, draft. Une carte par joueur sur mobile, avec ses infos dessous, un tableau aux colonnes alignées sur bureau. Depuis la page Match, les logos de l'en-tête y mènent aussi. |
| Joueurs | `#/rankings/WR` | Le top 50 de chaque poste (QB, RB, WR, TE, EDGE, DT, LB, CB, S, K), toutes équipes confondues : un podium (couronne en or pour le premier, « 2e » en argent, « 3e » en bronze, carte cerclée de la même couleur), puis une liste, une ligne par joueur : rang, portrait, nom, équipe et une seule valeur. Le titre (« Score » par défaut) ouvre le choix de la stat à classer, en moyenne par match ou en total de la saison. Le bouton « Détails » affiche le tableau de toutes les stats, triable par les en-têtes. |
| Équipe type | `#/best/15`, `#/best/season` | Les meilleurs de chaque poste en attaque et en défense, sur des cartes joueurs qu'on fait défiler une par une. Toucher une carte la retourne : les stats sont au dos. La ligne offensive tient sur une seule carte d'équipe. Un sélecteur Semaine / Saison ; le titre ouvre le choix de la semaine. `#/best` ouvre la dernière semaine dont tous les matchs sont joués. Un sélecteur Attaque / Défense sur mobile, les deux côte à côte sur bureau. |
| Joueur | `#/player/00-0036264` | Totaux de la saison et ligne match par match (victoires en vert, défaites en rouge), limités aux stats clés du poste (QB, offensif, défensif ; fiche complète pour les autres postes). L'équipe de la carte est l'équipe actuelle, même si le joueur n'a pas encore de stat avec elle, et le poste est celui de la page Joueurs. |

## Actualisation des données

Les données sont gardées en cache dans `data/<saison>/`, sous forme de fichiers Parquet (environ 1,5 Mo) et d'un fichier `meta.json`.

- **Automatique** : si le cache a plus de **6 heures**, la requête suivante retélécharge la saison, ce qui la ralentit de quelques secondes.
- **Bouton « Actualiser »** : il se trouve en bas de chaque page et force un nouveau téléchargement. En ligne, voir « Bouton « Actualiser » du site ».
- **En ligne de commande** :

  ```powershell
  py -m app.refresh                # saison en cours
  py -m app.refresh --season 2025  # une autre saison
  ```

Si le téléchargement échoue (réseau coupé, GitHub indisponible…), l'app continue d'afficher les données déjà en cache et ne réessaie pas avant 10 minutes.

Pour repartir de zéro, supprime le dossier `data\`.

## Export statique

```powershell
py -m app.export                       # saison en cours, dans dist\
py -m app.export --season 2025 --out build
py -m app.export --refresh             # force le téléchargement nflverse (échoue s'il échoue)
```

L'export interroge l'app FastAPI elle-même, en mémoire et sans réseau. Chaque fichier JSON est donc exactement la réponse de l'endpoint correspondant (un test le vérifie) :

| Endpoint | Fichier |
|---|---|
| `/api/meta` | `data/meta.json`, avec en plus `generated_at`, la date de génération |
| `/api/teams` | `data/teams.json` |
| `/api/standings` | `data/standings.json` |
| `/api/rankings` | `data/rankings.json` |
| `/api/rosters` | `data/rosters.json` |
| `/api/rosters/{abbr}` | `data/rosters/{abbr}.json` (les 32 équipes) |
| `/api/madden` | `data/madden.json` |
| `/api/best/season` | `data/best/season.json` |
| `/api/best/{n}` | `data/best/{n}.json` (semaines commencées) |
| `/api/weeks/{n}` | `data/weeks/{n}.json` (playoffs inclus dès qu'ils sont au calendrier) |
| `/api/games/{game_id}` | `data/games/{game_id}.json` (matchs à venir inclus) |
| `/api/players/{player_id}` | `data/players/{player_id}.json` |

Le front (`app/static/`) est copié à la racine de `dist/`, en mode statique.

Repères pour la saison 2026 à la Week 16 :
- environ 2 800 fichiers, pour 30,7 Mo (un match joué pèse environ 6 Ko une fois compressé) ;
- environ 20 s de génération quand le cache est déjà là, plus le téléchargement avec `--refresh`.

Pour tester le site statique en local, **sans FastAPI** :

```powershell
py -m http.server 8080 -d dist
```

Ouvre ensuite <http://127.0.0.1:8080>.

## Tests

```powershell
py -m pytest
```

| Fichier | Ce qui est testé |
|---|---|
| `tests/test_key_players.py` | Joueurs d'un match par équipe : quarterbacks, scores et départages, joueurs sans stat tirés des snaps, équipes spéciales, pressions absentes, kickers, joueur échangé, abréviations d'équipe, fichier de pondérations. |
| `tests/test_rankings.py` | Classements par poste : sources de position, plusieurs joueurs par équipe, équipe actuelle d'un joueur échangé, moyenne par match et minimum de matchs, kicker. |
| `tests/test_best.py` | Équipe type : meilleurs de chaque poste sur une semaine et sur la saison, minimum de matchs, pressions, ligne offensive en bloc. |
| `tests/test_madden.py` | Import des notes Madden : dates, noms, rapprochement avec nflverse, cas ambigus, note la plus récente. |
| `tests/test_team_assets.py` | Couleurs d'équipe (contraste), chemins des logos, et version 48 px de chaque logo. |
| `tests/test_standings.py` | Calcul du classement. |
| `tests/test_clinch.py` | Symboles de playoffs : codes ESPN, étoile avant et après la finale de conférence, ESPN indisponible. Rang de conférence : ordre officiel, et départage simplifié quand ESPN manque ou contredit les bilans. |
| `tests/test_rosters.py` | Effectifs : dernière photo par équipe, blessés retirés du depth chart, ordre des postes et des joueurs, tri par numéro sans depth chart, statuts écartés ou en réserve. Logos des universités : correspondance des noms, homonymes, fichiers présents, choix de la variante sombre. |
| `tests/test_data_layer.py` | Cache et normalisation. |
| `tests/test_api.py` | API de bout en bout, sur une mini-saison fictive sans accès réseau, dont les matchs terminés sans stats (`stats_pending`) et l'état d'export lu par l'alerte. |
| `tests/test_check_updates.py` | Vérification légère de l'Action : saison en cours, empreinte des scores, décision d'export, alerte des matchs en retard. |

Pour contrôler la liste des joueurs d'un vrai match :

```powershell
py -m scripts.check_key_players 2026_08_CAR_GB
```

## Déploiement (Vercel, accès privé)

### Comment ça marche

Le fichier `.github/workflows/deploy.yml` est une GitHub Action à deux jobs : `check`, une vérification légère, et `deploy`, l'export complet suivi du déploiement. Elle se déclenche dans trois cas :
- **toutes les 3 heures** (00:41, 03:41… 21:41 UTC), du vendredi au mardi, de septembre à février. Seul le job `check` tourne d'abord ; `deploy` ne suit que si nflverse a publié quelque chose de nouveau ;
- à chaque push sur `main`, sauf si seuls des fichiers `.md` ou `scripts/` changent : `deploy` directement, avec les données en cache si elles ont moins de 6 h ;
- à la demande, depuis l'onglet Actions (**Run workflow**) : `deploy` directement, avec ou sans retéléchargement des données.

**Pourquoi toutes les 3 h** : nflverse publie les stats d'une journée de matchs à une heure variable (le lundi 9 novembre 2026, vers 14:15 UTC pour les matchs du dimanche), et GitHub peut retarder une exécution planifiée de plusieurs heures (7 h le dimanche 8 novembre). Une seule exécution par jour tombait trop souvent avant la publication.

**Le job `check`** (`scripts/check_updates.py`, bibliothèque standard seulement, sans installation, environ 20 s) :
1. relève la date de mise à jour des fichiers de match de la saison, via l'API GitHub des releases `nflverse-data` : stats joueurs et équipes par semaine, play-by-play, stats avancées défensives PFR, snaps ;
2. relit le calendrier (`games.csv`) et calcule une empreinte des scores. Ce fichier est republié toutes les heures, donc on compare son contenu, pas sa date. Les rosters et les depth charts ne sont pas surveillés : ils changent plusieurs fois par jour ;
3. compare ce relevé à celui du dernier export réussi, gardé dans le cache de l'Action (`.deploy-state/`). Le job `deploy` est lancé si un fichier ou un score a changé, ou si le dernier export a plus de 24 h (rafraîchissement quotidien des effectifs) ;
4. sinon, évalue l'alerte (voir plus bas) et s'arrête.

**Le job `deploy`** enchaîne :
1. Installer Python 3.13 et les dépendances.
2. Relever l'état des sources nflverse (avant le téléchargement : une publication pendant l'export sera vue au passage suivant).
3. Lancer `python -m app.export --refresh` (sans `--refresh` sur un push), qui télécharge les données nflverse et génère `dist/`, plus l'état des matchs (`--status-file`). **Si nflverse est injoignable, le workflow s'arrête ici** et le site garde sa version précédente.
4. Lancer les tests Python, puis ceux du middleware de protection (`node --test`). S'ils échouent, rien n'est déployé.
5. Comparer l'empreinte des données à celle du dernier déploiement. Si rien n'a changé et que l'exécution est planifiée, le déploiement est sauté. Un push ou un lancement manuel déploie toujours.
6. Déployer `dist/` en production avec la CLI Vercel (`vercel pull`, `vercel build`, `vercel deploy --prebuilt --prod`).
7. Enregistrer le nouvel état (relevé des sources, état des matchs, empreinte) dans le cache, puis évaluer l'alerte.

**Alerte par e-mail** : l'exécution échoue dans deux cas, et GitHub envoie alors un e-mail :
- un match terminé depuis plus de 24 h (coup d'envoi il y a plus de 28 h) n'a toujours pas de stats sur le site ;
- un match commencé depuis plus de 28 h n'a toujours pas de score.

Le résumé de l'exécution liste les matchs concernés. Les e-mails d'échec des workflows planifiés vont au dernier compte qui a modifié le `cron` : vérifie que **Settings → Notifications → Actions** envoie bien un e-mail, au moins pour les échecs (« Only notify for failed workflows »). Que faire : regarder si nflverse a publié (<https://github.com/nflverse/nflverse-data/releases>), puis lancer le workflow à la main.

**Consommation** (GitHub arrondit chaque job à la minute supérieure) :

| Poste | Par semaine en saison | Par mois en saison |
|---|---|---|
| Vérifications : 8 par jour, 5 jours sur 7 | 40 × 1 min | environ 175 min |
| Exports complets : nouvelles stats ou nouveaux scores, et rafraîchissement quotidien (environ 10 par semaine) | 10 × 1,5 min | environ 65 min |
| **Total planifié** | **environ 55 min** | **environ 240 min** |

À cela s'ajoutent environ 1,5 min par push ou lancement manuel. Aucune exécution planifiée de mars à août. Le quota gratuit d'un dépôt privé est de 2 000 minutes par mois : on en utilise environ 12 %.

Les dépendances pip, les paquets npm de la CLI Vercel et les données nflverse sont en cache entre deux exécutions ; la saison précédente, figée, n'est jamais retéléchargée. Une exécution bloquée s'arrête au bout de 15 minutes. Deux exécutions ne tournent jamais en même temps : la nouvelle attend la fin de celle en cours.

Les données ne sont jamais commitées dans le dépôt. Vercel ne déploie rien de lui-même à chaque push (`"git": { "deploymentEnabled": false }` dans `vercel.json`) : seule l'Action déploie.

### Mise en place, étape par étape

Ces étapes se font une seule fois, dans ton navigateur.

**1. Créer le compte et le projet Vercel**

1. Va sur <https://vercel.com/signup>, choisis le plan **Hobby** (gratuit), puis **Continue with GitHub**.
2. Dans le tableau de bord, clique sur **Add New… → Project**.
3. Dans **Import Git Repository**, autorise Vercel à accéder à ton compte GitHub. Choisis **Only select repositories → NFL-G**, puis clique sur **Import**.
4. Sur l'écran de configuration :
   - garde le nom proposé, ou choisis-en un (il donnera l'adresse `<nom>.vercel.app`) ;
   - laisse **Framework Preset** et les réglages de build tels quels : `vercel.json` les remplace.
5. Clique sur **Deploy**. **Ce premier déploiement peut échouer** (« No Output Directory named "dist" found ») : c'est normal, `dist/` n'existe pas dans le dépôt. Ce sont les déploiements de l'Action qui comptent.

**2. Créer le token et récupérer les deux identifiants**

1. **Le token** :
   1. Ouvre <https://vercel.com/account/tokens> et clique sur **Create**.
   2. Nom : `github-actions-nfl-g`. Portée (scope) : ton compte. Expiration : à ton choix. Note la date : il faudra recréer le token et mettre à jour le secret à l'échéance.
   3. **Copie-le tout de suite** : il ne sera plus jamais affiché. C'est la valeur de `VERCEL_TOKEN`.
2. **`VERCEL_PROJECT_ID`** : dans le projet, ouvre **Settings → General**. Copie **Project ID**, qui commence par `prj_`.
3. **`VERCEL_ORG_ID`** :
   1. Avec le sélecteur d'équipe en haut à gauche, va sur ton compte (ta « team » personnelle).
   2. Ouvre **Settings → General**.
   3. Copie **Team ID**, qui commence par `team_`.

**3. Ajouter les trois secrets dans GitHub**

1. Sur <https://github.com/G0sthlem11/NFL-G>, va dans **Settings → Secrets and variables → Actions**.
2. Clique sur **New repository secret**, trois fois :

   | Name | Secret |
   |---|---|
   | `VERCEL_TOKEN` | le token de l'étape 2 |
   | `VERCEL_ORG_ID` | l'identifiant `team_…` |
   | `VERCEL_PROJECT_ID` | l'identifiant `prj_…` |

Tant que ces secrets manquent, l'Action fait l'export et les tests, puis saute le déploiement avec un avertissement (pas d'échec).

**4. Créer le mot de passe et la clé de session**

Le site est protégé par un mot de passe, vérifié par `middleware.js` (voir « Protection du site » plus bas). Il lit deux variables d'environnement Vercel. **Elles ne doivent jamais apparaître dans le code ni dans le dépôt.**

1. Génère les deux valeurs sur ton PC, dans PowerShell. Chaque commande affiche une valeur aléatoire à copier :

   ```powershell
   # Mot de passe (24 caractères) : à garder dans ton gestionnaire de mots de passe
   $b = New-Object byte[] 18; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)
   # Clé de session (64 caractères) : tu n'en auras plus besoin après l'avoir collée dans Vercel
   $b = New-Object byte[] 48; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)
   ```

2. Dans le projet Vercel, ouvre **Settings → Environment Variables**. Ajoute les deux variables, en cochant au moins l'environnement **Production** :

   | Key | Value |
   |---|---|
   | `APP_PASSWORD` | le mot de passe (12 caractères minimum) |
   | `SESSION_SECRET` | la clé de session (32 caractères minimum) |

   Si tu le peux, coche **Sensitive** : la valeur ne sera plus affichée.

3. Une variable ajoutée ou modifiée ne prend effet **qu'au déploiement suivant**. Relance le workflow depuis l'onglet Actions.

Tant qu'une variable manque ou est trop courte, le site refuse tout avec une erreur 503, sauf les icônes. Il ne s'ouvre jamais par défaut.

**5. Régler la protection Vercel**

1. Dans le projet Vercel, ouvre **Settings → Deployment Protection**.
2. Laisse **Vercel Authentication** activé, mais choisis la portée **Standard Protection** au lieu de « All Deployments ».
3. Clique sur **Save**.

Avec ce réglage :
- l'adresse de production (`nfl-g.vercel.app`) est protégée par ton mot de passe, ce qui permet à Chrome et à Google de récupérer le manifeste et les icônes ;
- les adresses techniques de chaque déploiement (`nfl-g-xxxx.vercel.app`) restent derrière la connexion Vercel.

**6. Premier déploiement et vérification**

1. Sur GitHub, va dans l'onglet **Actions**, choisis **Déploiement Vercel**, puis **Run workflow → main → Run workflow**.
2. Attends la coche verte, environ 1 à 2 minutes. Le résumé de l'exécution affiche l'URL déployée.
3. Ouvre <https://nfl-g.vercel.app> dans une **fenêtre de navigation privée** : la page « Accès privé » de Gameday doit s'afficher. Saisis le mot de passe : le site s'affiche.
4. Sur ton téléphone, ouvre le site dans Chrome et connecte-toi. Choisis ensuite **⋮ → Installer l'application** (ou « Ajouter à l'écran d'accueil » puis « Installer »). L'app s'ouvre alors en plein écran. La session dure un an.

Pour contrôler la protection depuis un terminal, sans session :

```powershell
curl.exe -s -o NUL -w "%{http_code} %{redirect_url}`n" https://nfl-g.vercel.app/              # 302 vers /login
curl.exe -s -o NUL -w "%{http_code}`n" https://nfl-g.vercel.app/data/meta.json                # 401
curl.exe -s -o NUL -w "%{http_code} %{content_type}`n" https://nfl-g.vercel.app/icon-512.png  # 200 image/png
```

### Protection du site

C'est `middleware.js`, un Routing Middleware Vercel, qui protège le site en ligne. Il s'exécute avant chaque requête, sans aucune dépendance.

- **Accessibles sans connexion** : uniquement `manifest.webmanifest`, les quatre icônes PNG, `favicon.svg` et la page `/login`. C'est ce qu'il faut à Chrome, et aux serveurs de Google, pour créer l'application installable sur Android.
- **Tout le reste exige un cookie de session valide**, y compris `/data/*.json`. Sans cookie, les pages renvoient vers `/login` et les données répondent 401 ; le front renvoie alors vers la connexion, puis ramène sur la page demandée.
- **Cookie `gd_session`** : signé en HMAC-SHA256 avec `SESSION_SECRET`, `HttpOnly`, `Secure`, `SameSite=Lax`, valable **un an**.
  - Le lien « Se déconnecter », en pied de page, efface le cookie de l'appareil.
  - **Changer `SESSION_SECRET` puis redéployer déconnecte tous les appareils.**
- **Essais en boucle** : chaque échec ajoute un délai d'environ 1,5 s. Au-delà de 5 échecs en 15 minutes depuis une même adresse IP, la connexion est refusée (429). Ce compteur vit dans la mémoire de chaque instance du middleware et n'est pas partagé. **La vraie protection reste un mot de passe long et aléatoire**, d'où la commande de génération ci-dessus.
- **Tests** : `node --test "tests/js/*.test.js"` (Node 22).
- **Mode local** : le middleware ne sert que sur Vercel. Le mode local avec FastAPI n'est pas protégé, et n'a pas besoin de l'être.

### Bouton « Actualiser » du site

En bas de chaque page, il lance la GitHub Action de déploiement avec retéléchargement des données. L'app suit l'état toutes les 10 secondes, même si elle est fermée puis rouverte, et affiche les nouvelles données à la fin (environ 2 minutes, environ 2 minutes de quota GitHub Actions). Il ne donne pas de scores en direct : nflverse publie après les matchs.

- **Côté serveur** : `/api/refresh`, dans `middleware.js`. L'adresse exige une session valide, et un lancement n'est accepté que depuis le site lui-même.
- **Pas de doublon** : si une actualisation tourne déjà, le bouton la suit au lieu d'en lancer une autre. Après une réussite, il faut attendre 5 minutes.
- **Jeton GitHub** : la variable Vercel `REFRESH_GITHUB_TOKEN`. Le jeton reste côté serveur. Sans lui, seul le bouton est indisponible.

Pour créer ou renouveler le jeton :

1. Sur <https://github.com/settings/personal-access-tokens/new>, donne-lui un nom (`gameday-actualiser`) et une expiration. Note la date : le bouton cessera de marcher à ce moment-là.
2. **Repository access** : **Only select repositories**, puis **NFL-G** seulement.
3. **Permissions**, partie **Repositories** : ajoute **Actions**, en **Read and write**. Rien d'autre (« Metadata » en lecture s'ajoute tout seul).
4. **Generate token**, puis copie le jeton.
5. Dans le projet Vercel, **Settings → Environment Variables** : ajoute `REFRESH_GITHUB_TOKEN`, avec le jeton comme valeur, pour **Production**, en cochant **Sensitive**.
6. Relance le workflow depuis l'onglet Actions : la variable n'est prise en compte qu'au déploiement suivant.

### Limites de la version en ligne

- **Fraîcheur des données** : du vendredi au mardi, les stats d'un match arrivent sur le site dans les 3 h qui suivent leur publication par nflverse, en général quelques heures après le match. GitHub peut retarder une exécution planifiée de quelques minutes, parfois de plusieurs heures : le passage suivant rattrape alors le retard. Pour forcer une mise à jour, utilise le bouton « Actualiser ». Un match terminé dont les stats ne sont pas encore publiées affiche « Stats en attente de publication ».
- **Minutes GitHub Actions** : **environ 240 minutes par mois** en saison, soit environ 175 vérifications d'une minute et environ 45 exports complets d'une minute et demie. S'y ajoutent environ 1,5 min par push ou lancement manuel. Rien de mars à août. Le quota gratuit d'un dépôt privé est de 2 000 minutes par mois.
- **Compte GitHub bloqué** : si GitHub bloque le compte, par exemple pour un problème de facturation comme le 8 novembre 2026, aucune exécution ne démarre. Le résumé de l'exécution l'indique (« account is locked due to a billing issue ») et le site reste sur sa dernière version. Il faut régler le problème dans **Settings → Billing and licensing**, puis lancer le workflow à la main.
- **Token Vercel** : à son expiration, les déploiements échouent et le site reste sur sa dernière version. Il suffit alors de recréer le token et de mettre à jour le secret `VERCEL_TOKEN`.
- **Niveau de protection** : un mot de passe unique protège moins bien qu'un compte Vercel avec double authentification. Pour des statistiques NFL publiques, c'est un compromis acceptable. Garde le mot de passe pour toi seul, et change `SESSION_SECRET` en cas de doute.

## Comment sont listés les joueurs d'un match

Le détail est documenté en tête de [`app/data/key_players.py`](app/data/key_players.py). Les joueurs viennent des snaps du match (`load_snap_counts`, PFR) et leurs stats de `load_player_stats` (niveau hebdomadaire), **séparément pour chaque équipe**. Tant que les snaps d'un match ne sont pas publiés, seuls les joueurs avec une stat sont listés, sans la ligne offensive. La page affiche une colonne par équipe, dans l'ordre du tableau de score : l'équipe à l'extérieur à gauche, l'équipe à domicile à droite (un sélecteur d'équipe sur mobile). Pour chaque équipe :

1. **Quarterbacks** : tous les QB qui ont tenté une passe ou joué un snap offensif.
2. **Attaque**, QB exclus : tous les joueurs avec un snap offensif ou une stat offensive, rangés par `yards course + yards réception + 20 × TD (course + réception)`, puis ceux qui n'ont pas de stat, par nombre de snaps.
3. **Ligne offensive** : par nombre de snaps (un joueur de ligne qui marque un TD passe dans l'attaque).
4. **Défense** : tous les joueurs avec un snap défensif, et les défenseurs qui ont une stat en équipes spéciales (mention « équipes spéciales »). Même principe, avec le score `6 × INT + 4 × sacks + 3 × passes défendues + 2 × QB hits + 1,5 × pressions + 1 × plaquages (solo + assistés)`.
   - Les pressions viennent des stats avancées PFR (`load_pfr_advstats`, type `def`), reliées aux joueurs nflverse par `load_players` (`pfr_id` → `gsis_id`), puis jointes par joueur et par match.
   - Si PFR ne couvre pas un match, le score est calculé sans les pressions, et la page le signale.
5. **Kicker**, avec ses field goals réussis sur tentés, son plus long FG et ses extra points.

Chaque ligne indique le poste et le nombre de snaps joués. Un joueur sans aucune stat cette saison n'a pas de page : son nom n'est pas un lien.

**Équipe d'un joueur** : c'est celle de sa ligne de stats pour ce match (colonne `team`), pas son équipe actuelle. Un joueur échangé en cours de saison apparaît avec l'équipe pour laquelle il a joué ce jour-là : en 2026, Marvin Harrison Jr. figure avec ARI en Week 4, puis avec HOU en Week 7. Les abréviations sont ramenées à celles du calendrier (LAR → LA, JAC → JAX, WSH → WAS, OAK → LV…). Un joueur qui n'appartient à aucune des deux équipes du match est écarté et signalé par une erreur dans les logs.

Les égalités se départagent toujours dans le même ordre :
- **attaque** : le plus de TD, puis de yards, puis de réceptions ;
- **défense** : le plus d'interceptions et de sacks, puis de plaquages ;
- **en dernier recours** : le nombre de snaps, puis le nom, puis l'identifiant du joueur.

**MVP du match** : un seul joueur, choisi parmi les joueurs de l'équipe gagnante (des deux équipes en cas de match nul). Chaque catégorie a son score brut :
- **QB** : `0,4 × yards passe + 15 × TD passe − 20 × INT + yards course + 20 × TD course` ;
- **offensif** et **défensif** : les scores ci-dessus ;
- **kicker** : `3 × FG réussi + 1 × extra point + 1 par FG réussi de 50 yards ou plus`.

Ces scores n'ont pas la même échelle : un grand match défensif fait environ 35 points, un grand match offensif environ 200. Chaque score est donc converti en **percentile dans sa catégorie**. La référence est la distribution, sur la saison, du meilleur score de chaque équipe dans chaque match, parmi les joueurs réellement impliqués (QB avec au moins 10 passes, au moins une touche de balle, au moins une stat défensive, au moins une tentative au pied).

Comparer au meilleur de chaque équipe, plutôt qu'à toutes les lignes, évite un biais : une équipe a une vingtaine de défenseurs avec une stat mais un seul QB. Contre toutes les lignes, la défense remportait 77 MVP sur 121 en 2026, et les QB 5.

Le MVP est le percentile le plus élevé. Celui du kicker est multiplié par 0,66, pour qu'il ne gagne que sur un match décisif. En début de saison (moins de 48 matchs joués), la saison précédente complète les distributions. Les scores bruts, qui ordonnent les listes, ne changent pas : le percentile ne sert qu'à désigner le MVP.

Le MVP a sa propre carte, et un badge « MVP » dans la liste de son équipe. Pour vérifier les choix sur la saison, ou sur des matchs précis : `py -m scripts.calibrate_mvp [game_id ...]`.

Les pondérations et le barème du MVP sont dans [`app/data/key_players.toml`](app/data/key_players.toml). Après une modification, relance l'app ou l'export.

Pour vérifier le classement d'un match, avec le détail des scores : `py -m scripts.check_key_players 2026_08_CAR_GB`.

## Comment sont faits les classements par poste

Réglages : section `[rankings]` de [`app/data/key_players.toml`](app/data/key_players.toml) ; logique : `app/data/rankings.py`.

- **Poste** : la première position reconnue parmi `pff_position`, `ngs_position` et `position` (table `load_players`), puis la position des snaps et celle de `player_stats`. `pff_position` passe en premier parce qu'il distingue les pass rushers (`ED`) des linebackers (`LB`), alors que `position` met LB ou OLB pour les deux. Les codes de chaque poste (EDGE = ED, EDGE, DE, OLB…) sont dans la config.
- **Joueurs classés** : les 50 premiers du poste (`top`), toutes équipes confondues, blessés compris. Une équipe peut donc placer plusieurs joueurs. Le top 50 est recalculé pour chaque stat choisie.
- **Équipe** : l'équipe actuelle du joueur (dernière photo des rosters), avec les stats de toute sa saison. En 2026, Kirk Cousins compte pour MIN, plus pour LV. Un joueur sans équipe garde la dernière pour laquelle il a joué.
- **Score** : celui de la catégorie (score QB, offensif, défensif ou barème kicker du MVP), additionné sur toute la saison, puis divisé par les matchs joués.
- **Minimum de matchs** : le même à tous les postes, et il monte avec la saison, pour qu'un joueur peu vu ne prenne pas la tête. Aucune limite sur les 4 premiers matchs (`free_games`), puis la moitié des matchs, arrondie au-dessus (`min_share`). On compte les matchs de l'équipe qui en a joué le plus, sans les playoffs. En dessous, un joueur n'apparaît que si le poste n'a pas 50 joueurs au-dessus (QB, kickers), grisé en fin de classement.

  | Matchs joués | 1 à 4 | 5-6 | 7-8 | 9-10 | 11-12 | 13-14 | 15-16 | 17 |
  |---|---|---|---|---|---|---|---|---|
  | Minimum | aucun | 3 | 4 | 5 | 6 | 7 | 8 | 9 |

- **Cornerbacks** : un plaquage y vaut 0,5 point au lieu de 1. Un cornerback très visé plaque beaucoup, souvent après une passe réussie face à lui. Ce réglage (`weights`) vaut pour la page Joueurs et l'équipe type. Le MVP et la page d'un match gardent le barème commun.
- **Pourcentage de passes** : classé seulement à partir de 10 passes tentées par match.

## Comment est faite l'équipe type

Réglages : section `[best]` de [`app/data/key_players.toml`](app/data/key_players.toml) ; logique : `app/data/best.py`.

- **Formation** : attaque avec QB, RB, 3 WR, TE et une ligne offensive ; défense « nickel » avec 2 EDGE, 2 DT, 2 LB, 3 CB et 2 S.
- **Critère** : les premiers de chaque poste, avec les mêmes postes et le même score que la page Joueurs.
  - **Semaine** : le score du match, avec l'équipe du jour. Les pressions PFR ne comptent que si tous les matchs joués de la semaine sont couverts.
  - **Saison** : la moyenne par match, avec l'équipe actuelle, avec le même minimum de matchs que la page Joueurs.
- **Ligne offensive** : aucune stat gratuite ne note un joueur de ligne. La meilleure ligne est donc retenue en bloc : yards à la course de l'équipe, moins 15 par sack et 5 par QB hit concédés (moyenne par match sur la saison). Elle est résumée à une équipe, sans détailler ses joueurs.
- **Cartes** : un slider par unité. Toucher une carte la retourne : ses stats sont au dos, et un nouvel appui la remet à l'endroit. Une carte voisine vient en même temps au centre. Avec `prefers-reduced-motion`, un fondu remplace la rotation. Les cartes sont les mêmes que sur la page Joueurs (`futCard`) ; la ligne offensive a une carte d'équipe, avec le logo à la place du portrait et sans note, car Madden ne note pas une ligne. Les portraits sont ceux de la NFL, détourés. Pas de photos en action : les photos libres (Wikimedia Commons) sont souvent anciennes ou hors match, et les photos de presse sont payantes.

## Notes Madden

Les notes des cartes viennent d'un classeur Excel fourni à la main (un onglet par mise à jour, de « Launch Ratings » à « Week 6 Ratings » pour le fichier actuel). L'app ne les met pas à jour seule : EA interdit de les récupérer automatiquement. Le pied de page indique la mise à jour importée.

Pour passer à un classeur plus récent :

```powershell
py -m scripts.import_madden "C:\chemin\Madden 27 Ratings.xlsx" --dry-run   # montre le résultat sans rien écrire
py -m scripts.import_madden "C:\chemin\Madden 27 Ratings.xlsx"             # écrit app/data/madden.json
```

Il suffit ensuite de commiter `app/data/madden.json` (39 Ko). Le classeur n'est pas dans le dépôt.

- **Note retenue** : celle de l'onglet le plus récent où le joueur figure. La même note sert partout, y compris pour l'équipe type d'une semaine passée.
- **Rapprochement** : le classeur n'a que les identifiants d'EA. Un joueur est retrouvé par son nom, sa date de naissance et son équipe (règles en tête de `scripts/import_madden.py`). Un cas ambigu est laissé de côté.
- **Sans note** : un joueur introuvable n'a pas de note. Rien n'est estimé. Avec le classeur de la semaine 6, 2 283 joueurs des effectifs sur 2 624 ont une note.
- **Autre saison** : les notes d'une saison ne s'affichent pas la saison suivante.

## Drapeaux des joueurs

nflverse ne fournit pas la nationalité. Un joueur a donc le drapeau américain, sauf s'il figure dans `app/static/flags.js` (112 joueurs fin décembre 2026). Les drapeaux sont dans `app/static/flags/`, dessinés en formes simples à la même taille.

- **Sources** : la nationalité donnée par l'introduction de Wikipédia en anglais, croisée avec la citoyenneté et le pays de naissance de Wikidata (joueurs reliés par leur identifiant Pro Football Reference). Le lieu de naissance seul ne suffit jamais : Kyle Hamilton, né en Grèce, est américain.
- **Double nationalité avec les États-Unis** (« Jamaican-American ») : le drapeau de l'autre pays.
- **Double nationalité sans les États-Unis** : la citoyenneté indiquée par Wikidata, sinon le pays de naissance (David Ojabo, nigérian et écossais : Nigeria). Les Anglais et les Écossais ont le drapeau britannique.
- **Ajouter ou corriger un joueur** : une ligne dans `flags.js`, avec l'identifiant de l'adresse de sa page (`#/player/<id>`), et un SVG dans `flags/` si le pays est nouveau. La liste ne se met pas à jour seule : elle est à relire à chaque saison, avec les nouveaux joueurs.

## Comment sont faits les effectifs

Logique : `app/data/rosters.py`. Deux jeux de données nflverse, en cache comme les autres :
- **`load_rosters_weekly`** : on garde la **dernière semaine de chaque équipe**, et pas la dernière semaine globale. Une équipe au repos n'a pas de ligne cette semaine-là : en Week 9, elle reste sur sa photo de Week 8.
- **`load_depth_charts`** (ESPN) : seulement la dernière photo de chaque équipe, mise à jour deux fois par jour. Elle est souvent plus fraîche que le roster.

Les deux sont facultatifs. Sans depth chart, l'effectif est rangé par numéro.

Règles d'affichage :
- **Effectif principal** : les statuts `ACT` et `INA`.
  - `INA` est un inactif du jour du match, marqué « inactif ».
  - Un joueur de l'équipe d'entraînement appelé pour le match (`ACT`, code `P…`) est marqué « appelé ».
- **Onglet « Réserve »** :
  - **Réserve** : `RES`, `EXE`, `SUS`. Libellés : IR (`R01`), IR avec retour désigné (`R48`), PUP (`R04`), NFI (`R05`), « réserve » pour les autres codes.
  - **Équipe d'entraînement** : `DEV`.
- **Écartés** : les joueurs libérés (`CUT`) et retraités (`RET`).
- **Depth chart** : ESPN y laisse les blessés. On ne garde que les joueurs de l'effectif principal, puis on recalcule le rang dans chaque case. Un titulaire blessé laisse ainsi sa place au suivant.
  - Les rôles de retour et de holder (KR, PR, H) sont ignorés.
  - Un joueur listé à plusieurs postes prend sa meilleure case : le rang le plus bas, puis l'ordre du depth chart.
  - Le **titulaire** est le rang 1 de sa case.
- **Ordre** :
  1. l'unité ;
  2. le groupe de postes (QB, RB, WR, TE, ligne offensive ; ligne défensive, linebackers, cornerbacks, safeties ; K, P, LS) ;
  3. le rang, puis l'ordre des cases. Les titulaires viennent donc d'abord, dans l'ordre du depth chart (LT, LG, C, RG, RT) ;
  4. le numéro, pour les joueurs absents du depth chart, rangés d'après leur poste nflverse.
- **Affichage** :
  - taille et poids en métrique, avec les valeurs américaines au survol ;
  - âge calculé au jour de la consultation ;
  - université la plus récente (la première de la liste nflverse), toutes au survol, avec son logo quand il existe (voir « Couleurs et logos ») ;
  - draft sous la forme « 2018, 7e choix » : l'année (`entry_year`) et le rang du choix au total (`draft_number`), ou « Non drafté » ;
  - une seule grille de colonnes pour tous les postes de la page (largeurs fixes partagées, `table-layout: fixed`).
- **Liens** : un joueur mène à sa page `#/player/<id>` seulement s'il a au moins une stat cette saison (environ 88 % de l'effectif principal, peu de joueurs de l'équipe d'entraînement).

## Architecture

```
app/
  main.py            FastAPI : API JSON et service du front
  refresh.py         commande py -m app.refresh
  export.py          commande py -m app.export (site statique dans dist/)
  data/
    cache.py         téléchargement nflverse, cache Parquet (TTL 6 h)
    derive.py        scores par quart-temps et 1ers downs, tirés du play-by-play
    models.py        modèles Pydantic (Game, TeamStats, PlayerLine, KeyPlayers…)
    normalize.py     lignes nflverse vers modèles (heure de Paris, valeurs manquantes)
    key_players.py   joueurs d'un match (QB, attaque, ligne, défense, kickers) et MVP
    key_players.toml pondérations des scores et du MVP
    rankings.py      classements par poste (top 50, toutes équipes confondues)
    best.py          équipe type de la semaine et de la saison
    rosters.py       effectifs : dernières photos du roster et du depth chart, tri et regroupement
    college_logos.toml  correspondances manuelles université nflverse -> équipe ESPN
    madden.json      notes Madden : identifiant nflverse -> note (généré par scripts.import_madden)
    college_logos.json  université -> fichiers de logo (généré par scripts.fetch_college_logos)
    standings.py     classement
    clinch.py        équipes qualifiées, éliminées, championnes, et rang de conférence (classement ESPN)
    team_assets.py   couleurs d'équipe (contraste) et chemins des logos (128 et 48 px)
    repository.py    accès aux données normalisées
  static/            front HTML/CSS/JS vanilla (routage par #)
    app.js           pages, navigation et composants
    styles.css       système de design (variables en tête) et styles des pages
    anim.js          mouvements et gestes (pages, semaines, feuilles), réduits à un fondu si prefers-reduced-motion
    vendor/motion.js Motion 14.4.0 (https://motion.dev, MIT), copie locale
    flags.js         pays des joueurs étrangers ou à double nationalité
    flags/           drapeaux des cartes joueurs (SVG)
    logos/           logos des équipes (128 px), logos/dark/ pour le thème sombre, logos/48/ en petit,
                     logos/college/ pour les universités (48 px)
scripts/             exploration des données et contrôles ; check_updates.py : vérification légère de l'Action
tests/               pytest et jeux d'exemple (fixtures/)
vercel.json          configuration Vercel (sert dist/, en-têtes de cache)
middleware.js        protection par mot de passe du site en ligne (Routing Middleware)
package.json         déclare middleware.js en module ES ; aucune dépendance
.github/workflows/   deploy.yml : export et déploiement automatiques
```

Le front ne voit jamais les DataFrames bruts : il ne reçoit que les modèles Pydantic, en JSON.

| Endpoint | Rôle |
|---|---|
| `GET /api/meta` | Saison, semaines disponibles, semaine courante, date de mise à jour. |
| `GET /api/teams` | Les 32 équipes. |
| `GET /api/weeks/{n}` | Les matchs d'une semaine (19 à 22 pour les playoffs). |
| `GET /api/games/{game_id}` | Un match, avec stats d'équipe, MVP et joueurs. |
| `GET /api/standings` | Le classement. |
| `GET /api/rankings` | Les classements par poste. |
| `GET /api/madden` | Les notes Madden, par joueur. |
| `GET /api/best/{n}`, `GET /api/best/season` | L'équipe type d'une semaine ou de la saison. |
| `GET /api/players/{player_id}` | La saison d'un joueur. |
| `GET /api/rosters` | Les 32 équipes, avec bilan et taille de l'effectif. |
| `GET /api/rosters/{abbr}` | L'effectif d'une équipe (ex. `HOU`), groupé par unité et par poste. |
| `POST /api/refresh` | Forcer l'actualisation. |

## Design du front

Principes du skill apple-design, en HTML, CSS et JavaScript sans framework. Les règles à suivre sont dans la section « Design » de `CLAUDE.md`, les variables en tête de `app/static/styles.css`.

- **Navigation** : quatre onglets, Matchs, Équipes, Joueurs et Équipe type, en bas sur mobile et en haut sur bureau. En haut, une seule ligne : le logo, le titre de la page, puis ses boutons (les flèches de semaine). Elle reste visible au défilement. Les pages Match, Effectif et Joueur s'ouvrent par-dessus, avec un bouton retour à la place du logo sur mobile.
- **Historique** : ouvrir un détail ajoute une étape ; changer de semaine, de vue ou de poste la remplace. Le bouton retour d'Android ferme d'abord une feuille ouverte, puis revient à la page précédente, à la même position de défilement. Un rechargement garde l'historique de la session.
- **Composants** (dans `app.js`) : `segmented` (sélecteur à curseur), `openSheet` (feuille qui monte du bas, panneau centré sur bureau), `teamBadge` et `logoImg` (logos), `headshot` (portraits), `statCells` (suite de stats). Les listes sont des groupes `.group`, les tableaux des `.data`.
- **Carte joueur « Ultimate Team »** (`futCard` dans `app.js`, `.fut` dans `styles.css`) : note et poste en haut à gauche, portrait coupé aux bords de la carte, nom de famille en gras, drapeau et logo. Le fond part de la couleur d'équipe, en haut, et s'assombrit peu à peu jusqu'au noir. Cette couleur vient de `FUT_COLORS` (`app.js`) : une nuance par équipe, tirée de ses couleurs, pour ne pas confondre deux équipes proches (Seahawks en vert, Broncos en orange foncé, Cowboys en bleu argenté). Un voile sombre léger met en avant le nom, le drapeau et le logo sans cacher le maillot. Un nom long rétrécit pour tenir sur la carte. C'est une exception voulue aux règles de design (dégradé et couleur d'équipe en fond), qui ne vaut que pour cette carte. Le drapeau vient de `flags.js` (voir « Drapeaux des joueurs »).
  - **Où** : MVP d'un match, podium de la page Joueurs, équipe type, en-tête d'un joueur, effectifs sur mobile. Les listes de joueurs d'un match et les tableaux gardent les petits portraits.
  - **Note** : la note générale Madden du joueur (voir « Notes Madden »). Un joueur introuvable dans le classeur n'a pas de note.
- **Mouvements** (dans `anim.js`, avec Motion) : ressorts qui partent de la position affichée, gardent la vitesse du doigt et peuvent être interrompus.
- **Thèmes** : clair et sombre selon le réglage du système. Les réglages `prefers-reduced-motion`, `prefers-reduced-transparency` et `prefers-contrast` sont respectés.
- **Barres du système sur Android** : la barre du haut suit les balises `theme-color` de la page. Celle du bas (gestes) prend le `theme_color` du manifeste, qui n'accepte qu'une couleur pour les deux thèmes. Le manifeste n'a donc volontairement pas de `theme_color` : la barre suit alors le thème du téléphone. `background_color` (écran de lancement) est noir. Une app déjà installée garde les anciennes couleurs jusqu'à ce que Chrome la mette à jour, ou jusqu'à sa réinstallation.
- **Page de connexion** : elle est dans `middleware.js`, avec ses propres styles et sans aucune ressource externe. Si une couleur change dans `styles.css`, il faut la reporter dans cette page.

## Source et limites

- **Source** : nflverse publie ses jeux de données sur GitHub. On utilise le calendrier et les résultats, les stats par joueur et par équipe, les stats avancées défensives de PFR (pressions), la table des joueurs (correspondance des identifiants PFR et nflverse, positions), les snaps par match (PFR), les équipes, le play-by-play, les rosters hebdomadaires et les depth charts (ESPN).
- **Pas de direct** : nflverse met à jour ses données **quelques heures après les matchs**. En attendant :
  - un match commencé depuis plus de 4 h mais encore sans score affiche « Score en attente » au lieu de « À venir » ;
  - un match terminé dont les stats des joueurs ne sont pas encore publiées affiche « Stats en attente » dans la liste, et « Stats en attente de publication » sur sa page, à la place des tableaux.
- **Météo** : elle n'est renseignée que pour une partie des matchs en extérieur, et quasiment jamais sous dôme. Elle s'affiche seulement quand elle existe.
- **Statistiques des joueurs** : `player_stats` ne contient que les joueurs ayant au moins une stat dans le match. Sur la page d'un match, les autres joueurs viennent des snaps et apparaissent sans stat. La fiche d'un kicker ne contient pas ses field goals, qui sont dans le classement des kickers et sur la page de chaque match.
- **Classement** : les bilans sont calculés à partir des résultats. Les équipes sont classées selon leur bilan, par division et par conférence : une équipe peut donc être devant un premier de division, contrairement à l'ordre des têtes de série en playoffs. À bilan égal, l'ordre suit le classement d'ESPN, qui applique les départages officiels. Si ESPN ne répond pas, ou si son ordre contredit nos bilans (il peut avoir quelques matchs d'avance), le départage est simplifié : confrontations directes, puis division, conférence et différence de points pour une division ; premiers de division d'abord, puis conférence et différence de points pour une conférence. Dans de rares cas d'égalité, l'ordre peut alors différer du classement officiel.
- **Symboles de playoffs** (page Équipes, logique dans `app/data/clinch.py`) : une coupe pour la division assurée, un cadenas pour la qualification assurée, une croix pour une équipe éliminée, une étoile pour la première place de la conférence assurée. Après la finale de conférence, l'étoile passe au vainqueur. Une légende est en bas de la page.
  - Le statut vient du classement public d'ESPN (`site.api.espn.com`, sans clé), qui applique les départages officiels. Il est téléchargé avec les autres données : il change donc à l'actualisation, pas en direct.
  - Si ESPN ne répond pas, la page s'affiche sans symboles jusqu'à l'actualisation suivante.
- **Playoffs** : les semaines WC, DIV, CONF et SB apparaissent dès que nflverse les ajoute au calendrier.
- **Couleurs et logos** :
  - **Couleurs** : `team_color` / `team_color2` de nflverse. Elles ne servent qu'aux barres de comparaison des stats d'équipe, sur la page d'un match. Chaque équipe prend sa couleur secondaire quand la principale contraste trop peu avec le fond (moins de 2:1, calcul WCAG dans `app/data/team_assets.py`), séparément pour le thème clair et le sombre.
  - **Logos partout** : chaque équipe s'affiche avec son logo, suivi de son abréviation de 3 lettres (`teamBadge` dans `app.js`, nom complet au survol) ou de son surnom quand la place le permet : page Semaine et classement.
  - **Tailles** : de 18 à 28 px dans les listes et les tableaux, 72 px dans l'en-tête d'un match et 84 px dans celui d'un effectif.
  - **Fichiers** : les logos (ESPN, via `team_logo_espn`) sont copiés dans `app/static/logos/` en 128 px, avec la variante ESPN pour fond sombre dans `logos/dark/`. Le thème sombre bascule tout seul sur cette variante (`<picture>` et `prefers-color-scheme`). Exception : la variante sombre ESPN des Rams (LA, ainsi que ses anciennes abréviations LAR et STL) et des Jets (NYJ) est une silhouette toute blanche, qui détonne à côté des autres logos. Ces équipes gardent leur logo couleur dans les deux thèmes (`COLOR_LOGO_IN_DARK` dans `app/data/team_assets.py`). `py -m scripts.resize_logos` signale toute nouvelle variante sombre sans couleur. Pour les retélécharger : `py -m scripts.fetch_logos`.
  - **Petits logos** : les grands logos de 128 px servent aux en-têtes d'un match et d'un effectif ; partout ailleurs, on utilise des versions de 48 px (`logos/48/` et `logos/48/dark/`), qui suffisent pour un écran haute densité. Avec une palette de 256 couleurs, les 72 fichiers passent de 494 Ko à 119 Ko (76 % de moins, environ 1,6 Ko par logo). Le script équilibre aussi le poids visuel. Il recadre chaque logo sur sa partie visible, puis réduit les logos massifs (TEN, PIT, CHI…) jusqu'à la surface couverte médiane, sans descendre sous 75 % de leur taille. Les logos fins (NYJ, LAC) gardent toute la place de leur boîte. L'écart de surface entre logos passe d'environ 5,6× à environ 3×. Pour les régénérer après `fetch_logos` : `py -m scripts.resize_logos`. Ce script exige Pillow (`py -m pip install pillow`), dont ni l'app ni l'Action n'ont besoin, puisque les fichiers sont versionnés.
  - **Logos des universités** (page Effectif) : logos ESPN des équipes universitaires, la même famille que les logos NFL. La liste vient de l'API publique d'ESPN (`site.api.espn.com/…/college-football/teams`, sans clé) et les images de son CDN, en 48 px. Ils sont rangés dans `app/static/logos/college/<id ESPN>.png`, avec une version sombre dans `logos/college/dark/` quand c'est utile.
    - **Correspondance des noms** : le nom nflverse normalisé (minuscules, sans accents ni ponctuation, sans « University ») est comparé aux noms ESPN. Un nom qui désigne plusieurs équipes n'est jamais choisi tout seul. Les cas ambigus ou mal orthographiés (Miami et Miami (Ohio), USC, Texas, N.C. State, Mississippi = Ole Miss, anciens noms…) sont dans [`app/data/college_logos.toml`](app/data/college_logos.toml), avec `false` pour une université volontairement sans logo. Le résultat est écrit dans `app/data/college_logos.json`, que l'app lit.
    - **Recadrage** : chaque logo est téléchargé en 128 px puis traité comme les petits logos NFL (`fit_square` de `scripts/resize_logos.py`). Il est recadré sur sa partie visible, car les marges transparentes d'ESPN varient beaucoup d'une université à l'autre, puis son poids visuel est équilibré et il est centré dans un carré de 48 px.
    - **Thème sombre** : le script mesure la part de chaque logo qui contraste avec le fond sombre. Il garde la variante ESPN « 500-dark » si elle est en couleur et lisible, sinon le logo clair s'il est lisible, sinon la plus lisible entre la variante sombre (parfois une silhouette blanche) et le logo ESPN « pour fond noir ».
    - **Couverture** (saison 2026, Week 9) : 2 508 joueurs sur 2 520 (99,5 %), 236 universités sur 246. Sans logo : 7 universités sans équipe de football chez ESPN ou hors NCAA (Canada notamment), et 3 équipes ESPN sans image (Culver-Stockton, British Columbia, Friends). Le nom s'affiche alors à côté d'une boîte vide de la même taille, pour rester aligné avec les autres lignes.
    - **Poids** : 351 fichiers, environ 580 Ko.
    - **Commande** : `py -m scripts.fetch_college_logos` (Pillow requis) retélécharge tout et affiche la couverture et la liste des universités sans logo. `--dry-run` montre seulement la correspondance, sans rien télécharger. À relancer quand de nouvelles universités apparaissent dans les effectifs.
  - **Boîte commune** : tous les logos du site (équipes et universités) passent par le même composant, `logoImg` dans `app.js`. Chaque logo est placé dans une boîte carrée de taille fixe (`.logo-box`, taille donnée par `--logo`) et centré dedans avec `object-fit: contain`. La boîte est centrée verticalement sur le texte, avec un écart fixe : le texte commence toujours à la même position, quelle que soit la forme du logo. Si un logo manque ou ne charge pas, la boîte reste, vide, et le texte reste aligné.
  - **Chargement et accessibilité** : `width` et `height` fixes (pas de saut de mise en page), et `loading="lazy"` hors de l'écran initial. L'`alt` est vide, car l'abréviation ou le nom, juste à côté, est lu une seule fois.
- **Photos des joueurs** : les photos des joueurs (`headshot_url`) sont chargées depuis le CDN de la NFL, qui les recadre sur le visage à 4 fois la taille affichée (l'original fait 3400 × 2450 px et 4 à 6 Mo). Sans photo, une silhouette neutre s'affiche.
- **Python** : le projet a été développé et testé avec Python 3.13.
