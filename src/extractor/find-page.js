/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const BUILD_FOLDERS = ['dist', 'build', 'out'];
const isFile = (p) => fs.existsSync(p) && fs.statSync(p).isFile();

function buildScript(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).scripts?.build ?? null;
  } catch {
    return null;
  }
}

/** The closest folder above `start` whose package.json has a build script. */
function projectAbove(start) {
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (isFile(path.join(dir, 'package.json'))) return buildScript(dir) ? dir : null;
    if (path.dirname(dir) === dir) return null;
  }
}

function runBuild(dir) {
  const tool = isFile(path.join(dir, 'pnpm-lock.yaml')) ? 'pnpm' : isFile(path.join(dir, 'yarn.lock')) ? 'yarn' : 'npm';
  const steps = fs.existsSync(path.join(dir, 'node_modules')) ? ['run build'] : ['install', 'run build'];
  for (const step of steps) {
    console.error(`[three2unity] ${tool} ${step} (in ${dir})`);
    // stdout is kept for --json
    const { status } = spawnSync(`${tool} ${step}`, { cwd: dir, shell: true, stdio: ['ignore', 2, 2] });
    if (status !== 0) throw new Error(`"${tool} ${step}" failed in ${dir}: fix the error above, then run the export again`);
  }
}

function fromFolder(dir, build) {
  const canBuild = Boolean(buildScript(dir));
  if (build) {
    if (!canBuild) throw new Error(`--build needs a package.json with a "build" script in ${dir}`);
    runBuild(dir);
  }
  if (canBuild) {
    const built = BUILD_FOLDERS.map((f) => path.join(dir, f, 'index.html')).find(isFile);
    if (built) {
      const when = fs.statSync(built).mtime.toLocaleString();
      return { page: built, note: `Using ${path.relative(dir, built)}, built on ${when}.${build ? '' : ' Changed the code since? Add --build'}` };
    }
    if (build) throw new Error(`The build left no index.html in ${BUILD_FOLDERS.join('/, ')}/: give the path of the page it made`);
  }
  for (const page of ['index.html', 'public/index.html', ...BUILD_FOLDERS.map((f) => `${f}/index.html`)]) {
    if (isFile(path.join(dir, page))) return { page: path.join(dir, page) };
  }
  if (canBuild) throw new Error(`The project in ${dir} has to be built first: run the export again with --build`);
  const files = fs.readdirSync(dir);
  for (const ext of [/\.html?$/i, /\.m?js$/i]) {
    const found = files.filter((f) => ext.test(f));
    if (found.length === 1) return fromFile(path.join(dir, found[0]), false);
    if (found.length) throw new Error(`Several files could be the page: give one of them (${found.slice(0, 6).join(', ')})`);
  }
  throw new Error(`No page in ${dir}: give the folder of the project, its .html page or its .js file`);
}

function fromFile(file, build) {
  if (/\.html?$/i.test(file)) {
    if (!build) return { page: file };
    return fromFolder(path.dirname(file), true);
  }
  if (!/\.(?:[mc]?[jt]s|[jt]sx|vue|svelte)$/i.test(file)) {
    throw new Error(`${path.basename(file)} is not a page: give the folder of the project, its .html page or its .js file`);
  }
  const project = projectAbove(path.dirname(file));
  if (project) {
    const found = fromFolder(project, build);
    return { ...found, note: [`${path.basename(file)} is part of the project ${project}: exporting that project`, found.note].filter(Boolean).join('. ') };
  }
  if (!/\.m?js$/i.test(file)) throw new Error(`${path.basename(file)} has to be built first: give the folder of its project`);
  if (build) throw new Error('--build needs a project with a package.json');
  return { page: file, script: true, note: `${path.basename(file)} has no page of its own: T2U opens it in an empty one` };
}

/**
 * What to open for a path the user typed: a project folder, a page, or a lone script.
 * Only `build` runs anything from the project.
 */
export function findPage(entry, { build = false } = {}) {
  const target = path.resolve(entry);
  if (!fs.existsSync(target)) throw new Error(`${target} does not exist`);
  return fs.statSync(target).isDirectory() ? fromFolder(target, build) : fromFile(target, build);
}

/** An empty page around a lone script. Old scripts expect a global THREE. */
export function pageForScript(name, source) {
  const url = JSON.stringify(`./${encodeURIComponent(name)}`).replace(/</g, '\\u003c');
  const usesModules = /^\s*import\b/m.test(source);
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>html,body{margin:0;overflow:hidden}canvas{display:block}</style>
<script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js","three/addons/":"/node_modules/three/examples/jsm/","three/examples/jsm/":"/node_modules/three/examples/jsm/"}}</script>
</head><body><script type="module">
${usesModules ? '' : "window.THREE = { ...(await import('three')) };\n"}await import(${url});
</script></body></html>`;
}
