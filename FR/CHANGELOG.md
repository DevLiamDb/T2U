<div align="right">

[🇬🇧 English](../CHANGELOG.md) | 🇫🇷 Français

</div>

# Changelog

Toutes les évolutions notables de **T2U (Three.js vers Unity 6 URP)** sont documentées dans ce fichier.

<!-- Template pour les prochaines versions :
## [X.Y.Z] - AAAA-MM-JJ

### ✨ Ajouté

- **Nom** : description.

### ♻️ Modifié

- **Nom** : description.

### 🐛 Corrigé

- **Nom** : description.

---
-->

## [2.0.0] - 2026-12-30

### ✨ Ajouté

- **Une map est un seul fichier `.t2u`** : choisis-le dans Unity ou glisse-le sur la fenêtre d'import, rien d'autre n'est nécessaire. Les dossiers des anciens exports s'importent toujours, et `--folder` en écrit encore un.
- **Tous les matériaux se modifient dans Unity.** Les matériaux standard restaient enfermés dans le `.glb`. Chacun a maintenant son fichier dans `Materials/`, et ceux que la page nomme pareil et qui sont identiques en partagent un seul.
- **Des noms lisibles** : objets, groupes, matériaux et images sans nom prennent celui de leur groupe, matériau, rôle ou forme au lieu de `T2U_Mesh_12`, et le gardent d'un export à l'autre.
- **Réimporter garde tes retouches** : la map est un prefab mis à jour sur place, au lieu d'une deuxième copie à côté de la première. [Ce qui est gardé](../docs/COMMENT_CA_MARCHE.md#retoucher-la-map-puis-la-réimporter).
- **Jeux compilés vérifiés** : huit maps dans un seul `.exe` Windows montrent la même image que l'éditeur, sauf ce qui bouge. [Ce qui a été testé](../docs/COMPATIBILITY.md#unity-versions) (en anglais).
- **Première compilation d'un jeu plus rapide** : les shaders convertis avec lumières demandent environ quatre fois moins de calcul (mesuré sur `6000.6` ; s'applique à partir de `6000.3`).
- **Maps de torture par famille** dans `examples/torture/` : lumière, ombres et brouillard (jour, crépuscule, nuit), ciels (calculé, cube, en couches), textures, animations. Neuf pages à comparer avec le drone.
- **Torture map `real-games.html`** : forêt, rue, plage, personnages, village, étang, montagnes et passes d'écran, chacun construit comme dans les jeux publiés. `?zone=forest` montre une zone seule.
- **Les miroirs et l'eau réfléchissante** (`Reflector`) montrent la scène en direct dans Unity, grâce à un composant `T2UMirror`. Il dessine la scène une deuxième fois : réduis sa taille, ou désactive-le, pour l'économiser.
- **La brume et les bords sombres que la page calcule sur son image finie** sont mesurés et refaits dans Unity par un composant `T2UScreenPass`.
- **Les ombres du soleil gardent le bord doux de la page**, même quand elle a réécrit le filtre d'ombre, sur les grands sols et sur les matériaux dont T2U écrit le shader. Les objets instanciés et les matériaux simples gardent le bord de Unity.
- **Les matériaux gardent leur propre `envMap`** (vitres, voitures) à côté de `scene.environment`, jusqu'à huit images.
- **Un seul drone** (`Tools → Three2Unity → Check the Map with the Drone`) : en 21 points de la map, il prend la même image que la page pendant l'export, et `report.html` liste ce qui diffère, avec sa position dans la map. Les résultats vont dans `T2U_Drone/<map>/`, à côté de `Assets`. `three2unity scan <ce dossier>` les lit aussi.
- **Export** : `tour/` contient les images de la page elle-même et l'endroit où chacune a été prise. Elles sont rendues avec le post-traitement de la page, sans effets, objets tenus en main ni mini-cartes.
- **Les effets sont masqués après l'import.** Les flammes, fumées, étincelles et sorts animés par JavaScript restaient figés en l'air. Ils sont listés dans `manifest.effects`, gardés dans la scène et réactivables dans la fenêtre d'import. N'importe quel autre objet peut être ajouté à la liste `T2UEffects` de la map.
- **Export depuis une adresse** : `three2unity export http://localhost:5173/` pour les pages qui ont besoin de leur propre serveur. Les adresses hors de cet ordinateur demandent `--allow-network`.
- **L'export dit ce qu'il n'a pas pu garder** : images illisibles, effets laissés de côté, points ou instances au-delà de la limite. La liste est aussi dans `manifest.warnings` et dans la Console de Unity.
- **[Guide pas à pas](GUIDE.md)**, tout seul ou avec une IA, et [`AGENTS.md`](../AGENTS.md) pour l'assistant. Le package Unity s'installe maintenant avec une URL git, glTFast compris.
- **Donne le dossier du projet** : `export` trouve la page tout seul, compilée ou non, et `--build` compile le projet avant. Un seul fichier `.js` marche aussi, s'il crée sa propre scène.
- **Marche sans carte graphique** : quand le navigateur refuse WebGL (machines virtuelles, serveurs), la page est dessinée par le processeur, avec un avertissement. C'est plus lent.
- **Erreurs claires** quand une page doit d'abord être compilée (Vite, Webpack, React) ou a besoin de `--allow-network`, en quelques secondes au lieu d'un délai de 90 secondes.
- **`BatchedMesh`**, les couleurs par instance, les facteurs de mélange personnalisés et les clips gardés seulement dans un `AnimationMixer` arrivent dans Unity.
- **Tone mapping AgX, Reinhard, Cineon et personnalisé** : mesuré sur la page et appliqué par un Color Lookup.
- **[Référence de la ligne de commande](../docs/CLI.md)** (en anglais).

### 🗑️ Retiré

- Le site et ses commandes (`website`, `sync:maps`, `site:url`) : il a maintenant son propre dépôt.
- La commande `watchdog` : `npm test` lance les mêmes contrôles de T2U lui-même.
- Le film 360° du drone, qui demandait FFmpeg. Les films déjà faits dans `T2U_Drone/` y restent.
- Les autres drones (entrée X-Ray, 24 vues, film en orbite, points 360° aléatoires), les entrées de benchmark et la caméra no-clip, que chaque import ajoutait à la Main Camera. Les scènes enregistrées avec elle y affichent un script manquant : supprime ce composant. Les contrôles X-Ray font maintenant partie du rapport du drone.

### 🐛 Corrigé

- **Les zones de déclenchement invisibles marchent dans Unity** : elles arrivaient sans leur collider. Exporte la map à nouveau pour les avoir. Les groupes d'objets répétés ne reçoivent plus un collider en trop, qui pouvait faire un mur invisible.
- **Démo coastal-town** : ses ombres s'arrêtaient à 10 m du centre, et le drone signalait une différence sous les maisons et les arbres.
- **Installation** : le paquet Unity nomme les modules intégrés qu'il utilise, et `npm install` ne modifie plus `package-lock.json`.
- **Images de référence du drone** : les pages dont les shaders calculent de l'ombre, des rayons de lumière ou un flou de profondeur à partir de leur propre caméra le faisaient depuis la place du joueur, et le drone signalait des différences qui n'existaient pas. Elles le font maintenant depuis la place du drone.
- **Un miroir dans la scène** ne fait plus disparaître l'étalonnage des couleurs de la page.
- **`flatShading`** arrive sur les matériaux simples : toits, rochers et arbres sortaient lisses.
- **Les objets qui ne font que projeter une ombre** (`colorWrite: false`) sont exportés. Leur ombre manquait.
- **Les grands sols** montrent le reflet du soleil bas, que le shader de Unity laisse de côté.
- **Les shaders écrits par T2U** reçoivent les ombres et les images des lampes, reflètent le ciel comme three.js et n'ajoutent plus de lumière là où la page est sombre.
- **Les grosses pages qui mettent une minute ou plus à s'ouvrir** sont attendues (trois minutes au lieu de 30 secondes), et celles qui fabriquent leurs images pendant les premières trames ne passent plus pour instables.
- **Les matériaux qui modifient l'intérieur de l'éclairage de three.js** (`onBeforeCompile`) gardent une plus grande part de leur effet : brouillard et lumière propres à la page, filtres autour de `RE_Direct`, `irradiance`, `directLight`, `tbn`, `material.roughness`, et images lues sous `#ifdef USE_MAP` ou `USE_ROUGHNESSMAP`. Ce qui reste hors de portée est signalé, et ces matériaux gardent maintenant leur couleur et leur image.
- **`sheen` et `clearcoat`** sont éclairés dans Unity sur les matériaux dont T2U écrit le shader. Le velours et la peinture des voitures sortaient sombres ou plats.
- **Le tone mapping Neutral et l'étalonnage des pages qui dessinent d'abord dans une cible** sont mesurés, même derrière des passes qui lisent la profondeur.
- **Les corps que la page cache ou retire de la scène en gardant leur ombre** ne laissent plus un maillage étiré devant la caméra : les os sont exportés sans le corps.
- **Les textures de données qui demandent des mipmaps** les reçoivent. Les routes et les toits avec une telle normal map étaient pleins de grain.
- **Les maps avec des milliers de groupes d'instances** sont regroupées par géométrie et matériau, pour que Unity puisse les importer.
- **Shaders** : fonctions qui reçoivent un `sampler2D`, attributs lus par des fonctions auxiliaires, matrices de caméra et directions du soleil gardées dans des uniforms, `batchingMatrix` et `gl_DrawID`.
- **Les filtres de couleur placés après le tone mapping** sont mesurés à travers toute la chaîne de passes d'écran de la page. Ils étaient perdus dès qu'une passe de halo était présente.
- **Les pages avec un `EffectComposer` mais sans `OutputPass`** ne sortent plus délavées : elles affichent leurs couleurs linéaires, et Unity fait maintenant pareil.
- **Les valeurs tirées au hasard par triangle** (une fenêtre, une brique) ne deviennent plus du grain : elles arrivent au shader sans interpolation.
- **Les textes et décalques dessinés avec une `alphaMap` sans image de couleur** n'ont plus de bord sombre.
- **Les gros jeux** (testé sur une ville entière) s'exportent d'un coup : l'export attend que plus rien ne parte vers la carte graphique, puis sort le résultat du navigateur par morceaux.
- **La géométrie et les textures que la page libère après envoi** sont gardées ou relues. Elles arrivaient vides ou en images de 1×1. Les demi-flottants des tampons partagés sont décodés.
- **Les blocs d'uniforms** écrits par la page elle-même (`layout(std140)`) gardent leurs valeurs. Les lumières et réglages de ton rangés là valaient 0 dans Unity.
- **Les meshes sans `position`**, dont le shader trouve les sommets avec `gl_VertexID`, sont exportés.
- **Les shaders ne gardent que les branches `#if` que la page compile.** Un matériau dessiné avec des defines ou uniforms différents selon le mesh devient un matériau Unity pour chacun.
- **Les ombres calculées par la page** sont exportées et utilisées quand aucune lumière de la scène ne projette d'ombre.
- **Les objets instanciés gardent leurs attributs de sommets** dans Unity, et un attribut absent de la géométrie prend la valeur de `defaultAttributeValues` du matériau. Les deux étaient lus à 0, souvent noirs.
- **Les images que la page dessine elle-même** (render targets) gardent leur transparence et la couleur en dessous. Elles ont des mipmaps dans Unity : elles ne scintillent plus de loin.
- **Les shaders qui lisent les os directement** compilent, chaque os au repos.
- **Le brouillard** est mélangé à la couleur finale de l'écran, comme dans Three.js. Les objets sombres au loin devenaient bleus. Un composant `T2UDisplayFog` sur la map s'en charge pour les objets pleins ; les objets transparents gardent le brouillard d'URP. Les `ShaderMaterial` avec `fog: true` le reçoivent, les autres restent nets.
- **La lumière ambiante** des hémisphères et des environnements a la force que Three.js lui donne. Unity mélange ses couleurs de ciel, d'horizon et de sol : un sol sous un ciel clair en recevait à peine plus de la moitié. La lumière de l'environnement est maintenant mesurée dans la page.
- **Les animations se jouent.** Les clips étaient importés mais rien ne les lançait : la map reçoit maintenant un Animator Controller, avec un calque en boucle par clip. Les clips qui bougent les mêmes parties (marche, course) deviennent des états d'un même calque. Les courbes lissées gardent leur forme.
- **Lampes** : celles qui sont cachées restent éteintes, celles sans distance ou avec un autre `decay` portent aussi loin que sur la page, les panneaux lumineux suivent leur taille, et les spots gardent leur image (`map`).
- **Ciels** : `backgroundRotation`, `environmentRotation` et `backgroundBlurriness` sont appliqués, les ciels en cube ne sont plus réduits à 512 pixels, et les matériaux rugueux reflètent un environnement flou (les métaux rugueux restent plus sombres que sur la page : URP y reflète moins).
- **Le tone mapping Neutral** utilise la courbe de Three.js au lieu de celle de Unity, qui délave les couleurs.
- **Matériaux** : les faces arrière, les textures tournées autour de leur centre, les bump maps, `alphaHash`, les mélanges additif et multiplicatif, les décalcomanies en polygon offset et les textures de couleur laissées en linéaire arrivent maintenant dans Unity. Les reflets des matériaux générés utilisent la formule de Three.js.
- **Les points** ont la taille et la forme carrée qu'ils ont sur la page, brouillard compris.
- **Les clips qui visent leur propre objet** (`.position`, `.morphTargetInfluences`) arrêtaient l'export ou déplaçaient toute la scène. Ils déplacent maintenant cet objet.
- **Les points et lignes sans couleur par sommet** n'affichent plus d'erreur de shader dans la page pendant l'export.
- **Les matériaux modifiés avec `onBeforeCompile` gardent leur texture de couleur**, sa répétition, son décalage et `alphaTest`. L'eau, le feuillage et les terrains modifiés ainsi sortaient tout blancs.
- **Ces mêmes matériaux reçoivent le brouillard de la scène**, comme sur la page.
- **Les ciels fixes dans le monde** ne sont plus recentrés sur la caméra : leur horizon est là où la page le dessine.
- **Les bords assombris (vignettage)** par la dernière passe de la page sont mesurés et réglés sur le Vignette de Unity.
- **Les images de la page prises pour le drone** déplacent maintenant les ciels et les shaders qui suivent la caméra de la page. Une mer qui reçoit la position de la caméra en était absente, et le rapport accusait Unity.
- **Traduction GLSL** : colonnes de matrices (`m[i]`, `m[i][j]`, écriture de colonnes), `==`/`!=` entre vecteurs, constructeurs de structs, matrices rangées dans des structs, `mat3(mat4)`, fonctions de `<common>` et `<packing>`, blocs d'uniforms et rendu multi-cibles. Les fonctions et structs portant un nom d'URP (`Pow4`, `SafeNormalize`, `Light`...) n'entrent plus en collision.
- **Mélange additif** : l'alpha est respecté, comme dans Three.js.
- **Import Unity** : un shader qui ne compile pas est signalé comme erreur, listé dans une fenêtre et marqué `SHADER_FALLBACK` dans le rapport du drone. Il était remplacé par URP/Lit avec un simple avertissement.
- **Éclairage Unity** : le Bloom n'est ajouté que si la scène en utilise un. La lumière ambiante et les reflets par défaut d'Unity sont coupés quand la scène n'en a pas.
- **Luminosité et couleurs dans Unity** : elles suivent maintenant Three.js, vérifié en rendant les deux démos dans Unity 6 :
  - les intensités lumineuses sont divisées par π (sauf scènes en unités « legacy »), et une environment map éclaire aussi les surfaces diffuses ;
  - ACES utilise l'exposition de Three.js (`/ 0.6`), et les matériaux ou fonds que Three.js ne passe pas au tone mapping n'y passent plus ;
  - le brouillard et les shaders transparents tiennent compte du mélange de Three.js, fait en espace affiché ;
  - le post-traitement par défaut du projet (bloom, vignette, tone mapping Neutral) ne s'ajoute plus.
- **Les shaders custom tournent dans le repère Three.js** : les motifs basés sur X ne sont plus en miroir, et `gl_FragCoord.y`, `dFdy`, les décalages en clip space et les quads plein écran ne sont plus à l'envers. Uniforms, attributs et textures de données sont exportés tels quels. Les `.t2u` exportés avant s'importent toujours comme avant.
- **`uniform mat3`** : les valeurs arrivent maintenant au shader, et les petits `InstancedMesh` dont le shader utilise `instanceMatrix` ne sont plus transformés deux fois.
- **Anciennes apps Three.js** (testé sur Sketchbook, r113, et racing-game, r139) : la sortie linéaire est assombrie dans Unity comme sur la page, `aoMap` et `lightMap` lisent `uv2`, et les lumières d'une cascaded shadow map comptent pour un seul soleil.
- **Caméra** : Unity s'ouvre sur la caméra utilisée par la page, pas sur une minimap ni sur la première de la scène.
- **Aperçu** : les menus et HUD ne recouvrent plus `preview-threejs.png`.
- **Brouillard linéaire** : il commence et finit là où il ressemble le plus à Three.js. Les objets à matrice NaN sont exclus du GLB.
- **Environnements HDRI** : les HDRI flottantes utilisées en fond, la sortie de `PMREMGenerator` (`RoomEnvironment`) et les cube render targets arrivent maintenant en HDR dans Unity. Si l'une d'elles est illisible, un avertissement s'affiche et le ciel par défaut d'Unity éclaire la scène, au lieu d'une scène noire.
- **Extraction** : une pièce d'environnement contenant plus de meshes que la scène n'est plus exportée à sa place.
- **Skybox** : elle n'est plus décalée de 90° par rapport à Three.js.
- **Matériaux** : `emissiveIntensity` est conservé, les matériaux à `lightMap` reçoivent aussi les lumières de la scène, et les terrains déplacés sont lisses.
- **Captures Unity** : elles sont rendues en HDR. Les couleurs vives étaient écrêtées avant le tone mapping.
- La Directional Light par défaut d'Unity est coupée même quand la scène Three.js n'a pas de soleil.
- L'importeur avertit quand la distance d'ombre du projet est trop courte pour la scène.
- **Pages lentes** : l'export attend la première image, puis que la scène cesse de grandir. Une page qui charge plusieurs secondes ne donne plus une scène partielle et sans caméra.
- **Bruits en `fract(sin(...) * 43758.5)`** : Unity reprend le motif vu à l'export. `sin()` varie d'un GPU à l'autre, et la même page pouvait donner d'autres fleurs dans Unity. T2U relève maintenant la valeur de chaque cellule entière sur la page (de −128 à 127 sur chaque axe ; au-delà, la formule prend le relais).
- **Ombres** : elles suivent `castShadow`, et un mesh doté d'un `customDepthMaterial` projette la forme que lui donne son shader, trous compris. Les objets situés derrière une cascade d'ombre proche ne sont plus coupés.
- **Étalonnage des couleurs** : quand une page dessine sa scène dans une texture puis la termine avec son propre shader plein écran, les couleurs de ce shader sont mesurées et appliquées dans Unity par un Color Lookup URP.
- **Colliders** : ils suivent les sols et objets qu'un vertex shader soulève ou déplace. Ils restaient plats.
- **Hachages à base de sinus** (`fract(sin(dot(...)) * 43758.5)`) : ils ne laissent plus de coupures droites dans le bruit.
- **Shaders qui tournent `normal` vers le soleil** pour lire son ombre : ils sont éclairés en conséquence, et les matériaux Lambert modifiés ne brillent plus.
- **Couleur de fond** : une scène sans `background` reçoit la couleur d'effacement du renderer au lieu du ciel par défaut d'Unity.
- L'instanciation procédurale dessine jusqu'à 2 millions d'instances (500 000 avant), et un `InstancedMesh` simple n'est plus coupé à 50 000.
- **Les images vidéo, compressées, flottantes et les miroirs** ne font plus perdre toutes les textures de la scène.
- **Plusieurs soleils** : deux lumières directionnelles de même direction sont toutes les deux gardées.
- **Colliders et ombres des grands sols** : les objets de plus de 600 mètres n'en avaient pas. Seuls les vrais dômes de ciel sont exclus.
- **Pages qui embarquent un Three.js plus récent** (r186 et suivants) : elles ne perdent plus leur éclairage d'environnement.
- **Contrôle des shaders** : le GLSL resté derrière un `#ifdef` jamais activé n'est plus signalé comme une erreur.
- **Colliders des instances** : les meshes détaillés avec une couleur par instance ont le leur (une boîte par copie quand ils sont très lourds), et rien n'en reçoit là où la page n'en demande pas.
- **`THREE.LOD`** change de niveau aux distances de la page, et le dernier niveau ne disparaît plus de loin.
- **`receiveShadow = false`** et la **force des matériaux émissifs** sont respectés dans Unity.
- **Distance de vue** : la caméra de Unity voit aussi loin que celle de la page.
- **`scan`** échoue quand il n'y a rien à comparer.
- **Site** : lisible sur téléphone, sans JavaScript et au clavier seul ; l'accueil charge 0,2 Mo au lieu de 11 ; `npm run site:url` ajoute les adresses que demandent les moteurs de recherche.
- **Page changelog** sur le site, en pied de page dans Ressources.
- **Téléchargements sur le comparateur** : un projet avec son film, son film seul, ou toutes les images. Le `.zip` a un dossier par projet, avec `threejs/` et `unity/` dedans, et se crée dans le navigateur du visiteur.
- **Page Comparateur** : les maps et les vues se choisissent par vignettes, les cartes répétées et la deuxième copie de la vidéo ont disparu, et le tableau des chiffres se lit en fiches sur téléphone.
- **Comparateur** : nouvelles images et nouveaux films de Small Magic, Sketchbook, racing-game et Master Torture faits avec cette version, plus trois autres mondes : Swingverse, Ocean Drive et Jungle Trail. Chacun donne son écart mesuré avec la page et ce qui diffère encore. Chaque monde s'ouvre sur une image de la map dans l'éditeur Unity.
- **Fond vide** : là où la page ne dessine rien, Unity montre la couleur que montre le navigateur (noir pour un canevas opaque, la couleur de la page derrière un canevas transparent) au lieu de son bleu nuit par défaut.

### 🔧 Modifié

- **Les versions de Three.js** sont données aussi : testé de `r113` à `r186`, en WebGL seulement.
- **Les versions de Unity** sont données précisément dans la [matrice de compatibilité](../docs/COMPATIBILITY.md#unity-versions) : testé sur `6000.3.31f1` (LTS) et `6000.6.11f1`, minimum `6000.0`. Les shaders générés reconnaissent aussi le nom que `6000.0` donne au Forward+, pour ne pas y perdre les soleils supplémentaires (non testé dans cette version).
- **`export`** compile chaque shader généré avec FXC s'il est installé, et sort avec le code `1` si l'un échoue. Le bundle est quand même écrit. `--no-shader-check` désactive ce contrôle.
- **`export` refuse un fichier ou un dossier** qui contient autre chose qu'un export précédent de la même page. `--force` passe outre. Dans Unity, une map venant d'une autre page est importée à côté de la première au lieu de la remplacer.
- Le paquet Unity n'installe plus l'Input System, qu'il n'utilisait pas.
- **`verify`** utilise FXC par défaut s'il est installé, et indique quand les shaders n'ont pas été compilés.
- **Mets à jour le paquet Unity en même temps que T2U** : un ancien paquet n'ouvre que les dossiers, pas le fichier `.t2u` unique.
- **Bundles `.t2u` existants** : à réexporter, car les corrections de couleur ont besoin d'informations absentes des anciens manifestes.
- **CI** : tourne aussi sur `master`, avec un job Windows équipé de FXC et DXC.

### 🔒 Sécurité

- La page exportée tourne dans le bac à sable du navigateur et ne peut joindre ni Internet ni le réseau local, WebRTC compris, sans `--allow-network`.
- Un `#include` caché derrière des commentaires ou des retours à la ligne est retiré des shaders, et refusé par `verify` et par Unity.
- Unity et `verify` refusent un fichier `.t2u` abîmé, ou qui écrirait hors de son propre dossier.
- Unity ne copie que les fichiers nommés par le manifeste, et refuse un `.glb` qui pointe vers des fichiers hors du bundle.
- Le serveur local refuse les fichiers cachés comme `.env`, et un export s'arrête à 50 000 fichiers ou 8 Go.

## [1.0.0] - 2026-12-24

### ✨ Ajouté

- **Extracteur Three.js Zéro-Config** : capture automatique de `WebGLRenderer` via l'événement natif `__THREE_DEVTOOLS__` de Three.js (aucune ligne de code à modifier), hook manuel optionnel `window.__THREE2UNITY__`, décodeurs Draco/Basis 100 % locaux hors-ligne et option `--click-start` pour passer les écrans d'accueil interactifs.
- **Compilateur Déterministe GLSL → Unity 6 URP** : traduction statique WebGL1, GLSL3, `ShaderMaterial`, `RawShaderMaterial` et `onBeforeCompile` PBR vers ShaderLab HLSL Unity 6 URP (`0` token IA à l'exécution) avec déduplication automatique (`usedByInstancedMesh` et `arraySize`), expansion des `#include` Three.js `ShaderChunk`, filtrage `#ifdef`/`#else`, support complet des uniforms `int`/`bool`/`uint`/`ivec`/`uvec` et `mat4`/`mat3` unitaires, matrices column-major, `mod()` négatif, orientation DX12 `gl_FragCoord.y` et remappage Reverse-Z des quads NDC plein écran.
- **Matériaux Spéciaux & Textures GPU** : prise en charge complète de `MeshMatcapMaterial`, `MeshToonMaterial`, `ShadowMaterial`, `lightMap` UV2, `displacementMap` baké CPU, `Texture2DArray` (`sampler2DArray`), `Texture3D` (`Data3DTexture`), `TEXTURECUBE` (`samplerCube`), `usampler2D`, `sampler2DShadow`, `.t2utex` `RGBAFloat` sans perte, wrapping asymétrique, espaces linéaire/sRGB, préservation pixel-art `NearestFilter`, blocs `Stencil`, `clippingPlanes` locaux, `AdditiveBlending` et `MultiplyBlending`.
- **Primitives hors-GLTF & Instancing GPU** : conversion de `THREE.Points` (dont `gl_PointCoord` dans `main` et les fonctions helpers), rubans `Line`/`LineSegments`/`LineLoop`, billboards `Sprite`, `THREE.LOD` → `LODGroup` Unity, prefabs `InstancedMesh` multi-matériaux (`instanceColor`) et `InstancedBufferGeometry` (`StructuredBuffer`).
- **Éclairage, Environnement, Animations & Physique** : prise en charge de `DirectionalLight`, `PointLight` Forward+ (`decay` inclus), `SpotLight` (cible et pénombre), `HemisphereLight` (équateur calculé et cumul `AmbientLight` indépendant de l'ordre), `Fog`/`FogExp2`, Skybox et reflets HDRI Cubemap, `VolumeProfile` ACES Tonemapping + Bloom persistant, pistes `AnimationClip`, `SkinnedMesh`, Morph Targets, `OrthographicCamera` et colliders Unity automatiques (Box/Sphere/Mesh).
- **Package Unity 6 URP Studio (`com.three2unity.importer`)** : importateur `.t2u` en 1 clic (`Tools → Three2Unity → Import .t2u Map`), caméra libre No-Clip, audit Rayon-X instantané, Drone Auto-Scan (24 vues), Drone Auto-Film (MP4 360°) et **Scanner Caméra 360° à apparition aléatoire** (4 à 128 points stratifiés anti-collision dans les bornes de la map ou une zone personnalisée, compensation flip vertical DX12/Vulkan/Metal, QA magenta/zones noires automatique et inspecteur interactif hors-ligne `viewer-360.html` avec mini-map 2D).
- **Chien de Garde Omniscient v2, Suite Automatisée & CI** : 32 tests automatisés de régression, compilateur et sécurité (`npm test`), `three2unity watchdog [--e2e]` (validation complète du schéma JS↔C# sur tous les éléments de liste + fuzzer GLSL 314 cas avec compilation native DX11 FXC & DX12 DXC + audit binaire E2E) et workflow GitHub Actions CI (`.github/workflows/ci.yml`).
- **CLI hors-ligne (`three2unity`)** : commandes `export`, `verify` (`--fxc`, `--dxc`), `watchdog`, `doctor` (avec détection FXC/DXC), `scan` et `serve` (`--with-three`) avec codes de sortie déterministes (`0`/`1`/`2`), sortie `--json` et raccourcis `npm run` (`website`, `export:demo`, `export:torture`, `serve:demo`, `sync:maps`, `watchdog`).
- **Exemples locaux intégrés** : démo légère de démarrage (`examples/coastal-town/`) et arène architecturale PBR & shaders haute densité (`examples/t2u-master-torture/` — 75 meshes, 48 instances GPU, 39 textures procédurales avec Normal Maps Sobel, 17 shaders URP custom dont Splatmap 4 biomes, Triplanar World-Space, Parallax Occlusion 6 passes et conduit d'énergie animé).
- **Site Comparateur interactif (`website/`)** : site vitrine zéro CDN en 4 langues (`EN / FR / ES / 中文`) présentant 6 mondes One-Shot vérifiés, 36 vues comparatives 1:1 alignées au pixel près, 6 visites Drone 360° Unity 6 URP, statistiques géométriques réelles, pages dédiées CLI & Docs et pages légales internationales (Licence, CGU, Confidentialité RGPD/CCPA/PIPL, Mentions légales).
- **Durcissement sécurité & Métadonnées d'origine** : confinement strict des chemins, liste blanche d'extensions, protections fail-closed symlinks/reparse points/ADS/noms réservés Windows, filtrage strict des `#include` avant FXC/DXC (blocage traversal, macros, commentaires et continuations de ligne), décodeurs hors-ligne, Content-Security-Policy stricte, zéro cookie/télémétrie, échappement HTML des rapports QA et métadonnées d'origine non intrusives dans `scene.glb`, `manifest.json` et les en-têtes `.shader` (zéro watermark visuel).
- **Documentation GitHub & Templates Zéro-Email** : `README.md` (EN/FR), `CHANGELOG.md` (EN/FR), `SECURITY.md`, `CONTRIBUTING.md`, `CREDITS.md`, `docs/COMPATIBILITY.md`, `docs/HOW_IT_WORKS.md`, `docs/COMMENT_CA_MARCHE.md`, ainsi que les formulaires structurés GitHub (Issues, Pull Requests et Discussions Q&A / Ideas / Showcase).

---
