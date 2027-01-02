<div align="right">

🇬🇧 English | [🇫🇷 Français](FR/README.md)

</div>

<div align="center">

<img src="assets/logo.png" width="96" alt="T2U" />

# T2U

<h3>Turn a Three.js world into a real Unity 6 scene. On your PC.</h3>

[![Node.js](assets/badges/node.svg)](https://nodejs.org/)
[![Three.js](assets/badges/threejs.svg)](https://threejs.org/)
[![Unity 6 URP](assets/badges/unity.svg)](https://unity.com/)
[![glTFast](assets/badges/gltfast.svg)](https://github.com/atteneder/glTFast)
[![Playwright](assets/badges/playwright.svg)](https://playwright.dev/)
![Runtime AI](assets/badges/ai.svg)
![OS](assets/badges/os.svg)
[![License](assets/badges/license.svg)](LICENSE)

**Exporting a Three.js scene to Unity usually breaks its shaders, loses its lights and leaves half the world magenta.**

**T2U rebuilds the scene in Unity in one pass, without any AI at runtime, and a drone shows you what differs.**

<p>
  <a href="#start">Start</a> •
  <a href="docs/GUIDE.md">Guide</a> •
  <a href="#ai">With an AI</a> •
  <a href="#export">Export</a> •
  <a href="#import">Import</a> •
  <a href="#drone">Drone</a> •
  <a href="#results">Results</a> •
  <a href="#scope">What is converted</a> •
  <a href="#cli">Command line</a> •
  <a href="docs/HOW_IT_WORKS.md">How it works</a> •
  <a href="#faq">FAQ</a>
</p>

<img src="assets/hero.gif" width="100%" alt="T2U obsidian prism refracting a beam of light" />

**Not powered by AI.**

*Built by Liam — with the help of AI.*

</div>

---

> **T2U** opens your Three.js page in an invisible browser, **reads the 3D scene** in memory, **translates its shaders** for Unity 6 (URP) and **rebuilds the map** in your project: meshes, materials, textures, lights, sky, fog, animations and colliders. Your files stay on your machine.

<div align="center">
<table>
<tr>
<td align="center" width="16.6%"><b>⚡ Zero config</b><br><sub>Your source code<br>is never edited</sub></td>
<td align="center" width="16.6%"><b>🔬 Shaders</b><br><sub>GLSL translated<br>to URP HLSL</sub></td>
<td align="center" width="16.6%"><b>🏠 100% local</b><br><sub>No AI at runtime,<br>no cloud, no key</sub></td>
<td align="center" width="16.6%"><b>🌿 Instancing</b><br><sub>Grass and stones<br>drawn by the GPU</sub></td>
<td align="center" width="16.6%"><b>🧩 Full scene</b><br><sub>Points, lines, sprites,<br>sky and animations</sub></td>
<td align="center" width="16.6%"><b>🎬 Drone</b><br><sub>Compares Unity<br>with the page</sub></td>
</tr>
</table>
</div>

<a id="start"></a>
## 🚀 Start in 4 steps

Prefer to let an AI assistant do it? [Paste one message](#ai). New to this? The [step-by-step guide](docs/GUIDE.md) explains every click.

1. Install T2U. You need [Node.js 20+](https://nodejs.org/) and Chrome or Edge.

   ```bash
   git clone https://github.com/DevLiamDb/T2U.git
   cd T2U
   npm install
   ```

2. In your **Unity 6 URP** project, open *Window → Package Manager*, click **`+` → Install package from git URL...** and paste the line below. glTFast comes with it.

   ```
   https://github.com/DevLiamDb/T2U.git?path=/unity-package/com.three2unity.importer
   ```

3. Export your Three.js project. Give T2U its folder:

   ```bash
   node ./bin/three2unity.js export "C:/path/to/my-project"
   ```

   No project at hand? `npm run export:demo` exports a small example. A React or Vite project that is not built yet needs [`--build`](#export).

4. In Unity, open **`Tools → Three2Unity → Import .t2u Map`**, choose the `.t2u` file created in `dist/`, then click **Import Map into Scene**.

<details>
<summary><b>Everything you need</b></summary>
<br>

| Dependency | Purpose | Required |
|---|---|:-:|
| **[Node.js 20+](https://nodejs.org/)** | Runs the `three2unity` CLI and shader compiler | Yes |
| **[Git](https://git-scm.com/downloads)** | Downloads T2U, and lets Unity install the package | Yes |
| **Chrome or Edge** | Runs the page, invisible, during the export. Must already be installed (`--browser-path` if it is not found) | Yes |
| **[Playwright](https://playwright.dev/)** (`playwright-core`) | Drives that browser (installed via `npm install`) | Yes |
| **[Three.js](https://threejs.org/)** `r113` to `r186` | Version used by your page, drawn with WebGL (not WebGPU), see [Three.js versions](docs/COMPATIBILITY.md#threejs-versions) | Yes |
| **[Unity 6 (URP)](https://unity.com/)** | Target engine (tested on `6000.3.31f1` (LTS) and `6000.6.11f1` with DX12, minimum `6000.0`, see [Unity versions](docs/COMPATIBILITY.md#unity-versions)). Set the URP renderer to **Forward+** for scenes with many lamps: T2U does not change this setting | Yes |
| **[`com.unity.cloud.gltfast`](https://github.com/atteneder/glTFast)** | Official Unity glTF 2.0 importer (installed with the T2U package) | Yes |
| **[Windows SDK](https://developer.microsoft.com/windows/downloads/windows-sdk/)** | `fxc` and `dxc`, to test the shaders before opening Unity (Windows only) | Optional |

`node ./bin/three2unity.js doctor` tells you what is missing on your PC.

</details>

---

<a id="ai"></a>
## 🤝 On your own, or with an AI assistant

T2U is made first for personal projects, whichever way you work. The map is the same, and T2U itself never calls an AI.

| | On your own | With an AI assistant |
|---|---|---|
| **You do** | the 4 steps above | paste one message |
| **T2U does** | the conversion | the same conversion, run by the assistant |
| **Why it helps** | nothing to code, no account, no key | the assistant runs a tool instead of rewriting shaders and placing objects by hand: less time, fewer tokens |
| **Then, for the game** | you write the C# | it reads `ai-handoff.md`, the summary T2U makes of the scene, and writes the C# with you |

With an assistant that can run commands (Claude Code, Codex, Cursor...), paste this with your two folders:

```text
Use T2U to bring my Three.js map into my Unity project.
Clone https://github.com/DevLiamDb/T2U and follow its AGENTS.md.

My Three.js project: C:/path/to/my-project
My Unity 6 URP project: C:/path/to/my-unity-project

Do not change my Three.js project. When you are done, tell me what T2U could not keep.
```

T2U sends nothing online, but your assistant may send what it reads to its provider. With or without an AI, the [license](#license) is the same: free as long as the project earns no money.

---

<a id="export"></a>
## 📦 Export your scene

**There is no file to prepare and nothing to add to your code.** Give the folder of the project, T2U finds the page:

| What you have | What you type after `export` |
|---|---|
| A folder with an `index.html` | the folder |
| A Vite, Webpack or React project, already built | the folder: T2U takes the page in `dist/`, `build/` or `out/` |
| The same, not built yet | the folder and `--build`: T2U runs the project's own `npm install` and `npm run build` first |
| A single `.js` file | the file. It must create its own scene, camera and renderer, and import only `three` and its addons (`OrbitControls`, loaders...) |
| A page that needs its own server | start the server, then its address: `http://localhost:5173/` |

```bash
node ./bin/three2unity.js export ../my-game --build --out ./dist/my-game.t2u
```

Use `--build` only on a project you trust: it runs that project's code on your computer, outside the browser.

- **The page starts with a "START" button**: add `--click-start`.
- **It loads files from the internet** (Three.js from a CDN, for instance): add `--allow-network`. The network is blocked otherwise.
- **It does not work**: the last line of the error says what to change.

**What happens next.** T2U opens the page in an invisible browser, waits until the scene is drawn, then writes one `.t2u` file in `dist/`: it holds the whole map, and it is all Unity needs. At the end it lists what it could not keep, shaders included. To export a map again, give the same `--out`: this is how objects keep their names.

<details>
<summary><b>Several scenes, or missing animations: the manual hook</b></summary>
<br>

Add this line to your page to say exactly what to export. It takes priority over automatic detection.

```js
window.__THREE2UNITY__ = { scene, renderer, camera, THREE, animations };
```

It is also the way to export clips that your page loads but has not given to an `AnimationMixer` yet.

</details>

---

<a id="import"></a>
## 🎮 Import into Unity

One click in **`Tools → Three2Unity → Import .t2u Map`** rebuilds:

- **the world**: meshes, hierarchy, textures and translated shaders
- **repeated objects**: grass, stones and other GPU instances
- **the mood**: lights, sky, reflections, fog and tone mapping
- **the rest**: animations and colliders

Flames, smoke and sparks animated by JavaScript cannot move in Unity, so they are hidden after import. The import window turns them back on.

### Change it, then import it again

- **Materials** are ordinary files in `Assets/Three2UnityImports/<map>/Materials/`. Identical ones that the page gave the same name are a single file: change it once, all of them follow.
- **Names** come from the page. What the page left unnamed is called after its group, its material, its role or its shape (`hall_Wood`, `Ground`, `Box_3`).
- **Your changes survive a new import.** Export the page again to the same folder, import again, and the map in the scene is updated in place. Moved, deleted or added objects, components, materials, lights and camera stay as you left them, and the rest follows the page. The Console lists what was kept.

[How it works, and its limits](docs/HOW_IT_WORKS.md#changing-the-map-then-importing-it-again)

### Build your game

Build as usual. Checked on Windows with eight maps: the `.exe` shows the same picture as the editor, apart from what moves (water, grass, clouds). WebGL, mobile and IL2CPP builds have not been tested. The first build compiles the shaders, which takes minutes, longer for maps with many converted shaders. The next ones reuse them.

---

<a id="drone"></a>
## 🎬 Check the map with the drone

Run **`Tools → Three2Unity → Check the Map with the Drone`**. It goes to the 21 points of the map that T2U photographed on the Three.js page, takes the same pictures and compares them. **`T2U_Drone/<map>/report.html`**, next to `Assets`, lists what differs, with the object, its position and both pictures side by side, plus broken materials and shaders.

The drone compares still pictures: look at the animations and walk around to test the colliders yourself. Moving water or clouds are never at the same point in both pictures, so it reports them too, as on the small demo.

---

<a id="results"></a>
## 🖼️ Three.js on the left, Unity on the right

Each world is a one-shot: one export command, no line changed in the Three.js project, nothing retouched in Unity. These worlds belong to their authors: see [Credits](CREDITS.md).

<div align="center">

<img src="assets/compare-folio.png" alt="Bruno Simon Folio 3D: Three.js / Unity 6 URP" width="92%" />
<br>
<sub><b>Bruno Simon · Folio 3D</b> · 286 materials become 7 URP shaders</sub>
<br><br>
<img src="assets/compare-magic.png" alt="Small Magic: Three.js / Unity 6 URP" width="92%" />
<br>
<sub><b>Small Magic</b> · village, stream and meadow of 720,000 blades</sub>
<br><br>
<img src="assets/compare-swingverse.png" alt="Swingverse: Three.js / Unity 6 URP" width="92%" />
<br>
<sub><b>Swingverse</b> · painted New York, 4 million triangles</sub>
<br><br>
<img src="assets/compare-neon.png" alt="NEON//DISTRICT: Three.js / Unity 6 URP" width="92%" />
<br>
<sub><b>NEON//DISTRICT</b> · 3D parallax windows and 20 lights</sub>
<br><br>
<img src="assets/compare-sketchbook.png" alt="Sketchbook: Three.js / Unity 6 URP" width="92%" />
<br>
<sub><b>Sketchbook · Open World</b> · 82 MB world, animated ocean and sky</sub>

</div>

<br>

| Scene | Triangles | Meshes / Instances | URP Shader Files | Magenta | Key Features Converted |
|---|---:|---:|---:|:---:|---|
| **`Bruno Simon · Folio 3D`** | 189,472 | 1,136 meshes · 1,136 colliders | 7 *(from 286 mats)* | **0** | Custom Matcap/Floor/Shadow shaders, Draco, 48 textures, Z-UP world |
| **`Small Magic`** | 838,541 | 38 meshes · 2,172 instances | 32 *(from 39 mats)* | **0** | Meadow of 720,000 GPU blades, painted trees, stream, sky |
| **`Swingverse`** | 4,065,257 | 394 meshes · 3,668 instances | 42 *(from 78 mats)* | **0** | Painted city, 62 textures, sunset sky, water |
| **`NEON//DISTRICT`** | 299,026 | 258 meshes · 256 colliders | 17 *(from 116 mats)* | **0** | 3D parallax `onBeforeCompile` windows, 103 textures, 20 lights, neon signs |
| **`Sketchbook · Open World`** | 33,569 | 199 meshes · 34 animations | 2 | **0** | 82 MB open-world GLB, Rayleigh sky dome, animated raymarched ocean |
| **`pmndrs/racing-game`** | 128,202 | 66 meshes · 67 colliders | 4 *(from 5 mats)* | **0** | React Three Fiber + Drei + offline Draco, HDRI Cubemap IBL, desert fog |
| **`Master Torture · 12 Districts`** | 25,584 | 75 meshes · 48 instances · 3 animations | 20 | **0** | Data3DTexture, CPU displacement, UV2 lightMap, Matcap, Toon, Stencil, Skybox |

"0 magenta" means that no surface shows Unity's error shader. It does not mean that every pixel matches Three.js.

---

<a id="scope"></a>
## 📏 What is converted

T2U converts the **environment**. The game itself is yours to write in C#.

| Converted | Not converted |
|---|---|
| Meshes, hierarchy, instances | JavaScript gameplay, menus and controls |
| Shaders, materials, textures | Physics engines (Cannon, Rapier, Ammo) |
| Lights, sky, fog, tone mapping, bloom | Custom `EffectComposer` passes |
| Animations and colliders | Sounds, WebGPU / WGSL shaders |

👉 **[Compatibility matrix](docs/COMPATIBILITY.md)**: every feature, supported or partial.

<details>
<summary><b>🧰 Supported Three.js → Unity 6 URP features</b></summary>
<br>

| Category | Supported Features |
|---|---|
| **Geometry & Hierarchy** | `scene.glb` (Right-Handed → Left-Handed via `glTFast`), local Draco decoding, duplicate node disambiguation, multi-material slots, invisible click-proxy filtering |
| **GPU Instancing** | `InstancedMesh` (Prefabs + `instanceColor`) and `InstancedBufferGeometry` (`T2UInstancedProcedural` + `StructuredBuffer`) |
| **Custom Shaders** | `ShaderMaterial`, `RawShaderMaterial`, `onBeforeCompile` PBR, WebGL1 &amp; GLSL3, common Three.js `ShaderChunk` `#include`s (the others are listed in the export report), fullscreen NDC Reverse-Z quads, deduplicated `.shader` files |
| **Textures & Samplers** | `sampler2D`, `sampler2DArray` (`Texture2DArray`), `sampler3D` (`Texture3D`), `samplerCube` (`TEXTURECUBE`), `usampler2D`, `sampler2DShadow`, `RGBAFloat` `.t2utex`, `CanvasTexture`, `DataTexture` |
| **Special Materials** | `MeshMatcapMaterial`, `MeshToonMaterial`, `ShadowMaterial`, `lightMap` (UV2), baked `displacementMap`, `Stencil`, local `clippingPlanes`, `AdditiveBlending` |
| **Non-GLTF Primitives** | `THREE.Points`, `THREE.Line` / `LineSegments` / `LineLoop`, `THREE.Sprite`, `THREE.LOD` → Unity `LODGroup` |
| **Lighting & Environment** | `DirectionalLight`, `PointLight` (Forward+/Clustered), `SpotLight` (target + penumbra), `HemisphereLight`, `AmbientLight`, `Fog`/`FogExp2`, Skybox &amp; HDRI Cubemap, tone mapping `VolumeProfile` (+ Bloom if the source uses it) |
| **Animation & Colliders** | `AnimationClip` tracks (attached to the scene or given by the manual hook), Morph Targets, SkinnedMesh, automatic Box/Sphere/Mesh colliders |

</details>

---

<a id="cli"></a>
## 🧰 Command line

```bash
node ./bin/three2unity.js doctor                               # is this PC ready?
node ./bin/three2unity.js export <project> --out <map.t2u>     # export a scene
node ./bin/three2unity.js verify <map.t2u>                     # check it before Unity
node ./bin/three2unity.js scan ./T2U_Drone/<map>               # read the drone results
```

Every option is in the [command line reference](docs/CLI.md). `verify --fxc --dxc` requires both DirectX compilers (Windows SDK). They compile against a small replacement for the URP headers, so a rare error can still appear only in Unity.

---

## 🧪 Tests

```bash
npm test
```

They cover the export, the shader translation, the drone's pictures of the page and the security of the bundle.

---

<details>
<summary><b>⚙️ How T2U works (with or without source code &amp; key techniques)</b></summary>
<br>

T2U does **not** try to statically parse your JavaScript code. Instead, it runs your Three.js scene inside a local headless browser, captures the **live engine state in memory**, compiles every GLSL shader into Unity 6 URP HLSL (`0` AI tokens), and rebuilds the scene natively in Unity 6.

```
Three.js Scene (Source code OR minified dist/ build)
  │
  ▼  1. Live Memory Capture (Headless Chromium + __THREE_DEVTOOLS__ Auto-Hook)
  ├──► scene.glb (asset.generator stamped) + prefabs + .attrs.bin + AnimationClips
  ├──► textures (PNG + lossless .t2utex: RGBAFloat, Texture2DArray, Texture3D, HDRI)
  └──► GLSL1/3 & onBeforeCompile ──► 2. compile-urp.js (0 AI) ──► deduplicated URP .shader
                                                                        │
                                    .t2u bundle ◄───────────────────────┘
                                         │
                                         ▼  3. One-Click Import
                       Unity 6 URP (T2UMapImporter + glTFast)
                                         │
                                         ▼  4. Drone: same views as the page, compared
                                    report.html
```

**With or without the source code:**
- **With source code (Three.js, Vite, Webpack, React Three Fiber):** Zero-Config mode intercepts `__THREE_DEVTOOLS__` without editing a single line of code (optional manual hook `window.__THREE2UNITY__` always takes priority for multi-scene apps).
- **Without readable source code (compiled / minified `dist/` bundles):** Even when JavaScript is bundled and minified, Three.js still builds real `Scene`, `Mesh`, `ShaderMaterial`, and `Texture` objects in RAM. T2U wraps `WebGLRenderer.render` on the fly, supports `--click-start` for splash screens, and decodes Draco/Basis assets using 100% local offline decoders.

**Key techniques beyond basic `.glb` export:**
1. **`onBeforeCompile` & `ShaderChunk` `#include` expansion** — expands the common Three.js chunks and injects a real Unity 6 URP Forward+ Clustered lighting loop (`LIGHT_LOOP_BEGIN`).
2. **DX12 Reverse-Z NDC quad remapping** — prevents fullscreen WebGL background quads (`z = 1.0`) from occluding the entire scene in Unity DX12.
3. **Lossless `.t2utex` GPU textures** — preserves `Texture2DArray`, `Texture3D`, `RGBAFloat`, `usampler2D`, pixel-art `NearestFilter`, `flipY`, linear `NoColorSpace`, and asymmetric wrapping (`U ≠ V`).
4. **Smart shader deduplication** — collapses hundreds of identical shader instances (e.g. 286 → 7 `.shader` files) for fast Unity imports.
5. **Non-GLTF primitives & GPU instancing** — rebuilds `Points`, `Lines`, `Sprites`, `LOD` → `LODGroup`, `InstancedMesh` prefabs, and `InstancedBufferGeometry` (`StructuredBuffer`).
6. **Special material promotion** — converts `MeshMatcapMaterial`, `MeshToonMaterial`, `ShadowMaterial`, UV2 `lightMap`, and baked `displacementMap`.
7. **GLSL → HLSL math parity** — transposes column-major matrices, fixes negative `mod()` via `t2u_mod()`, flips `gl_FragCoord.y`, and filters invisible click-proxy boxes.
8. **Pre-import FXC/DXC verification & Drone QA** — compiles the shaders with the DX11/DX12 compilers before opening Unity, then photographs the imported scene from the same points as the page and compares the two.
9. **Reading back from the graphics card** — recovers geometry and textures the page released after sending them, and pictures it draws itself, with their transparency.

Read the full illustrated guide in **[docs/HOW_IT_WORKS.md](docs/HOW_IT_WORKS.md)**.

</details>

<details>
<summary><b>🗂️ Project structure</b></summary>
<br>

```
T2U/
├── bin/
│   └── three2unity.js              ← CLI entry point (export, verify, doctor, scan, serve)
├── src/
│   ├── extractor/
│   │   ├── bundle-file.js          ← Packs a map into one `.t2u` file, and opens it
│   │   ├── extract.js              ← Headless Chromium runner + __THREE_DEVTOOLS__ Auto-Hook
│   │   ├── browser-probe.js        ← Scene, Points/Lines/Sprites, Animations, HDRI & GLTF extractor
│   │   ├── page-tour.js            ← Pictures of the page for the drone
│   │   ├── stable-names.js         ← Readable names, the same at every export
│   │   └── static-server.js        ← Offline local static server + Draco/Basis decoders
│   ├── shaders/
│   │   ├── compile-urp.js          ← Deterministic GLSL1/GLSL3/onBeforeCompile → Unity 6 URP HLSL
│   │   └── glsl-*.js               ← GLSL clean-up, `#if` branches and types, before the translation
│   ├── qa/
│   │   ├── visual-scanner.mjs      ← Offline visual diff, magenta detector & HTML report
│   │   └── watchdog.mjs            ← T2U's self-check (run by `npm test`)
│   ├── handoff/                    ← Writes `ai-handoff.md`, a summary of the scene for writing gameplay code
│   └── schema/manifest.js          ← `.t2u` bundle manifest contract
├── unity-package/
│   └── com.three2unity.importer/   ← Portable Unity 6 URP UPM package (Editor + Runtime)
├── examples/
│   ├── coastal-town/               ← Lightweight starter demo (`npm run export:demo`)
│   ├── t2u-master-torture/         ← Unified 12-district Master Torture Arena
│   └── torture/                    ← One page per family: light and fog (3), skies (3), textures, animation; `real-games.html`: what published games do
├── AGENTS.md                       ← What an AI assistant follows to use T2U
├── docs/                           ← Guide (EN, FR), how it works, command line, compatibility
├── tests/                          ← `npm test`
└── assets/                         ← Logo, dependency badges, hero GIF & comparisons
```

</details>

<details>
<summary><b>🔎 How to tell if a project was built with T2U</b></summary>
<br>

T2U leaves deterministic technical signatures across its exported bundles, Unity Editor projects, and compiled Unity builds:

| Where to check | Concrete T2U signatures |
|---|---|
| **`.t2u` bundle** | One file (a `.zip`) that holds `manifest.json` (`generator: "T2U v2.0.0 ..."`, `license`), `scene.glb` (`asset.generator` glTF 2.0 metadata), custom binary `.t2utex` textures, `.attrs.bin` vertex attribute streams, and `ai-handoff.md`. |
| **Unity Editor project** | Package `com.three2unity.importer` in `Packages/manifest.json`, import folder `Assets/Three2UnityImports/`, shaders under `Shader "Three2Unity/..."` starting with `// Generated deterministically by T2U v2.0.0`, and internal HLSL helpers (`t2u_out`, `t2u_mod`, `t2u_urpPbr`, `_t2u_uv`, `t2u_shadowSample`). |
| **Compiled Unity build (`.exe`, WebGL, APK…)** | Compiled shader names (`Three2Unity/...`) stored inside Unity asset bundles / `sharedassets`, plus T2U runtime assembly & component types (`Three2Unity.T2UMapRegistry`, `Three2Unity.T2UInstancedProcedural`, `Three2Unity.T2UShaderGlobals`, `Three2Unity.T2UTriggerZone`). |

*(Note: source comments are stripped during Unity compilation, and a developer could manually rename shaders or remove runtime scripts, but standard T2U imports retain these shader names and runtime component signatures in builds.)*

</details>

<a id="faq"></a>
<details>
<summary><b>❓ FAQ</b></summary>
<br>

**Does T2U use an AI?**

Not when it runs: no model, no API key, no tokens. The same scene gives the same shaders. AI helped to write the tool itself.

**Do I need the source code?**

No, a built site is enough: T2U reads the scene in the browser's memory, not the JavaScript. Having access to a site does not give you the right to reuse its content, so check its license first.

**How does it know every angle of the map?**

It does not guess from pictures. The browser holds the complete 3D objects, even behind the camera, and T2U reads them. Areas the page has not loaded yet are not exported.

**Why does T2U say my Vite or React project has to be built first?**

A browser cannot read the source code of such a project. Give the folder of the project and add `--build`, or give the address of its running dev server.

**Can I sell a game made with T2U?**

Not with the free license. Any monetized use needs a commercial license.

</details>

---

## 📖 Documentation

- [Step-by-step guide](docs/GUIDE.md)
- [Instructions for AI assistants](AGENTS.md)
- [How T2U works](docs/HOW_IT_WORKS.md)
- [Command line reference](docs/CLI.md)
- [Compatibility matrix](docs/COMPATIBILITY.md)
- [Changelog](CHANGELOG.md)
- [Contributing](CONTRIBUTING.md)
- [Security policy](SECURITY.md)
- [Credits and notices](CREDITS.md)

<a id="license"></a>
## 📄 License

T2U is released under the **T2U Personal & Non-Monetized Use License v1.0**. The code can be read, but this is not an open-source license.

- ✅ **Free**: personal projects, learning, research, evaluation and any non-monetized project, including publishing and showcasing it.
- ❌ **Needs a commercial license**: anything that earns money, directly or indirectly (paid game or app, ads, client work, studio pipeline).

See [LICENSE](LICENSE) for full terms.

---

<div align="center">

Built by Liam — with the help of AI.

</div>
