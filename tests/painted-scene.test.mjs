import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Starts late, draws to a texture, grades it in a shader of its own, raises its ground on the GPU
const PAGE = `<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
<script type="module">
import * as THREE from 'three';
const renderer = new THREE.WebGLRenderer();
renderer.setSize(innerWidth, innerHeight);
renderer.setClearColor(0x6fa8dc, 1);
renderer.shadowMap.enabled = true;
document.body.append(renderer.domElement);
await new Promise((r) => setTimeout(r, 1500));

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 500);
camera.name = 'Late';
camera.position.set(3, 9, 22);
camera.lookAt(0, 2, 0);
const sun = new THREE.DirectionalLight(0xffffff, 3);
sun.position.set(-20, 30, 12);
sun.castShadow = true;
scene.add(sun);

function add(name, geometry, vertex, project) {
  const mat = new THREE.MeshLambertMaterial();
  mat.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\\n' + vertex);
    if (project) s.vertexShader = s.vertexShader.replace('#include <project_vertex>', project);
    s.uniforms.uNow = { value: 0 };
    s.fragmentShader = 'uniform float uNow;'
      + 'float f(vec2 p) { return fract(sin(p.x * 0.01 + p.y * 0.0137) * 128.0); }'
      + 'float live(vec2 p) { return fract(sin(p.x * uNow) * 128.0); }\\n' + s.fragmentShader
      .replace('#include <normal_fragment_maps>', 'normal = directionalLights[0].direction;')
      .replace('#include <opaque_fragment>', 'if (gl_FragCoord.x < 0.0) discard; gl_FragColor = vec4(vec3(outgoingLight.g + 0.001 * f(floor(gl_FragCoord.xy * 0.1)) * live(vec2(1.0))), 1.0);');
  };
  mat.customProgramCacheKey = () => name;
  const mesh = new THREE.Mesh(geometry, mat);
  mesh.name = name;
  scene.add(mesh);
  return mesh;
}
add('Ground', new THREE.PlaneGeometry(40, 40, 20, 20).rotateX(-Math.PI / 2), 'transformed.y += 1.6 * sin(position.x * 0.35);');
const roof = add('Roof', new THREE.BoxGeometry(8, 0.3, 8), 'transformed.y += 6.0;');
roof.castShadow = true;
roof.customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
add('Board', new THREE.PlaneGeometry(4, 4), '',
  'vec4 mvPosition = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0); mvPosition.xy += position.xy; gl_Position = projectionMatrix * mvPosition;');

const target = new THREE.WebGLRenderTarget(innerWidth, innerHeight, { type: THREE.HalfFloatType });
const grade = new THREE.ShaderMaterial({
  depthTest: false,
  uniforms: { tScene: { value: target.texture } },
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
  fragmentShader: 'uniform sampler2D tScene; varying vec2 vUv; void main() { vec3 c = texture2D(tScene, vUv).rgb; gl_FragColor = vec4(sqrt(c / (1.0 + c)) * vec3(1.0, 1.0, 0.5), 1.0); }',
});
const stage = new THREE.Scene();
stage.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), grade));
const flat = new THREE.Camera();
renderer.setAnimationLoop(() => {
  renderer.setRenderTarget(target);
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  renderer.render(stage, flat);
});
</script>`;

test('late start, own grading pass, GPU relief and custom shadows reach the bundle', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2u-painted-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const page = path.join(dir, 'index.html');
  const out = path.join(dir, 'painted.t2u');
  fs.writeFileSync(page, PAGE);
  for (const args of [['export', page, '--out', out, '--folder'], ['verify', out]]) {
    const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'bin/three2unity.js'), ...args], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 300000 });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));

  assert.equal(manifest.cameras[0].name, 'Late');
  assert.ok(!manifest.warnings.some((w) => w.includes('still changing')), 'the fullscreen pass must not look like a scene still loading');
  assert.equal(manifest.environment.background.type, 'Color');

  const { size, scale, values } = manifest.renderer.displayLut;
  assert.equal(values.length, size ** 3 * 3);
  const toLinear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const graded = (step) => { const c = toLinear(step / (size - 1)) * scale; return 255 * Math.sqrt(c / (1 + c)); };
  const [red, green, blue] = [12, 5, 9];
  const at = ((blue * size + green) * size + red) * 3;
  [graded(red), graded(green), graded(blue) / 2].forEach((want, c) => assert.ok(Math.abs(values[at + c] - want) <= 2, `channel ${c}: ${values[at + c]}, not ${want}`));

  const collider = (name) => manifest.colliders.find((c) => c.name === name);
  const bytes = fs.readFileSync(path.join(out, collider('Ground').positionsFile));
  assert.equal(bytes.length, 21 * 21 * 12);
  for (let i = 0; i < 21 * 21; i++) {
    assert.ok(Math.abs(bytes.readFloatLE(i * 12 + 4) - 1.6 * Math.sin(bytes.readFloatLE(i * 12) * 0.35)) < 1e-3);
  }
  assert.equal(collider('Board')?.positionsFile, undefined, 'a billboard follows the camera');

  // sin() is not the same on every GPU: whole cells of a hash come from the page's own
  const tables = manifest.textures.filter((x) => x.name === 'hash_f');
  assert.equal(tables.length, 1, 'materials share the table');
  assert.ok(!manifest.textures.some((x) => x.name === 'hash_live'), 'a hash that reads a uniform changes over time');
  // Vulkan lets sin() be off by 2^-11, and the hash multiplies it by 128. The next cell is 0.25 away
  const cells = fs.readFileSync(path.join(out, tables[0].file));
  for (const [x, y] of [[0, 0], [7, -3], [-128, 127], [90, 41]]) {
    const v = Math.sin(x * 0.01 + y * 0.0137) * 128;
    const off = Math.abs(cells.readFloatLE(((y + 128) * 256 + x + 128) * 16) - (v - Math.floor(v)));
    assert.ok(Math.min(off, 1 - off) < 128 / 2048, `cell ${x},${y} is off by ${off}`);
  }

  // The page writes its own colour in place of three.js's last line: nothing may paint over it
  for (const s of manifest.shaders.filter((x) => /outgoingLight\.g/.test(fs.readFileSync(path.join(out, x.fragmentFile), 'utf8')))) {
    const glsl = fs.readFileSync(path.join(out, s.fragmentFile), 'utf8');
    assert.equal(glsl.match(/gl_FragColor\s*=/g).length, 1, `${s.name} writes its colour twice`);
  }

  assert.deepEqual(manifest.noShadowCast.sort(), ['Board', 'Ground']);
  const moved = manifest.shaders.filter((s) => s.displacedShadow);
  assert.equal(moved.length, 1);
  const hlsl = fs.readFileSync(path.join(out, moved[0].unityShaderFile), 'utf8');
  const shadow = hlsl.slice(hlsl.indexOf('Name "ShadowCaster"'));
  assert.match(shadow, /Varyings output = vert\(input\);/);
  assert.match(shadow, /frag\(input[^)]*\);\s*return 0;/, 'discards cut the shadow too');
  assert.match(hlsl, /LOAD_TEXTURE2D_LOD\(_t2uHashTable0,/);
  assert.match(hlsl, /_t2u_nW = T2U_FLIP_X\(_t2u_ml\.direction\)/);
});
