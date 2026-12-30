# T2U for AI assistants

Follow this file when someone asks you to bring a Three.js scene into Unity with T2U. People have [their own guide](docs/GUIDE.md).

T2U does the conversion. Do not rewrite shaders, meshes or materials by hand, and do not edit what is inside a `.t2u` file.

## Rules

- Do not change the Three.js project. T2U does not need it.
- `--build` runs the project's own code on this computer. Use it on a project the user made or trusts; ask otherwise.
- `--allow-network` lets the page reach the internet. Add it only when the export says a file was blocked.
- Do not close the user's Unity, and do not import into a scene with unsaved work without asking.
- T2U is free for projects that earn no money. If the project is sold, has ads or is for a client, tell the user that a commercial license is needed ([LICENSE](LICENSE)).

## 1. Install

```bash
npm install
node ./bin/three2unity.js doctor --json
```

`ok` must be `true`.

## 2. Export

```bash
node ./bin/three2unity.js export <project folder> --out ./dist/<map>.t2u --json
```

Give the folder of the project, an `.html` page, a lone `.js` file that creates its own scene, or the address of a running server. Add `--build` when the project is not built, `--click-start` when it opens on a start screen. Keep the same `--out` for the same map: object names depend on it. Every option is in [docs/CLI.md](docs/CLI.md).

The JSON on stdout holds `ok`, `out` (the file to import), `stats`, `shaders.failed`, `shaders.partial`, `warnings` and `consoleErrors`. When the export fails, the message says what to change. An export can take a few minutes on a computer without a graphics card.

Then check the file:

```bash
node ./bin/three2unity.js verify ./dist/<map>.t2u --json
```

`issues` must be empty.

## 3. Add the package to Unity

The project must be Unity 6 with URP. Add this line to `dependencies` in its `Packages/manifest.json`, and leave the others alone:

```json
"com.three2unity.importer": "https://github.com/DevLiamDb/T2U.git?path=/unity-package/com.three2unity.importer"
```

glTFast comes with it.

## 4. Import

**Unity is open and you can run C# in it** (through an MCP server, for example):

```csharp
Three2Unity.Editor.T2UMapImporter.ImportBundle("C:/full/path/to/<map>.t2u");
```

It imports into the open scene and does not save it. `T2UMapImporter.LastShaderFailures` lists the materials that did not get their shader.

**Unity is closed**: add `Assets/Editor/ImportT2U.cs`

```csharp
using Three2Unity.Editor;
using UnityEditor.SceneManagement;
using UnityEngine;

public static class ImportT2U
{
    public static void Run()
    {
        var args = System.Environment.GetCommandLineArgs();
        string map = args[System.Array.IndexOf(args, "-t2u") + 1];
        const string path = "Assets/T2UMap.unity";
        var scene = System.IO.File.Exists(path)
            ? EditorSceneManager.OpenScene(path)
            : EditorSceneManager.NewScene(NewSceneSetup.EmptyScene);
        T2UMapImporter.ImportBundle(map);
        foreach (string failure in T2UMapImporter.LastShaderFailures) Debug.LogError(failure);
        EditorSceneManager.SaveScene(scene, path);
    }
}
```

and run it with the Unity version of the project. Afterwards, delete that script and its `.meta`, nothing else:

```bash
"<Unity editor>" -batchmode -quit -projectPath "<Unity project>" -executeMethod ImportT2U.Run -t2u "<full path>/<map>.t2u" -logFile import.log
```

This writes the scene `Assets/T2UMap.unity`. Run it again after a new export: the same scene is updated, and what the user changed in it stays. An exit code of `0` means the import finished, not that every shader worked: look for errors in `import.log`.

**Neither is possible**: ask the user to open *Tools → Three2Unity → Import .t2u Map*, choose the file and click *Import Map into Scene*.

## 5. Check

With Unity open, run *Tools → Three2Unity → Check the Map with the Drone* (`Three2Unity.Editor.T2UDrone.Run(false)`). It works in the background: wait until `T2U_Drone/<map>/status.json`, next to `Assets`, says `done`, then read `report.json`. Moving water, grass and clouds always differ a little.

Tell the user what `warnings` and the report say. Do not call the map identical: say what was checked.

## 6. Write the game

T2U brings the environment only. `Assets/Three2UnityImports/<map>/ai-handoff.md` lists the objects, spawns, triggers and shader values of the scene. Convert Three.js positions with `Three2Unity.T2UCoords`. Put your scripts outside `Assets/Three2UnityImports/`.
