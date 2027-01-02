<div align="right">

[🇬🇧 English](../README.md) | 🇫🇷 Français

</div>

<div align="center">

<img src="../assets/logo.png" width="96" alt="T2U" />

# T2U

<h3>Transformez un monde Three.js en vraie scène Unity 6. Sur votre PC.</h3>

[![Node.js](../assets/badges/node.svg)](https://nodejs.org/)
[![Three.js](../assets/badges/threejs.svg)](https://threejs.org/)
[![Unity 6 URP](../assets/badges/unity.svg)](https://unity.com/)
[![glTFast](../assets/badges/gltfast.svg)](https://github.com/atteneder/glTFast)
[![Playwright](../assets/badges/playwright.svg)](https://playwright.dev/)
![Runtime AI](../assets/badges/ai.svg)
![OS](../assets/badges/os.svg)
[![Licence](../assets/badges/license.svg)](../LICENSE)

**Exporter une scène Three.js vers Unity casse souvent ses shaders, perd ses lumières et laisse la moitié du monde en magenta.**

**T2U reconstruit la scène dans Unity en une passe, sans aucune IA à l'exécution, et un drone vous montre ce qui diffère.**

<p>
  <a href="#start">Démarrer</a> •
  <a href="GUIDE.md">Guide</a> •
  <a href="#ai">Avec une IA</a> •
  <a href="#export">Exporter</a> •
  <a href="#import">Importer</a> •
  <a href="#drone">Drone</a> •
  <a href="#results">Résultats</a> •
  <a href="#scope">Ce qui est converti</a> •
  <a href="#cli">Ligne de commande</a> •
  <a href="../docs/COMMENT_CA_MARCHE.md">Comment ça marche</a> •
  <a href="#faq">FAQ</a>
</p>

<img src="../assets/hero.gif" width="100%" alt="Prisme d'obsidienne T2U réfractant un faisceau lumineux" />

**Not powered by AI.**

*Créé par Liam — avec l'aide de l'IA.*

</div>

---

> **T2U** ouvre votre page Three.js dans un navigateur invisible, **lit la scène 3D** en mémoire, **traduit ses shaders** pour Unity 6 (URP) et **reconstruit la map** dans votre projet : meshes, matériaux, textures, lumières, ciel, brouillard, animations et colliders. Vos fichiers restent sur votre machine.

<div align="center">
<table>
<tr>
<td align="center" width="16.6%"><b>⚡ Zéro réglage</b><br><sub>Votre code source<br>n'est jamais modifié</sub></td>
<td align="center" width="16.6%"><b>🔬 Shaders</b><br><sub>GLSL traduit<br>en HLSL URP</sub></td>
<td align="center" width="16.6%"><b>🏠 100 % local</b><br><sub>Sans IA, sans cloud,<br>sans clé API</sub></td>
<td align="center" width="16.6%"><b>🌿 Instances</b><br><sub>Herbe et pierres<br>via le GPU</sub></td>
<td align="center" width="16.6%"><b>🧩 Complet</b><br><sub>Points, lignes,<br>ciel et animations</sub></td>
<td align="center" width="16.6%"><b>🎬 Drone</b><br><sub>Compare Unity<br>avec la page</sub></td>
</tr>
</table>
</div>

<a id="start"></a>
## 🚀 Démarrer en 4 étapes

Vous préférez laisser une IA le faire ? [Collez un message](#ai). Vous débutez ? Le [guide pas à pas](GUIDE.md) explique chaque clic.

1. Installez T2U. Il faut [Node.js 20+](https://nodejs.org/) et Chrome ou Edge.

   ```bash
   git clone https://github.com/DevLiamDb/T2U.git
   cd T2U
   npm install
   ```

2. Dans votre projet **Unity 6 URP**, ouvrez *Window → Package Manager*, cliquez sur **`+` → Install package from git URL...** et collez la ligne ci-dessous. glTFast vient avec.

   ```
   https://github.com/DevLiamDb/T2U.git?path=/unity-package/com.three2unity.importer
   ```

3. Exportez votre projet Three.js. Donnez son dossier à T2U :

   ```bash
   node ./bin/three2unity.js export "C:/chemin/vers/mon-projet"
   ```

   Pas de projet sous la main ? `npm run export:demo` exporte un petit exemple. Un projet React ou Vite pas encore compilé demande [`--build`](#export).

4. Dans Unity, ouvrez **`Tools → Three2Unity → Import .t2u Map`**, choisissez le fichier `.t2u` créé dans `dist/`, puis cliquez sur **Import Map into Scene**.

<details>
<summary><b>Tout ce qu'il faut</b></summary>
<br>

| Dépendance | Rôle | Requis |
|---|---|:-:|
| **[Node.js 20+](https://nodejs.org/)** | Exécute la CLI `three2unity` et le compilateur de shaders | Oui |
| **[Git](https://git-scm.com/downloads)** | Télécharge T2U, et permet à Unity d'installer le package | Oui |
| **Chrome ou Edge** | Fait tourner la page, sans fenêtre, pendant l'export. Doit déjà être installé (`--browser-path` s'il n'est pas trouvé) | Oui |
| **[Playwright](https://playwright.dev/)** (`playwright-core`) | Pilote ce navigateur (installé via `npm install`) | Oui |
| **[Three.js](https://threejs.org/)** `r113` à `r186` | Version utilisée par votre page, en WebGL (pas WebGPU), voir [les versions de Three.js](../docs/COMPATIBILITY.md#threejs-versions) | Oui |
| **[Unity 6 (URP)](https://unity.com/)** | Moteur cible (testé sur `6000.3.31f1` (LTS) et `6000.6.11f1` avec DX12, minimum `6000.0`, voir [les versions de Unity](../docs/COMPATIBILITY.md#unity-versions)). Réglez le renderer URP sur **Forward+** pour les scènes avec beaucoup de lampes : T2U ne change pas ce réglage | Oui |
| **[`com.unity.cloud.gltfast`](https://github.com/atteneder/glTFast)** | Importateur glTF 2.0 officiel Unity (installé avec le package T2U) | Oui |
| **[Windows SDK](https://developer.microsoft.com/windows/downloads/windows-sdk/)** | `fxc` et `dxc`, pour tester les shaders avant d'ouvrir Unity (Windows seulement) | Optionnel |

`node ./bin/three2unity.js doctor` vous dit ce qui manque sur votre PC.

</details>

---

<a id="ai"></a>
## 🤝 Tout seul, ou avec une IA

T2U est fait d'abord pour les projets personnels, quelle que soit votre façon de travailler. La map est la même, et T2U lui-même n'appelle jamais d'IA.

| | Tout seul | Avec une IA |
|---|---|---|
| **Vous faites** | les 4 étapes ci-dessus | coller un message |
| **T2U fait** | la conversion | la même conversion, lancée par l'assistant |
| **L'intérêt** | rien à coder, pas de compte, pas de clé | l'assistant lance un outil au lieu de réécrire les shaders et de placer les objets à la main : moins de temps, moins de tokens |
| **Ensuite, pour le jeu** | vous écrivez le C# | il lit `ai-handoff.md`, le résumé que T2U fait de la scène, et écrit le C# avec vous |

Avec un assistant capable de lancer des commandes (Claude Code, Codex, Cursor...), collez ceci avec vos deux dossiers :

```text
Utilise T2U pour mettre ma map Three.js dans mon projet Unity.
Clone https://github.com/DevLiamDb/T2U et suis son fichier AGENTS.md.

Mon projet Three.js : C:/chemin/vers/mon-projet
Mon projet Unity 6 URP : C:/chemin/vers/mon-projet-unity

Ne modifie pas mon projet Three.js. À la fin, dis-moi ce que T2U n'a pas pu garder.
```

T2U n'envoie rien en ligne, mais votre assistant peut envoyer ce qu'il lit à son fournisseur. Avec ou sans IA, la [licence](#license) est la même : gratuit tant que le projet ne rapporte pas d'argent.

---

<a id="export"></a>
## 📦 Exporter votre scène

**Aucun fichier à préparer, rien à ajouter à votre code.** Donnez le dossier du projet, T2U trouve la page :

| Ce que vous avez | Ce que vous écrivez après `export` |
|---|---|
| Un dossier avec un `index.html` | le dossier |
| Un projet Vite, Webpack ou React déjà compilé | le dossier : T2U prend la page dans `dist/`, `build/` ou `out/` |
| Le même, pas encore compilé | le dossier et `--build` : T2U lance d'abord les commandes `npm install` et `npm run build` du projet |
| Un seul fichier `.js` | le fichier. Il doit créer lui-même sa scène, sa caméra et son renderer, et n'importer que `three` et ses modules (`OrbitControls`, loaders...) |
| Une page qui a besoin de son propre serveur | lancez le serveur, puis donnez son adresse : `http://localhost:5173/` |

```bash
node ./bin/three2unity.js export ../mon-jeu --build --out ./dist/mon-jeu.t2u
```

N'utilisez `--build` que sur un projet de confiance : il exécute le code de ce projet sur votre ordinateur, hors du navigateur.

- **La page commence par un bouton « START »** : ajoutez `--click-start`.
- **Elle charge des fichiers venus d'Internet** (Three.js depuis un CDN, par exemple) : ajoutez `--allow-network`. Sinon, le réseau est bloqué.
- **Ça ne marche pas** : la dernière ligne de l'erreur dit quoi changer.

**Ce qui se passe ensuite.** T2U ouvre la page dans un navigateur invisible, attend que la scène soit dessinée, puis écrit un seul fichier `.t2u` dans `dist/` : il contient toute la map, et Unity n'a besoin de rien d'autre. À la fin, il liste ce qu'il n'a pas pu garder, shaders compris. Pour réexporter une map, donnez le même `--out` : c'est ainsi que les objets gardent leur nom.

<details>
<summary><b>Plusieurs scènes, ou animations absentes : le hook manuel</b></summary>
<br>

Ajoutez cette ligne à votre page pour dire exactement quoi exporter. Elle passe avant la détection automatique.

```js
window.__THREE2UNITY__ = { scene, renderer, camera, THREE, animations };
```

Elle sert aussi à exporter les animations que votre page charge sans les avoir encore données à un `AnimationMixer`.

</details>

---

<a id="import"></a>
## 🎮 Importer dans Unity

Un clic dans **`Tools → Three2Unity → Import .t2u Map`** reconstruit :

- **le monde** : meshes, hiérarchie, textures et shaders traduits
- **les objets répétés** : herbe, pierres et autres instances GPU
- **l'ambiance** : lumières, ciel, reflets, brouillard et tone mapping
- **le reste** : animations et colliders

Les flammes, fumées et étincelles animées par JavaScript ne peuvent pas bouger dans Unity : elles sont masquées après l'import. La fenêtre d'import les réactive.

### Retoucher, puis réimporter

- **Les matériaux** sont des fichiers ordinaires dans `Assets/Three2UnityImports/<map>/Materials/`. Ceux que la page nomme pareil et qui sont identiques ne font qu'un fichier : changez-le une fois, tous suivent.
- **Les noms** viennent de la page. Ce qu'elle a laissé sans nom prend celui de son groupe, de son matériau, de son rôle ou de sa forme (`hall_Wood`, `Ground`, `Box_3`).
- **Vos retouches survivent à un nouvel import.** Réexportez la page dans le même dossier, réimportez : la map de la scène est mise à jour sur place. Objets déplacés, supprimés ou ajoutés, composants, matériaux, lumières et caméra restent comme vous les avez laissés, et le reste suit la page. La Console liste ce qui a été gardé.

[Fonctionnement et limites](../docs/COMMENT_CA_MARCHE.md#retoucher-la-map-puis-la-réimporter)

### Compiler votre jeu

Compilez comme d'habitude. Vérifié sous Windows avec huit maps : le `.exe` montre la même image que l'éditeur, sauf ce qui bouge (eau, herbe, nuages). Les versions WebGL, mobile et IL2CPP n'ont pas été testées. La première compilation traite les shaders : elle prend des minutes, davantage pour les maps qui ont beaucoup de shaders convertis. Les suivantes les réutilisent.

---

<a id="drone"></a>
## 🎬 Vérifier la map avec le drone

Lancez **`Tools → Three2Unity → Check the Map with the Drone`**. Il va aux 21 points de la map que T2U a photographiés sur la page Three.js, prend les mêmes images et les compare. **`T2U_Drone/<map>/report.html`**, à côté de `Assets`, liste ce qui diffère, avec l'objet, sa position et les deux images côte à côte, ainsi que les matériaux et shaders cassés.

Le drone compare des images fixes : regardez vous-même les animations, et marchez dans la map pour tester les colliders. L'eau et les nuages en mouvement ne sont jamais au même point sur les deux images : il les signale aussi, comme sur la petite démo.

---

<a id="results"></a>
## 🖼️ Three.js à gauche, Unity à droite

Chaque monde est un one-shot : une seule commande d'export, aucune ligne changée dans le projet Three.js, rien de retouché dans Unity. Ces mondes appartiennent à leurs auteurs : voir les [crédits](../CREDITS.md).

<div align="center">

<img src="../assets/compare-folio.png" alt="Bruno Simon Folio 3D: Three.js / Unity 6 URP" width="92%" />
<br>
<sub><b>Bruno Simon · Folio 3D</b> · 286 matériaux deviennent 7 shaders URP</sub>
<br><br>
<img src="../assets/compare-magic.png" alt="Small Magic: Three.js / Unity 6 URP" width="92%" />
<br>
<sub><b>Small Magic</b> · village, ruisseau et prairie de 720 000 brins</sub>
<br><br>
<img src="../assets/compare-swingverse.png" alt="Swingverse: Three.js / Unity 6 URP" width="92%" />
<br>
<sub><b>Swingverse</b> · New York peint, 4 millions de triangles</sub>
<br><br>
<img src="../assets/compare-neon.png" alt="NEON//DISTRICT: Three.js / Unity 6 URP" width="92%" />
<br>
<sub><b>NEON//DISTRICT</b> · fenêtres parallaxe 3D et 20 lumières</sub>
<br><br>
<img src="../assets/compare-sketchbook.png" alt="Sketchbook: Three.js / Unity 6 URP" width="92%" />
<br>
<sub><b>Sketchbook · Open World</b> · monde de 82 Mo, océan et ciel animés</sub>

</div>

<br>

| Scène | Triangles | Meshes / Instances | Fichiers de shader URP | Magenta | Éléments convertis |
|---|---:|---:|---:|:---:|---|
| **`Bruno Simon · Folio 3D`** | 189 472 | 1 136 meshes · 1 136 colliders | 7 *(sur 286 mats)* | **0** | Shaders Matcap/Sol/Ombres, Draco, 48 textures, monde Z-UP |
| **`Small Magic`** | 838 541 | 38 meshes · 2 172 instances | 32 *(sur 39 mats)* | **0** | Prairie de 720 000 brins sur GPU, arbres peints, ruisseau, ciel |
| **`Swingverse`** | 4 065 257 | 394 meshes · 3 668 instances | 42 *(sur 78 mats)* | **0** | Ville peinte, 62 textures, ciel de coucher de soleil, eau |
| **`NEON//DISTRICT`** | 299 026 | 258 meshes · 256 colliders | 17 *(sur 116 mats)* | **0** | Fenêtres 3D parallaxe `onBeforeCompile`, 103 textures, 20 lumières, néons |
| **`Sketchbook · Open World`** | 33 569 | 199 meshes · 34 animations | 2 | **0** | Monde ouvert 82 Mo, ciel de Rayleigh, océan raymarché animé |
| **`pmndrs/racing-game`** | 128 202 | 66 meshes · 67 colliders | 4 *(sur 5 mats)* | **0** | React Three Fiber + Drei + Draco hors-ligne, HDRI Cubemap IBL, brume |
| **`Master Torture · 12 Districts`** | 25 584 | 75 meshes · 48 instances · 3 animations | 20 | **0** | Data3DTexture, déplacement CPU, lightMap UV2, Matcap, Toon, Stencil, Skybox |

« 0 magenta » signifie qu'aucune surface n'affiche le shader d'erreur d'Unity, pas que chaque pixel est identique à Three.js.

---

<a id="scope"></a>
## 📏 Ce qui est converti

T2U convertit l'**environnement**. Le jeu lui-même reste à écrire en C#.

| Converti | Pas converti |
|---|---|
| Meshes, hiérarchie, instances | Gameplay, menus et contrôles JavaScript |
| Shaders, matériaux, textures | Moteurs physiques (Cannon, Rapier, Ammo) |
| Lumières, ciel, brouillard, tone mapping, bloom | Passes `EffectComposer` personnalisées |
| Animations et colliders | Sons, shaders WebGPU / WGSL |

👉 **[Matrice de compatibilité](../docs/COMPATIBILITY.md)** : chaque fonctionnalité, complète ou partielle.

<details>
<summary><b>🧰 Fonctionnalités Three.js → Unity 6 URP supportées</b></summary>
<br>

| Catégorie | Fonctionnalités supportées |
|---|---|
| **Géométrie & Hiérarchie** | `scene.glb` (Right-Handed → Left-Handed via `glTFast`), décodage Draco local, désambiguïsation des doublons de noms, slots multi-matériaux, filtrage des proxies invisibles |
| **Instancing GPU** | `InstancedMesh` (Prefabs + `instanceColor`) et `InstancedBufferGeometry` (`T2UInstancedProcedural` + `StructuredBuffer`) |
| **Shaders Custom** | `ShaderMaterial`, `RawShaderMaterial`, PBR `onBeforeCompile`, WebGL1 &amp; GLSL3, `#include` courants des `ShaderChunk` Three.js (les autres sont listés dans le rapport d'export), quads NDC Reverse-Z, `.shader` dédupliqués |
| **Textures & Samplers** | `sampler2D`, `sampler2DArray` (`Texture2DArray`), `sampler3D` (`Texture3D`), `samplerCube` (`TEXTURECUBE`), `usampler2D`, `sampler2DShadow`, `RGBAFloat` `.t2utex`, `CanvasTexture`, `DataTexture` |
| **Matériaux spéciaux** | `MeshMatcapMaterial`, `MeshToonMaterial`, `ShadowMaterial`, `lightMap` (UV2), `displacementMap` baké, `Stencil`, `clippingPlanes` locaux, `AdditiveBlending` |
| **Primitives hors-GLTF** | `THREE.Points`, `THREE.Line` / `LineSegments` / `LineLoop`, `THREE.Sprite`, `THREE.LOD` → Unity `LODGroup` |
| **Éclairage & Environnement** | `DirectionalLight`, `PointLight` (Forward+/Clustered), `SpotLight` (cible + pénombre), `HemisphereLight`, `AmbientLight`, `Fog`/`FogExp2`, Skybox &amp; HDRI Cubemap, `VolumeProfile` de tone mapping (+ Bloom si la source en utilise) |
| **Animations & Colliders** | Pistes `AnimationClip` (attachées à la scène ou données par le hook manuel), Morph Targets, SkinnedMesh, Box/Sphere/Mesh colliders automatiques |

</details>

---

<a id="cli"></a>
## 🧰 Ligne de commande

```bash
node ./bin/three2unity.js doctor                               # ce PC est-il prêt ?
node ./bin/three2unity.js export <page> --out <map.t2u>        # exporter une scène
node ./bin/three2unity.js verify <map.t2u>                     # la vérifier avant Unity
node ./bin/three2unity.js scan ./T2U_Drone/<map>               # lire les résultats du drone
```

Toutes les options sont dans la [référence de la ligne de commande](../docs/CLI.md) (en anglais). `verify --fxc --dxc` exige les deux compilateurs DirectX (Windows SDK). Ils compilent avec un petit remplaçant des en-têtes URP : une erreur rare peut donc encore n'apparaître que dans Unity.

---

## 🧪 Tests

```bash
npm test
```

Ils couvrent l'export, la traduction des shaders, les photos de la page pour le drone et la sécurité du bundle.

---

<details>
<summary><b>⚙️ Comment fonctionne T2U (avec ou sans code source &amp; techniques clés)</b></summary>
<br>

T2U n'essaie **pas** d'analyser statiquement votre code JavaScript. Il exécute votre scène Three.js dans un navigateur local invisible, capture **l'état vivant du moteur en mémoire**, compile chaque shader GLSL en HLSL Unity 6 URP (`0` token IA), puis reconstruit toute la scène nativement dans Unity 6.

```
Scène Three.js (Code source OU build dist/ minifié)
  │
  ▼  1. Capture en mémoire (Chromium Headless + Auto-Hook __THREE_DEVTOOLS__)
  ├──► scene.glb (métadonnée asset.generator) + prefabs + .attrs.bin + AnimationClips
  ├──► textures (PNG + .t2utex sans perte : RGBAFloat, Texture2DArray, Texture3D, HDRI)
  └──► GLSL1/3 & onBeforeCompile ──► 2. compile-urp.js (0 IA) ──► .shader URP dédupliqués
                                                                        │
                                    bundle .t2u ◄───────────────────────┘
                                         │
                                         ▼  3. Import en 1 clic
                       Unity 6 URP (T2UMapImporter + glTFast)
                                         │
                                         ▼  4. Drone : mêmes vues que la page, comparées
                                    report.html
```

**Avec ou sans le code source :**
- **Avec le code source (Three.js, Vite, Webpack, React Three Fiber) :** le mode Zéro-Config intercepte `__THREE_DEVTOOLS__` sans modifier une seule ligne de code (un hook manuel optionnel `window.__THREE2UNITY__` reste prioritaire pour les apps multi-scènes).
- **Sans code source lisible (builds `dist/` compilés ou minifiés) :** même si le JavaScript est bundlé et minifié, Three.js construit toujours de vrais objets `Scene`, `Mesh`, `ShaderMaterial` et `Texture` en RAM. T2U intercepte `WebGLRenderer.render` en vol, passe les écrans `"START"` via `--click-start`, et décode Draco/Basis avec ses décodeurs 100 % locaux hors-ligne.

**Techniques clés au-delà d'un simple export `.glb` :**
1. **Expansion `onBeforeCompile` & `#include` `ShaderChunk`** — développe les blocs Three.js courants et injecte une vraie boucle d'éclairage **URP Forward+ Clustered** (`LIGHT_LOOP_BEGIN`).
2. **Remappage Reverse-Z DX12 sur les fonds plein écran NDC** — empêche un quad de fond WebGL (`z = 1.0`) de masquer toute la scène sous Unity DX12.
3. **Format binaire `.t2utex` sans perte** — préserve `Texture2DArray`, `Texture3D`, `RGBAFloat`, `usampler2D`, le pixel-art `NearestFilter`, `flipY`, `NoColorSpace` linéaire et le wrapping asymétrique (`U ≠ V`).
4. **Déduplication intelligente des shaders** — fusionne des centaines de matériaux identiques (ex. 286 → 7 fichiers `.shader`) pour un import Unity rapide.
5. **Primitives hors-GLTF & Instancing GPU** — reconstruit `Points`, `Lines`, `Sprites`, `LOD` → `LODGroup`, prefabs `InstancedMesh` et `InstancedBufferGeometry` (`StructuredBuffer`).
6. **Promotion des matériaux spéciaux** — convertit `MeshMatcapMaterial`, `MeshToonMaterial`, `ShadowMaterial`, `lightMap` UV2 et `displacementMap` baké.
7. **Parité mathématique GLSL → HLSL** — transpose les matrices column-major, corrige `mod()` négatif via `t2u_mod()`, inverse `gl_FragCoord.y` et filtre les proxies invisibles (`material.visible === false`).
8. **Vérification FXC/DXC avant import & Drone QA** — compile les shaders avec les compilateurs DX11/DX12 avant d'ouvrir Unity, puis photographie la scène importée depuis les mêmes points que la page et compare les deux.
9. **Relecture depuis la carte graphique** — récupère la géométrie et les textures que la page a libérées après l'envoi, et les images qu'elle dessine elle-même, avec leur transparence.

Lire le guide complet illustré dans **[docs/COMMENT_CA_MARCHE.md](../docs/COMMENT_CA_MARCHE.md)**.

</details>

<details>
<summary><b>🗂️ Structure du projet</b></summary>
<br>

```
T2U/
├── bin/
│   └── three2unity.js              ← Point d'entrée CLI (export, verify, doctor, scan, serve)
├── src/
│   ├── extractor/
│   │   ├── bundle-file.js          ← Range une map dans un seul fichier `.t2u`, et l'ouvre
│   │   ├── extract.js              ← Lanceur Chromium headless + Auto-Hook __THREE_DEVTOOLS__
│   │   ├── browser-probe.js        ← Extraction scène, Points/Lines/Sprites, Animations, HDRI & GLTF
│   │   ├── page-tour.js            ← Photos de la page pour le drone
│   │   ├── stable-names.js         ← Noms lisibles, identiques à chaque export
│   │   └── static-server.js        ← Serveur statique local hors-ligne + décodeurs Draco/Basis
│   ├── shaders/
│   │   ├── compile-urp.js          ← Compilateur déterministe GLSL1/GLSL3/onBeforeCompile → HLSL URP
│   │   └── glsl-*.js               ← Nettoyage du GLSL, branches `#if` et types, avant la traduction
│   ├── qa/
│   │   ├── visual-scanner.mjs      ← Diff visuel hors-ligne, détecteur magenta & rapport HTML
│   │   └── watchdog.mjs            ← Autocontrôle de T2U (lancé par `npm test`)
│   ├── handoff/                    ← Écrit `ai-handoff.md`, un résumé de la scène pour coder le gameplay
│   └── schema/manifest.js          ← Contrat du manifeste `.t2u`
├── unity-package/
│   └── com.three2unity.importer/   ← Package UPM Unity 6 URP portable (Editor + Runtime)
├── examples/
│   ├── coastal-town/               ← Démo légère de démarrage (`npm run export:demo`)
│   ├── t2u-master-torture/         ← Arène unifiée 12 districts (Master Torture)
│   └── torture/                    ← Une page par famille : lumière et brouillard (3), ciels (3), textures, animations ; `real-games.html` : ce que font les jeux publiés
├── AGENTS.md                       ← Ce que suit une IA pour utiliser T2U
├── docs/                           ← Guide, fonctionnement, ligne de commande, compatibilité
├── tests/                          ← `npm test`
└── assets/                         ← Logo, badges de dépendances, GIF hero & comparatifs
```

</details>

<details>
<summary><b>🔎 Comment reconnaître si un projet a été créé avec T2U</b></summary>
<br>

T2U laisse des signatures techniques déterministes dans les bundles exportés, les projets Unity Éditeur et les builds Unity compilés :

| Où vérifier | Signatures techniques T2U |
|---|---|
| **Bundle `.t2u`** | Un seul fichier (un `.zip`) qui contient `manifest.json` (`generator: "T2U v2.0.0 ..."`, `license`), `scene.glb` (métadonnée glTF 2.0 `asset.generator`), textures binaires `.t2utex`, flux d'attributs `.attrs.bin` et `ai-handoff.md`. |
| **Projet Unity Éditeur** | Package `com.three2unity.importer` dans `Packages/manifest.json`, dossier `Assets/Three2UnityImports/`, shaders `Shader "Three2Unity/..."` débutant par `// Generated deterministically by T2U v2.0.0` et helpers HLSL internes (`t2u_out`, `t2u_mod`, `t2u_urpPbr`, `_t2u_uv`, `t2u_shadowSample`). |
| **Build Unity compilé (`.exe`, WebGL, APK…)** | Noms des shaders compilés (`Three2Unity/...`) conservés dans `sharedassets` / asset bundles Unity, ainsi que les composants runtime de l'assembly `Three2Unity.Runtime` (`T2UMapRegistry`, `T2UInstancedProcedural`, `T2UShaderGlobals`, `T2UTriggerZone`). |

*(Note : les commentaires sont retirés à la compilation Unity et un développeur pourrait renommer manuellement ses shaders ou retirer les scripts runtime, mais tout import T2U standard conserve ces noms de shaders et composants runtime dans le build.)*

</details>

<a id="faq"></a>
<details>
<summary><b>❓ FAQ</b></summary>
<br>

**T2U utilise-t-il une IA ?**

Pas quand il tourne : aucun modèle, aucune clé API, aucun token. La même scène donne les mêmes shaders. L'IA a aidé à écrire l'outil lui-même.

**Faut-il le code source ?**

Non, un site compilé suffit : T2U lit la scène dans la mémoire du navigateur, pas le JavaScript. Avoir accès à un site ne donne pas le droit de réutiliser son contenu : vérifiez d'abord sa licence.

**Comment connaît-il tous les angles de la map ?**

Il ne devine rien à partir d'images. Le navigateur garde les objets 3D complets, même derrière la caméra, et T2U les lit. Les zones que la page n'a pas encore chargées ne sont pas exportées.

**Pourquoi T2U dit-il que mon projet Vite ou React doit être compilé ?**

Un navigateur ne sait pas lire le code source d'un tel projet. Donnez le dossier du projet et ajoutez `--build`, ou donnez l'adresse de son serveur de dev lancé.

**Puis-je vendre un jeu fait avec T2U ?**

Pas avec la licence gratuite. Tout usage monétisé demande une licence commerciale.

</details>

---

## 📖 Documentation

- [Guide pas à pas](GUIDE.md)
- [Instructions pour les IA](../AGENTS.md) (en anglais)
- [Comment ça marche](../docs/COMMENT_CA_MARCHE.md)
- [Référence de la ligne de commande](../docs/CLI.md)
- [Matrice de compatibilité](../docs/COMPATIBILITY.md)
- [Changelog](CHANGELOG.md)
- [Contribuer](../CONTRIBUTING.md)
- [Sécurité](../SECURITY.md)
- [Crédits et mentions](../CREDITS.md)

<a id="license"></a>
## 📄 Licence

T2U est publié sous la **Licence T2U Usage Personnel & Non Monétisé v1.0**. Le code peut être lu, mais ce n'est pas une licence open source.

- ✅ **Gratuit** : projets personnels, apprentissage, recherche, évaluation et tout projet non monétisé, y compris le publier et le montrer.
- ❌ **Demande une licence commerciale** : tout ce qui rapporte de l'argent, directement ou non (jeu ou app payants, publicité, travail pour un client, outil de studio).

Voir [LICENSE](../LICENSE) pour les conditions complètes.

---

<div align="center">

Créé par Liam — avec l'aide de l'IA.

</div>
