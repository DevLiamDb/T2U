# Three.js → Unity 6 URP Compatibility Matrix

This document gives an honest, up-to-date breakdown of what **T2U v2.0** converts faithfully, what has partial support, and what is intentionally out of scope.

---

## Three.js versions

| Three.js | Works with T2U 2.0? | Notes |
|---|:---:|---|
| `r113`, `r139`, `r164`, `r170`, `r175`, `r180`, `r186` | ✅ Tested | Sketchbook, racing-game, Folio, Master Torture, Swingverse, then Small Magic and NEON//DISTRICT. yarn-world and ocean-drive use `r186`, jungle-trail `r170`. The number is the one the page itself reports during the export |
| Other releases between `r113` and `r186` | ⚠️ Not tested one by one | |
| `r187` and newer, or older than `r113` | ⚠️ Not tested | `r188` is the newest release (December 2026) |
| `WebGPURenderer`, TSL | ❌ | Only WebGL pages are read |

---

## Unity versions

| Unity | Works with T2U 2.0? | Notes |
|---|:---:|---|
| `6000.6.11f1`, URP `17.6` | ✅ Tested | Windows, DirectX 12. Every map of the site and README was made with it |
| `6000.3.31f1` (LTS), URP `17.3` | ✅ Tested | Windows, DirectX 12. Same maps in a fresh project of each version: gap with the page 5.2 for Master Torture (5.4 in `6000.6`) and 3.1 for Small Magic (3.1), out of 255, no shader failed. `real-games.html` measured later: 4.9 in both. Changing a map then importing it again was also tested in both |
| Other Unity 6 versions, from `6000.0` (URP `17.0`) | ⚠️ Not tested | Lowest version the package accepts. The render graph, depth copy and Forward+ parts T2U relies on were found in Unity's published source for `6000.0`, but no map has been imported there yet |
| `2022.3`, `2023` and older | ❌ | Below the minimum the package declares. `2022.3` lacks the render graph API used for the fog |
| Built-in pipeline, HDRP | ❌ | Shaders are written for URP |

**Built games**: eight maps were built into one Windows `.exe` (`6000.6.11f1`, Mono, DirectX 12, Unity's URP template, new project) and photographed from the drone's 21 viewpoints: same pictures as in the editor, apart from what moves. Shaders were then made lighter to compile, and three of the eight were checked again in a game: NEON//DISTRICT, `real-games.html` and the small demo. IL2CPP, WebGL and mobile builds have not been tested.

macOS, Linux, Vulkan and Metal have not been tested either.

---

## Legend

- ✅ **Supported** — Converted deterministically in one pass.
- ⚠️ **Partial** — Converted with known edge cases or a documented fallback.
- ❌ **Out of Scope** — Not converted automatically (handled manually in Unity / C#).

---

## 1. Geometry, Hierarchy & Instancing

| Three.js Feature | Status | Notes |
|---|:---:|---|
| `Mesh`, `Group`, nested hierarchies, pivots | ✅ | Right-Handed → Left-Handed conversion via `glTFast` + `T2UCoords` |
| Multi-material meshes (`material[]`) | ✅ | Per-submesh slot assignment preserved |
| Duplicate or missing node names | ✅ | Each object gets a readable name of its own, the same at every export |
| Negative-scale meshes | ✅ | Protected on `MeshCollider` generation |
| Local Draco / Basis compressed assets | ✅ | Decoded 100% offline from local `node_modules` |
| `InstancedMesh` + `instanceColor` | ✅ | Rebuilt as Unity prefabs, or drawn straight from the graphics card when there are colours, sheared copies or more than 50,000 instances (up to 1,000,000 per mesh, the rest is reported). Meshes with more than 15,000 copies get no colliders |
| `BatchedMesh` | ✅ | Split into one instanced group per geometry. Reported and left out with releases of three.js whose batches cannot be read |
| `InstancedBufferGeometry` | ✅ | Rebuilt via `T2UInstancedProcedural` + `StructuredBuffer` |
| `THREE.LOD` | ✅ | Reconstructed as native Unity `LODGroup`, switching at the same distances for the exported camera |
| `THREE.Points` (including `gl_PointCoord`) | ✅ | Converted to billboards, custom shaders included. At most 500,000 points or line segments per object, the rest is reported |
| `THREE.Line`, `LineSegments`, `LineLoop` | ✅ | Converted to screen-space ribbon geometry |
| `THREE.Sprite` | ✅ | Camera-facing billboards |
| `SkinnedMesh`, `Skeleton`, Morph Targets | ✅ | Exported in `scene.glb` and imported via `glTFast` |
| `AnimationClip` (Position / Rotation / Scale / Morph) | ✅ | Embedded in `scene.glb` with Play Mode auto-loop. Clips are found on the objects and in every `AnimationMixer` that has an action |

---

## 2. Materials & Textures

| Three.js Feature | Status | Notes |
|---|:---:|---|
| `MeshStandardMaterial` / `MeshPhysicalMaterial` | ✅ | PBR metallic/roughness, clearcoat, sheen, transmission, emissive HDR, alpha cutout/blend |
| `MeshBasicMaterial` / `MeshLambertMaterial` / `MeshPhongMaterial` | ✅ | Converted to URP materials |
| `MeshMatcapMaterial` | ✅ | Promoted to native URP Matcap shader |
| `MeshToonMaterial` (`gradientMap`) | ✅ | Promoted to URP Toon ramp shader |
| `ShadowMaterial` | ✅ | Promoted to transparent URP Shadow-Catcher shader |
| `lightMap` (UV2) + `lightMapIntensity` | ✅ | Preserved on UV2 |
| `displacementMap` (`scale` / `bias`) | ✅ | Baked cleanly during export |
| `AdditiveBlending`, `depthTest: false`, `renderOrder` | ✅ | Mapped to URP `Blend SrcAlpha One` (`One One` when `premultipliedAlpha`), `ZTest Always`, and render queue offsets |
| `Stencil` buffer (`stencilWrite`, `stencilRef`, `stencilFunc`) | ✅ | Emits ShaderLab `Stencil { ... }` block |
| Local `clippingPlanes` | ✅ | Injected as `clip()` in fragment shader |
| `DataTexture`, `CanvasTexture`, `RGBAFloat` | ✅ | Exported via PNG or lossless `.t2utex` |
| `DataArrayTexture` (`sampler2DArray`) | ✅ | Rebuilt as native Unity `Texture2DArray` |
| `Data3DTexture` (`sampler3D`) | ✅ | Rebuilt as native Unity `Texture3D` |
| `CubeTexture` (`samplerCube`) | ✅ | Mapped to `TEXTURECUBE` / `SAMPLE_TEXTURECUBE` |
| Wrapping (`wrapModeU !== wrapModeV`), `NearestFilter`, `flipY`, `NoColorSpace` | ✅ | Applied accurately in `TextureImporter` |
| Custom blending (`blendSrc`, `blendDst`, `blendEquation`) | ✅ | Same factors in the shader; the few Unity does not have are reported |
| `VideoTexture` / live dynamic `WebGLRenderTarget` | ⚠️ | Current frame captured via GPU readback; live runtime playback requires a Unity `VideoPlayer` or `RenderTexture` script |

---

## 3. Shaders (GLSL → Unity 6 URP HLSL)

| Three.js Feature | Status | Notes |
|---|:---:|---|
| `ShaderMaterial` / `RawShaderMaterial` (WebGL1 & GLSL3) | ✅ | Static AST/regex compiler (`0` AI tokens), deduplicated `.shader` outputs |
| `onBeforeCompile` PBR shaders | ✅ | Full URP Forward+ & Additional Lights loop (`LIGHT_LOOP_BEGIN`). A patch may filter the light, the fog or `irradiance`; one that reads `envMap` or other lighting internals is left out and reported |
| Three.js `ShaderChunk` `#include` directives | ⚠️ | `common`, `packing`, the vertex transform, uv, fog, colour space, tone mapping, clipping, dithering and logarithmic depth chunks are supported; any other chunk (`lights_pars_begin`, `shadowmap_pars_fragment`...) is removed and listed in the export report |
| Raw WebGL NDC fullscreen background quads | ✅ | Automatic `UNITY_REVERSED_Z` remap + `Background+10` queue |
| Column-major `mat2`/`mat3`/`mat4`, `mod()`, `dFdx`/`dFdy`, `texelFetch`, `gl_FragCoord.y` | ✅ | Handled deterministically for DX11 FXC & DX12 DXC |
| UBO (`std140`) | ✅ | Flattened to plain material properties |
| Multi-Render Targets (MRT) | ⚠️ | Only target 0 is kept; the dropped targets are listed in the export report |
| WebGPU / WGSL / TSL (`WebGPURenderer`) | ❌ | WebGL1 / WebGL2 (GLSL) only |

---

## 4. Lighting, Environment & Post-Processing

| Three.js Feature | Status | Notes |
|---|:---:|---|
| `DirectionalLight`, `PointLight` (Forward+), `SpotLight` (target + penumbra) | ✅ | Native Unity URP lights |
| Several `DirectionalLight`s | ✅ | All are kept. URP draws the shadows of the main one only |
| `HemisphereLight`, `AmbientLight` | ✅ | Mapped to URP ambient / trilight environment |
| `RectAreaLight` | ⚠️ | Converted to a wide, soft spot light that follows its size |
| `scene.background` (Color, Equirect, Cubemap) & `scene.environment` HDRI | ✅ | Bound to `RenderSettings.skybox` & reflections. Unity has one reflection for the whole map; standard materials with another `envMap` get it in their own shader, up to eight pictures. What gives way to the shared one is reported |
| `Reflector` mirrors | ✅ | Live in Unity (`T2UMirror`), at the cost of a second drawing of the scene. |
| Soft edges of sun shadows | ⚠️ | Measured on the page and redone on wide ground and on converted materials; instanced objects and plain materials keep URP's edge. Shadows stop at the *Max Distance* of your URP asset (50 m by default): the import suggests a value |
| Haze and vignette computed in a screen pass | ✅ | Haze that depends on distance alone, and dark edges, are measured and redone by `T2UScreenPass`; other haze is reported |
| `Fog` / `FogExp2` | ✅ | Mapped to Unity `RenderSettings.fog`, and mixed into the finished colour like Three.js by `T2UDisplayFog`. See-through objects keep URP's own fog (close match, not exact) |
| Stacked faint additive layers in custom shaders | ⚠️ | Dimmer than Three.js, which adds them in display space |
| Tone mapping & Bloom | ✅ | Persisted URP `VolumeProfile`. ACES matches Three.js; Neutral, AgX, Reinhard, Cineon and custom curves are measured on the page and applied as a Color Lookup; very bright saturated colours of custom shaders come out paler. Bloom is added only when the scene runs a bloom pass (approximate match) |
| Several cameras | ⚠️ | Only the camera the page is using is imported |
| Flames, smoke, sparks moved by JavaScript | ⚠️ | Kept but hidden after import, since they would hang still. The import window turns them back on |
| Custom multi-pass `EffectComposer` (custom blur, glitch, bokeh passes) | ❌ | Not converted; custom post effects must be rebuilt as URP Renderer Features |

---

## 5. Logic, Physics & Audio

| Feature | Status | Notes |
|---|:---:|---|
| Static/dynamic colliders & trigger zones | ✅ | Automatic Unity Box/Sphere/Mesh colliders & `T2UTriggerZone` |
| JavaScript gameplay scripts (AI, UI, controls, state machines) | ❌ | T2U exports visual scenes & colliders — gameplay logic must be written in C# |
| JS physics engines (`Cannon.js`, `Rapier`, `Ammo.js`) | ❌ | Replaced by Unity's native physics + generated colliders |
| `PositionalAudio` / `CSS2DObject` / `CSS3DObject` | ❌ | Not yet exported automatically |
