import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng } from '../src/qa/visual-scanner.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const START = `<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
<script type="module">
import * as THREE from 'three';
const renderer = new THREE.WebGLRenderer();
renderer.setSize(innerWidth, innerHeight);
document.body.append(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x4060a0);
const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 500);
camera.position.set(0, 8, 24);
camera.lookAt(0, 1, 0);
scene.add(camera);
const plain = (color, more) => new THREE.MeshBasicMaterial({ color, ...more });
const put = (name, o, y = 0) => { o.name = name; o.position.y = y; scene.add(o); return o; };
put('Ground', new THREE.Mesh(new THREE.PlaneGeometry(40, 40).rotateX(-Math.PI / 2), plain(0x808080)));
for (let i = 0; i < 12; i++) put('Post' + i, new THREE.Mesh(new THREE.BoxGeometry(0.5, 2, 0.5), plain(0x303030)), 1).position.set(i * 3 - 16, 1, (i % 3) * 6 - 8);
`;

const RUNNING = `${START}
const see = { transparent: true, depthWrite: false };
const spread = (mesh, y) => { for (let i = 0; i < mesh.count; i++) mesh.setMatrixAt(i, new THREE.Matrix4().setPosition(i - 4, y, 4)); return mesh; };
const sparks = put('Sparks', spread(new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), plain(0xff00ff, see), 8), 3));
const clouds = put('Clouds', spread(new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), plain(0xffffff, see), 8), 9));
const grass = put('Blades', spread(new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), plain(0x20a020), 8), 0.5));
const sea = put('Swell', new THREE.Mesh(new THREE.PlaneGeometry(10, 10, 8, 8).rotateX(-Math.PI / 2), plain(0x2060c0, { ...see, opacity: 0.7 })), 0.2);
const told = { cameraPos: { value: new THREE.Vector3() }, toWorld: { value: new THREE.Matrix4() } };
put('Beacon', new THREE.Mesh(new THREE.BoxGeometry(400, 1, 400), new THREE.ShaderMaterial({ uniforms: told, side: THREE.DoubleSide,
  vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'uniform vec3 cameraPos; uniform mat4 toWorld; void main() { gl_FragColor = distance(cameraPos, cameraPosition) < 0.1 && distance(toWorld[3].xyz, cameraPosition) < 0.1 ? vec4(1.0, 1.0, 0.0, 1.0) : vec4(1.0, 0.0, 0.0, 1.0); }' })), -30);
const hud = new THREE.Scene();
for (const x of [-0.8, 0.8]) { const m = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.3), plain(0x00ff00)); m.position.x = x; hud.add(m); }
const flat = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
renderer.autoClear = false;
// A pass after the scene, that starts from the camera's position as light shafts do. The game must find it where it left it
const pass = new THREE.Scene();
const patch = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.2), plain(0xffff00, { depthTest: false }));
patch.position.set(-0.8, 0.8, 0);
pass.add(patch);
const start = camera.position.clone();
let n = 0, moved = false;
renderer.setAnimationLoop(() => {
  n++;
  if (n === 1) told.cameraPos.value = camera.position;
  for (const m of [sparks, clouds, grass]) m.instanceMatrix.needsUpdate = true;
  grass.count = 6 + (n % 3);
  sea.geometry.attributes.position.needsUpdate = true;
  moved ||= camera.position.distanceTo(start) > 0.01;
  told.toWorld.value.copy(camera.matrixWorld);
  renderer.clear();
  renderer.render(scene, camera);
  const there = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld).distanceTo(camera.position) < 0.01;
  patch.material.color.set(there && !moved ? 0xffff00 : 0xff0000);
  renderer.render(pass, flat);
  renderer.clearDepth();
  renderer.render(hud, flat);
});
</script>`;

// Draws every spell once so that it is ready, then waits for a click
const STOPPED = `${START}
const ball = put('Fireball', new THREE.Mesh(new THREE.SphereGeometry(2), plain(0xff00ff, { transparent: true })), 3);
put('Glass', new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), plain(0x80c0ff, { transparent: true, opacity: 0.5 })), 1);
ball.visible = false;
renderer.render(scene, camera);
await new Promise((r) => setTimeout(r, 50));
ball.visible = true;
renderer.render(scene, camera);
</script>`;

function exportPage(t, html, beacon) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2u-tour-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const page = path.join(dir, 'index.html');
  const out = path.join(dir, 'map.t2u');
  fs.writeFileSync(page, html);
  const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'bin/three2unity.js'), 'export', page, '--out', out, '--folder'], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 300000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const tour = JSON.parse(fs.readFileSync(path.join(out, 'tour/tour.json'), 'utf8'));
  assert.equal(tour.views.length, 21);
  for (const v of tour.views) assert.ok(v.position.every(Number.isFinite) && v.position[1] > 0.5, `${v.name} is above the ground`);
  if (beacon) {
    let red = 0, yellow = 0;
    for (const v of tour.views) {
      const { data } = decodePng(fs.readFileSync(path.join(out, 'tour', v.name)));
      for (let i = 0; i < data.length; i += 4) if (data[i] > 250 && data[i + 2] < 5) data[i + 1] > 250 ? yellow++ : data[i + 1] < 5 && red++;
    }
    beacon(red, yellow);
  }
  const { data, width, height } = decodePng(fs.readFileSync(path.join(out, 'tour/view_00.png')));
  const count = (is) => { let k = 0; for (let i = 0; i < width * height; i++) if (is(data[i * 4], data[i * 4 + 1], data[i * 4 + 2])) k++; return k; };
  assert.ok(count((r1, g, b) => Math.abs(r1 - 128) < 6 && Math.abs(g - 128) < 6 && Math.abs(b - 128) < 6) > 1000, 'the ground is in the picture');
  assert.equal(count((r1, g, b) => r1 > 200 && g < 60 && b > 200), 0, 'effects are left out of the reference');
  assert.equal(count((r1, g, b) => r1 < 60 && g > 200 && b < 60), 0, 'so is what is drawn over the world');
  return JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
}

test('particles moved by JavaScript are effects; clouds, water and culled grass are not', (t) => {
  const { effects, colliders } = exportPage(t, RUNNING, (red, yellow) => {
    assert.equal(red, 0, 'shaders and passes told where the camera is follow the drone');
    assert.ok(yellow > 1000);
  });
  assert.deepEqual(effects.map((e) => e.name.replace(/_T2U_Effect\d+$/, '')), ['Sparks']);
  assert.ok(!colliders.some((c) => c.name.startsWith('Sparks')));
});

test('a spell left on by a page that stopped drawing is an effect', (t) => {
  assert.deepEqual(exportPage(t, STOPPED).effects.map((e) => e.name), ['Fireball']);
});
