# Contributing to T2U

Thank you for your interest in **T2U (Three.js to Unity 6 URP)**! Everything happens directly on GitHub — **no email required**.

---

## How You Can Help

- **Report a Three.js scene or shader that breaks** → open a **Shader / Scene Bug Report** under [Issues](https://github.com/DevLiamDb/T2U/issues/new/choose).
- **Ask questions or share compiled worlds** → join [GitHub Discussions](https://github.com/DevLiamDb/T2U/discussions).
- **Submit a fix or feature** → fork the repository and open a **Pull Request**.

---

## Reporting a Broken Scene or Shader (Best Way to Get a Fast Fix)

T2U aims for **universal fixes** in the compiler/extractor — never one-off hacks for a single scene. To help us reproduce and fix an issue quickly, please include:

1. **Exact CLI command** you ran (including flags like `--click-start` or `--wait`).
2. **Environment**: Node.js version, OS, Three.js version, and Unity 6 version.
3. **Minimal reproduction**: a public repo link, minimal HTML file, or the exact GLSL vertex/fragment shader snippet that failed.
4. **Error output**: paste the output of `node ./bin/three2unity.js verify ./dist/your-scene.t2u --fxc --dxc` or the Unity Console error.

---

## Local Development Setup

```bash
git clone https://github.com/DevLiamDb/T2U.git
cd T2U
npm install
```

### Useful commands

```bash
# Run the full test & compiler verification suite
npm test

# Export the built-in starter demo
npm run export:demo

# Export the unified 12-district Master Torture Arena
npm run export:torture
```

---

## Pull Request Guidelines

1. **Keep fixes universal**: fixes in `src/shaders/compile-urp.js`, `src/extractor/`, or `unity-package/` must work generally across Three.js scenes — avoid scene-name conditionals.
2. **Add a regression test**: for any GLSL → HLSL compiler or security fix, add a focused test in `tests/`.
3. **Keep it offline & zero-AI**: do not introduce external CDN URLs, runtime AI calls, or network telemetry.
4. **Run `npm test`** before opening your Pull Request and confirm all checks pass.
5. **Respect third-party licenses**: never commit cloned third-party Three.js games or copyrighted assets into `examples/`.

---

## Privacy Tip for Contributors

If you want to contribute commits without exposing your personal email address:
1. Open **GitHub Settings → Emails** and enable **Keep my email addresses private**.
2. Configure Git locally with your GitHub no-reply address:
   ```bash
   git config --global user.email "<ID>+<username>@users.noreply.github.com"
   ```
