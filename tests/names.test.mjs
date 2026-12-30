import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanLabel, nameTextures, saysSomething, stableNames } from '../src/extractor/stable-names.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const box = (key, label = 'Box') => ({ label, key, shape: '24' });
const keep = (items, names) => items.map((i, n) => ({ ...i, name: names[n] }));

test('names that say nothing are not used', () => {
  for (const n of ['', 'Mesh_12', 'Object3D', 'Material.001', 'default', 'MeshStandardMaterial', undefined]) assert.equal(saysSomething(n), false, n);
  for (const n of ['terrain', 'barrier_5', 'Material wood']) assert.equal(saysSomething(n), true, n);
  assert.equal(cleanLabel('a/b.c:[0]'), 'a_b_c_0');
});

test('an object keeps its name when others come, go or move', () => {
  const first = [box('0 0 0'), box('5 0 0'), box('9 0 0')];
  const names = stableNames(first);
  assert.deepEqual(names, ['Box_1', 'Box_2', 'Box_3']);
  const before = keep(first, names);
  assert.deepEqual(stableNames([box('7 7 7'), ...first], before), ['Box_4', 'Box_1', 'Box_2', 'Box_3']);
  assert.deepEqual(stableNames([first[2]], before), ['Box_3']);
  assert.deepEqual(stableNames([first[0], box('5 1 0'), first[2]], before), ['Box_1', 'Box_2', 'Box_3']);
  assert.deepEqual(stableNames([{ label: 'hill', key: 'b', shape: '80' }], [{ label: 'hill', key: 'a', shape: '60', name: 'hill' }]), ['hill']);
});

test('a name the page uses is never given to something else', () => {
  assert.deepEqual(stableNames([box('0')], [], { taken: ['box'] }), ['Box_1']);
  assert.deepEqual(stableNames([box('0'), box('1')], [], { taken: ['BOX_1'] }), ['Box_2', 'Box_3']);
  assert.deepEqual(stableNames([box('0')], [{ ...box('0'), name: 'Door' }], { taken: ['door'] }), ['Box']);
});

test('textures are named after their use, and keep that name', () => {
  const make = (ids) => ({
    textures: ids.map((id) => ({ id, name: id, file: `textures/${id}.png`, width: 8, height: 8, format: 'PNG' })),
    materials: ids.map((id, i) => ({ name: ['Wall', 'Roof'][i], maps: { map: id } })),
  });
  const hash = new Map([['textures/tex_0_ab.png', 'x'], ['textures/tex_1_cd.png', 'y'], ['textures/tex_0_ef.png', 'y']]);
  const one = make(['tex_0_ab', 'tex_1_cd']);
  const { files, record } = nameTextures(one, hash);
  assert.deepEqual(files.map((f) => f.to), ['textures/Wall_map.png', 'textures/Roof_map.png']);
  assert.deepEqual(one.materials.map((m) => m.maps.map), ['Wall_map', 'Roof_map']);
  assert.equal(one.textures[1].file, 'textures/Roof_map.png');
  const two = make(['tex_0_ef']);
  two.materials[0].name = 'Roof';
  nameTextures(two, hash, record);
  assert.equal(two.textures[0].id, 'Roof_map');
});

const page = (first) => `<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
<script type="module">
import * as THREE from 'three';
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), renderer = new THREE.WebGLRenderer();
camera.position.set(0, 2, 20);
scene.add(camera, new THREE.DirectionalLight());
const add = (x, material, parent = scene, name = '') => { const m = new THREE.Mesh(new THREE.BoxGeometry(), material); m.position.x = x; m.name = name; parent.add(m); return m; };
${first ? "add(-9, new THREE.MeshStandardMaterial({ color: 'pink' }));" : ''}
const red = new THREE.MeshStandardMaterial({ color: 'red' });
add(0, red); add(2, red);
const zone = new THREE.Group(); zone.name = 'exit_trigger'; scene.add(zone);
add(4, new THREE.MeshStandardMaterial({ name: 'Wood' }), zone);
add(6, new THREE.MeshStandardMaterial({ name: 'Paint' }), scene, 'tree'); add(8, new THREE.MeshStandardMaterial({ name: 'Paint' }), scene, 'tree');
renderer.setAnimationLoop(() => renderer.render(scene, camera));
</script>`;

test('the export names what the page did not, the same way twice', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2u-names-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'page'));
  const read = (first) => {
    fs.writeFileSync(path.join(dir, 'page', 'index.html'), page(first));
    const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'three2unity.js'), 'export', path.join(dir, 'page', 'index.html'), '--out', path.join(dir, 'a.t2u'), '--folder', '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 300000 });
    assert.equal(r.status, 0, r.stderr);
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'a.t2u', 'manifest.json'), 'utf8'));
    const glb = fs.readFileSync(path.join(dir, 'a.t2u', 'scene.glb'));
    const gltf = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
    const at = Object.fromEntries(gltf.nodes.filter((n) => n.mesh !== undefined).map((n) => [n.translation?.[0] ?? n.matrix?.[12] ?? 0, n.name]));
    return { m, at, materials: m.materials.map((x) => [x.name, x.family]) };
  };
  const one = read(false);
  assert.deepEqual(one.at, { 0: 'Box_1', 2: 'Box_2', 4: 'exit_trigger_Wood', 6: 'tree', 8: 'tree__1' });
  assert.deepEqual(one.materials.map((p) => p.join(' < ')).sort(), ['Box_1_Mat < Box_Mat', 'Paint < Paint', 'Paint_1 < Paint', 'Wood < Wood']);
  // Only the page's own names make a trigger
  assert.equal(one.m.colliders.find((c) => c.name === 'exit_trigger_Wood').isTrigger, false);

  const two = read(true);
  assert.deepEqual(two.at, { ...one.at, '-9': 'Box_3' });
  for (const pair of one.materials) assert.ok(two.materials.some((p) => p[0] === pair[0]), `${pair[0]} lost its name`);
});
