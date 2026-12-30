import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findPage } from '../src/extractor/find-page.js';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'three2unity.js');
const SCENE = `const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight);
const renderer = new THREE.WebGLRenderer();
renderer.setSize(innerWidth, innerHeight);
document.body.append(renderer.domElement);
camera.position.z = 5;
const box = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
box.name = 'Crate';
scene.add(box, new THREE.HemisphereLight());
renderer.setAnimationLoop(() => renderer.render(scene, camera));
`;

function project(t, files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2u-find-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

const run = (args, cwd) => spawnSync(process.execPath, [CLI, 'export', ...args, '--folder', '--json'], { cwd, encoding: 'utf8', timeout: 300000 });

test('a folder, a source file or a page leads to the page to open', (t) => {
  const vite = project(t, { 'package.json': '{"scripts":{"build":"vite build"}}', 'index.html': '', 'src/main.ts': '', 'dist/index.html': '' });
  assert.equal(findPage(vite).page, path.join(vite, 'dist', 'index.html'));
  assert.equal(findPage(path.join(vite, 'src', 'main.ts')).page, path.join(vite, 'dist', 'index.html'));
  assert.equal(findPage(path.join(vite, 'index.html')).page, path.join(vite, 'index.html'), 'a page given by name is not second-guessed');

  const plain = project(t, { 'index.html': '', 'scene.js': '', 'dist/index.html': '' });
  assert.equal(findPage(plain).page, path.join(plain, 'index.html'));

  const lone = project(t, { 'scene.js': '' });
  assert.deepEqual([findPage(lone).page, findPage(lone).script], [path.join(lone, 'scene.js'), true]);

  const several = project(t, { 'a.js': '', 'b.js': '', 'map.glb': '' });
  assert.throws(() => findPage(several), /a\.js, b\.js/);
  assert.throws(() => findPage(path.join(several, 'map.glb')), /not a page/);
  assert.throws(() => findPage(path.join(several, 'missing')), /does not exist/);
});

test('a lone script is exported, with imports or with the old global THREE', (t) => {
  const dir = project(t, { 'modern.js': `import * as THREE from 'three';\n${SCENE}`, 'old.js': SCENE });
  for (const name of ['modern.js', 'old.js']) {
    const out = path.join(dir, `${name}.t2u`);
    const r = run([name, '--out', out], dir);
    assert.equal(r.status, 0, r.stderr);
    const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
    assert.ok(manifest.colliders.some((c) => c.name === 'Crate'), name);
  }
});

test('a script that needs its page says so quickly', (t) => {
  const dir = project(t, { 'main.js': "document.querySelector('#app').append('x');" });
  const r = run(['main.js'], dir);
  assert.equal(r.status, 1);
  assert.match(JSON.parse(r.stdout).error, /main\.js does not start on its own .*\.html page/);
});

test('only --build runs the code of the project', (t) => {
  const dir = project(t, {
    'package.json': '{"private":true,"scripts":{"build":"node build.js"}}',
    'node_modules/.keep': '',
    'build.js': "const fs = require('fs'); fs.mkdirSync('dist', { recursive: true }); fs.writeFileSync('dist/index.html', fs.readFileSync('page.txt'));",
    'page.txt': `<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script><script type="module">import * as THREE from 'three';\n${SCENE}</script>`,
  });
  assert.throws(() => findPage(dir), /again with --build/);
  assert.ok(!fs.existsSync(path.join(dir, 'dist')));
  const out = path.join(dir, 'map.t2u');
  const r = run([dir, '--build', '--out', out], dir);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(out, 'scene.glb')));
});
