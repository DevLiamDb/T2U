<div align="right">

[🇬🇧 English](HOW_IT_WORKS.md) | 🇫🇷 Français

</div>

# Comment fonctionne T2U

> Tu veux juste l'utiliser ? Suis le [guide pas à pas](../FR/GUIDE.md).

Ce document explique simplement **ce qu'est T2U**, **comment il fonctionne sous le capot** (que tu aies le code source du projet Three.js ou non), et **les techniques uniques** qui le différencient d'un simple export `.glb`.

---

## 1. Qu'est-ce que T2U ?

**T2U (Three.js to Unity)** est un **compilateur 100 % local, déterministe et sans IA** qui transforme une scène 3D **Three.js (WebGL1 / WebGL2)** en une vraie scène **Unity 6 URP** native (meshes, shaders HLSL, textures, lumières, skybox/HDRI, instancing GPU, animations et colliders).

### L'idée clé en une phrase

> Un export `.glb` classique ne garde que les formes basiques et perd les shaders custom, l'herbe GPU, les particules, les lumières avancées et les effets spéciaux.  
> **T2U ne lit pas ton code JavaScript : il exécute la scène dans un vrai navigateur invisible, la capture vivante en mémoire, traduit chaque shader en HLSL Unity 6 URP, puis reconstruit tout en 1 clic dans Unity.**

```mermaid
flowchart LR
    A["🌐 Scène Three.js\n(Code source OU build minifié)"] --> B["🔍 Chromium Headless\n(Auto-Hook en mémoire)"]
    B --> C["⚙️ Compilateur GLSL → HLSL\n(0 IA · Déterministe)"]
    C --> D["📦 Bundle .t2u\n(GLB + Shaders + Textures + JSON)"]
    D --> E["🎮 Unity 6 URP Studio\n(Import en 1 clic + Drone)"]
```

---

## 2. Comment ça fonctionne en 4 étapes simples

1. **Capture vivante (`extract.js` + `browser-probe.js`)**  
   T2U démarre un serveur local isolé sur `127.0.0.1`, ouvre la scène dans Chromium/Edge invisible, et laisse Three.js construire toute la map (y compris ce qui est généré par du code procédural). T2U attend que la page ait fini d'envoyer ses données à la carte graphique, puis lit l'arbre 3D vivant : géométrie (`scene.glb`), matériaux, shaders GLSL, textures brutes, instances GPU, lumières, caméra, animations et boîtes de collision.

2. **Compilation déterministe (`compile-urp.js`)**  
   Sans appeler aucune IA ni aucun serveur externe, T2U traduit statiquement chaque shader WebGL1, GLSL3 ou `onBeforeCompile` en vrai fichier `.shader` Unity 6 URP, fusionne les shaders identiques pour accélérer Unity, et rassemble le tout dans un dossier autonome **`.t2u`**.

3. **Reconstruction native dans Unity 6 (`T2UMapImporter.cs` + `glTFast`)**  
   Dans Unity 6 URP (*Tools → Three2Unity → Import .t2u Map*), T2U laisse `glTFast` importer les meshes/hiérarchies, puis prend le relais pour tout ce que le format glTF ne sait pas faire : conversion des repères 3D (Main Droite → Main Gauche), assignation des shaders URP, textures spéciales, instances GPU, éclairage Forward+, Skybox/HDRI, tone mapping, bloom (si utilisé) et colliders.

4. **Vérification par le drone (`T2UDrone.cs`)**  
   Pendant l'export, T2U photographie aussi la page depuis des points répartis sur toute la map. Dans Unity (*Tools → Three2Unity → Check the Map with the Drone*), le drone revient aux mêmes 21 points, prend les mêmes photos et les compare. `report.html` liste ce qui diffère et à quel endroit.

### Comment connaît-il tous les angles ?

Il ne devine pas la map à partir d'images. Le navigateur garde en mémoire les objets 3D complets, y compris ceux qui sont derrière la caméra, et T2U lit ces objets. Les photos servent seulement à vérifier le résultat. Ce que la page n'a pas encore chargé (un autre niveau, une zone lointaine) n'est pas en mémoire, donc pas exporté.

---

## 3. Les différents scénarios d'utilisation

### Scénario 1 — Tu AS le code source de base (Three.js, Vite, Webpack, React Three Fiber)

C'est le cas le plus courant quand tu développes ton propre projet.

- **Mode Zéro-Config (par défaut)** : tu ne modifies **aucune ligne** de ton code.  
  Donne le dossier du projet. S'il est en Vite, Webpack ou React et pas encore compilé, `--build` le compile avant :
  ```bash
  node ./bin/three2unity.js export ./mon-projet --build --out ./dist/ma-map.t2u
  ```
  *(Ou donne l'adresse du serveur de dev déjà lancé, comme `http://localhost:5173`. Le code source d'un tel projet ne marche pas tel quel : un navigateur ne sait pas lire `import 'three'` tout seul.)*  
  Dès que Three.js démarre, il envoie en interne un événement `__THREE_DEVTOOLS__` que T2U intercepte automatiquement pour récupérer le `WebGLRenderer`, la `Scene` et la `Camera` en cours de rendu.

- **Mode Hook Manuel (si ton projet est très particulier)** : si ton app gère plusieurs scènes en parallèle ou une boucle de rendu custom, tu peux exposer 1 ligne dans ton code pour indiquer exactement quoi exporter :
  ```js
  window.__THREE2UNITY__ = { scene, renderer, camera, THREE, animations };
  ```
  Le hook manuel est toujours prioritaire sur la détection automatique. Il sert aussi pour les clips que ta page charge sans les avoir encore donnés à un `AnimationMixer` : T2U trouve les autres tout seul.

---

### Scénario 2 — Tu N'AS PAS le code source lisible (build compilé `dist/`, JS minifié ou obfusqué)

C'est l'une des plus grandes forces de T2U : **il n'a pas besoin de comprendre ton code source JavaScript**.

Même si le projet a été compilé par Vite, Webpack ou Rollup en un gros fichier `index-a8f39c.js` totalement minifié et illisible :

1. Quand le navigateur exécute le build, Three.js finit toujours par créer en RAM de vrais objets `THREE.Scene`, `THREE.Mesh`, `THREE.ShaderMaterial`, `THREE.Texture` et `THREE.WebGLRenderer`.
2. T2U injecte son capteur **avant** le chargement de la page : il intercepte `WebGLRenderer.render(scene, camera)` en vol et capture la scène exacte affichée à l'écran.
3. Si la scène démarre derrière un écran d'accueil 3D ou un bouton `"START"` (comme *Bruno Simon · Folio 3D*), l'option **`--click-start`** déplace la souris, clique au centre, envoie `Entrée` et attend la fin de l'animation d'ouverture avant de capturer.
4. Si les modèles 3D sont compressés en **Draco** ou **Basis/KTX2**, T2U intercepte les requêtes de décodeurs et sert ses propres décodeurs **100 % locaux hors-ligne** (pas besoin d'Internet ni des fichiers d'origine).

👉 Résultat : **avec ou sans code source propre**, T2U lit la même scène en mémoire.

Il te faut les fichiers du site sur ton ordinateur, ou son adresse avec `--allow-network`. Avoir accès à un site ne donne pas le droit de réutiliser son contenu : vérifie d'abord sa licence.

---

### Scénario 3 — La page a besoin de son serveur ou d'Internet

- **Son propre serveur** (API, fichiers chiffrés) : lance-le, puis exporte son adresse, par exemple `http://localhost:5173/`.
- **Des fichiers venus d'Internet** (Three.js depuis un CDN, par exemple) : ajoute `--allow-network`. Le réseau est bloqué par défaut.

---

### Scénario 4 — Ce qui est converti automatiquement vs ce qui reste côté Unity

Pour rester 100 % transparent sur le fonctionnement :

| Converti automatiquement en 1 passe | À refaire côté Unity (C#) si besoin |
|---|---|
| Toute la scène 3D (meshes, hiérarchie, pivots, UVs multiples) | Logique de gameplay JavaScript (IA ennemis, inventaire, contrôles) |
| Shaders GLSL1, GLSL3, `RawShaderMaterial` et `onBeforeCompile` | Moteurs physiques JS (`Cannon.js`, `Rapier`, `Ammo.js`) |
| Matériaux PBR, Matcap, Toon, ShadowMaterial, lightMap, displacement | Chaînes post-processing `EffectComposer` custom multi-passes *(seuls le tone mapping, le vignettage, la brume et le bloom sont repris en URP)* |
| Lumières, Skybox, HDRI, Fog, instancing GPU, animations, colliders | Shaders purement WebGPU / WGSL *(WebGL1/2 uniquement)* |

T2U se concentre sur l'**environnement**. Les flammes, fumées et étincelles animées par JavaScript sont masquées après l'import, et la fenêtre d'import les réactive. Prévois une courte vérification du résultat : marche dans la map pour tester les colliders, et regarde les animations, car le drone compare des images fixes.

Limites connues : un `InstancedMesh` est coupé à 1 000 000 d'instances, et seule l'image en cours d'une texture vidéo est gardée. L'export liste tout ce qu'il a dû laisser de côté. Voir la [matrice de compatibilité](COMPATIBILITY.md).

### Choisir les colliders

Chaque mesh reçoit un collider adapté à sa forme. Pour décider toi-même, utilise son nom ou son `userData` dans Three.js :

| Dans Three.js | Dans Unity |
|---|---|
| nom contenant `_nocollider`, ou `userData.collider = 'none'` | pas de collider |
| nom contenant `_trigger`, ou `userData.role = 'trigger'` | zone de déclenchement (trigger) |
| `userData.collider = 'box'`, `'sphere'`, `'capsule'` ou `'mesh'` | cette forme |

Un mesh invisible garde son collider si c'est une zone de déclenchement, ou si tu as demandé `'box'`, `'sphere'` ou `'capsule'`. Les autres sont laissés de côté : ce sont souvent des aides au clic, qui deviendraient des murs invisibles.

### Retoucher la map, puis la réimporter

La map de la scène est une instance de `Assets/Three2UnityImports/<map>/<map>.prefab`, qui est à toi. Elle repose sur `T2U_Base.prefab`, que chaque import réécrit. Exporte dans le même dossier `.t2u` qu'avant : c'est l'export précédent qui donne les noms, pour que chaque objet garde le sien. Dans un autre dossier, la numérotation repart de zéro : une retouche peut alors tomber sur le mauvais objet.

| Ce que tu as changé | Au prochain import |
|---|---|
| Objets déplacés, supprimés ou ajoutés, composants, lumières | gardés |
| Les réglages d'import d'une image | gardés |
| Une valeur d'un matériau | cette valeur est gardée, les autres suivent la page |
| Le shader d'un matériau | tout le matériau est gardé |
| Un shader, une image, un fichier `.glb`, le prefab d'objets répétés, le profil de post-traitement ou le contrôleur d'animation | tout le fichier est gardé ; supprime-le pour prendre le nouveau |
| Brouillard, ciel, lumière ambiante, reflets, caméra | gardés, valeur par valeur |

Bon à savoir :

- Un objet est reconnu à son nom, sa forme et sa place. Si la page en change plusieurs à la fois, il peut compter comme un nouvel objet.
- Si tu détaches la map de son prefab (Unpack), le prochain import ne peut plus la mettre à jour. Il en ajoute une deuxième et le dit.
- Ctrl+Z retire la map de la scène après un premier import. Il ne remet pas les fichiers de `Assets`, ni le brouillard et la lumière ambiante.
- `T2U_LastImport.asset` retient ce que le dernier import a écrit. Sans lui, le prochain repart de la page.
- Les maps importées avant cette nouveauté n'ont pas cette mémoire : leurs retouches ne sont pas reconnues. Réimporte-les une fois, supprime l'ancienne de la scène, et pars de là.

---

## 4. Les techniques uniques de T2U

Voici ce qui permet à T2U de compiler des mondes complexes (comme *Bruno Simon · Folio 3D*, *Small Magic*, *NEON//DISTRICT*, *Sketchbook* ou *pmndrs/racing-game*) sans pixel magenta là où les outils classiques échouent :

### 1. Traduction des shaders `onBeforeCompile` & `#include` Three.js
Beaucoup de scènes Three.js modifient le matériau standard PBR à la volée avec `material.onBeforeCompile` ou utilisent des blocs internes comme `#include <begin_vertex>` ou `#include <defaultnormal_vertex>`.  
T2U **développe les blocs Three.js courants**, liste les autres dans le rapport d'export, et injecte une vraie boucle d'éclairage **Unity 6 URP Forward+ Clustered** (`LIGHT_LOOP_BEGIN`) pour que tes Point Lights et ombres continuent de fonctionner sur ces shaders custom.

### 2. Correction automatique du Reverse-Z DirectX 12 sur les fonds plein écran
En WebGL, un quad de fond plein écran qui écrit `z = 1.0` se place **tout au fond** de la scène. Dans Unity 6 DirectX 12 (qui utilise le *Reverse-Z*), `z = 1.0` correspond au contraire **au plan le plus proche de la caméra**, ce qui recouvre tout l'écran d'une couleur unie !  
T2U détecte ces shaders en coordonnées NDC brutes et réécrit automatiquement la profondeur (`UNITY_REVERSED_Z`) avec `Queue = Background+10`, `ZWrite Off` et `ZTest Always`.

### 3. Format binaire `.t2utex` pour les textures que glTF ne supporte pas
Un fichier `.glb` ne sait stocker que de simples images 2D PNG/JPEG. T2U embarque un format binaire local **`.t2utex`** sans perte pour transporter :
- Les atlas **`Texture2DArray`** (`sampler2DArray`)
- Les textures volumétriques **`Texture3D`** (`Data3DTexture` / `sampler3D`)
- Les données flottantes **`RGBAFloat`** (heightmaps, tables de calcul) et **`uint32`** (`usampler2D` / `texelFetch`)
- Les réglages exacts de filtrage : pixel-art **`NearestFilter`** sans compression floue, **`flipY`**, espace linéaire **`NoColorSpace`** et wrapping asymétrique (**`wrapModeU ≠ wrapModeV`**).

### 4. Déduplication intelligente des shaders
Sur une grande map (par exemple 286 matériaux custom sur *Bruno Simon Folio 3D* ou 116 sur *NEON//DISTRICT*), beaucoup d'objets partagent le même programme GLSL avec seulement des couleurs ou textures différentes.  
T2U calcule une empreinte de chaque shader et ne génère que les **shaders uniques** (ex. `286 → 7` fichiers `.shader`), tout en liant les bons uniforms à chaque matériau. Résultat : import Unity beaucoup plus rapide et zéro explosion de variantes.

### 5. Récupération des primitives hors-GLTF et de l'Instancing GPU massif
`GLTFExporter` ignore ou casse plusieurs primitives natives de Three.js. T2U les reconstruit nativement :
- **`THREE.Points`** (nuages de points texturés, avec `gl_PointCoord` synthétisé)
- **`THREE.Line` / `LineSegments` / `LineLoop`** (convertis en rubans visibles en 3D)
- **`THREE.Sprite`** (billboards orientés caméra)
- **`THREE.LOD`** (converti en vrai **`LODGroup`** Unity au lieu de superposer tous les niveaux)
- **`InstancedMesh`** (prefabs instanciés + `instanceColor`) et **`InstancedBufferGeometry`** (reconstruit via `StructuredBuffer` GPU dans Unity pour gérer des milliers d'instances d'herbe, pierres ou pluie).

### 6. Promotion automatique des matériaux spéciaux Three.js
Les matériaux `MeshMatcapMaterial`, `MeshToonMaterial`, `ShadowMaterial`, ainsi que les `lightMap` (UV2) et `displacementMap`, sont normalement ignorés à l'export glTF.  
T2U les intercepte avant l'export et génère automatiquement leur équivalent Unity 6 URP (shader Matcap en vue caméra, rampe Toon, capteur d'ombre transparent, déplacement baké et UV2).

### 7. Parité mathématique GLSL → HLSL (DirectX 11 & 12)
GLSL et HLSL ont des pièges silencieux qui cassent les shaders même quand ils compilent :
- Matrices **column-major** (`mat2`/`mat3`/`mat4`) transposées proprement.
- **`mod(x, y)`** négatif (en GLSL `mod(-0.2, 1.0) = +0.8`, alors qu'en HLSL `fmod(-0.2, 1.0) = -0.2`) corrigé via un helper dédié `t2u_mod()`.
- **`gl_FragCoord.y`** inversé entre WebGL (origine en bas) et DX12 (origine en haut).
- Filtrage automatique des boîtes de clic invisibles (`material.visible === false`) qui bloquaient autrement le rendu dans Unity.

### 8. Vérification avant import (FXC / DXC) & drone dans Unity
- **Avant même d'ouvrir Unity**, `three2unity verify <bundle.t2u> --fxc --dxc` compile les shaders générés avec les compilateurs DirectX 11 (`fxc`) et DirectX 12 (`dxc`) du SDK Windows. Ils utilisent un petit remplaçant des en-têtes URP : une erreur rare peut donc encore n'apparaître que dans Unity. `export` fait déjà ce contrôle avec `fxc` quand le SDK Windows est installé.
- **Dans Unity**, un **drone** photographie la map depuis les mêmes points de vue que la page Three.js, compare les images et liste les différences et les shaders cassés dans un rapport.

### 9. Relecture depuis la carte graphique
Beaucoup de pages libèrent leur géométrie et leurs textures une fois envoyées à la carte graphique, ou dessinent elles-mêmes certaines images (render targets). T2U garde ou relit ces données, avec leur transparence, au lieu d'exporter des objets vides.

---

## En résumé

T2U fonctionne comme un **pont universel entre l'état vivant de WebGL/Three.js et le pipeline natif Unity 6 URP** :
- **Avec le code source** → tu exportes directement sans toucher à ton projet (ou avec un hook manuel si tu veux cibler une scène précise).
- **Sans le code source** (build minifié/compilé) → T2U capture quand même toute la scène en mémoire vive dans Chromium headless.
- **100 % local, déterministe et vérifiable** → zéro IA à l'exécution, rien n'est envoyé en ligne par T2U, et un rapport qui montre ce qu'il reste à vérifier.
