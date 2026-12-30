<div align="right">

🇬🇧 English | [🇫🇷 Français](COMMENT_CA_MARCHE.md)

</div>

# How T2U Works

> Just want to use it? Follow the [step-by-step guide](GUIDE.md).

This guide explains in plain terms **what T2U is**, **how it works under the hood** (whether you have clean Three.js source code or only a compiled/minified build), and **the unique techniques** that set it apart from a basic `.glb` exporter.

---

## 1. What is T2U?

**T2U (Three.js to Unity)** is a **100% local, deterministic, zero-AI compiler** that converts a **Three.js (WebGL1 / WebGL2)** 3D scene into a native **Unity 6 URP** scene (meshes, HLSL shaders, textures, lights, skybox/HDRI, GPU instancing, animations, and colliders).

### The Core Idea in One Sentence

> A standard `.glb` export keeps only basic shapes and drops custom shaders, GPU grass, particles, advanced lights, and special materials.  
> **T2U does not parse your JavaScript source code: it runs your scene inside a local headless browser, captures the live Three.js engine state in memory, statically compiles every GLSL shader into Unity 6 URP HLSL, and rebuilds everything in Unity in 1 click.**

```mermaid
flowchart LR
    A["🌐 Three.js Scene\n(Source code OR minified build)"] --> B["🔍 Headless Chromium\n(Live Memory Auto-Hook)"]
    B --> C["⚙️ GLSL → HLSL Compiler\n(0 AI · Deterministic)"]
    C --> D["📦 .t2u Bundle\n(GLB + Shaders + Textures + JSON)"]
    D --> E["🎮 Unity 6 URP Studio\n(1-Click Import + Drone)"]
```

---

## 2. The 4 Steps

1. **Live Memory Extraction (`extract.js` + `browser-probe.js`)**  
   T2U starts an isolated local server on `127.0.0.1`, loads your scene in headless Chrome/Edge, and lets Three.js build the entire world (including procedurally generated geometry). It waits until the page has finished sending data to the graphics card. T2U then reads the live scene graph: geometry (`scene.glb`), materials, GLSL shaders, raw GPU textures, GPU instances, lights, camera, animations, and colliders.

2. **Deterministic Shader Compilation (`compile-urp.js`)**  
   Without any AI or external server, T2U statically compiles every WebGL1, GLSL3, or `onBeforeCompile` shader into Unity 6 URP `.shader` HLSL files, deduplicates identical shaders so Unity compiles fast, and packages everything into a self-contained **`.t2u`** folder.

3. **Native Reconstruction in Unity 6 (`T2UMapImporter.cs` + `glTFast`)**  
   Inside Unity 6 URP (*Tools → Three2Unity → Import .t2u Map*), T2U delegates standard glTF 2.0 binary loading to `glTFast`, then handles everything glTF cannot: Right-Handed → Left-Handed conversion, custom URP shaders, special textures, GPU instancing, Forward+ lights, Skybox/HDRI, tone mapping and (if used) bloom, and colliders.

4. **Check by Drone (`T2UDrone.cs`)**  
   During the export, T2U also photographs the page from points spread over the whole map. In Unity (*Tools → Three2Unity → Check the Map with the Drone*), the drone goes back to the same 21 points, takes the same pictures and compares them. `report.html` lists what differs and where.

### Why does it know every angle?

It does not guess the map from pictures. The browser holds the complete 3D objects in memory, including those behind the camera, and T2U reads those objects. The pictures are only used to check the result. What the page has not loaded yet (another level, a distant area) is not in memory, so it is not exported.

---

## 3. Real-World Scenarios (With & Without Source Code)

### Scenario 1 — You HAVE the Source Code (Three.js, Vite, Webpack, React Three Fiber)

- **Zero-Config Mode (default):** edit **zero lines** of your project. Give its folder. For a Vite, Webpack or React project that is not built yet, `--build` builds it first:
  ```bash
  node ./bin/three2unity.js export ./my-project --build --out ./dist/my-map.t2u
  ```
  *(Or give the address of the running dev server, such as `http://localhost:5173`. The source code of such a project does not work as it is: a browser cannot read `import 'three'` by itself.)*  
  As soon as Three.js initializes, it dispatches its built-in `__THREE_DEVTOOLS__` event, which T2U automatically taps to capture the active `WebGLRenderer`, `Scene`, and `Camera`.

- **Optional Manual Hook:** if your app manages multiple scenes or a custom render loop, add one line to target the exact scene you want:
  ```js
  window.__THREE2UNITY__ = { scene, renderer, camera, THREE, animations };
  ```
  Manual hooks always take priority over auto-detection. Use it too for clips that your page loads but has not given to an `AnimationMixer` yet: T2U finds the others by itself.

---

### Scenario 2 — You Do NOT Have Readable Source Code (Minified `dist/` Build or Bundled JS)

Because T2U reads **live runtime memory** instead of static JavaScript text, **it also works on compiled/minified builds**:

1. Even when Vite, Webpack, or Rollup minifies the entire app into an unreadable `bundle.js`, the browser still constructs real `THREE.Scene`, `THREE.Mesh`, `THREE.ShaderMaterial`, `THREE.Texture`, and `THREE.WebGLRenderer` objects in RAM.
2. T2U injects its probe *before* page load, wraps `WebGLRenderer.render(scene, camera)` on the fly, and extracts the exact rendered scene.
3. If the scene starts behind a 3D or HTML `"START"` splash screen (like *Bruno Simon · Folio 3D*), passing **`--click-start`** moves the cursor, clicks the center, sends `Enter`, and waits for the intro reveal automatically.
4. Compressed **Draco** and **Basis/KTX2** assets are decoded using T2U's **100% local offline decoders** — zero internet dependency.

You need the site's files on your computer, or its address with `--allow-network`. Having access to a site does not give you the right to reuse its content: check its license first.

---

### Scenario 3 — The Page Needs Its Own Server or the Internet

- **Own server** (API, encrypted assets): start it, then export its address, for example `http://localhost:5173/`.
- **Files from the internet** (Three.js from a CDN, for instance): add `--allow-network`. The network is blocked by default.

---

### Scenario 4 — What Is Converted and What Is Left to Do in Unity

| Converted in one pass | To redo in Unity (C#) if needed |
|---|---|
| The 3D scene (meshes, hierarchy, pivots, multiple UVs) | JavaScript gameplay (enemy AI, inventory, controls) |
| GLSL1, GLSL3, `RawShaderMaterial` and `onBeforeCompile` shaders | JS physics engines (`Cannon.js`, `Rapier`, `Ammo.js`) |
| PBR, Matcap, Toon, ShadowMaterial, lightMap, displacement | Custom multi-pass `EffectComposer` chains *(only tone mapping, vignette, haze and bloom are carried over)* |
| Lights, skybox, HDRI, fog, GPU instancing, animations, colliders | WebGPU / WGSL shaders *(WebGL1/2 only)* |

T2U focuses on the **environment**. Flames, smoke and sparks moved by JavaScript are hidden after import, and the import window turns them back on. Plan a short review of the result: walk around to test the colliders, and look at the animations, since the drone compares still pictures.

Known limits: an `InstancedMesh` is cut at 1,000,000 instances, and only the current picture of a video texture is kept. The export lists everything it had to leave out. See the [Compatibility Matrix](COMPATIBILITY.md).

### Choosing the Colliders

Every mesh gets a collider that suits its shape. To decide yourself, use its name or its `userData` in Three.js:

| In Three.js | In Unity |
|---|---|
| name containing `_nocollider`, or `userData.collider = 'none'` | no collider |
| name containing `_trigger`, or `userData.role = 'trigger'` | trigger zone |
| `userData.collider = 'box'`, `'sphere'`, `'capsule'` or `'mesh'` | that shape |

An invisible mesh keeps its collider when it is a trigger zone, or when you asked for `'box'`, `'sphere'` or `'capsule'`. The others are left out: they are often click helpers, which would become invisible walls.

### Changing the Map, Then Importing It Again

The map in the scene is an instance of `Assets/Three2UnityImports/<map>/<map>.prefab`, which is yours. It stands on `T2U_Base.prefab`, which each import writes again. Export to the same `.t2u` folder as before: the previous export is where the names come from, so that each object keeps its own. Export to another folder and the numbering starts over: a change may then land on the wrong object.

| What you changed | At the next import |
|---|---|
| Objects moved, deleted or added, components, lights | kept |
| The import settings of a picture | kept |
| A value of a material | that value is kept, the others follow the page |
| The shader of a material | the whole material is kept |
| A shader, picture, `.glb` file, prefab of repeated objects, post-processing profile or animation controller | the whole file is kept; delete it to take the new one |
| Fog, sky, ambient light, reflections, camera | kept, value by value |

Good to know:

- An object is recognised by its name, its shape and its place. If the page changes several of them at once, it may count as a new object.
- If you unpack the prefab, the next import can no longer update that map. It adds a second one and says so.
- Ctrl+Z removes the map from the scene after a first import. It does not restore the files in `Assets`, nor fog and ambient light.
- `T2U_LastImport.asset` holds what the last import wrote. Without it, the next import starts over from the page.
- Maps imported before this feature have no such memory: changes made to them are not recognised. Import them once more, delete the old one from the scene, and start from there.

---

## 4. The 9 Key Techniques That Make T2U Unique

1. **`onBeforeCompile` PBR & Three.js `ShaderChunk` `#include` Expansion** — Expands the common Three.js chunks (`<begin_vertex>`, `<defaultnormal_vertex>`, `<project_vertex>`, fog...), lists the others in the export report, and injects a full **Unity 6 URP Forward+ Clustered** lighting loop (`LIGHT_LOOP_BEGIN`) so Point Lights and shadows keep working on custom-patched PBR materials.
2. **DirectX 12 Reverse-Z Fullscreen NDC Quad Remapping** — In WebGL, a background quad writing `z = 1.0` sits at the far plane; in Unity DX12 (Reverse-Z), `z = 1.0` is right in front of the camera and hides the entire scene. T2U detects raw NDC background shaders and automatically remaps depth (`UNITY_REVERSED_Z`, `Queue = Background+10`, `ZWrite Off`, `ZTest Always`).
3. **Lossless `.t2utex` Binary Format for GPU Textures Beyond glTF** — Transports `Texture2DArray` (`sampler2DArray`), volumetric `Texture3D` (`Data3DTexture`), `RGBAFloat` heightmaps/LUTs, and `uint32` `usampler2D`, while preserving pixel-art `NearestFilter`, `flipY`, linear `NoColorSpace`, and asymmetric wrapping (`wrapModeU ≠ wrapModeV`).
4. **Smart Shader Deduplication** — Fingerprints identical GLSL programs so hundreds of materials sharing one shader (e.g. 286 materials in *Bruno Simon Folio 3D* → 7 unique `.shader` files) import cleanly and compile fast in Unity.
5. **Non-GLTF Primitives & Massive GPU Instancing** — Reconstructs `THREE.Points` (with synthesized `gl_PointCoord`), `Line`/`LineSegments`/`LineLoop` ribbons, `Sprite` billboards, `THREE.LOD` → Unity `LODGroup`, `InstancedMesh` prefabs (`instanceColor`), and `InstancedBufferGeometry` via Unity `StructuredBuffer`.
6. **Automatic Promotion of Special Three.js Materials** — Converts `MeshMatcapMaterial`, `MeshToonMaterial`, `ShadowMaterial`, UV2 `lightMap`, and baked `displacementMap` (which standard `GLTFExporter` drops) into native URP shaders/assets.
7. **GLSL → HLSL Math Parity (DX11 & DX12)** — Transposes column-major `mat2`/`mat3`/`mat4`, fixes negative `mod(x, y)` via `t2u_mod()`, flips `gl_FragCoord.y` for DX12, and filters invisible click-proxy meshes (`material.visible === false`).
8. **Pre-Import FXC/DXC Verification & Unity Drone QA** — `three2unity verify --fxc --dxc` compiles the generated HLSL shaders with the Microsoft DirectX 11 & 12 compilers *before opening Unity* (Windows SDK required). They use a small replacement for the URP headers, so a rare error can still appear only in Unity. Then inside Unity a **drone** photographs the map from the same viewpoints as the Three.js page, compares the pictures and reports differences and broken shaders.
9. **Reading Back from the Graphics Card** — Many pages free their geometry and textures once they are sent to the graphics card, or draw some pictures themselves (render targets). T2U keeps or reads back that data, with its transparency, instead of exporting empty objects.
