# Vidéo d'en-tête de la page d'accueil

`img/accueil/entete.mp4` (24.2 s en boucle, 1280 × 720, sans son) et son image
fixe `img/accueil/entete.jpg` : 11 plans de 2.2 s, avec un fondu de 0.5 s, qui
racontent un voyage en quatre temps. La page affiche une notification du Grand
Cirque par plan (`LP_NOTIFS` dans `app.js`) : si l'ordre ou la durée des plans
change, changer aussi `LP_NOTIFS` et `LP_PLAN`.

## Les plans (vidéos libres de Pexels)

Licence Pexels : utilisation gratuite, sans mention obligatoire, modifications
autorisées. Ne pas faire croire que les personnes filmées recommandent le site
(pas de citation ni d'avis à côté d'elles). https://www.pexels.com/license/

| Temps | Plan | Vidéo Pexels | Début utilisé |
|---|---|---|---|
| Préparer | La carte, le crayon | https://www.pexels.com/video/7429835/ | 4.0 s |
| Préparer | La valise | https://www.pexels.com/video/4407726/ | 9.0 s |
| Partir | Rendez-vous d'affaires | https://www.pexels.com/video/4105308/ | 4.0 s |
| Partir | Le décollage | https://www.pexels.com/video/4396425/ | 34.0 s |
| Partir | À bord | https://www.pexels.com/video/3740022/ | 6.0 s |
| Partir | Au-dessus des nuages | https://www.pexels.com/video/6472910/ | 12.0 s |
| Vivre | En famille | https://www.pexels.com/video/3119876/ | 6.0 s |
| Vivre | Entre amis | https://www.pexels.com/video/4873823/ | 3.0 s |
| Vivre | Le sport | https://www.pexels.com/video/4274798/ | 4.0 s |
| Se souvenir | La photo souvenir | https://www.pexels.com/video/8970054/ | 2.0 s |
| Se souvenir | Les souvenirs | https://www.pexels.com/video/10302167/ | 12.0 s |

## La refaire

Le montage se fait dans Chrome (WebCodecs), sans logiciel vidéo à installer.

1. Créer un dossier de travail avec deux sous-dossiers, `clips/` et `work/`.
2. Télécharger dans `clips/` la version 1280 × 720 de chaque vidéo (bouton
   « Free download » de Pexels), avec les noms attendus par `montage.html`
   (par exemple `7429835-hd_1280_720_25fps.mp4`).
3. Copier `montage.html` et `../../lib/mp4-muxer.js` dans `work/`.
4. Lancer : `node demo/entete/fabriquer.mjs <dossier de travail> <dossier de sortie> 1100000`
   (le dernier nombre : le débit, en bits par seconde).
5. Copier `entete.mp4` et `entete.jpg` du dossier de sortie dans `img/accueil/`.
