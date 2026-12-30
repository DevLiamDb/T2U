#!/usr/bin/env node
/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportToFile, withBundleFolder } from '../src/extractor/bundle-file.js';
import { exportThreeToT2U } from '../src/extractor/extract.js';
import { findPage } from '../src/extractor/find-page.js';
import { startStaticServer } from '../src/extractor/static-server.js';
import { runVisualAutoScan, auditBundleXRay } from '../src/qa/visual-scanner.mjs';
import { findLocalFxc, findLocalDxc } from '../src/qa/watchdog.mjs';

const __cliDir = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__cliDir, '..');

const BOOLEAN_FLAGS = new Set([
  'json', 'allow-network', 'unsafe-webgpu', 'help',
  'no-shader-check', 'fxc', 'no-fxc', 'dxc',
  'click-start', 'with-three', 'force', 'build', 'folder',
]);

function parseArgs(argv) {
  const args = argv.slice(2);
  const command = args[0];
  const positional = [];
  const flags = Object.create(null);
  const flagErrors = [];

  for (let i = 1; i < args.length; i++) {
    const token = args[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = true;
        continue;
      }
      const next = args[i + 1];
      if (!next || next.startsWith('--')) {
        flagErrors.push(`Flag --${key} requires a value`);
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positional.push(token);
    }
  }
  return { command, positional, flags, flagErrors };
}

function printHelp() {
  console.log(`
three2unity v2.0.0 — Deterministic Three.js → Unity 6 URP Compiler (0 AI tokens)

Commands:
  three2unity export <folder|page.html|scene.js> [options]   Export a Three.js scene into one .t2u file for Unity
  three2unity export http://localhost:<port>/     Same, for a page that needs its own server running
  three2unity verify <map.t2u> [--fxc|--no-fxc] [--dxc] [--json]   Deep binary + schema + HLSL X-Ray check of a .t2u bundle
  three2unity doctor [--json]                             Verify local runtime (Node, Chromium/Edge, Draco, FXC, DXC)
  three2unity scan <folder> [--bundle <map.t2u>] [--json]   Compare Three.js vs Unity renders & generate heatmap report
  three2unity serve <dir> [--port <port>] [--with-three]    Serve a local directory strictly on 127.0.0.1

Export options:
  --build                Run the project's own "npm run build" first (and "npm install" when needed)
  --out <map.t2u>        Output file (default: ./dist/<name>.t2u)
  --folder               Write a folder instead of one file
  --wait <ms>            Extra settle wait after scene hook (default: 600, max: 60000)
  --browser-path <exe>   Explicit Chrome/Edge executable path (alias: --chrome)
  --query <qs>           Optional query string appended to entry URL
  --click-start          Click canvas center & press Enter to dismiss 3D/HTML "Start" screens
  --allow-network        Allow outbound CDN requests (off by default; Draco/Basis work offline)
  --force                Replace something else than an earlier export of this page
  --unsafe-webgpu        Turn on the browser's experimental WebGPU (T2U itself only converts WebGL)
  --no-shader-check      Skip compiling the generated shaders with FXC
  --json                 Emit pure machine-readable JSON on stdout (ideal for AI agents & CI)

Other options:
  --fxc, --dxc           (verify) Fail when that compiler is not installed (Windows SDK) instead of skipping it
  --bundle <map.t2u>     (scan) Also run the checks of verify on this bundle
  --with-three           (serve) Also serve T2U's own copy of three.js under /node_modules/three/

Exit codes:
  0  Success (0 critical issues)
  1  Runtime / verification error, or a shader that will not compile (the bundle is still written)
  2  Invalid CLI arguments

Examples:
  node ./bin/three2unity.js doctor --json
  node ./bin/three2unity.js export ./examples/coastal-town/index.html --out ./dist/coastal-town.t2u --json
  node ./bin/three2unity.js verify ./dist/coastal-town.t2u --json
  node ./bin/three2unity.js scan ./T2U_Drone/coastal-town --bundle ./dist/coastal-town.t2u --json
`);
}

function detectLocalBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

/** Name for the bundle: a build folder says nothing about the project it is in. */
function projectName(dir) {
  const isBuild = /^(?:dist|build|public|out|docs|www|html|site)$/i.test(path.basename(dir));
  return (isBuild && path.basename(path.dirname(dir))) || path.basename(dir) || 'map';
}

async function main() {
  const { command, positional, flags, flagErrors } = parseArgs(process.argv);
  const asJson = Boolean(flags.json);
  const log = (...args) => (asJson ? console.error(...args) : console.log(...args));

  if (!command || command === '--help' || command === '-h' || flags.help) {
    printHelp();
    process.exit(0);
  }

  if (flagErrors.length > 0) {
    if (asJson) console.log(JSON.stringify({ ok: false, error: flagErrors.join('; ') }));
    else console.error(`Error: ${flagErrors.join('; ')}`);
    process.exit(2);
  }

  if (command === 'doctor') {
    const pkg = JSON.parse(await fsp.readFile(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    const browser = detectLocalBrowser();
    const fxcPath = findLocalFxc();
    const dxcPath = findLocalDxc();
    const dracoWasm = path.join(REPO_ROOT, 'node_modules', 'three', 'examples', 'jsm', 'libs', 'draco', 'gltf', 'draco_decoder.wasm');
    const basisWasm = path.join(REPO_ROOT, 'node_modules', 'three', 'examples', 'jsm', 'libs', 'basis', 'basis_transcoder.wasm');
    const checks = {
      version: pkg.version,
      node: process.version,
      platform: process.platform,
      browserDetected: Boolean(browser),
      browserPath: browser,
      playwrightInstalled: fs.existsSync(path.join(REPO_ROOT, 'node_modules', 'playwright-core')),
      threeInstalled: fs.existsSync(path.join(REPO_ROOT, 'node_modules', 'three')),
      offlineDracoReady: fs.existsSync(dracoWasm),
      offlineBasisReady: fs.existsSync(basisWasm),
      fxcAvailable: Boolean(fxcPath),
      fxcPath,
      dxcAvailable: Boolean(dxcPath),
      dxcPath,
      unityPackagePresent: fs.existsSync(path.join(REPO_ROOT, 'unity-package', 'com.three2unity.importer', 'package.json')),
    };
    const ok = checks.browserDetected && checks.playwrightInstalled && checks.threeInstalled && checks.offlineDracoReady;
    if (asJson) {
      console.log(JSON.stringify({ ok, command: 'doctor', checks }, null, 2));
    } else {
      console.log(`\n[three2unity doctor] v${checks.version} (Node ${checks.node} · ${checks.platform})`);
      console.log(`  Chromium / Edge : ${checks.browserDetected ? `OK (${checks.browserPath})` : 'MISSING (pass --browser-path)'}`);
      console.log(`  Playwright-Core : ${checks.playwrightInstalled ? 'OK' : 'MISSING (run npm install)'}`);
      console.log(`  Three.js libs   : ${checks.threeInstalled ? 'OK' : 'MISSING (run npm install)'}`);
      console.log(`  Offline Draco   : ${checks.offlineDracoReady ? 'OK (100% offline R3F/Drei ready)' : 'MISSING'}`);
      console.log(`  Offline Basis   : ${checks.offlineBasisReady ? 'OK (KTX2 ready)' : 'MISSING'}`);
      console.log(`  DX11 FXC        : ${checks.fxcAvailable ? `OK (${checks.fxcPath})` : 'Not found (optional, Windows SDK)'}`);
      console.log(`  DX12 DXC        : ${checks.dxcAvailable ? `OK (${checks.dxcPath})` : 'Not found (optional, Windows SDK)'}`);
      console.log(`  Unity UPM Pkg   : ${checks.unityPackagePresent ? 'OK' : 'MISSING'}`);
      console.log(`  Status          : ${ok ? 'READY' : 'ACTION REQUIRED'}\n`);
    }
    process.exit(ok ? 0 : 1);
  }

  if (command === 'verify') {
    const target = positional[0];
    if (!target) {
      if (asJson) console.log(JSON.stringify({ ok: false, error: 'Missing <map.t2u> argument' }));
      else console.error('Error: missing <map.t2u> argument. Example: three2unity verify ./dist/coastal-town.t2u');
      process.exit(2);
    }
    const absBundle = path.resolve(target);
    if (flags.fxc && !findLocalFxc()) {
      if (asJson) console.log(JSON.stringify({ ok: false, error: '--fxc requested but fxc.exe was not found' }));
      else console.error('Error: --fxc requested but fxc.exe was not found (install the Windows SDK).');
      process.exit(1);
    }
    if (flags.dxc && !findLocalDxc()) {
      if (asJson) console.log(JSON.stringify({ ok: false, error: '--dxc requested but dxc.exe was not found' }));
      else console.error('Error: --dxc requested but dxc.exe was not found (install the Windows SDK).');
      process.exit(1);
    }
    const useFxc = !flags['no-fxc'] && Boolean(findLocalFxc());
    const useDxc = Boolean(flags.dxc && findLocalDxc());
    const shadersCompiled = useFxc || useDxc;
    const xray = await withBundleFolder(absBundle, (dir) => auditBundleXRay(dir, { useFxc, useDxc, repoRoot: REPO_ROOT }));
    const ok = Boolean(xray.audited && (xray.issues?.length ?? 0) === 0);
    if (asJson) {
      console.log(JSON.stringify({
        ok,
        command: 'verify',
        bundleDir: absBundle,
        audited: xray.audited,
        shadersCompiled,
        stats: xray.stats || null,
        shaderCount: xray.shaderCount ?? 0,
        uniqueShaderFiles: xray.uniqueShaderFiles ?? 0,
        issues: xray.issues || [],
      }, null, 2));
    } else {
      console.log(`\n[three2unity verify] ${absBundle}`);
      if (!xray.audited) {
        console.error('  Status: FAILED — manifest.json not found.');
      } else {
        console.log(`  Shaders : ${xray.shaderCount} materials (${xray.uniqueShaderFiles} deduplicated .shader files)`);
        console.log(`  Issues  : ${xray.issues.length}`);
        for (const iss of xray.issues) {
          console.log(`    - [${iss.severity}] ${iss.code} (${iss.target}): ${iss.detail}`);
        }
        const passLabel = shadersCompiled || xray.uniqueShaderFiles === 0
          ? 'PASS (ready for Unity 6 import)'
          : 'PASS (structure only — shaders were NOT compiled)';
        console.log(`  Status  : ${ok ? passLabel : 'FAIL'}`);
      }
    }
    process.exit(ok ? 0 : 1);
  }

  if (command === 'export') {
    const entry = positional[0];
    if (!entry) {
      if (asJson) console.log(JSON.stringify({ ok: false, error: 'Missing <folder|page.html|scene.js> argument' }));
      else {
        console.error('Error: missing <folder|page.html|scene.js> argument.');
        printHelp();
      }
      process.exit(2);
    }
    const isUrl = /^https?:\/\//i.test(entry);
    if (isUrl && flags.build) throw new Error('--build is for a project folder, not for an address');
    const found = isUrl ? { page: entry } : findPage(entry, { build: Boolean(flags.build) });
    if (found.note) log(`[three2unity] ${found.note}`);
    const baseName = isUrl ? new URL(entry).host.replace(/[^\w.-]+/g, '-') : projectName(path.dirname(found.page));
    const out = flags.out || path.join('dist', `${baseName}.t2u`);
    // An export that is already a folder stays one: Unity projects and scripts may point into it
    const oldFolder = fs.existsSync(out) && fs.statSync(out).isDirectory();
    const asFolder = Boolean(flags.folder) || oldFolder || !/\.t2u$/i.test(out);
    if (flags.folder && fs.existsSync(out) && !oldFolder) throw new Error(`"${out}" is a file. Choose another --out for the folder.`);
    const waitMs = flags.wait !== undefined ? Number(flags.wait) : 600;
    if (!Number.isFinite(waitMs) || waitMs < 0 || waitMs > 60000) {
      if (asJson) console.log(JSON.stringify({ ok: false, error: '--wait must be between 0 and 60000 ms' }));
      else console.error('Error: --wait must be a finite number between 0 and 60000 ms.');
      process.exit(2);
    }

    log(`[three2unity] Exporting ${isUrl ? entry : path.relative('', found.page)} → ${out} ...`);
    if (oldFolder && !flags.folder) log('[three2unity] The last export is a folder, so this one is too: objects keep the names it gave them. For a single file, change --out, but only if you changed nothing in Unity: names start over.');
    const result = await (asFolder ? exportThreeToT2U : exportToFile)({
      entryPath: found.page,
      [asFolder ? 'outDir' : 'outFile']: out,
      waitMs,
      query: flags.query || '',
      browserPath: flags['browser-path'] || flags.chrome || null,
      allowNetwork: Boolean(flags['allow-network']),
      unsafeWebGpu: Boolean(flags['unsafe-webgpu']),
      clickStart: Boolean(flags['click-start']),
      checkShaders: !flags['no-shader-check'],
      force: Boolean(flags.force),
    });

    const s = result.manifest.stats;
    const sr = result.shaderReport;
    const written = result.outFile ?? result.outDir;
    if (sr.failed.length > 0) process.exitCode = 1;
    if (asJson) {
      console.log(JSON.stringify({
        ok: sr.failed.length === 0,
        command: 'export',
        out: written,
        outDir: result.outDir,
        stats: s,
        shaders: sr,
        files: result.outDir && {
          manifest: path.join(result.outDir, 'manifest.json'),
          sceneGlb: path.join(result.outDir, 'scene.glb'),
          handoff: path.join(result.outDir, 'ai-handoff.md'),
          preview: path.join(result.outDir, 'preview-threejs.png'),
        },
        warnings: result.manifest.warnings,
        consoleErrors: result.consoleErrors,
        nextStep: `Import "${written}" in Unity 6 via Tools > Three2Unity > Import .t2u Map`,
      }, null, 2));
      return;
    }

    console.log(sr.failed.length ? `[three2unity] Export written, but ${sr.failed.length} shader(s) will not compile in Unity` : '[three2unity] Export complete!');
    console.log(`  Output:          ${written}`);
    console.log(`  Meshes:          ${s.meshCount} static/dynamic`);
    console.log(`  InstancedMeshes: ${s.instancedMeshCount} groups (${s.totalInstanceCount} instances)`);
    console.log(`  Colliders:       ${s.colliderCount}`);
    console.log(`  Custom Shaders:  ${sr.total - sr.failed.length}/${sr.total} converted${sr.partial.length ? `, ${sr.partial.length} partially` : ''}${sr.compilerRan || sr.total === 0 ? '' : ' (not compiled: fxc.exe not found or check disabled)'}`);
    for (const [label, list] of [['FAILED', sr.failed], ['PARTIAL', sr.partial], ['UNCHECKED (compiler timeout)', sr.unchecked]]) {
      for (const f of list) {
        console.log(`    - ${label} ${f.material}`);
        for (const n of f.notes) console.log(`        ${n}`);
      }
    }
    console.log(`  Textures:        ${s.textureCount}`);
    console.log(`  Lights:          ${s.lightCount}`);
    for (const e of result.manifest.effects) console.log(`  Effect, off in Unity: ${e.name} (${e.reason})`);
    for (const w of result.manifest.warnings) console.warn(`  Warning:         ${w}`);
    console.log(`  Drone references: ${result.tour.views}/${result.tour.planned ?? 0} views of the page`);
    if (result.consoleErrors.length > 0) {
      console.warn(`  Page errors:     ${result.consoleErrors.join('; ')}`);
    }
    console.log('\n  Next, in Unity:  Tools > Three2Unity > Import .t2u Map, and choose the output above');
    return;
  }

  if (command === 'scan') {
    const mapName = positional[0];
    if (!mapName) {
      if (asJson) console.log(JSON.stringify({ ok: false, error: 'Missing <map-name> argument' }));
      else console.error('Error: missing <map-name> (e.g. ./T2U_Drone/coastal-town).');
      process.exit(2);
    }
    const scan = (bundleDir) => runVisualAutoScan({
      // Either a name in image-reference/, or the folder the Unity drone wrote
      ...(/[\\/]/.test(mapName) ? { mapName: path.basename(mapName), refRoot: path.dirname(mapName) } : { mapName }),
      bundleDir,
    });
    const usual = path.join('dist', `${path.basename(mapName)}.t2u`);
    const { report, htmlPath, jsonPath } = await (flags.bundle || fs.statSync(usual, { throwIfNoEntry: false })?.isFile() ? withBundleFolder(flags.bundle || usual, scan) : scan(null));
    const hasCriticalAlarm = (report.views || []).some((v) => (v.alarms || []).some((a) => a.severity === 'CRITICAL'));
    const hasXRayIssues = (report.bundleXRay?.issues?.length ?? 0) > 0;
    const ok = report.viewsScanned > 0 && report.missingUnityViews.length === 0 && report.totalMagentaPixels === 0 && !hasCriticalAlarm && !hasXRayIssues;
    if (asJson) {
      console.log(JSON.stringify({ ok, command: 'scan', htmlPath, jsonPath, report }, null, 2));
      process.exit(ok ? 0 : 1);
    }
    console.log(`\n[three2unity scan] ${mapName} — ${report.viewsScanned} views scanned (0 AI tokens)`);
    console.log(`  Avg fidelity:      ${report.avgFidelityPct}%`);
    console.log(`  Magenta pixels:    ${report.totalMagentaPixels}`);
    console.log(`  Blackout pixels:   ${report.totalBlackoutPixels}`);
    console.log(`  Bundle X-Ray:      ${report.bundleXRay.audited ? `${report.bundleXRay.issues.length} issues` : 'not run (bundle not found)'}`);
    for (const m of report.missingUnityViews) console.log(`  Missing Unity render: ${m}`);
    for (const v of report.views) {
      const tag = v.alarms.length ? v.alarms.map((a) => `${a.severity}:${a.code}`).join(', ') : 'PASS';
      console.log(`  - ${v.name.padEnd(28)} | Fidelity ${String(v.fidelityPct).padStart(5)}% | Δ=${String(v.meanDelta).padStart(4)} | Mag=${v.magentaPixels} | Blk=${v.blackoutPixels} | ${tag}`);
    }
    console.log(`  HTML report:       ${htmlPath}`);
    console.log(`  JSON report:       ${jsonPath}`);
    process.exit(ok ? 0 : 1);
  }

  if (command === 'serve') {
    const dir = positional[0] || '.';
    const port = flags.port !== undefined ? Number(flags.port) : 4173;
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      console.error('Error: --port must be an integer between 0 and 65535.');
      process.exit(2);
    }
    const srv = await startStaticServer(dir, port, { enableT2URoutes: false, allowThreeOnly: Boolean(flags['with-three']) });
    console.log(`[three2unity] Serving ${path.resolve(dir)} at ${srv.baseUrl}`);
    return;
  }

  if (asJson) {
    console.log(JSON.stringify({ ok: false, error: `Unknown command: ${command}` }));
  } else {
    console.error(`Unknown command: ${command}`);
    printHelp();
  }
  process.exit(2);
}

main().catch((err) => {
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ ok: false, error: err?.message || String(err) }));
  } else {
    console.error(`[three2unity] ${err?.message || err}`);
    if (process.env.T2U_DEBUG) console.error(err);
  }
  process.exit(1);
});
