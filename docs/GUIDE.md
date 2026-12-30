<div align="right">

🇬🇧 English | [🇫🇷 Français](../FR/GUIDE.md)

</div>

# T2U guide: from Three.js to Unity

You give T2U the folder of a Three.js project, it gives you a map in Unity. This page takes you there step by step. To learn what happens inside, read [How T2U works](HOW_IT_WORKS.md).

**Pick your way:**

- [On your own](#on-your-own): four steps, one command to type.
- [With an AI assistant](#with-an-ai-assistant): you paste one message, the assistant does the steps.

The map is the same in both cases. T2U itself never calls an AI.

---

## Before you start

- [Node.js 20+](https://nodejs.org/), [Git](https://git-scm.com/downloads), and Chrome or Edge
- A **Unity 6** project made with the **Universal 3D** template (URP)
- A Three.js project that you made, or whose license lets you reuse it

---

## On your own

### 1. Install T2U (once)

```bash
git clone https://github.com/DevLiamDb/T2U.git
cd T2U
npm install
node ./bin/three2unity.js doctor
```

The last line must say `READY`. If it does not, it tells you what is missing.

### 2. Add T2U to your Unity project (once per project)

In Unity, open *Window → Package Manager*, click **`+` → Install package from git URL...** and paste:

```
https://github.com/DevLiamDb/T2U.git?path=/unity-package/com.three2unity.importer
```

Unity also installs glTFast, which T2U needs. A **Tools → Three2Unity** menu appears.

### 3. Export your map

From the T2U folder:

```bash
node ./bin/three2unity.js export "C:/path/to/my-project" --out ./dist/my-map.t2u
```

Nothing to prepare in your project: T2U finds the page.

| If... | Add |
|---|---|
| it is a Vite or React project that is not built yet | `--build` |
| the page starts with a "START" button | `--click-start` |
| the page loads files from the internet | `--allow-network` |

Read the last lines: they say where the map is, and what could not be kept.

### 4. Import it into Unity

1. Open the scene that will receive the map.
2. Open **Tools → Three2Unity → Import .t2u Map**.
3. Click **Browse...** and choose the file `T2U/dist/my-map.t2u`, or drop it on the window. It is the only file Unity needs.
4. Click **Import Map into Scene**.

### 5. Check it

Run **Tools → Three2Unity → Check the Map with the Drone**. It compares Unity with the page and opens a report. Then walk around: the drone checks neither the colliders nor the animations.

---

## With an AI assistant

It works with an assistant that can run commands on your computer: Claude Code, Codex, Cursor and others. Why it is handy:

- the assistant **runs a tool instead of rewriting your scene by hand**: it does not translate shaders or place objects itself, which saves time and tokens
- `--json` gives it results it can read, and errors that say what to change
- every map comes with `ai-handoff.md`, a summary of the scene (names, positions, spawns, triggers) to write the C# of your game

Close Unity, or connect your assistant to it, then paste this message with your two folders:

```text
Use T2U to bring my Three.js map into my Unity project.
Clone https://github.com/DevLiamDb/T2U and follow its AGENTS.md.

My Three.js project: C:/path/to/my-project
My Unity 6 URP project: C:/path/to/my-unity-project

Do not change my Three.js project. When you are done, tell me what T2U could not keep.
```

Once the map is there, ask for the game:

```text
Read Assets/Three2UnityImports/<map>/ai-handoff.md, then write the C# for [what the player does].
```

T2U sends nothing online. Your assistant may send what it reads to its provider: check its settings if your project is private.

---

## Good habits

- **Always give the same `--out`** for the same map. This is how Unity recognizes the objects.
- **Make your changes in Unity, not in the `.t2u` file.** They survive the next import. [What is kept](HOW_IT_WORKS.md#changing-the-map-then-importing-it-again)
- **Many lamps?** Set the URP renderer to **Forward+**.
- **Several scenes in the page?** Tell T2U which one with the [manual hook](../README.md#export).
- **The game stays yours to write.** T2U brings the environment, not the JavaScript gameplay, menus or sounds.

## Something is wrong

| You see | Do this |
|---|---|
| "has to be built first" | Add `--build` |
| The export finds no scene | Read the reason in the error. Often `--allow-network` or `--click-start` |
| The page needs its own server | Start it and export its address: `export http://localhost:5173/` |
| Part of the world is missing | The page had not loaded it yet. Try `--wait 10000` |
| Pink surfaces in Unity | Check that the project uses URP, then read the Console and the drone's report |
| No flames or smoke | They are hidden on purpose. The import window turns them back on, frozen |
| Something else | [Open an issue](https://github.com/DevLiamDb/T2U/issues) with the command and its message |

## What you may do with it

T2U is free for personal projects, learning, research and anything that earns no money, made with or without an AI. You may publish and show these projects. **Anything that earns money needs a commercial license.** See [LICENSE](../LICENSE).
