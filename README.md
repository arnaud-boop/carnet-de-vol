# Le Grand Cirque (carnet-de-vol)

Pour faire vivre le site (structure, format des données, tâches régulières, que faire
quand un service externe casse) : lire [MAINTENANCE.md](MAINTENANCE.md) en premier.

Carnet de vol personnel (SkyLog). Page statique publiee avec GitHub Pages.

Ce depot ne contient aucune donnee de vol. Les vols et les photos sont dans un
depot GitHub prive. La page les lit et les modifie avec une cle d'acces
(fine-grained personal access token) collee une fois sur chaque appareil.

Deux carnets dans le meme depot de donnees, avec la meme cle :

- `flights.json` : carnet de Liv
- `arnaud.json` : carnet d'Arnaud. En plus des vols detailles, il contient
  l'historique importe de son fichier Excel (`routes` : trajets avec un nombre
  de vols, sans dates, jusqu'a `historyUntil`). Pour chaque trajet, `ab` donne
  le nombre de vols dans le sens `from` vers `to` (`abEst` : repartition estimee).
  `airportAirlines` donne les compagnies prises dans chaque aeroport. `airline`
  donne la compagnie d'un trajet quand elle se deduit de ces listes
  (`airlineEst` : seulement probable). `airlineMix` repartit les vols d'un
  trajet entre plusieurs compagnies, quand on peut les deduire par elimination.
  `known` garde les vols dont Arnaud se souvient (compagnie, annee, nombre de
  vols) : ils passent avant les compagnies deduites.
  `memoryTrips` range ces souvenirs en voyages, vol par vol et dans l'ordre :
  ils apparaissent dans le Journal, sans dates, et ne comptent pas deux fois.

Chaque vol peut garder ses heures prevues (`schedDep`, `schedArr`, heures
locales) et ses donnees reelles (`real` : depart de la porte, decollage et
atterrissage en UTC, distance parcourue, altitude maximale). Elles viennent du
fichier CSV que Flightradar24 propose sur la page du vol. Le trajet exact est
range dans `traces/`, et n'apparait que dans la fiche du vol.

Le bouton Liv / Arnaud en haut de la page change de carnet. Chaque appareil
retient le dernier carnet ouvert. Les adresses `#liv` et `#arnaud` ouvrent
directement un carnet.

- `index.html` : structure et mise en page
- `app.js` : logique de la page et lien avec GitHub
- `airports.js` : liste integree de 184 aeroports
- `lib/` : copies locales des bibliotheques et des polices (versions et licences dans `lib/README.md`)

## Publier une mise a jour

Changer le numero de version a deux endroits, avec la meme valeur :
la balise `<meta name="app-version">` dans `index.html` et le fichier `version.txt`.
Les navigateurs chargent alors les nouveaux fichiers tout de suite,
au lieu de garder l'ancienne version jusqu'a 10 minutes.
Le test automatique (`tests/verifier.mjs`, voir plus bas) verifie aussi que les deux valeurs sont egales.

## Source des donnees

Le site est la reference : on ajoute et on corrige les vols, les voyages, les
photos et l'album depuis le site. Les scripts du depot de donnees (`outils/`)
ne servent plus qu'aux imports ponctuels (Excel, Flightradar24, souvenirs).
Avant de lancer un script, faire « Pull » sur le depot de donnees, pour partir
de ce que le site a deja enregistre.

## Vols a venir

Un vol reserve va dans `a-venir.json` (depot de donnees), hors des carnets : il ne
compte nulle part. Une fois l'heure d'arrivee passee, le site demande s'il a ete pris,
et « Oui » l'ajoute aux carnets. Un programme du depot de donnees (`outils/apres_vol.py`,
lance par GitHub) demande alors ce vol a FlightAware et complete la fiche.

## Photos, videos et musique du recap

`album.json` (depot de donnees) range les photos (`photos/album/`), les videos
(`videos/`, 20 Mo au plus a l'ajout) et la musique (`music/`) des recaps.
Il est commun aux deux carnets.

## Tout exporter

- Un carnet en JSON : bouton « Exporter » du site.
- Tout (vols, photos, videos, musique, album) : sur GitHub, page du depot de
  donnees, « Code » puis « Download ZIP ». La copie locale du depot, tenue a jour
  par « Pull » dans GitHub Desktop, en est aussi une copie complete.
