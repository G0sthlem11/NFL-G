# NFL Gameday — consignes pour Claude Code

@README.md

Le README ci-dessus est la référence du projet : fonctionnement, architecture, données, joueurs clés, déploiement et protection. Garde-le à jour, en français, à chaque changement. Ce fichier ne contient que ce qui n'a pas sa place dans le README. En début de session, lis `git log --oneline -20` pour voir où on en est.

## Environnement
- **Windows 11, PowerShell.** Toutes les commandes doivent fonctionner sous PowerShell.
- Python se lance avec **`py`**. La commande `python` n'est pas dans le PATH. Le venv s'active avec `.venv\Scripts\Activate.ps1`.
- Réponds-moi **en français**.

## Façon de travailler
- Avance par jalons. Montre-moi le résultat de chacun avant de passer au suivant.
- Quand une action est de mon côté (interface Vercel, GitHub, téléphone), donne-moi des étapes précises, puis arrête-toi et attends ma confirmation. L'interface Vercel change souvent : si un menu n'existe plus, indique le chemin le plus probable et le champ « Find » comme solution de secours.
- Avant chaque push, lance `py -m pytest` et `node --test "tests/js/*.test.js"`.
- Fais des commits réguliers avec des messages clairs.

## Sécurité
- **Ne me demande jamais un secret et ne le manipule jamais en clair** : token Vercel, `APP_PASSWORD`, `SESSION_SECRET`. C'est moi qui les saisis, dans les secrets GitHub ou les variables Vercel. Ils ne doivent jamais apparaître dans le code, les logs ou nos échanges.
- Tout changement qui touche à la protection d'accès ou à `middleware.js` ne doit **jamais ouvrir le site**, même temporairement. On déploie d'abord, on bascule ensuite, et on vérifie avec les commandes curl du README.
- Le middleware doit toujours **refuser par défaut** : si une variable manque ou qu'un cas n'est pas prévu, l'accès est bloqué.
- Seuls doivent rester publics le manifeste, les icônes, `favicon.svg` et `/login`.

## Design (à respecter pour toute nouvelle page)
Principes du skill apple-design. Tout est dans `app/static/styles.css` (variables en tête) et `app/static/anim.js` : réutilise leurs variables, classes et fonctions avant d'en créer. Le README décrit la navigation et les composants (« Design du front »).

- **L'essentiel d'abord** : une page montre une information principale par ligne, facile à identifier (photo ou logo, puis nom). Le détail s'ouvre à la demande.
- **Police du système** (`system-ui`), aucune police externe. Hiérarchie par la taille et la graisse : titre de page 28 px dans la barre du haut (34 dans l'en-tête d'un détail), titre de section 22, texte 17, secondaire 15 ou 13. Rien sous 12 px. Chiffres tabulaires.
- **Couleurs** : uniquement par les variables CSS. Clair : fond `#F2F2F7`, surfaces blanches, texte `#1C1C1E`. Sombre : fond noir, surfaces `#1C1C1E`, texte `#F5F5F7`. Un seul accent, tiré du logo : `#A84A22` en clair, `#FF8F5C` en sombre, réservé à ce qui se touche ou à ce qui est choisi. Les couleurs d'équipe ne servent qu'aux barres de comparaison et au fond de la carte joueur. Vert (`--win`) et rouge (`--loss`) sont réservés aux victoires et aux défaites, toujours avec la lettre V ou D. Or, argent et bronze (`--gold`, `--silver`, `--bronze`) sont réservés au podium des joueurs.
- **Surfaces** : groupes pleins aux coins de 20 px, posés sur le fond, sans bordure ni ombre lourde. La translucidité est réservée à la navigation. Ni dégradés décoratifs, ni emojis. Seule exception, identique en clair et en sombre : la carte joueur « Ultimate Team » (`futCard`, dégradé et couleur d'équipe en fond). Elle ne vaut que pour cette carte.
- **Mesures** : grille de 4 px, largeur maximale 1080 px, marges de 16 px sur mobile et 32 px sur bureau, bascule à 800 px. Cibles tactiles de 48 px, 40 px au minimum.
- **Mobile d'abord** : chaque page doit tenir à 360 px (Galaxy S23) sans défilement horizontal. Un tableau large défile dans son cadre, première colonne fixe, et n'est jamais la vue par défaut sur mobile.
- **Navigation** : quatre onglets (Matchs, Équipes, Joueurs, Équipe type). Ouvrir un détail ajoute une étape à l'historique, changer de vue, de semaine ou de poste n'en ajoute pas. Le bouton retour du téléphone ferme d'abord une feuille ouverte, et le retour rend la position de défilement.
- **Mouvement** : retour visuel dès l'appui, ressorts sans rebond (léger rebond seulement après un geste lancé), toujours interruptibles. Ni compteurs, ni cascades. Avec `prefers-reduced-motion`, plus aucun déplacement : un fondu court.
- **Clair et sombre** : vérifie toujours les deux.
- **Logo** : des poteaux de foot US vus de face, avec un point orange entre les montants. Il est inline en `currentColor` dans l'en-tête, et décliné en favicon et en icônes d'app (180, 192, 512 et maskable 512). Ne le modifie pas sans me demander.
