<div align="right">

🇬🇧 English | [🇫🇷 Français](FR/CHANGELOG.md)

</div>

# Changelog

All notable changes to **T2U (Three.js to Unity 6 URP)** are documented in this file.



## [2.0.0] - 2026-12-30

### ✨ Added

- **A map is one `.t2u` file**: choose it in Unity or drop it on the import window, nothing else is needed. Folders from earlier exports still import, and `--folder` still writes one.
- **Every material can be changed in Unity.** Standard materials used to stay locked inside the `.glb`. Each now has its own file in `Materials/`, and identical ones that the page gave the same name share one.
- **Readable names**: unnamed objects, groups, materials and pictures are called after their group, material, role or shape instead of `T2U_Mesh_12`, and keep that name from one export to the next.
- **Importing again keeps your changes**: the map is a prefab updated in place, instead of a second copy next to the first. [What is kept](docs/HOW_IT_WORKS.md#changing-the-map-then-importing-it-again).
- **Built games checked**: eight maps in one Windows `.exe` show the same picture as the editor, apart from what moves. [What was tested](docs/COMPATIBILITY.md#unity-versions).
- **Faster first build of a game**: converted shaders with lights need about four times less compilation (measured on `6000.6`; the change applies from `6000.3`).
- **Torture maps by family** in `examples/torture/`: light, shadow and fog (day, dusk, night), skies (computed, cube, layered), textures, animation. Nine pages to compare with the drone.
- **`real-games.html` torture map**: forest, street, beach, crowd, village, pond, mountains and screen passes, each built the way published games build them. `?zone=forest` shows one zone alone.
- **Mirrors and reflecting water** (`Reflector`) show the live scene in Unity, through a `T2UMirror` component. It draws the scene a second time: lower its size, or disable it, to save that.
- **Haze and dark edges the page computes on its finished picture** are measured and redone in Unity by a `T2UScreenPass` component.
- **Shadows of the sun keep the soft edge of the page**, also when the page has rewritten the shadow filter, on wide ground and on materials whose shader T2U writes. Instanced objects and plain materials keep Unity's own edge.
- **Materials keep an `envMap` of their own** (glass, cars) next to `scene.environment`, up to eight pictures.
- **One drone** (`Tools → Three2Unity → Check the Map with the Drone`): at 21 points of the map it takes the same picture as the page did during the export, and `report.html` lists what differs, with its place in the map. Results go to `T2U_Drone/<map>/` next to `Assets`. `three2unity scan <that folder>` reads them too.
- **Export**: `tour/` holds the page's own pictures and where each was taken. They are drawn with the page's post-processing, without effects, held objects or minimaps.
- **Effects are hidden after import.** Flames, smoke, sparks and spells that JavaScript animates used to hang in the air. They are listed in `manifest.effects`, kept in the scene and turned back on in the import window. Any other object can be added to the `T2UEffects` list on the map.
- **Export from an address**: `three2unity export http://localhost:5173/` for pages that only work with their own server. Addresses outside this computer need `--allow-network`.
- **The export says what it could not keep**: pictures it cannot read, effects it leaves out, points or instances over the limit. The list is also in `manifest.warnings` and in Unity's Console.
- **[Step-by-step guide](docs/GUIDE.md)**, on your own or with an AI assistant, and [`AGENTS.md`](AGENTS.md) for the assistant. The Unity package now installs from a git URL, glTFast included.
- **Give the project folder**: `export` finds the page itself, built or not, and `--build` builds the project first. A single `.js` file also works when it creates its own scene.
- **Works without a graphics card**: when the browser refuses WebGL (virtual machines, servers), the page is drawn by the processor, with a warning. It is slower.
- **Clear errors** when a page has to be built first (Vite, Webpack, React) or needs `--allow-network`, in a few seconds instead of a 90-second timeout.
- **`BatchedMesh`**, per-instance colours, custom blending factors and clips kept only in an `AnimationMixer` reach Unity.
- **AgX, Reinhard, Cineon and custom tone mapping** are measured on the page and applied as a Color Lookup.
- **[Command line reference](docs/CLI.md)**.

### 🗑️ Removed

- The website and its commands (`website`, `sync:maps`, `site:url`): it now has a repository of its own.
- The `watchdog` command: `npm test` runs the same checks of T2U itself.
- The 360° film of the drone, which needed FFmpeg. Films already made in `T2U_Drone/` stay there.
- The other drones (X-Ray menu entry, 24 views, orbit film, random 360° spots), the benchmark menu entries and the no-clip camera, which every import added to the Main Camera. Scenes saved with it show a missing script there: remove that component. The X-Ray checks are now part of the drone report.

### 🐛 Fixed

- **Invisible trigger zones work in Unity**: they arrived without their collider. Export the map again to get them. Groups of repeated objects no longer get an extra collider, which could act as an invisible wall.
- **Coastal town demo**: its shadows stopped 10 m around the centre, so the drone reported differences under houses and trees.
- **Installation**: the Unity package names the built-in modules it uses, and `npm install` no longer changes `package-lock.json`.
- **Reference pictures of the drone**: pages whose shaders work out shade, light shafts or depth blur from their own camera did it from the player's place, so the drone reported differences that were not there. They now do it from where the drone is.
- **A mirror in the scene** no longer makes the colour grading of the page disappear.
- **`flatShading`** reaches plain materials: roofs, rocks and trees came out smooth.
- **Objects that only cast a shadow** (`colorWrite: false`) are exported. Their shadow was missing.
- **Wide ground** shows the sheen of a low sun, which Unity's own lit shader leaves out.
- **Shaders written by T2U** receive the shadows and pictures of lamps, reflect the sky as three.js does, and no longer add light where the page is dark.
- **Big pages that take a minute or more to open** are waited for (three minutes instead of 30 seconds), and pages that build their pictures over the first frames are no longer taken for unsettled.
- **Materials that change the inside of three.js lighting** (`onBeforeCompile`) keep more of their effect: the page's own fog and light chunks, filters around `RE_Direct`, `irradiance`, `directLight`, `tbn`, `material.roughness`, and pictures read under `#ifdef USE_MAP` or `USE_ROUGHNESSMAP`. What is still out of reach is reported, and those materials now keep their colour and picture.
- **`sheen` and `clearcoat`** are lit in Unity on the materials whose shader T2U writes. Velvet and car paint came out dark or flat.
- **Neutral tone mapping and colour grading of pages that draw to a target first** are measured, also behind passes that read depth.
- **Bodies the page hides or takes out of the scene while their shadow stays** no longer leave a stretched mesh in front of the camera: the bones are exported without the body.
- **Data textures that ask for mipmaps** get them. Roads and roofs with such a normal map were full of grain.
- **Maps with thousands of instanced groups** are joined by geometry and material, so that Unity can import them.
- **Shaders**: functions that take a `sampler2D`, attributes read by helper functions, camera matrices and sun directions kept in uniforms, `batchingMatrix` and `gl_DrawID`.
- **Colour filters placed after the tone mapping** are measured through the page's whole chain of screen passes. They used to be lost when a glow pass was present.
- **Pages with an `EffectComposer` but no `OutputPass`** no longer come out washed out: they show their linear colours, and Unity now does the same.
- **Random values set per triangle** (a window, a brick) no longer turn into speckles: they reach the shader without interpolation.
- **Text and decals drawn with an `alphaMap` and no colour picture** no longer have a dark edge.
- **Large games** (tested on a whole city) export in one go: the export waits until nothing more is sent to the graphics card, and takes the result out of the browser in pieces.
- **Geometry and textures the page releases after upload** are kept or read back, so they no longer arrive empty or as 1×1 pictures. Half floats in shared buffers are decoded.
- **Uniform blocks** written by the page itself (`layout(std140)`) keep their values. Lights and tone settings stored there were 0 in Unity.
- **Meshes without `position`**, whose shader finds the vertices from `gl_VertexID`, are exported.
- **Shaders keep only the `#if` branches the page compiles.** A material drawn with different defines or uniforms per mesh becomes one Unity material for each.
- **Shadow maps drawn by the page** are exported and used when no light in the scene casts shadows.
- **Instanced objects keep their own vertex attributes** in Unity, and an attribute the geometry lacks takes the material's `defaultAttributeValues`. Both were read as 0, often black.
- **Pictures the page draws itself** (render targets) keep their transparency and the colour under it. They get mipmaps in Unity, so they no longer shimmer from afar.
- **Shaders that read bones directly** compile, with every bone at rest.
- **Fog** is mixed into the finished screen colour, as Three.js does. Dark objects in the distance turned blue. A `T2UDisplayFog` component on the map does it for solid objects; see-through ones keep URP's fog. `ShaderMaterial`s with `fog: true` receive it, those without stay clear.
- **Ambient light** from hemispheres and environment maps has the strength Three.js gives it. Unity blends its sky, equator and ground colours, so floors under a bright sky got little more than half. Environment light is now measured in the page.
- **Animations play.** Clips were imported but nothing started them: the map now gets an Animator Controller with one looping layer per clip. Clips that move the same parts (walk, run) become states of one layer. Smooth curves keep their shape.
- **Lamps**: hidden ones stay off, those without a distance or with another `decay` reach as far as on the page, area lights follow their size, and spot lights keep their picture (`map`).
- **Skies**: `backgroundRotation`, `environmentRotation` and `backgroundBlurriness` are applied, cube skies are no longer blurred to 512 pixels, and rough materials reflect a blurred environment (rough metals stay darker than on the page: URP reflects less there).
- **Neutral tone mapping** uses the Three.js curve instead of Unity's, which washes colours out.
- **Materials**: back-side meshes, textures turned around their centre, bump maps, `alphaHash`, additive and multiply blending, polygon-offset decals and colour textures left in linear space now reach Unity. Highlights of generated materials use the Three.js formula.
- **Points** have the size and the square shape they have on the page, fog included.
- **Clips that target their own object** (`.position`, `.morphTargetInfluences`) stopped the export or moved the whole scene. They now move that object.
- **Points and lines without vertex colours** no longer log a shader error in the page during export.
- **Materials changed with `onBeforeCompile` keep their colour texture**, its repeat and offset, and `alphaTest`. Water, foliage and terrain patched this way came out plain white.
- **Those same materials receive the scene's fog**, as they do on the page.
- **Skies that stay put in the world** are no longer recentred on the camera, so their horizon sits where the page draws it.
- **Dark edges (vignette)** added by the page's last pass are measured and set on Unity's Vignette.
- **The drone's pictures of the page** now move skies and shaders that follow the page's camera. An ocean that is told the camera position was missing from them, and the report blamed Unity.
- **GLSL translation**: matrix columns (`m[i]`, `m[i][j]`, column writes), `==`/`!=` on vectors, struct constructors, matrices stored in structs, `mat3(mat4)`, helpers from `<common>` and `<packing>`, uniform blocks and multiple render targets. Functions and structs whose name exists in URP (`Pow4`, `SafeNormalize`, `Light`...) no longer collide.
- **Additive blending** now honours alpha, like Three.js.
- **Unity import**: a shader that does not compile is reported as an error, listed in a dialog and flagged `SHADER_FALLBACK` in the drone report. It used to be replaced by URP/Lit with only a warning.
- **Unity lighting**: Bloom is added only when the scene uses it. Unity's default ambient light and reflections are turned off when the scene has none.
- **Unity brightness and colours** now follow Three.js, checked by rendering both demos in Unity 6:
  - light intensities are divided by π (except for scenes with legacy lights), and an environment map also lights diffuse surfaces;
  - ACES uses the Three.js exposure (`/ 0.6`), and materials or backgrounds that Three.js does not tone map are no longer tone mapped;
  - fog and transparent custom shaders are adjusted for Three.js blending them in display space;
  - the project's default post-processing (bloom, vignette, Neutral tone mapping) no longer shows through.
- **Custom shaders run in Three.js space**: patterns built on X are no longer mirrored, and `gl_FragCoord.y`, `dFdy`, clip-space offsets and full-screen quads are no longer upside down. Uniforms, attributes and data textures are exported as they are. `.t2u` files exported before this still import as before.
- **`uniform mat3`** values now reach the shader, and small `InstancedMesh`es whose shader uses `instanceMatrix` are no longer transformed twice.
- **Older Three.js apps** (tested on Sketchbook, r113, and racing-game, r139): linear output is darkened in Unity as on the page, `aoMap` and `lightMap` read `uv2`, and the lights of a cascaded shadow map count as one sun.
- **Camera**: Unity opens on the camera the page is using, not on a minimap or the first one in the scene.
- **Preview**: menus and HUDs no longer cover `preview-threejs.png`.
- **Linear fog** starts and ends where it looks closest to Three.js. Objects with a NaN matrix are left out of the GLB.
- **HDRI environments**: float HDRIs used as background, `PMREMGenerator` output (`RoomEnvironment`) and cube render targets now reach Unity in HDR. An unreadable one gives a warning and Unity's default sky light instead of a black scene.
- **Extraction**: an environment room with more meshes than the scene is no longer exported in its place.
- **Skybox** is no longer turned 90° away from its Three.js position.
- **Materials**: `emissiveIntensity` is kept, `lightMap` materials also receive the scene lights, and displaced terrain is smooth.
- **Unity captures** render in HDR. They used to clip bright colours before tone mapping.
- Unity's default Directional Light is turned off even when the Three.js scene has no sun.
- The importer warns when the project's shadow distance is too short for the scene.
- **Slow pages**: the export waits for the first frame and for the scene to stop growing, so a page that loads for several seconds no longer gives a partial scene with no camera.
- **Noise built on `fract(sin(...) * 43758.5)`** gives the pattern seen during export. `sin()` differs between GPUs, so the same page could grow other flowers in Unity. T2U now records what each whole cell gave on the page (−128 to 127 on each axis; the formula takes over beyond).
- **Shadows** follow `castShadow`, and a mesh with a `customDepthMaterial` casts the shape its shader gives it, holes included. Casters behind a near shadow cascade are no longer cut off.
- **Colour grading**: when a page draws its scene to a texture and finishes it in a fullscreen shader of its own, that shader's colours are measured and applied in Unity as a URP Color Lookup.
- **Colliders** follow ground and objects that a custom vertex shader raises or moves. They used to stay flat.
- **Sine hashes** (`fract(sin(dot(...)) * 43758.5)`) no longer leave straight cuts in noise.
- **Shaders that turn `normal` to the sun** to read its shadow are lit accordingly, and patched Lambert materials no longer shine.
- **Clear colour**: a scene without `background` gets the renderer's clear colour instead of Unity's default sky.
- Procedural instancing draws up to 2 million instances (500,000 before), and a plain `InstancedMesh` is no longer cut at 50,000.
- **Video, compressed, float and mirror pictures** no longer make the export lose every texture of the scene.
- **Several suns**: two directional lights that point the same way are both kept.
- **Colliders and shadows of large grounds**: objects over 600 metres had none. Only real sky domes are left out now.
- **Pages that bundle a newer Three.js** (r186 and later) no longer lose their environment lighting.
- **Shader check**: GLSL left behind an `#ifdef` that is never set is no longer reported as an error.
- **Colliders of instances**: detailed meshes with one colour per instance get theirs (a box per copy when they are very heavy), and nothing gets one where the page asks for none.
- **`THREE.LOD`** switches at the distances of the page, and its last level no longer disappears from afar.
- **`receiveShadow = false`** and **emissive strength** are respected in Unity.
- **Far plane**: Unity's camera sees as far as the page's.
- **`scan`** fails when there is nothing to compare.
- **Website**: readable on phones, without JavaScript and with a keyboard only; the home page loads 0.2 MB instead of 11; `npm run site:url` adds the addresses search engines need.
- **Changelog page** on the website, in the footer under Resources.
- **Downloads on the comparator**: one project with its film, its film alone, or every picture. The `.zip` has one folder per project, with `threejs/` and `unity/` inside, and is made in the visitor's browser.
- **Comparator page**: maps and views are chosen from thumbnails, repeated cards and the second copy of the video are gone, and the figures table reads as cards on a phone.
- **Comparator**: new pictures and films of Small Magic, Sketchbook, racing-game and Master Torture taken with this version, plus three more worlds: Swingverse, Ocean Drive and Jungle Trail. Each gives its measured gap with the page and what still differs. Every world opens on a picture of the map in the Unity editor.
- **Empty background**: where a page draws nothing, Unity shows the colour the browser shows (black for an opaque canvas, the page's own colour behind a see-through one) instead of its default dark blue.

### 🔧 Changed

- **Three.js versions** are stated too: tested from `r113` to `r186`, WebGL only.
- **Unity versions** are stated precisely in the [compatibility matrix](docs/COMPATIBILITY.md#unity-versions): tested on `6000.3.31f1` (LTS) and `6000.6.11f1`, minimum `6000.0`. Generated shaders also recognise the name `6000.0` gives to Forward+, so extra suns are not lost there (not tested in that version).
- **`export`** compiles every generated shader with FXC when it is installed, and exits with code `1` if one fails. The bundle is still written. Use `--no-shader-check` to skip.
- **`export` refuses a file or folder** that holds something else than an earlier export of the same page. `--force` skips the check. In Unity, a map made from another page is imported beside the first one instead of replacing it.
- The Unity package no longer installs the Input System, which it did not use.
- **`verify`** uses FXC by default when it is installed, and says so when shaders were not compiled.
- **Update the Unity package together with T2U**: an older package only opens folders, not the single `.t2u` file.
- **Existing `.t2u` bundles** should be exported again: the colour fixes need information that old manifests do not have.
- **CI** runs on `master` too and has a Windows job with FXC and DXC.

### 🔒 Security

- The exported page runs in the browser's sandbox and cannot reach the internet or the local network by any road, WebRTC included, without `--allow-network`.
- `#include` hidden behind comments or line breaks is removed from shaders, and refused by `verify` and by Unity.
- Unity and `verify` refuse a `.t2u` file that is damaged, or that would write outside its own folder.
- Unity copies only the files the manifest names, and refuses a `.glb` that points to files outside the bundle.
- The local server refuses dot files such as `.env`, and an export stops at 50,000 files or 8 GB.

## [1.0.0] - 2026-12-24

### ✨ Added

- **Zero-Config Three.js Extractor**: Automatic `WebGLRenderer` capture via Three.js's built-in `__THREE_DEVTOOLS__` event (zero source edits required), optional manual `window.__THREE2UNITY__` hook, offline local Draco/Basis decoders, and `--click-start` support for interactive splash screens.
- **Deterministic GLSL → Unity 6 URP Compiler**: Static WebGL1, GLSL3, `ShaderMaterial`, `RawShaderMaterial`, and `onBeforeCompile` PBR translation to Unity 6 URP ShaderLab HLSL (`0` AI tokens at runtime) with automatic shader deduplication (`usedByInstancedMesh` & `arraySize`-aware), Three.js `ShaderChunk` `#include` expansion, `#ifdef`/`#else` branch filtering, `int`/`bool`/`uint`/`ivec`/`uvec` & single `mat4`/`mat3` uniform support, column-major matrix handling, negative `mod()`, DX12 `gl_FragCoord.y` orientation, and Reverse-Z fullscreen NDC quad remapping.
- **Special Materials & GPU Textures**: Full support for `MeshMatcapMaterial`, `MeshToonMaterial`, `ShadowMaterial`, UV2 `lightMap`, baked CPU `displacementMap`, `Texture2DArray` (`sampler2DArray`), `Texture3D` (`Data3DTexture`), `TEXTURECUBE` (`samplerCube`), `usampler2D`, `sampler2DShadow`, lossless `RGBAFloat` `.t2utex`, asymmetric texture wrapping, linear/sRGB color spaces, `NearestFilter` pixel-art preservation, `Stencil` blocks, local `clippingPlanes`, `AdditiveBlending`, and `MultiplyBlending`.
- **Non-GLTF Primitives & GPU Instancing**: Conversion of `THREE.Points` (including `gl_PointCoord` in `main` and helper functions), `Line`/`LineSegments`/`LineLoop` ribbons, `Sprite` billboards, `THREE.LOD` → Unity `LODGroup`, multi-material `InstancedMesh` prefabs (`instanceColor`), and `InstancedBufferGeometry` (`StructuredBuffer`).
- **Lighting, Environment, Animation & Physics**: Support for `DirectionalLight`, Forward+ `PointLight` (including `decay`), `SpotLight` (target & penumbra), `HemisphereLight` (accurate sky/equator/ground midpoint + order-independent `AmbientLight` accumulation), `Fog`/`FogExp2`, Skybox & HDRI Cubemap reflections, persisted ACES Tonemapping + Bloom `VolumeProfile`, `AnimationClip` tracks, `SkinnedMesh`, Morph Targets, `OrthographicCamera`, and automatic Unity Box/Sphere/Mesh colliders.
- **Unity 6 URP Studio Package (`com.three2unity.importer`)**: One-click `.t2u` importer (`Tools → Three2Unity → Import .t2u Map`), No-Clip Fly Camera, Instant X-Ray Audit, Drone Auto-Scan (24 Views), Drone Auto-Film (360° MP4), and **Random-Spawn 360° Camera Panorama Scanner** (4–128 collision-safe stratified spots inside map bounds or a custom zone, upright DX12/Vulkan/Metal equirectangular capture, automated magenta/blackout QA, and offline interactive `viewer-360.html` with 2D spawn mini-map).
- **Omniscient Watchdog v2, Automated Suite & CI**: 32 automated regression, compiler & security tests (`npm test`), `three2unity watchdog [--e2e]` (full JS↔C# schema validation across all manifest items + 314-case GLSL fuzzer with native DX11 FXC & DX12 DXC compilation + E2E bundle binary audit), and GitHub Actions CI (`.github/workflows/ci.yml`).
- **Offline CLI (`three2unity`)**: Commands `export`, `verify` (`--fxc`, `--dxc`), `watchdog`, `doctor` (including FXC/DXC detection), `scan`, and `serve` (`--with-three`) with deterministic exit codes (`0`/`1`/`2`), `--json` output, and ergonomic `npm run` shortcuts (`website`, `export:demo`, `export:torture`, `serve:demo`, `sync:maps`, `watchdog`).
- **Built-in Local Examples**: Lightweight starter demo (`examples/coastal-town/`) and upgraded architectural PBR & shader torture arena (`examples/t2u-master-torture/` — 75 meshes, 48 GPU instances, 39 procedural textures with Sobel Normal Maps, 17 custom URP shaders including 4-biome Splatmap, World-Space Triplanar, 6-step Parallax Occlusion, and animated energy conduit).
- **Interactive Comparator Website (`website/`)**: Zero-CDN, 4-language (`EN / FR / ES / 中文`) showcase with 6 verified One-Shot worlds, 36 pixel-aligned 1:1 comparison views, 6 360° Unity 6 URP Drone tours, real geometry stats, dedicated CLI & Docs pages, and international legal pages (License, Terms, GDPR/CCPA/PIPL Privacy Policy, Legal Notice).
- **Security Hardening & Origin Metadata**: Strict path containment, extension allowlists, fail-closed symlink/reparse-point/ADS/reserved-name guards, `#include` sandbox enforcement before FXC/DXC (blocking traversal, macros, trailing comments & line continuations), offline decoder fulfillment, strict Content-Security-Policy, zero cookies/telemetry, escaped HTML QA reports, and non-intrusive origin metadata in `scene.glb`, `manifest.json`, and `.shader` headers (zero visual watermarks).
- **GitHub Documentation & Zero-Email Templates**: `README.md` (EN/FR), `CHANGELOG.md` (EN/FR), `SECURITY.md`, `CONTRIBUTING.md`, `CREDITS.md`, `docs/COMPATIBILITY.md`, `docs/HOW_IT_WORKS.md`, `docs/COMMENT_CA_MARCHE.md`, plus structured GitHub Issue Forms, Pull Request checklist, and Discussion templates (Q&A, Ideas, Showcase).

---
