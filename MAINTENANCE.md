# Guide de maintenance : Le Grand Cirque

Ce guide sert à faire vivre le site sans l'aide de qui que ce soit d'autre :
pour toi, pour un développeur, ou pour une IA de code à qui tu le donnes à lire
en premier. Il explique comment le site est construit, où sont les données,
ce qui tourne tout seul, ce qu'il faut faire de temps en temps, et quoi faire
quand quelque chose casse.

Dernière mise à jour : 10/12/2026 (version du site 2026-12-10.6).

---

## 1. En bref

- **Le site** (« Le Grand Cirque », ancien nom « Carnet de vol ») est une page
  statique : trois fichiers de code et deux listes, sans serveur à toi, sans
  étape de fabrication, sans paquet à installer. Il est publié par GitHub Pages
  depuis le dépôt `arnaud-boop/carnet-de-vol` :
  https://arnaud-boop.github.io/carnet-de-vol/
- **Les données** (vols, voyages, photos, album, musique) sont dans un dépôt
  GitHub **privé**, `carnet-de-vol-data`. La page les lit et les écrit avec une
  clé d'accès GitHub (fine-grained personal access token), collée une fois sur
  chaque appareil. La clé actuelle, « Carnet de vol », n'a pas de date d'expiration.
- **Deux carnets** dans le même dépôt : Liv (`flights.json`) et Arnaud
  (`arnaud.json`). Le bouton Liv / Arnaud en haut change de carnet.
- **Le site est la référence** : on ajoute et on corrige depuis le site. Les
  scripts Python du dépôt de données (`outils/`) ne servent qu'aux imports
  ponctuels.

## 2. Ce qui tourne tout seul

Rien à faire pour :

- les succès, les niveaux, le rang, les statistiques, l'Insolite : tout se
  recalcule à chaque chargement, à partir des données ;
- **le passage d'une année à l'autre** :
  - le récap de l'année en cours apparaît le 1er décembre (`recapYears()`) ;
  - les récaps des années passées restent accessibles sous « Récaps précédents » ;
  - les « années de suite », les décennies, les dates estimées des rangs et
    « Et en 2027 ? » avancent avec la date du jour ;
- la mise à jour des téléphones : à chaque visite, la page compare sa version à
  `version.txt` et se recharge si une nouvelle version existe.

## 3. Ce qu'il faut faire de temps en temps

| Quand | Quoi | Pourquoi |
|---|---|---|
| À chaque nouvelle version du code | Changer le numéro de version aux deux endroits (`index.html`, balise `app-version`, et `version.txt`), lancer le test (section 9), puis pousser | Sinon les téléphones gardent l'ancienne version |
| En décembre, chaque année | Ouvrir le récap de l'année dans les deux carnets | Le rang affiché dans un récap est enregistré quand on l'ouvre pendant l'année (`album.ranks`). Sans cela, un vieux récap montrera le rang du moment |
| En janvier, chaque année | Exporter la vidéo (« Créer la vidéo ») et le livre (« Créer le livre ») de l'année écoulée, et les ranger avec les sauvegardes | Un MP4 et un PDF se liront encore dans 20 ans, quoi qu'il arrive au site |
| Chaque mois | Faire « Pull » sur `carnet-de-vol-data` dans GitHub Desktop | La copie du Mac est une sauvegarde complète ; elle doit être à jour |
| Chaque année, ou quand l'actualité aérienne change | Relire les listes de référence (section 6) | Elles sont écrites dans le code et vieillissent |
| Si un appareil est perdu | Supprimer la clé d'accès sur GitHub (Settings > Developer settings > Personal access tokens), en créer une nouvelle, la coller sur les autres appareils | La clé n'expire pas |

## 4. Les deux dépôts

### Dépôt du site : `carnet-de-vol` (peut-être public)

| Fichier | Rôle |
|---|---|
| `index.html` | Structure de la page, tout le style (CSS), le chargeur qui ajoute la version aux fichiers et vérifie `version.txt` |
| `app.js` | Toute la logique (environ 7,300 lignes, JavaScript simple) |
| `airports.js` | 184 aéroports intégrés (les autres viennent du fichier de données ou d'OurAirports) |
| `world.js` | Contours des pays (Natural Earth, domaine public), pour les petites cartes |
| `version.txt` | Numéro de version, identique à celui d'`index.html` |
| `icon.svg`, `icon-32.png`, `icon-192.png`, `apple-touch-icon.png` | Le Spitfire, pour l'onglet et l'écran d'accueil |
| `tests/verifier.mjs` | Test automatique (section 9) |
| `README.md` | Présentation courte |
| `MAINTENANCE.md` | Ce guide |

**Rien de privé ne doit aller dans ce dépôt** : ni données, ni photos, ni clé.

### Dépôt de données : `carnet-de-vol-data` (privé)

| Chemin | Contenu |
|---|---|
| `arnaud.json`, `flights.json` | Les deux carnets (format en section 5) |
| `album.json` | Photos, vidéos et musique des récaps, communs aux deux carnets |
| `photos/` | Photos des vols et des avions ; `photos/album/` : photos des récaps |
| `videos/`, `music/` | Vidéos courtes et musiques des récaps |
| `traces/` | Trajets réels des vols (Flightradar24) |
| `outils/` | Scripts Python d'import (voir `outils/README.md`) et `fake_github.py`, le serveur de test |
| `outils/presentation/` | Fabrication de la vidéo de présentation du site (voir son README) |

## 5. Format des données

Les fichiers sont du JSON lisible. Le code qui les lit est dans `app.js`, section
« DATA FORMAT » (`normalizeFlight`, `applyDoc`) ; celui qui les écrit est
`buildDoc()`. Un champ inconnu est ignoré à la lecture.

### Un carnet (`arnaud.json`, `flights.json`)

| Clé | Contenu |
|---|---|
| `schema` | Toujours `1` |
| `airports` | `{ code: { name, city (en anglais), country (code ISO à 2 lettres), lat, lon, tz, elev } }` : les aéroports utilisés, pour ne jamais dépendre d'un téléchargement |
| `flights` | Les vols datés (tableau ci-dessous) |
| `routes` | Historique sans dates (Arnaud) : `{ from, to, count, distKm, ab, abEst, airline, airlineEst, airlineMix, known }` |
| `airlines`, `airportAirlines` | Compagnies de l'historique, et compagnies prises dans chaque aéroport |
| `memoryTrips` | Voyages de mémoire : `{ title, when, year, sort, dated, note, legs: [{ from, to, airline, year, month, date, registration, aircraftType, historic, connection }] }` |
| `historyUntil` | Date jusqu'à laquelle l'historique est complet |
| `homes` | Lieux de vie : `[{ from (date), airport, note }]`, du plus ancien au plus récent |
| `countryStatus` | Pays au statut forcé : `visited`, `stopover` (escale seulement) ou `land` (visité sans avion) |
| `aircraftPhotos` | Photos personnelles d'avions, par immatriculation |
| `milestones` | Jalons notés à la main (par exemple le 100e vol) : `[{ n, id }]` |

**Un vol** (`flights[]`) :

| Champ | Contenu |
|---|---|
| `id` | Identifiant unique (lettres et chiffres) |
| `from`, `to` | Codes IATA (3 lettres), ou OACI (4) pour un terrain sans code IATA |
| `date`, `departureTime`, `arrivalDate`, `arrivalTime` | Date AAAA-MM-JJ et heures HH:MM locales |
| `schedDep`, `schedArr` | Heures prévues, locales |
| `durationMin`, `distKm`, `co2kg` | Durée en minutes, distance, CO₂ estimé |
| `airline`, `flightNumber`, `cabinClass` | Compagnie, numéro de vol, classe (`economy`, `premium`, `business`, `first`) |
| `registration`, `aircraftType` | Immatriculation et type d'avion |
| `seat`, `coTravelers`, `notes` | Siège, compagnons (séparés par des virgules), notes |
| `photo` | Chemin d'une photo dans `photos/` |
| `real` | Données réelles Flightradar24 : `{ offBlock, takeoff, landing, onBlock (UTC), km, maxAltFt, fr24, track }` |
| `historic` | Texte d'un vol qui a fait date (rare) |

### L'album (`album.json`)

`{ items: [...], music: { liv, arnaud }, ranks: { "2026": { liv, arnaud } } }`

- un élément : `{ id, path, kind (photo ou video), type, w, h, dur, carnet, added, order, trip: { start, end, keys }, pick: { liv, arnaud }, role: { liv, arnaud } }` ;
- `trip.keys` : les vols du voyage (`date|de|à`) ; une photo apparaît dans l'autre carnet quand il a un de ces vols ;
- `pick` : `false` si l'élément est retiré du récap de ce carnet ; `role` : `intro` ou `outro` (fond de l'écran d'ouverture ou de fin) ;
- `music` : `{ path, name, type }` par carnet ; `ranks` : le rang de fin d'année gardé pour chaque récap.

### Dans le navigateur (`localStorage`)

`carnet_config` (dépôt et clé de cet appareil), `carnet_current` (dernier carnet
ouvert), `carnet_cache`, `carnet_cache_arnaud` (copie des carnets pour un
affichage immédiat et hors ligne), `carnet_theme`, `carnet_mystery_reveal`,
`carnet_mystery_seen`. Rien d'irremplaçable : tout se reconstruit depuis GitHub.

## 6. Listes de référence écrites dans le code

Elles sont dans `app.js` et vieilliront. Chacune est un simple tableau à modifier.

| Constante | Contenu | À vérifier |
|---|---|---|
| `AIRLINE_INFO` | Pays et alliance de chaque compagnie, avec les dates d'entrée et de sortie (SAS : Star Alliance puis SkyTeam au 01/09/2024) | Quand une compagnie change d'alliance |
| `FLAG_CARRIER` | Compagnie nationale de chaque pays | Rarement |
| `GIANT_AIRPORTS` | Les 10 plus grands aéroports (classement ACI 2024) | Chaque année, si on veut suivre le classement |
| `CAPITAL_OF` | Capitale de chaque pays | Rarement |
| `AC_RETIRING`, `AC_RANGES`, `AC_FOUR`, `AC_PROP`, `AC_LIGHT` | Familles d'avions, avions en voie de disparition | Quand un type d'avion disparaît |
| `FR_CITY` | Noms de villes en français | Une ville absente s'affiche en anglais : rien ne casse |
| `PG_FAMILIES`, `PG_RANKS`, `MEDALS` | Paliers des niveaux et des rangs, médailles | Seulement si on veut changer les règles |
| `PG_MYSTERY` | Les succès mystères, encodés | **Ne jamais révéler leurs conditions** (ni dans le site, ni dans un message, ni dans un commit) |
| `EXT_ELEV` | Aéroports les plus haut et plus bas du monde | Rarement |

## 7. Services externes, et quoi faire s'ils disparaissent

| Service | Sert à | Si ça casse | Remplacement |
|---|---|---|---|
| **GitHub** (API et Pages) | Héberger le site, stocker les données | Le site ne marche plus | Le site est statique : n'importe quel hébergeur de pages (Netlify, Cloudflare Pages, un serveur web). Les données sont des fichiers : il faudrait adapter les fonctions `ghFetch`, `readDataFile`, `putFile` (section « GITHUB STORE ») à un autre stockage |
| MapLibre (cdnjs) | La carte interactive | Onglet Carte vide | Copier le fichier dans le dépôt (prévu), ou une autre version |
| Chart.js (cdnjs) | Graphiques des statistiques | Graphiques absents | Idem |
| Google Fonts | Polices (Fraunces, Inter, IBM Plex Mono) | Polices de remplacement du système | Copier les polices dans le dépôt (prévu) |
| html-to-image, mp4-muxer (jsDelivr), jsPDF (cdnjs) | Vidéo et livre du récap | « Créer la vidéo » / « Créer le livre » échouent | Copier dans le dépôt (prévu) |
| SheetJS, JSZip (cdnjs), ZXing (jsDelivr) | Import et export Excel, sauvegarde ZIP, lecture des cartes d'embarquement | Ces fonctions seules | Copier dans le dépôt (prévu) |
| adsbdb.com | Trajet depuis un numéro de vol ; type d'avion depuis l'immatriculation | Saisie manuelle | Un autre service de données de vol, ou rien |
| Planespotters, Wikimedia Commons, Wikidata | Photos d'avions dans la fiche d'un vol | Pas de photo, ou la tienne | Rien d'obligatoire |
| timeapi.io | Fuseau horaire d'un aéroport inconnu | Durée à saisir à la main | Un autre service, ou le fuseau saisi dans `airports` |
| OurAirports (GitHub) | Liste mondiale des aéroports, pour un aéroport absent | Aéroport à ajouter à la main | Copie locale du fichier CSV |

Toutes les bibliothèques sont chargées avec un numéro de version précis : une
nouvelle version ne peut pas casser le site sans qu'on l'ait choisie.

## 8. Architecture du code (`app.js`)

Le fichier est découpé en sections, chacune annoncée par un grand bandeau de
commentaires (`// ═══`). Dans l'ordre : STATE (état global), UTILITIES,
DATA FORMAT, GITHUB STORE (lecture et écriture des fichiers, file d'attente
`queue`, `commitChange`), VIEWS (`showView`, `renderAll`), PASSPORT, STAT POPUPS,
FLIGHTS TABLE, FLIGHT DETAIL, MAP, JOURNAL, INSOLITE, PROGRESSION (niveaux,
rang, succès, célébrations), RÉCAP DE L'ANNÉE (récap, album, vidéo, livre),
ANALYTICS, ADD / EDIT (formulaire), recherche d'aéroports et d'avions,
EXPORT / IMPORT, START.

Principes :

- **une seule source de vérité** par carnet : le fichier JSON. Après chaque
  modification, le fichier entier est réécrit sur GitHub (un commit par
  modification, visible dans l'historique du dépôt de données) ;
- tout ce qui s'affiche se **recalcule** depuis les données (`progression()`,
  `recapData()`, `countryInfo()`), rien n'est stocké en double, sauf le rang
  de fin d'année des récaps ;
- les textes s'adressent à l'utilisateur en « tu » ; le carnet de Liv est
  au féminin (`RANK_NAMES()`, profils du récap) ;
- dates affichées en JJ/MM/AAAA, nombres avec la virgule pour les milliers
  et le point pour les décimales (1,250,000.5).

## 9. Tester

Le test vérifie que les deux numéros de version sont identiques, que le code se
lit sans erreur, puis ouvre les deux carnets dans un Chrome caché avec une copie
des données (les vraies ne sont jamais modifiées) : tous les onglets, le rang,
l'album, le récap entier, le mode film, et la fabrication d'une courte vidéo et
de trois pages du livre. Il échoue à la moindre erreur JavaScript.

```bash
node tests/verifier.mjs
```

Il faut Node 22 ou plus récent, Google Chrome, Python 3, et le dépôt de données
à côté de celui du site (`../carnet-de-vol-data`).

Pour essayer le site à la main avec une copie des données :

```bash
python3 ../carnet-de-vol-data/outils/fake_github.py . /chemin/vers/une/copie/des/donnees 8765
```

puis ouvrir http://localhost:8765, et dans la console du navigateur, enregistrer
une configuration de test (`localStorage.carnet_config` avec `owner: 'test'`,
`repo: 'data'`, `token: 'test-token'`) et rediriger les appels de
`https://api.github.com` vers `/__gh`.

## 10. Publier une version

1. Modifier le code, changer la version aux deux endroits, lancer le test.
2. Commit dans le dépôt du site, puis **Push** (avec GitHub Desktop).
3. GitHub Pages publie en une à deux minutes. Vérifier la version en ligne :
   le code source de la page contient `<meta name="app-version" content="…">`.
4. Si le format des données change, publier **le site d'abord**, puis les données.

## 11. Sauvegarder et restaurer

- **Copie complète** : la copie du dépôt de données sur le Mac (après un Pull),
  ou sur GitHub, « Code » puis « Download ZIP » sur la page du dépôt privé.
- **Sauvegarde mensuelle** : une tâche planifiée de l'app Claude dépose un ZIP
  du dépôt de données dans le Google Drive personnel (`Sauvegardes/Carnet de vol`).
  Elle dépend de l'app Claude (voir section 13).
- **Depuis le site** : menu, « Sauvegarde complète (ZIP) ». **Limite connue** :
  ce ZIP contient les carnets, les photos des vols, les trajets et un fichier
  Excel, mais pas encore l'album des récaps (`album.json`, `photos/album/`,
  `videos/`, `music/`).
- **Un carnet seul** : menu, « Exporter » (JSON) ou l'export Excel.
- **Restaurer** : remettre les fichiers dans le dépôt de données (copie locale
  puis Push, ou envoi sur GitHub). Le site relit tout au chargement suivant.
  L'historique Git permet aussi de revenir à n'importe quelle version d'un fichier.

## 12. Reprendre le projet avec quelqu'un d'autre (ou une autre IA)

1. Donne-lui ce guide et les deux README à lire en premier.
2. Donne-lui accès aux deux dépôts (le dépôt de données est privé).
3. Rappelle les règles de travail :
   - le site est en français, en « tu », Liv au féminin ;
   - ne jamais révéler les conditions des succès mystères ;
   - ne jamais mettre de données personnelles dans le dépôt du site ;
   - pas de numéro de réservation, de billet, de fidélité ou de passeport, pas de prix ;
   - changer la version aux deux endroits ;
   - lancer `node tests/verifier.mjs` avant chaque commit.
4. L'historique des commits des deux dépôts explique chaque changement en détail,
   en français : c'est la mémoire du projet.

## 13. Points faibles connus, et pistes

| Point | Piste |
|---|---|
| Les bibliothèques et les polices viennent d'Internet à chaque visite | Les copier dans le dépôt du site (prévu) |
| La sauvegarde mensuelle dépend de l'app Claude | Une tâche planifiée de macOS (launchd) qui fait le même ZIP |
| Le ZIP du site n'inclut pas l'album des récaps | Ajouter `album.json`, `photos/album/`, `videos/`, `music/` |
| Un ancien récap se recalcule avec les données et le code du moment | Figer chaque récap en janvier (chiffres, rang, textes) dans le dépôt de données |
| Le format des données n'est vérifié que par le code qui le lit | Ajouter une vérification du format au test automatique |
| La recherche de vols et d'avions dépend de services gratuits | Rien d'obligatoire : la saisie manuelle marche toujours |

## 14. Décisions à retenir

- 2026 : le site devient la référence des données ; les scripts restent pour les imports.
- 10/12/2026 : nom « Le Grand Cirque » (livre de Pierre Clostermann), logo Spitfire.
  L'adresse et les dépôts gardent le nom `carnet-de-vol`.
- Livre du récap : format CEWE Kompakt kvadratisk 15 × 15 cm, couverture rigide,
  commandé à partir du PDF ; 3 mm de marge de coupe, 300 points par pouce,
  au moins 26 pages intérieures puis par 4. Marges et séparation de la couverture
  à confirmer avec CEWE (66 82 26 60) à la première commande ; le format A4
  portrait (21 × 28 cm) reste possible.
- Vidéo de présentation : à mettre à jour seulement quand un ensemble de
  modifications est terminé (`carnet-de-vol-data/outils/presentation`).
