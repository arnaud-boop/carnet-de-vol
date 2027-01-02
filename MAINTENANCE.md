# Guide de maintenance : Le Grand Cirque

Ce guide sert à faire vivre le site sans l'aide de qui que ce soit d'autre :
pour toi, pour un développeur, ou pour une IA de code à qui tu le donnes à lire
en premier. Il explique comment le site est construit, où sont les données,
ce qui tourne tout seul, ce qu'il faut faire de temps en temps, et quoi faire
quand quelque chose casse.

Dernière mise à jour : 01/01/2027 (version du site 2027-01-01.4).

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
- **Un carnet par voyageur** dans le même dépôt. La liste des voyageurs est dans
  `config.json` (section 5) : ici Liv (`flights.json`) et Arnaud (`arnaud.json`).
  Aucun prénom n'est écrit dans le code. Le bouton en haut change de carnet ; il
  disparaît quand il n'y a qu'un voyageur.
- **Le site est la référence** : on ajoute et on corrige depuis le site. Les
  scripts Python du dépôt de données (`outils/`) ne servent qu'aux imports
  ponctuels.

## 2. Ce qui tourne tout seul

Rien à faire pour :

- les succès, les niveaux, le rang, les statistiques, l'Insolite : tout se
  recalcule à chaque chargement, à partir des données ;
- **le passage d'une année à l'autre** :
  - le récap de l'année en cours apparaît le 1er décembre (`recapYears()`) ;
  - l'album (bouton 📷 Photos) s'ouvre toute l'année sur l'année en cours, dès
    son premier voyage : les photos s'ajoutent au retour de chaque voyage, et le
    récap reste une surprise jusqu'en décembre. Les boutons d'année en haut de
    l'album permettent de compléter une année précédente (`albumYears()`) ;
  - les récaps des années passées restent accessibles sous « Récaps précédents » ;
  - **à partir du 15 janvier**, le récap de l'année écoulée est figé : à la première
    ouverture de chaque carnet après cette date, le site enregistre tous ses chiffres
    et textes dans `recaps/<année>-<carnet>.json`. Ensuite ce récap, sa vidéo et son
    livre ne changent plus, quoi qu'il arrive au code ou aux données ; seules les
    photos viennent encore de l'album ;
  - les « années de suite », les décennies, les dates estimées des rangs et
    « Et en 2027 ? » avancent avec la date du jour ;
- **les données réelles des nouveaux vols** : après chaque « Oui » à « Vous l'avez pris ? »,
  GitHub lance `outils/apres_vol.py` (dépôt de données), qui demande le vol à FlightAware
  et complète les carnets, puis réessaie chaque matin à 7 h 23 s'il manque quelque chose
  (section 5, « Les recherches FlightAware ») ;
- la mise à jour des téléphones : à chaque visite, la page compare sa version à
  `version.txt` et se recharge si une nouvelle version existe.

## 3. Ce qu'il faut faire de temps en temps

| Quand | Quoi | Pourquoi |
|---|---|---|
| À chaque nouvelle version du code | Changer le numéro de version aux deux endroits (`index.html`, balise `app-version`, et `version.txt`), lancer le test (section 9), puis pousser | Sinon les téléphones gardent l'ancienne version |
| En décembre, chaque année | Ouvrir le récap de l'année dans les deux carnets | Le rang affiché dans un récap est enregistré quand on l'ouvre pendant l'année (`album.ranks`). Sans cela, un vieux récap montrera le rang du moment |
| Après le 15 janvier, chaque année | Ouvrir une fois chaque carnet : le récap de l'année écoulée se fige. Puis exporter la vidéo (« Créer la vidéo ») et le livre (« Créer le livre ») et les ranger avec les sauvegardes | Le récap ne bougera plus ; un MP4 et des PDF se liront encore dans 20 ans |
| Pour refaire un récap figé (après la correction d'un vieux vol, par exemple) | Supprimer son fichier `recaps/<année>-<carnet>.json` dans le dépôt de données, puis rouvrir le carnet | Le récap se recalcule et se fige de nouveau |
| Chaque mois | Rien : la sauvegarde se fait seule (section 11). Une notification du Mac la confirme ; en cas d'échec, elle dit pourquoi | Une sauvegarde par mois dans Google Drive, sans Claude |
| Chaque mois (conseillé) | Faire « Pull » sur `carnet-de-vol-data` dans GitHub Desktop | La copie du Mac est une deuxième sauvegarde complète |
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
| `coasts.js` | Les mêmes contours, bien plus fins (Natural Earth 1:10m), pour les cartes du récap et du livre imprimé. Chargé seulement quand un récap s'ouvre ou quand un livre se fabrique ; s'il manque, le site prend `world.js` |
| `sky.js` | Ce qu'un vol a vu en route : pays survolés, couchers et levers de soleil, calculés depuis le trajet et `world.js`. Utilisé par l'import CSV du site et par `outils/ciel.mjs` (dépôt de données) |
| `weather.js` | La météo au décollage et à l'atterrissage : relevé de l'aéroport, sinon modèle. Utilisé à l'enregistrement d'un vol et par `outils/meteo.mjs` (dépôt de données) |
| `plan.js` | Le plan d'une ville autour des lieux d'un voyage : le cadre, la demande à OpenStreetMap, la mer d'après la côte, les tracés simplifiés |
| `stations.txt` | La station météo de chaque aéroport (`OSL ENGM`), d'après OurAirports. Lu seulement à l'enregistrement d'un vol |
| `version.txt` | Numéro de version, identique à celui d'`index.html` |
| `icon.svg`, `icon-32.png`, `icon-192.png`, `apple-touch-icon.png` | Le Spitfire, pour l'onglet et l'écran d'accueil |
| `manifest.webmanifest`, `sw.js` | L'application installable (Android) : sa description (nom, icônes, plein écran) et son démarrage hors ligne (section 7) |
| `icon-512.png`, `icon-maskable-512.png`, `icon-maskable.svg` | Icônes de l'application ; la version « maskable » laisse une marge pour les formes d'icônes d'Android |
| `img/accueil/` | Les vidéos de la page d'accueil : l'en-tête (`entete.mp4`, plans Pexels, voir `demo/entete/README.md`) et les films de la démo (`demo/clips.mjs`), chacun avec son image fixe |
| `demo/` | Le mode démo : les carnets d'exemple d'une famille inventée (`config.json`, `thomas.json`, `lea.json`), et `fabriquer.mjs` qui les fabrique (section 7) |
| `tests/fake_github.py` | Le serveur de test : sert le site et imite GitHub avec un dossier de données |
| `lib/` | Copies locales des bibliothèques et des polices, avec leurs versions et licences (`lib/README.md`) |
| `tests/verifier.mjs` | Test automatique (section 9) |
| `tests/donnees.mjs` | Vérification du format des données, lancée par le test ou seule (section 9) |
| `README.md` | Présentation courte |
| `MAINTENANCE.md` | Ce guide |

**Rien de privé ne doit aller dans ce dépôt** : ni données, ni photos, ni clé.

### Dépôt de données : `carnet-de-vol-data` (privé)

| Chemin | Contenu |
|---|---|
| `config.json` | La liste des voyageurs : identifiant, prénom, fichier, genre (section 5) |
| `arnaud.json`, `flights.json` | Les carnets de Liv et d'Arnaud (format en section 5) |
| `album.json` | Photos, vidéos et musique des récaps, communs aux deux carnets |
| `a-venir.json` | Les vols réservés, pas encore pris, communs aux deux carnets (section 5). Créé au premier vol à venir |
| `voyages.json` | Les voyages racontés : hôtels, activités, commentaires, avec ou sans vol (section 5). Sans lui, l'onglet « Voyages » redevient « Journal » |
| `recherches.json` | Les vols à compléter avec FlightAware, et ce qui a été trouvé (section 5) |
| `flightaware/` | Réponses de FlightAware gardées telles quelles (`brut/`) et dépense estimée de chaque demande (`depenses.csv`) |
| `.github/workflows/vols.yml` | Le lancement automatique de `outils/apres_vol.py` par GitHub |
| `photos/` | Photos des vols et des avions ; `photos/album/` : photos des récaps |
| `videos/`, `music/` | Vidéos courtes et musiques des récaps |
| `traces/` | Trajets réels des vols (Flightradar24 ou FlightAware) |
| `recaps/` | Récaps figés le 15 janvier de l'année suivante (`2026-arnaud.json`, `2026-liv.json`…) |
| `outils/` | Scripts Python d'import (voir `outils/README.md`) et `fake_github.py`, le serveur de test |
| `outils/presentation/` | Fabrication de la vidéo de présentation du site (voir son README) |

## 5. Format des données

Les fichiers sont du JSON lisible. Le code qui les lit est dans `app.js`, section
« DATA FORMAT » (`normalizeFlight`, `applyDoc`) ; celui qui les écrit est
`buildDoc()`. Un champ inconnu est ignoré à la lecture.

### Les voyageurs (`config.json`)

`{ "schema": 1, "travelers": [ { "id", "name", "file", "gender", "aka" } ], "people": [ ... ] }`,
dans l'ordre du bouton du haut (le premier s'ouvre par défaut).

| Clé | Contenu |
|---|---|
| `id` | Identifiant court (minuscules, chiffres, tirets) : dans l'adresse (`#liv/passeport`), l'album (`carnet`, `pick`, `role`, `music`, `ranks`) et les récaps figés (`2026-liv.json`). **Ne jamais le changer** une fois des données saisies |
| `name` | Le prénom affiché |
| `file` | Le fichier du carnet (`flights.json`, `arnaud.json`…) |
| `gender` | `f` ou `m` : accorde les rangs et le profil du récap (Passagère, Voyageuse…) |
| `aka` | Comment les autres le nomment dans leurs compagnons de voyage (« Papa ») ; le prénom par défaut |

**Premier lancement** : si le dépôt de données n'a pas encore de `config.json`, le
site demande « Qui voyage ? » (nombre de voyageurs, prénoms, il ou elle, nom dans
les carnets des autres), puis crée `config.json` et un carnet vide par personne
(`elodie.json`…). **Plus tard** : menu ☰, « Voyageurs… », pour changer un prénom
ou ajouter un voyageur. Le site ne retire ni n'efface jamais un carnet : pour
retirer quelqu'un, modifier `config.json` à la main.

`people` (facultatif, à écrire à la main) : les proches sans carnet, nommés autrement dans
chaque carnet, par exemple `{ "lea": "Maman", "thomas": "Anna" }`. Un vol à venir, un vol copié
dans l'autre carnet ou un nouveau voyage sans vol est saisi une fois, et chaque carnet reçoit
son propre nom (`namesIn()`). `tests/donnees.mjs` signale un nom qui vient d'un autre carnet.

Code : `setTravelers()`, `loadTravelers()`, `renderWho()`, `openTravelers()`,
`tvSave()`, `firstLaunch()`.

### Un carnet (`arnaud.json`, `flights.json`)

| Clé | Contenu |
|---|---|
| `schema` | Toujours `1` |
| `airports` | `{ code: { name, city (en anglais), country (code ISO à 2 lettres), lat, lon, tz, elev } }` : les aéroports utilisés, pour ne jamais dépendre d'un téléchargement |
| `flights` | Les vols datés (tableau ci-dessous) |
| `routes` | Historique sans dates (Arnaud) : `{ from, to, count, distKm, ab, abEst, airline, airlineEst, airlineMix, known }` |
| `airlines`, `airportAirlines` | Compagnies de l'historique, et compagnies prises dans chaque aéroport |
| `memoryTrips` | Voyages de mémoire : `{ title, when, year, sort, note, legs: [{ from, to, airline, year, month, date, registration, aircraftType, historic, connection }], dated: [{ id, at }] }`. `dated` : des vols datés du carnet rangés dans ce voyage (`at` : leur place parmi les trajets) ; un voyage peut n'avoir que des vols datés |
| `historyUntil` | Date jusqu'à laquelle l'historique est complet |
| `homes` | Lieux de vie : `[{ from (date), airport, note }]`, du plus ancien au plus récent |
| `countryStatus` | Pays au statut forcé : `visited`, `stopover` (escale seulement) ou `land` (visité sans avion) |
| `aircraftPhotos` | Photos personnelles d'avions : `{ immatriculation: [chemins dans photos/] }` |
| `milestones` | Jalons notés à la main (par exemple le 100e vol) : `[{ n, id }]` |

**Un vol** (`flights[]`) :

| Champ | Contenu |
|---|---|
| `id` | Identifiant unique (lettres et chiffres) |
| `from`, `to` | Codes IATA (3 lettres), ou OACI (4) pour un terrain sans code IATA. Les deux peuvent être identiques (vol local, aéroclub) |
| `date`, `departureTime`, `arrivalDate`, `arrivalTime` | Date AAAA-MM-JJ et heures HH:MM locales |
| `schedDep`, `schedArr` | Heures prévues, locales |
| `durationMin`, `distKm`, `co2kg` | Durée en minutes, distance, CO₂ estimé |
| `airline`, `flightNumber`, `cabinClass` | Compagnie, numéro de vol, classe (`economy`, `premium`, `business`, `first`) |
| `registration`, `aircraftType` | Immatriculation et type d'avion |
| `seat`, `coTravelers`, `notes` | Siège, compagnons (séparés par des virgules), notes |
| `photo` | Chemin d'une photo dans `photos/` |
| `real` | Données réelles, de Flightradar24 (CSV) ou de FlightAware (`source: "FlightAware"`) : `{ offBlock, takeoff, landing, onBlock (UTC), km, maxAltFt, fr24, track, source, ground, over, sun }`. `km` est vide quand le trajet manque ou ne couvre qu'une partie du vol. `ground` : `{ from, to }`, chacun avec `terminal`, `gate`, `runway` (nom à la date du vol, parfois calculé d'après le trajet), `belt` (tapis à bagages), seulement ce qui est connu. `over` : codes ISO des pays sous le trajet, dans l'ordre du vol (absent sans trajet). `sun` : `{ set, rise }`, couchers et levers de soleil vus en vol. Ces deux champs sont calculés (`sky.js`), et se refont avec `node outils/ciel.mjs --tout --ecrire` |
| `weather` | Météo au décollage et à l'atterrissage : `{ from, to }`, chacun `{ t (°C), wx?, model? }` ou vide si l'heure n'est pas connue. `wx` : `storm`, `snow`, `rain` ou `fog`. `model` : `true` si la valeur vient du modèle et pas de l'aéroport. Se refait avec `node outils/meteo.mjs --ecrire` |
| `historic` | Texte d'un vol qui a fait date (rare) |

### Les vols à venir (`a-venir.json`)

`{ "schema": 1, "airports": { ... }, "flights": [ ... ] }`. Ces vols ne sont dans aucun
carnet : ils ne comptent nulle part (chiffres, succès, carte, journal, récap).

- un vol : `{ id, from, to, date, arrivalDate, schedDep, schedArr, airline, flightNumber, cabinClass, coTravelers, notes, who, seats }` ;
- `who` : les voyageurs qui partent (`["arnaud", "liv"]`) ; `seats` : `{ arnaud: "12A" }` ;
- `airports` : comme dans un carnet.

Dans le formulaire, un départ dans le futur suffit : le vol va dans « À venir ». Une
fois l'heure d'arrivée prévue passée (sans heure : le lendemain), le site demande « Vous
l'avez pris ? ». « Oui » écrit le vol dans le carnet de chaque personne cochée, cherche la
météo, montre les succès, puis le retire du fichier. « Non » le retire. « Reporté »
demande une nouvelle date. Sans réponse, il reste « à confirmer ».

Si une écriture échoue au milieu, le vol reste « à confirmer » : répondre de nouveau ne
crée pas de doublon. Code : section UPCOMING FLIGHTS de `app.js` (`changeUpcoming()`,
`upState()`, `renderUpcoming()`, `takeUpcoming()`, `formUpcoming()`, `saveUpcoming()`).

### Les voyages racontés (`voyages.json`)

`{ "schema": 1, "heritage": [ ... ], "trips": [ ... ] }`, un seul fichier pour tous les voyageurs.
L'onglet « Voyages » le lit. L'album, le récap, sa vidéo et le livre y prennent les titres et les cartes des voyages : aucun chiffre, succès ou rang n'en dépend.

- un voyage : `{ id, title, start, end, keys, by, from, people, story, notes, roads, points, plan, stops }` ;
- `keys` : ses vols, `"date|départ|arrivée"` (comme dans l'album). C'est le lien avec les carnets : si la date ou
  un aéroport d'un vol change, corriger aussi la clé (`tests/donnees.mjs` le signale). Sans vol : `by`
  (`car`, `train`, `bus`, `boat`) et `from`, la ville de départ. Si deux voyageurs n'ont pas les mêmes dates
  ou les mêmes étapes, faire une fiche pour chacun : elles peuvent alors citer les mêmes vols ;
- un voyage avec vols, de n'importe quelle année, reçoit sa fiche dans le site : « + Étapes et récit » sous ses vols (`openFlownForm()`).
  Le titre et les dates viennent des vols. La fiche est partagée avec un autre voyageur si son carnet a tous ces vols et s'il ne les
  raconte pas déjà ailleurs. « Modifier le voyage », puis « Supprimer », retire la fiche : les vols et les photos restent.
  Un voyage de mémoire sans aucun vol daté n'a pas ce bouton : rien ne le relie à une fiche (`keysOf()`) ;
- `people` : pour chaque voyageur, les autres personnes comme son carnet les nomme. Un voyageur absent ne voit pas le voyage ;
- `notes` : les commentaires, `{ arnaud: "..." }`, sur le voyage et sur chaque étape ;
- une étape : `{ id, place, at, country, from, to, stay: { kind, name, at }, plan, around, moments, notes }` ; `kind` : `hotel`,
  `rental`, `family`, `friends` ou `boat` ; une activité : `{ date, what, note, unesco, spot: { name, at } }`.
  `note` : la petite ligne sous l'activité (« Précision » dans le formulaire).
  `spot` : son lieu sur la carte, avec un nom court : le texte de l'activité s'il a 32 caractères au plus, sinon le nom du lieu
  trouvé (`mapName()`) ; il se change dans le formulaire. `stay.at` : la position d'un hôtel (jamais d'un logement privé).
  Les deux viennent du bouton « Placer sur la carte » du formulaire (`findSpot()`).
  Le site range les activités par date (`byDay()`) ; une activité sans date reste derrière celle qu'elle suit ;
- `plan` d'une étape : le fond de carte de la ville (`box`, eau, parcs, rues), dessiné par `plan.js` après l'enregistrement
  (`makePlan()`), puis gardé ici : afficher une carte n'appelle aucun service. Il est refait seulement si un nouveau lieu sort
  du cadre. Si le service ne répond pas, l'étape est enregistrée et le bouton « Dessiner le plan » reste dans le voyage.
  Un lieu loin des autres devient une flèche au bord, avec sa distance. Un voyage dans une seule ville a son plan en haut,
  les autres sous chaque étape ;
- `around` d'une étape : le fond de la carte « Autour de », pour les activités à plus de 10 km de la ville (`TOWN_KM`), 100 km au
  plus (`AROUND_KM`). Si l'hôtel est le seul lieu en ville, il passe sur cette carte et le plan de la ville n'est pas montré ;
- la carte principale montre les étapes et la route, jamais les activités. Un repère de `points` y disparaît quand une activité
  est placée à moins de 3 km (`wayPlaces()`), et une route qui va d'une étape à une activité n'est plus dessinée (`sideRoads()`) ;
- `roads` : le tracé de la route (« encoded polyline »), calculé une fois avec le routeur d'OpenStreetMap, hors du site ;
  `points` : d'autres lieux à montrer sur la carte du trajet, sans activité ;
- `plan` d'un voyage : le fond (rivières, grandes routes) d'une région sans côte ni frontière, fabriqué une fois avec
  `outils/cartes_voyages.py` (dépôt de données) ;
- `heritage` : les sites du patrimoine mondial cités par les activités, `{ id, name, year, country }`, avec leur numéro UNESCO.

Jamais d'adresse, de prix ni de réservation. Chez la famille ou des amis : pas de nom, et une position à
2 décimales (environ 1 km). Code : « Trip sheets » dans la section JOURNAL de `app.js` (`readSheets()`,
`journalTrips()`, `changeSheets()`, `saveTripForm()`, `saveStopForm()`, `findSpot()`, `makePlan()`, `tripMapSVG()`).

### Les recherches FlightAware (`recherches.json`)

`{ "schema": 1, "flights": [ ... ] }`. Le site y ajoute un vol à chaque « Oui » ; sans ce
fichier, il ne demande rien et n'affiche rien. Un vol ajouté sans passer par « À venir »
n'est pas cherché.

- écrit par le site : `{ id, date, from, to, flightNumber, asked, in }` ; `in` : le vol dans chaque carnet (`{ arnaud: "…", liv: "…" }`) ;
- ajouté par le programme : `state` (`wait` pas trouvé, `part` trouvé en partie, `done` complet, `end` arrêté), `last` (dernier essai), `tries`, `until` (dernier matin possible), `missing` (`horaire`, `avion`, `heures`, `porte-depart`, `porte-arrivee`, `trajet`), `note` (la raison), `diffs` (différences avec le carnet).

Règles du programme (`outils/apres_vol.py` et `Finder.gather()` dans `outils/flightaware.py`) :

- FlightAware a souvent plusieurs fiches d'un même vol, l'une avec l'horaire, l'autre avec le
  trajet ou les heures à la porte. Toutes sont lues et réunies : le numéro sous ses deux
  formes, l'indicatif radio, l'avion. Si le numéro ne donne rien, l'heure prévue de la
  réservation retrouve le vol parmi les départs de la compagnie ;
- ce qui est dans le carnet y reste, dont les heures prévues. Une différence s'affiche dans la fiche ;
- l'offre Personal ne donne que les 10 derniers jours : un essai par matin au plus, jusqu'au 9e jour
  après le vol, ou pendant trois matins quand il ne manque que des détails ;
- dépense : 0.60 $ au plus par lancement, 4.50 $ par mois (5 $ sont offerts) ;
- avant d'envoyer, le programme lance `tests/donnees.mjs` : s'il trouve une nouvelle erreur, les carnets ne changent pas.

La clé est le secret `FLIGHTAWARE_CLE` du dépôt de données (GitHub : Settings, Secrets and
variables, Actions). Pour voir un lancement ou le refaire : onglet « Actions », « Vols
pris », « Run workflow ». En cas d'échec, GitHub envoie un e-mail. Pour tout arrêter :
« Actions », « Vols pris », menu « … », « Disable workflow », et supprimer `recherches.json`.
Code du site : `addSearch()`, `watchSearch()`, `searchHTML()`.

### L'album (`album.json`)

`{ items: [...], music: { liv, arnaud }, ranks: { "2026": { liv, arnaud } } }`

- un élément : `{ id, path, kind (photo ou video), type, w, h, print: { path, w, h }, dur, carnet, added, order, trip: { start, end, keys }, pick: { liv, arnaud }, big, role: { liv, arnaud } }` ;
- `trip.keys` : les vols du voyage (`date|de|à`) ; une photo apparaît dans l'autre carnet quand il a un de ces vols ;
- `trip.sheet` : pour un voyage sans vol, l'`id` de sa fiche dans `voyages.json` (`keys` est alors vide). La photo va dans le livre
  (si elle est cochée) et dans l'onglet « Voyages » de tous ses voyageurs, jamais dans le récap ni la vidéo. Une fiche qui a encore
  des photos ne se supprime pas ;
- « + Photos », dans chaque voyage de l'onglet « Voyages », avec ou sans vol : l'album s'ouvre sur ce seul voyage (`openAlbum(année, clé)`, `oneTrip()`).
  À partir de 2026, c'est le même contenu que l'album de l'année. Avant 2026 (`RECAP_FROM`), il n'y a ni récap ni livre : des photos seulement,
  pas de vidéo, et elles ne sont que dans l'onglet « Voyages » ;
- `pick` : `false` si l'élément est retiré du récap de ce carnet ; `role` : `intro` ou `outro` (fond de l'écran d'ouverture ou de fin) ;
- `big` : `true` si la photo est « En grand dans le livre » : seule sur sa page, ou la plus grande. Un seul choix pour les livres de tous les voyageurs ;
- `print` : la grande version d'une photo, 2600 pixels de large au plus (`PRINT_W`), pour le livre seulement (`bookURL()`). Le fichier se termine par
  `-livre.jpg`. L'onglet, le récap et la vidéo gardent la version de 1600 pixels, plus légère. Une photo ajoutée à partir de 2026 reçoit
  sa grande version toute seule, si le fichier choisi est plus grand que 1600 pixels. Pour une photo déjà là, le bouton « Originaux » du voyage prend
  une ou plusieurs photos d'origine : le site reconnaît chacune (`photoSign()`, `alike()`, seuil 0,98) et n'ajoute que sa grande version ;
- `music` : les chansons de chaque carnet, dans l'ordre où elles passent, `[{ path, name, type, dur }]` (`dur` en secondes). Avant le 31/12/2026, une seule chanson, sans liste : le site lit les deux formes et écrit la liste au premier changement. Après la dernière, la musique reprend à la première. Code : `songsOf()`, `changeSongs()`, `recapSong()` ; `ranks` : le rang de fin d'année gardé pour chaque récap ;
- `removed` : identifiants d'éléments retirés, gardés pour que deux appareils ne remettent pas une photo supprimée ;
- `order` : la place de l'élément dans son voyage. Les déplacements (◀ ▶) sont regroupés en un seul commit, 5 secondes après le dernier (`ALBUM_ORDER_WAIT`), ou tout de suite quand on ferme ou rouvre l'album, avant une sauvegarde ZIP, et quand on quitte la page. Code : `albumOrderChanged()`, `flushAlbumOrder()`.

### Un récap figé (`recaps/<année>-<carnet>.json`)

Toutes les valeurs du récap, en données simples : `frozen` (date), `Y`, `carnet`,
`who`, `rank`, `rankName`, `n`, `km`, `mins`, `home`, `countries`, `dests`,
`destCodes`, `newCountries`, `newAirports`, `newAirlines`, `newTypes`, `airlines`,
`types`, `people`, `trips`, `profile`, `earned`, `ticks` (cases cochées dans les collections),
`total` (compteurs du carnet au 31 décembre), `ways` (les cartes des voyages pour le livre), `compare`, `records`, `next`,
`flights` (les vols de l'année, réduits aux champs utiles, avec leur durée) et
`longest`. Un succès mystère n'y garde que son nom et sa date, jamais sa condition. Code : `recapSnapshot()`, `recapFromSnapshot()`, `recapFreezeDue()`.

### Dans le navigateur (`localStorage`)

`carnet_config` (dépôt et clé de cet appareil), `carnet_current` (dernier carnet
ouvert), `carnet_travelers` (copie de `config.json`), `carnet_cache_<id>` (copie
de chaque carnet pour un affichage immédiat et hors ligne), `carnet_avenir` (copie de
`a-venir.json`), `carnet_voyages` (copie de `voyages.json`), `carnet_theme`, `carnet_mystery_reveal`,
`carnet_mystery_seen`. Rien d'irremplaçable : tout se reconstruit depuis GitHub.

## 6. Listes de référence écrites dans le code

Elles sont dans `app.js` et vieilliront. Chacune est un simple tableau à modifier.

| Constante | Contenu | À vérifier |
|---|---|---|
| `AIRLINE_INFO` | Pays et alliance de chaque compagnie, avec les dates d'entrée et de sortie (SAS : Star Alliance puis SkyTeam au 01/09/2024) | Quand une compagnie change d'alliance |
| `FLAG_CARRIER` | Compagnie nationale de chaque pays | Rarement |
| `GIANT_AIRPORTS` | Les 10 plus grands aéroports (classement ACI 2024) | Chaque année, si on veut suivre le classement |
| `CAPITAL_OF` | Capitale de chaque pays | Rarement |
| `TYPE_NAMES`, `AIRCRAFT_RULES` | Nom de chaque type d'avion, relu à chaque ouverture du carnet : un nom de `TYPE_NAMES` doit ressortir tel quel des règles | Quand un nouveau type d'avion vole |
| `AC_RETIRING`, `AC_RANGES`, `AC_FOUR`, `AC_PROP`, `AC_LIGHT` | Familles d'avions, avions en voie de disparition | Quand un type d'avion disparaît |
| `FR_CITY` | Noms de villes en français | Une ville absente s'affiche en anglais : rien ne casse |
| `PG_FAMILIES`, `PG_RANKS`, `MEDALS` | Paliers des niveaux et des rangs, médailles | Seulement si on veut changer les règles |
| `PG_OVER` | Paliers des pays survolés (hors du rang) | Seulement si on veut changer les règles |
| `RUNWAY_SETS`, `RUNWAY_RENAMED` | Pistes de Roissy et d'Oslo ; pistes qui ont changé de nom (Orly 08/26, devenue 07/25 ; Bangkok 01L/19R et 01R/19L, devenues 02R/20L et 01/19 en octobre 2024) | Quand un aéroport ouvre ou renomme une piste |
| `WX_KINDS`, `WX_BANDS` | Les quatre temps et les tranches de température des succès « Ciel et météo » (hors du rang) | Seulement si on veut changer les règles |
| `PG_MYSTERY` | Les succès mystères, encodés | **Ne jamais révéler leurs conditions** (ni dans le site, ni dans un message, ni dans un commit) |
| `EXT_ELEV` | Aéroports les plus haut et plus bas du monde | Rarement |

## 7. Services externes, et quoi faire s'ils disparaissent

| Service | Sert à | Si ça casse | Remplacement |
|---|---|---|---|
| **GitHub** (API et Pages) | Héberger le site, stocker les données | Le site ne marche plus | Le site est statique : n'importe quel hébergeur de pages (Netlify, Cloudflare Pages, un serveur web). Les données sont des fichiers : il faudrait adapter les fonctions `ghFetch`, `readDataFile`, `putFile` (section « GITHUB STORE ») à un autre stockage |
| Bibliothèques : MapLibre (carte), Chart.js (graphiques), SheetJS (Excel), JSZip (ZIP), ZXing (cartes d'embarquement), html-to-image, mp4-muxer, jsPDF (vidéo et livre), et les polices | **Copiées dans `lib/`** : le site ne les cherche plus sur Internet | Rien ne casse si leurs serveurs disparaissent | Pour une nouvelle version : remplacer le fichier dans `lib/` et lancer le test |
| adsbdb.com | Trajet depuis un numéro de vol ; type d'avion depuis l'immatriculation | Saisie manuelle | Un autre service de données de vol, ou rien |
| flightradar24.com | Trajet réel d'un vol : fichier CSV téléchargé à la main sur la page du vol, puis importé dans le formulaire. Le CSV ne contient pas les heures prévues : le formulaire le rappelle (`schedReminder()`) et donne le lien vers la page du vol, colonnes STD et STA (7 derniers jours sans abonnement) | Heures à saisir à la main, pas de trajet réel sur la carte | Rien d'obligatoire |
| FlightAware (AeroAPI, offre Personal) | Données réelles des vols confirmés : heures, portes, avion, trajet. Demandées par GitHub Actions, jamais par le site | La fiche dit pourquoi le vol n'est pas complété ; la saisie à la main marche toujours | Un autre service de données de vol : réécrire `outils/flightaware.py` |
| Planespotters, Wikimedia Commons, Wikidata | Photos d'avions dans la fiche d'un vol | Pas de photo, ou la tienne | Rien d'obligatoire |
| mesonet.agron.iastate.edu (Iowa State University) | Relevés des aéroports (METAR) : température et temps au décollage et à l'atterrissage (`weather.js`). Gratuit, domaine public, une demande par seconde au plus. Reçoit les codes des aéroports et les heures, rien d'autre | Le modèle d'Open-Meteo prend le relais | Une autre archive de METAR |
| open-meteo.com | La même chose quand il n'y a pas de relevé, d'après un modèle : gratuit pour un usage privé, sans clé, moins de 10,000 demandes par jour, licence CC BY 4.0 (garder le lien « Weather data by Open-Meteo.com » à côté des données). Reçoit la position des aéroports et les jours, rien d'autre | Les nouveaux vols sans relevé n'ont pas de météo, les anciens la gardent | Rien d'obligatoire |
| geocoding-api.open-meteo.com | La position d'une ville, dans le formulaire d'un voyage sans vol ou d'une étape, seulement quand on touche « Chercher ». Reçoit le nom de la ville, rien d'autre. Données GeoNames (CC BY 4.0, garder le lien dans le formulaire) | Le voyage s'enregistre sans carte | Un autre service de recherche de lieux (`searchPlace()`) |
| photon.komoot.io (Photon) | La position d'un restaurant, d'un musée ou d'un hôtel, seulement quand on touche « Chercher » sous « Placer sur la carte ». Reçoit le nom tapé et un carré d'environ 80 km autour de la ville, rien d'autre ; jamais une adresse ni un logement privé. Données OpenStreetMap (ODbL, garder le lien) | L'étape s'enregistre, le lieu se place plus tard | Un autre service de recherche de lieux (`findSpot()`) |
| overpass-api.de (Overpass) | L'eau, les parcs et les rues du plan d'une ville, une fois, après l'enregistrement d'un lieu (`plan.js`). Reçoit les coins d'un carré, rien d'autre. Données OpenStreetMap (ODbL, garder le lien sous la carte) | Les plans déjà dessinés restent ; le bouton « Dessiner le plan » permet de réessayer | Un autre serveur Overpass (`PLAN_API`) |
| timeapi.io | Fuseau horaire d'un aéroport inconnu | Durée à saisir à la main | Un autre service, ou le fuseau saisi dans `airports` |
| OurAirports (GitHub) | Liste mondiale des aéroports, pour un aéroport absent | Aéroport à ajouter à la main | Copie locale du fichier CSV |

Les bibliothèques sont à une version précise, copiées dans `lib/` : une nouvelle
version ne peut pas casser le site sans qu'on l'ait choisie. Les seuls services
indispensables sont GitHub et la clé d'accès ; les autres de ce tableau sont
du confort.


### L'application installée (Android)

Le site s'installe comme une application : sur Android, dans Chrome, ouvrir le
site, puis menu ⋮ et « Installer l'application » (ou « Ajouter à l'écran
d'accueil »). Il a alors son icône, s'ouvre en plein écran et apparaît dans la
liste des applications. Ce n'est pas une application du Play Store : rien à
publier, rien à payer, et les mises à jour arrivent seules, comme pour le site.

- `manifest.webmanifest` : nom, icônes, couleurs, plein écran.
- `sw.js` : le démarrage hors ligne. Il prend toujours le réseau d'abord (le code
  à jour arrive comme avant) ; sans réseau, ou après 8 secondes sans réponse, il
  sert la dernière copie des fichiers du site. Les carnets, eux, viennent de la
  copie que le site garde déjà dans le navigateur. Il ne garde rien de GitHub ni
  des autres services.
- Si l'application installée se comporte mal : changer le nom `CACHE` dans
  `sw.js` (par exemple `grand-cirque-2`) efface sa copie au prochain lancement.
  En dernier recours, sur le téléphone : désinstaller l'application, puis la
  réinstaller depuis Chrome.


### La page d'accueil

Toute personne qui ouvre le site sans être connectée arrive sur une page de
présentation (`#landing` dans `index.html`, au vouvoiement), avec « Essayer la
démo » et « Se connecter ». Un appareil connecté va directement dans ses carnets ;
la page s'ouvre aussi à l'adresse du site suivie de `#accueil`, et par le menu,
« Découvrir Le Grand Cirque ».

- **En-tête** : une vidéo de voyage en boucle (préparer, partir, vivre, se
  souvenir), avec une notification du Grand Cirque par plan (`LP_NOTIFS`). Les
  plans viennent de Pexels : liste, licence et fabrication dans
  `demo/entete/README.md`.
- **Fonctions** : sur ordinateur, un écran reste en place et joue le film de la
  fonction au milieu de la fenêtre ; sur téléphone, chaque film est sous son texte.
  Les films sont tournés dans la démo (jamais avec de vrais carnets) par
  `node demo/clips.mjs` : à refaire après un changement visible du site.
- Les vidéos ne se chargent qu'à l'approche, ne tournent que visibles, et ne sont
  pas gardées par l'application hors ligne. Avec « réduire les animations » sur
  l'appareil, tout reste immobile (images fixes).
- Code : `showLanding()`, `hideLanding()`, `lpStart()`, `lpStop()`, `lpConnect()`.

### Le mode démo (`?demo=1`)

L'adresse du site suivie de `?demo=1` ouvre les carnets d'exemple d'une famille
inventée, Thomas et sa fille Léa, sans clé. Tout marche (ajouter un vol, le récap,
la vidéo, le livre), mais **rien n'est enregistré** :
- `ghFetch` ne contacte jamais GitHub : il lit les fichiers de `demo/` sur le site,
  et garde les modifications dans la page (`demoFetch`) ; elles disparaissent en
  la quittant ;
- la mémoire du navigateur est remplacée, pour les clés du site (`carnet_…`), par
  celle de la page : la démo ne lit ni ne modifie jamais les vrais carnets, la clé
  ou les réglages de l'appareil (sauf le thème clair ou sombre) ;
- les succès mystères n'apparaissent pas, puisque n'importe qui peut ouvrir la démo ;
- l'adresse montre `#thomas/…` et `#lea/…`, et le menu n'a pas « Déconnecter ».

Pour changer les carnets d'exemple : modifier `demo/fabriquer.mjs` (vols, voyages,
historique), puis `node demo/fabriquer.mjs`. Le test vérifie leur format. Tout y
est inventé : n'y mettre aucune vraie donnée, le dépôt du site est peut-être public.

## 8. Architecture du code (`app.js`)

Le fichier est découpé en sections, chacune annoncée par un grand bandeau de
commentaires (`// ═══`). Dans l'ordre : STATE (état global), UTILITIES,
DATA FORMAT, GITHUB STORE (lecture et écriture des fichiers, file d'attente
`queue`, `commitChange`), VIEWS (`showView`, `renderAll`), PASSPORT, STAT POPUPS,
FLIGHTS TABLE, FLIGHT DETAIL, MAP, JOURNAL, INSOLITE, PROGRESSION (niveaux,
rang, succès, célébrations), RÉCAP DE L'ANNÉE (récap, album, vidéo, livre),
ANALYTICS, UPCOMING FLIGHTS (vols à venir), ADD / EDIT (formulaire), recherche d'aéroports et d'avions,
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
lit sans erreur, et que les données respectent leur format (ci-dessous), puis ouvre les deux carnets dans un Chrome caché avec une copie
des données (les vraies ne sont jamais modifiées) : tous les onglets, le rang,
l'album, le récap entier, le mode film, la fabrication d'une courte vidéo et
de trois pages du livre avec sa couverture (aux tailles de CEWE), et l'ordre des pages du livre (titre, profil, nombre de pages, voyages entiers, photo d'ouverture en face des vols, doubles pages qui commencent à gauche, photos toutes présentes, entières et sans se toucher, avec plus ou moins de photos). Il saisit aussi un vol à venir, vérifie qu'aucun chiffre ne change, puis le confirme. Il vérifie alors que la recherche FlightAware est notée, sans rien demander à FlightAware. Il raconte aussi un voyage sans vol et un ancien voyage avec vols, puis les retire. Il échoue à la moindre erreur JavaScript.

```bash
node tests/verifier.mjs
```

Pour vérifier que le site ne dépend d'aucun serveur public de bibliothèques ou
de polices, le même test avec ces serveurs bloqués :

```bash
SANS_CDN=1 node tests/verifier.mjs
```

**Le format des données** (`tests/donnees.mjs`) : chaque champ de la section 5,
les dates, les heures, les codes d'aéroport, les identifiants (uniques, et ceux
que citent les jalons et les voyages de mémoire existent), les fichiers cités
(photos, trajets, vidéos, musique) présents dans le dépôt, l'album et les récaps
figés. Il refuse aussi tout champ privé (réservation, billet, fidélité, passeport,
prix, téléphone, adresse) et tout texte qui ressemble à un numéro de billet. Il lit
seulement, et peut se lancer seul, par exemple après un import ou une
modification à la main des fichiers JSON :

```bash
node tests/donnees.mjs
```

Il faut Node 22 ou plus récent, Google Chrome, Python 3, et le dépôt de données
à côté de celui du site (`../carnet-de-vol-data`).

Pour essayer le site à la main avec une copie des données :

```bash
python3 tests/fake_github.py . /chemin/vers/une/copie/des/donnees 8765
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
   Le fichier vide `.nojekyll` demande à GitHub de servir les fichiers tels quels,
   sans l'étape Jekyll : elle a fait échouer une publication le 22/12/2026 (erreur
   503 de GitHub). Si la publication reste bloquée, un nouveau commit la relance.
4. Si le format des données change, publier **le site d'abord**, puis les données.

## 11. Sauvegarder et restaurer

- **Copie complète** : la copie du dépôt de données sur le Mac (après un Pull),
  ou sur GitHub, « Code » puis « Download ZIP » sur la page du dépôt privé.
- **Sauvegarde mensuelle, automatique** : le Mac télécharge le dépôt de données
  depuis GitHub et le range en ZIP dans le Google Drive personnel, dossier
  `Le Grand Cirque/Sauvegardes/`. Une fois par mois, le premier jour où le Mac est
  allumé. Il garde les 6 dernières, plus celle de janvier de chaque année. Elle
  passe par macOS (launchd), pas par Claude. Elle utilise sa propre clé GitHub,
  en lecture seule, rangée dans le trousseau du Mac (« Le Grand Cirque - GitHub »).
  Installation, journal et arrêt : `outils/sauvegarde/README.md` dans le dépôt de
  données. Sur un nouveau Mac : refaire l'installation décrite dans ce README.
- **Le même dossier Google Drive** range aussi les vidéos et les livres des récaps
  (`Le Grand Cirque/Récaps/`) et la vidéo de présentation (`Le Grand Cirque/Présentation/`).
- **Depuis le site** : menu, « Sauvegarde complète (ZIP) » : les carnets, l'album
  des récaps (`album.json`), toutes les photos (y compris `photos/album/`), les
  vidéos, les musiques, les trajets, et une copie lisible en Excel.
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
| La recherche de vols et d'avions dépend de services gratuits | Rien d'obligatoire : la saisie manuelle marche toujours |

### Sortir de Flightradar24 (plan du 22/12/2026)

FlightAware donne tout ce que donnait le CSV de Flightradar24, plus les horaires
prévus, l'immatriculation, les portes et les pistes. Dans l'ordre :

1. Pendant le mois payant de FlightAware : `flightaware.py chercher` garde aussi les
   trajets des vols qui en ont déjà un de Flightradar24.
2. Fait le 26/12/2026 : `outils/apres_vol.py` remplit seul les vols confirmés dans le site
   (offre gratuite, vols des 10 derniers jours). Tant qu'il n'a pas rempli 3 vrais vols,
   l'import CSV reste utile.
3. Quand 3 nouveaux vols ont été remplis sans aide, retirer du site : le bouton
   « Importer le trajet Flightradar24 (CSV) » et sa lecture (`parseFlightradarCSV`,
   `readFlightradarCSV`, `pendingTrack`), et le rappel des heures prévues
   (`schedReminder`, `#fr-sched`). Les champs des heures prévues restent.
4. Décider pour les trajets Flightradar24 déjà enregistrés : les remplacer, ou les
   garder. S'ils sont remplacés, retirer aussi `real.fr24`, le lien « voir la page du
   vol », la colonne de l'export et les mentions de Flightradar24.
5. Outils : `fr24_csv.py` part en dernier. `flightaware.py` utilise ses fonctions
   `hav`, `simplify`, `time_zones` et sa liste `CARNETS` : les y déplacer d'abord.

Le modèle public `le-grand-cirque` garde l'import CSV : ses utilisateurs n'ont pas
forcément de compte FlightAware.

## 14. Décisions à retenir

- 2026 : le site devient la référence des données ; les scripts restent pour les imports.
- 10/12/2026 : nom « Le Grand Cirque » (livre de Pierre Clostermann), logo Spitfire.
  L'adresse et les dépôts gardent le nom `carnet-de-vol`.
- Livre du récap : format CEWE Kvadratisk « 21 × 21 cm » (20,5 cm en vrai), couverture rigide, papier
  Digitaltrykk standard, commandé à partir de deux PDF. Le 15 × 15 cm a été abandonné le 23/12/2026 : CEWE
  ne le propose pas en PDF (absent de leur générateur de modèles InDesign, et refusé par leur page d'envoi
  en 145, 148 et 150 mm). Les règles, lues dans ce générateur et vérifiées avec des PDF vides :
  - les pages : 208 × 211 mm, soit 3 mm de marge de coupe sur trois côtés et aucune du côté de la reliure ;
    au moins 26 pages, puis par 4, 178 au plus ; 300 points par pouce, sRGB, PDF 1.3 ;
  - la couverture, d'un seul tenant (dos, tranche, avant) : 230 mm de haut, 440 mm + la tranche de large, dont
    10 mm de marge de coupe. Tranche : 7 mm à 26 pages, puis 1,3 mm de plus toutes les 16 pages. Un autre papier
    a une autre tranche (mat : 7,5 mm, puis 1,5 mm) ;
  - rien d'important à moins de 9 mm de la coupe, ni dans les 9 mm de pli de chaque côté de la tranche ; CEWE
    imprime son code-barres en bas du dos.
  Code : `BOOK`, `bookSpine()`, `bookCover()`, `recapMakeBook()`. Service client de CEWE : 66 82 26 60.
- 10/12/2026 : premier lancement « Qui voyage ? » sur un dépôt de données vide,
  et menu « Voyageurs… » pour ajouter ou renommer.
- 10/12/2026 : un carnet par voyageur, en nombre libre, listés dans
  `config.json` ; plus aucun prénom dans le code (préparation d'un modèle à
  partager). « Ajouter aussi au carnet de » propose chaque autre voyageur.
- 10/12/2026 : page d'accueil animée : vidéo de voyage en en-tête (Pexels) avec
  les notifications du Grand Cirque, films de la démo, adresse `#accueil`.
- 10/12/2026 : page d'accueil pour les visiteurs (« vous »), avec des images de
  la démo ; une fois connecté, on reste au « tu ».
- 10/12/2026 : mode démo (`?demo=1`) avec les carnets d'une famille inventée ;
  rien n'est enregistré, les vrais carnets de l'appareil ne sont jamais touchés.
- 10/12/2026 : le site s'installe comme une application sur Android (Chrome,
  « Installer l'application ») et démarre hors ligne.
- 10/12/2026 : l'album s'ouvre toute l'année sur l'année en cours ; le récap reste
  caché jusqu'au 1er décembre.
- 10/12/2026 : le test vérifie le format des données (`tests/donnees.mjs`).
- 10/12/2026 : sauvegarde mensuelle faite par macOS (launchd) et non plus par
  l'app Claude ; Google Drive rangé sous `Le Grand Cirque/`.
- 10/12/2026 : chaque récap est figé le 15 janvier de l'année suivante (`recaps/`),
  les photos restent modifiables.
- 22/12/2026 : pays survolés, soleil vu du ciel, retard rattrapé, roulage et avions
  partagés dans Insolite ; pays survolés (cinq niveaux) et collection de pistes dans
  Succès, hors du rang. Un pays compte dès 10 km de trajet au-dessus de lui ; dans un
  trou du trajet de plus de 300 km, aucun pays n'est compté.
- 22/12/2026 : la météo vient d'abord du relevé de l'aéroport. Le modèle d'Open-Meteo, comparé
  aux relevés de 12 aéroports sur des jours au hasard, se trompe de 1.4 degré en moyenne mais
  jusqu'à 7 : le plus froid d'Insolite était faux de 6 degrés. Il ne sert donc que sans relevé,
  et jamais pour un record. Sa pluie et sa neige sont justes deux fois sur trois (« probable ») ;
  son brouillard est faux quatre fois sur cinq, donc pas affiché.
- 22/12/2026 : trois séries « Ciel et météo » dans Succès, hors du rang (Par tous les temps, Thermomètre,
  Soleil vu du ciel), et deux succès mystères de plus (dix en tout). Seuls les relevés des aéroports
  comptent, jamais le modèle. Un carnet sans météo ni heures réelles, comme la démo, ne les montre pas.
- 23/12/2026 : pistes manquantes calculées d'après les trajets et la position des pistes (OurAirports,
  domaine public). Une piste qui a changé de nom à Bangkok ne compte plus deux fois dans Succès.
- 23/12/2026 : livre du récap. Fond blanc (le papier) à la place du beige, qui jaunit à côté des photos : les
  couleurs sont les variables `--bk-…` de `.bk-page`, dans `index.html`. CEWE imprime la page 1 seule à droite, en
  face de l'intérieur de la couverture (jamais imprimé), et la dernière page seule à gauche : ce sont le titre et le
  profil de l'année. Les pages 2-3, 4-5… se font face. L'ordre est récap, voyage, récap, voyage… (`bookOrder()`) :
  un voyage n'est jamais coupé, il s'ouvre toujours à gauche (voir le 01/01/2027 pour ses pages).
  À la fin, le tableau des vols de l'année, puis les succès avec l'année prochaine à côté : ces deux doubles pages
  commencent aussi toujours à gauche. S'il manque une page, c'est une page de notes. La page des succès montre ceux de l'année, les cases cochées et
  les compteurs (`bookAchievements()`) ; un succès mystère n'y montre que son nom.
  Le site donne deux PDF, les pages et la couverture, aux tailles de CEWE. Sur la couverture, le titre est dans une
  bande blanche sous la photo, jamais sur un visage.
- 26/12/2026 : vols à venir dans un fichier à part, et non dans les carnets : un vol réservé ne peut
  donc compter nulle part par erreur, et une page ouverte dans une ancienne version ne l'efface pas.
  Rien n'est demandé à FlightAware ni à la météo avant la réponse « Oui ».
- 26/12/2026 : un « Oui » est l'accord pour demander ce vol à FlightAware, et lui seul. Le programme
  tourne chez GitHub, dans le dépôt privé : la clé n'est ni dans le site ni sur les téléphones. Les
  réponses brutes sont gardées dans ce dépôt, car l'offre gratuite ne permet pas de les redemander.
- 27/12/2026 : les voyages racontés sont dans un fichier à part. Les vols donnent les chiffres, les voyages
  donnent les souvenirs : un voyage sans vol n'entre ni dans le rang, ni dans les succès, ni dans le récap.
  Pour revenir en arrière, annuler le commit du site et laisser `voyages.json` en place : il contient les commentaires.
- 30/12/2026 : le livre prend deux choses aux voyages racontés, et rien d'autre (ni commentaire, ni liste d'activités).
  Chaque voyage qui a une fiche a sa carte en grand, après ses vols, avant ses photos. À partir de trois lieux
  (`WAY_PLACES`), c'est la carte principale seule. Pour un ou deux lieux, il y a aussi le plan de la ville ou de ses
  alentours, comme dans l'onglet « Voyages » : deux cartes au plus sur la page.
  Un voyage sans vol a ses pages, à sa date, sous le titre « Il n'y a pas que l'avion » : sa route, la carte des alentours s'il y en
  a une, puis toutes ses photos cochées, comme les autres voyages (01/01/2027 : avant, quatre au plus). Ni les chiffres, ni le récap à l'écran, ni la vidéo ne
  changent. Le récap figé garde ces cartes (`recapWays()`) : il attend donc que `voyages.json` soit lu.
  Ses côtes viennent de `coasts.js`, un fichier à part : `world.js` est trop grossier pour une carte de 18 cm.
  Le PDF ne garde des styles d'un dessin que ceux de `bookPrep()` : sans la taille du texte, les numéros sortaient de leur boîte.
- 31/12/2026 : le récap prend aux voyages racontés leur titre et leurs cartes. Le titre remplace la ville d'arrivée dans l'album, le récap,
  la vidéo et le livre (`tripTitle()`) ; sans fiche dans le carnet ouvert, la ville reste. Avant les photos de chaque voyage, un écran de
  4 secondes (`RECAP_MAPS_S`) montre ses deux cartes, « Les vols » (trajet réel) et « Sur place » (la première carte du voyage dans le
  livre) : `tripMapsSlide()`, `drawRecapWays()`. L'une sous l'autre sur un téléphone et dans la vidéo, côte à côte sur un grand écran.
  Sans fiche, il n'y a que la carte des vols. `coasts.js` est donc chargé aussi à l'ouverture du récap. Un voyage sans vol n'y est toujours pas.
- 01/01/2027 : les photos du livre en plus grand. Un voyage s'ouvre sur sa première photo, jusqu'au bord de la page, avec son titre en blanc
  (`bookOpener()`), en face de la carte et de la liste de ses vols ; sa carte sur place vient ensuite, puis ses autres photos. Un voyage sans
  vol suit le même ordre, avec son trajet à la place des vols ; sans photo, il garde sa page de titre avec la carte.
  Une page a une photo jusqu'au bord, deux photos décalées sur un aplat bleu pâle, ou une grande et deux petites (`bookPhotoPage()`), toujours
  entières et dans l'ordre de l'album. `bookFit()` choisit la répartition la moins coûteuse, autour de 2,25 photos par page (`PH.perPage`), et
  `bookOrder()` ajoute des pages de photos quand il en faut. Pas de photo sur deux pages : même la grande version
  (`print`, 2600 pixels) est trop petite pour 41 cm. Dans l'album, la case « En grand dans le livre » (`big`) donne à une photo la plus grande place de sa page, ou une
  page à elle quand elle resterait petite (souvent une photo en largeur). Avec l'album du 01/01/2027, les livres de 2026 font 66 pages (Arnaud) et 70 (Liv).
- 01/01/2027 : les voyages d'avant 2026 se racontent comme ceux de 2026 (étapes, carte, récit, commentaires, photos), depuis leur carte.
  Avant, seul un voyage sans vol pouvait être créé dans le site ; les fiches des voyages avec vols étaient écrites à la main dans `voyages.json`.
- 01/01/2027 : des photos plus nettes dans le livre. Le PDF est à 300 points par pouce, mais l'album gardait les photos en 1600 pixels de large : sur
  une pleine page, il restait 190 points par pouce. Le livre lit maintenant une grande version de chaque photo (`print`). L'album note
  « Petite pour le livre » sous une photo qui aurait moins de 250 points par pouce (`PRINT_DPI`, CEWE conseille 300) à sa place dans le livre du carnet
  ouvert, couverture comprise (`bookSmall()`, `showSmallPhotos()`), et le message « Livre prêt » en donne le nombre.
- Vidéo de présentation : à mettre à jour seulement quand un ensemble de
  modifications est terminé (`carnet-de-vol-data/outils/presentation`).
