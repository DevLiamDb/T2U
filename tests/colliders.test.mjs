import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const PAGE = `<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
<script type="module">
import * as THREE from 'three';
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), renderer = new THREE.WebGLRenderer();
camera.position.set(0, 4, 30);
scene.add(new THREE.DirectionalLight());
const turned = new THREE.Group(); turned.position.set(5, 1, -3); turned.rotation.y = 0.7; scene.add(turned);
const unseen = () => new THREE.MeshBasicMaterial({ visible: false });
function add(name, material, x, userData = {}, parent = turned) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(2, 3, 1), material);
  m.name = name; m.userData = userData; m.position.x = x; m.rotation.z = 0.3; m.scale.set(1, 2, 1.5);
  parent.add(m);
  return m;
}
add('Seen', new THREE.MeshStandardMaterial(), 0);
add('Door_Trigger', unseen(), 0);
add('Exit', new THREE.MeshStandardMaterial(), 4, { role: 'trigger' }).visible = false;
add('Wall', unseen(), 8, { collider: 'box' });
add('ClickHelper', unseen(), 12);
add('Collected', new THREE.MeshStandardMaterial(), 16).visible = false;
const otherLevel = new THREE.Group(); otherLevel.visible = false; scene.add(otherLevel);
add('Other_Trigger', unseen(), 0, {}, otherLevel);
const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial(), 3);
posts.name = 'Posts';
for (let i = 0; i < 3; i++) posts.setMatrixAt(i, new THREE.Matrix4().makeTranslation(i * 2 - 8, 0, 6));
scene.add(posts);
renderer.setAnimationLoop(() => renderer.render(scene, camera));
</script>`;

test('zones nobody sees keep their place, click helpers and hidden levels do not become walls', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2u-colliders-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'index.html'), PAGE);
  const out = path.join(process.env.T2U_KEEP || dir, 'zones.t2u');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'three2unity.js'), 'export', dir, '--out', out, '--folder', '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 300000 });
  assert.equal(r.status, 0, r.stderr);
  const { colliders } = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  const placed = Object.fromEntries(colliders.filter((c) => c.position).map((c) => [c.name, c]));
  assert.deepEqual(Object.keys(placed).sort(), ['Door_Trigger', 'Exit', 'Wall']);
  assert.deepEqual([placed.Door_Trigger.isTrigger, placed.Exit.isTrigger, placed.Wall.isTrigger], [true, true, false]);
  const exit = placed.Exit;
  const expected = [5 + 4 * Math.cos(0.7), 1, -3 - 4 * Math.sin(0.7)];
  exit.position.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 1e-4, `${exit.position} instead of ${expected}`));
  exit.scale.forEach((v, i) => assert.ok(Math.abs(v - [1, 2, 1.5][i]) < 1e-4));
  assert.ok(!colliders.some((c) => c.name === 'Collected' || c.name === 'Other_Trigger'));
});
