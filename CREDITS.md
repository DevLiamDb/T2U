# Credits & Third-Party Notices

**T2U** is built on top of great open-source tools and validated against publicly available Three.js worlds.

---

## Core Open-Source Dependencies

| Project | Role in T2U | License | Link |
|---|---|---|---|
| **Three.js** | Runtime types, `GLTFExporter`, local Draco/Basis decoders, GLSL helpers from the `common` and `packing` chunks | MIT | [threejs.org](https://threejs.org/) |
| **Playwright (`playwright-core`)** | Local headless Chromium/Edge WebGL extraction | Apache-2.0 | [playwright.dev](https://playwright.dev/) |
| **Unity glTFast (`com.unity.cloud.gltfast`)** | Native glTF 2.0 binary loading inside Unity 6 URP | Apache-2.0 | [github.com/atteneder/glTFast](https://github.com/atteneder/glTFast) |
| **Node.js** | CLI runtime and deterministic shader compiler | MIT | [nodejs.org](https://nodejs.org/) |

---

## Benchmark & Comparison Scenes (Visual Proofs Only)

The side-by-side renders shown in the README, and the renders and flight videos of the Comparator website, demonstrate T2U's technical compatibility on publicly available open-source Three.js projects.

**None of these third-party projects are redistributed inside the T2U repository.** All rights, 3D models, textures, and shaders remain the exclusive property of their respective authors:

| Scene | Author / Repository |
|---|---|
| **Bruno Simon · Folio 3D** | [brunosimon/folio-2019](https://github.com/brunosimon/folio-2019) · © 2019 Bruno Simon, MIT |
| **Small Magic** | [blendi/small-magic](https://git.patch.gg/blendi/small-magic) · © 2026 Patch, MIT |
| **Swingverse** | [earthtojake/swingverse](https://github.com/earthtojake/swingverse) · © 2026 Thompson Labs LLC, MIT. City shapes derived from [NYC Open Data](https://opendata.cityofnewyork.us/overview/#termsofuse). Only the city is shown |
| **Ocean Drive** | [StarKnightt/ocean-drive](https://github.com/StarKnightt/ocean-drive) · © 2026 Prasenjit (StarKnightt), MIT. People and their animations from Mixamo, two normal maps from Poly Haven (CC0) |
| **Jungle Trail** | [StarKnightt/jungle-trail](https://github.com/StarKnightt/jungle-trail) · © 2026 Prasenjit (StarKnightt), MIT |
| **NEON//DISTRICT** | [achrefelouafi/CyberPunkProceduralBuildingsThreeJS](https://github.com/achrefelouafi/CyberPunkProceduralBuildingsThreeJS) · © 2026 mohamedachrefelouafi, MIT |
| **Sketchbook · Open World** | [swift502/Sketchbook](https://github.com/swift502/Sketchbook) · © 2020 swift502, MIT |
| **pmndrs/racing-game** | [pmndrs/racing-game](https://github.com/pmndrs/racing-game) · © 2021 pmndrs and contributors, MIT |

These authors do not sponsor or endorse T2U.

If you are the rights holder of any scene featured in our comparison screenshots and would like it updated or removed, please open a GitHub Issue and it will be handled promptly.

---

## Trademarks

Three.js, WebGL, glTF, Unity®, and Universal Render Pipeline (URP) are trademarks of their respective owners. T2U is an independent local developer tool and is not affiliated with or endorsed by any of these entities.
