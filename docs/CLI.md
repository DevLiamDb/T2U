# Command Line Reference

Run every command from the T2U folder: `node ./bin/three2unity.js <command>`. `--help` prints a short version of this page, and `--json` makes every command except `serve` write machine-readable output only.

| Command | What it does |
|---|---|
| `export <folder, page, script or address>` | Exports a scene to one `.t2u` file |
| `verify <map.t2u>` | Checks a `.t2u` file before you open Unity |
| `scan <folder>` | Compares Three.js and Unity pictures, usually those of the drone |
| `doctor` | Says whether this computer has what T2U needs |
| `serve <dir>` | Serves a folder on `127.0.0.1` |

---

## `export`

```bash
node ./bin/three2unity.js export ./my-project --build --out ./dist/my-map.t2u
node ./bin/three2unity.js export ./my-site/index.html --out ./dist/my-map.t2u
node ./bin/three2unity.js export http://localhost:5173/ --out ./dist/my-map.t2u
```

| Option | Effect |
|---|---|
| `--build` | Runs the project's own `npm install` (when `node_modules/` is missing) and `npm run build` before the export, or their `pnpm`/`yarn` version. This runs the project's code outside the browser: only for projects you trust |
| `--out <map.t2u>` | Output file. Default: `./dist/<name>.t2u`. Give the same one when you export a page again: object names are read from the previous export, and Unity needs them to [keep your changes](HOW_IT_WORKS.md#changing-the-map-then-importing-it-again) |
| `--folder` | Writes a folder instead of one file, to look inside or to compare two exports. When `--out` is already a folder, or does not end in `.t2u`, the export is a folder too |
| `--force` | Replaces something else than an earlier export of the same page. Without it, the export stops before touching it |
| `--click-start` | Clicks the middle of the page and presses Enter, for pages with a "START" screen |
| `--allow-network` | Lets the page load files from the internet. Blocked by default |
| `--wait <ms>` | Extra wait once the scene is found. Default 600, maximum 60000 |
| `--query <text>` | Query string added to the page's address |
| `--browser-path <exe>` | Chrome or Edge to use when it is not found (alias `--chrome`, or the `CHROME_PATH` variable) |
| `--no-shader-check` | Does not compile the generated shaders with FXC |
| `--unsafe-webgpu` | Turns on the browser's experimental WebGPU. T2U itself only converts WebGL |

The `.t2u` file is all Unity needs: you can move it or send it alone. It is an ordinary `.zip`, up to 4 GB. `verify`, `scan` and Unity open both files and folders.

Anything the export could not keep is listed at the end, in `warnings` of `manifest.json` and in Unity's Console after the import.

**A page that does not start.** T2U says why when it knows: the project has to be built first, or the page needs `--allow-network`. Set the `T2U_DEBUG` variable to `1` to get the full stack trace of an error.

**No graphics card.** When the browser refuses WebGL, T2U opens it again and lets the processor draw the page, with a warning. The export is slower, and a heavy page may lower its own quality.

## `verify`

Checks the files, the manifest and the shaders. On Windows, shaders are compiled with FXC when the Windows SDK is installed.

| Option | Effect |
|---|---|
| `--fxc`, `--dxc` | Fails when that compiler is missing instead of skipping it |
| `--no-fxc` | Does not compile with FXC |

The compilers use a small replacement for the URP headers, so a rare error can still appear only in Unity.

## `scan`

```bash
node ./bin/three2unity.js scan ./T2U_Drone/my-map --bundle ./dist/my-map.t2u
```

`T2U_Drone/<map>/` is written next to `Assets` by the drone. `--bundle` also runs the checks of `verify`.

## `serve`

`--port <port>` picks the port. `--with-three` also serves T2U's own copy of three.js under `/node_modules/three/`.

---

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Success |
| `1` | Error, failed check, or a shader that does not compile. The `.t2u` file is still written in that last case |
| `2` | Invalid arguments |
