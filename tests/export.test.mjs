import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import zlib from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findLocalFxc } from '../src/qa/watchdog.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(REPO_ROOT, 'bin', 'three2unity.js');

function run(args, cwd = REPO_ROOT) {
  const r = spawnSync(process.execPath, [CLI, ...args, ...(args[0] === 'export' ? ['--folder'] : []), '--json'], { cwd, encoding: 'utf8', timeout: 300000 });
  return { code: r.status, json: r.stdout.trim() ? JSON.parse(r.stdout) : null, stderr: r.stderr };
}

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2u-export-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('coastal-town exports to a complete bundle that verify accepts', (t) => {
  const out = path.join(tmp(t), 'coastal.t2u');
  const exported = run(['export', 'examples/coastal-town/index.html', '--out', out]);
  assert.equal(exported.code, 0, exported.stderr);
  assert.equal(exported.json.ok, true);
  assert.deepEqual(exported.json.shaders.failed, []);

  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  assert.ok(manifest.shaders.length > 0);
  // Neither shader includes <tonemapping_fragment>, so three.js shows them without ACES (exposure 1.1 / 0.6)
  for (const sh of manifest.shaders.filter((x) => x.type === 'ShaderMaterial')) {
    assert.equal(sh.displayReferred, true);
    assert.ok(Math.abs(sh.untonemapExposure - 1.1 / 0.6) < 1e-6);
  }
  assert.equal(manifest.renderer.legacyLights, false);
  const glb = fs.readFileSync(path.join(out, 'scene.glb'));
  const gltf = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
  const names = new Set(manifest.materials.map((m) => m.name));
  for (const m of gltf.materials) assert.ok(names.has(m.name), `glTF material '${m.name}' is not in the manifest`);
  for (const sh of manifest.shaders) {
    const src = fs.readFileSync(path.join(out, sh.unityShaderFile), 'utf8');
    assert.match(src, /Shader\s+"Three2Unity\//);
    assert.doesNotMatch(src, /\bgl_FragColor\b/);
  }
  const verified = run(['verify', out]);
  assert.equal(verified.code, 0, JSON.stringify(verified.json));
  assert.equal(verified.json.shadersCompiled, Boolean(findLocalFxc()));
});

test('export fails loudly when a shader cannot compile in Unity', { skip: !findLocalFxc() && 'no FXC on this machine' }, (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
<script type="module">
import * as THREE from 'three';
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), renderer = new THREE.WebGLRenderer();
camera.position.z = 3;
document.body.append(renderer.domElement);
const mat = new THREE.ShaderMaterial({ name: 'NeedsThreeLights', lights: true, uniforms: THREE.UniformsUtils.clone(THREE.UniformsLib.lights),
  vertexShader: 'void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: '#include <common>\\n#include <lights_pars_begin>\\nvoid main(){ gl_FragColor = vec4(directionalLights[0].color, 1.0); }' });
scene.add(new THREE.Mesh(new THREE.BoxGeometry(), mat), new THREE.DirectionalLight());
renderer.setAnimationLoop(() => renderer.render(scene, camera));
</script>`);
  const out = path.join(dir, 'broken.t2u');
  const { code, json, stderr } = run(['export', path.join(dir, 'index.html'), '--out', out]);
  assert.equal(code, 1, stderr);
  assert.equal(json.ok, false);
  assert.equal(json.shaders.failed[0].material, 'NeedsThreeLights');
  assert.ok(json.shaders.failed[0].notes.some((n) => n.startsWith('CHUNK_IGNORED')));
  assert.ok(fs.existsSync(path.join(out, 'manifest.json')));
});

test('an environment room is baked to an HDR image and never exported in place of the scene', (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js","three/addons/":"/node_modules/three/examples/jsm/"}}</script>
<script type="module">
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), renderer = new THREE.WebGLRenderer();
camera.position.z = 3;
document.body.append(renderer.domElement);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment()).texture;
scene.add(new THREE.Mesh(new THREE.SphereGeometry(), new THREE.MeshStandardMaterial()));
renderer.setAnimationLoop(() => renderer.render(scene, camera));
</script>`);
  const out = path.join(dir, 'room.t2u');
  assert.equal(run(['export', path.join(dir, 'index.html'), '--out', out]).code, 0);
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  assert.equal(manifest.stats.meshCount, 1);
  assert.equal(manifest.environment.envUnreadable, false);
  const env = manifest.textures.find((x) => x.id === manifest.environment.envMapTextureId);
  assert.equal(env.sourceType, 'HdrEquirect');
  assert.ok(fs.existsSync(path.join(out, env.file)));
});

test('old three.js apps: linear output, uv2, cascaded suns, minimap camera and NaN objects', (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
<script type="module">
import * as THREE from 'three';
const canvas = document.createElement('canvas');
const scene = new THREE.Scene(), renderer = new THREE.WebGLRenderer({ canvas, context: canvas.getContext('webgl2', { alpha: false }) });
document.body.append(canvas);
Object.defineProperty(renderer, 'outputColorSpace', { value: undefined });
renderer.getClearAlpha = () => 0;
renderer.outputEncoding = 3000;
const mapCam = new THREE.OrthographicCamera(-5, 5, 5, -5), camera = new THREE.PerspectiveCamera();
mapCam.name = 'Minimap'; camera.name = 'Player';
mapCam.position.y = 9; camera.position.z = 5;
scene.add(mapCam, camera);
const ao = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
ao.needsUpdate = true;
const g = new THREE.BoxGeometry();
g.setAttribute('uv2', g.attributes.uv.clone());
const mat = new THREE.MeshStandardMaterial({ aoMap: ao, defines: { STANDARD: '', CSM_CASCADES: 3 } });
scene.add(new THREE.Mesh(g, mat));
for (let i = 1; i <= 3; i++) {
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.position.set(i, 2 * i, 0);
  scene.add(sun);
}
const lost = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
lost.name = 'Lost';
lost.position.x = NaN;
scene.add(lost);
const map = new THREE.WebGLRenderTarget(64, 64);
renderer.setAnimationLoop(() => {
  ao.channel = undefined;
  renderer.setRenderTarget(null);
  renderer.render(scene, camera);
  renderer.setRenderTarget(map);
  renderer.render(scene, mapCam);
});
</script>`);
  const out = path.join(dir, 'old.t2u');
  assert.equal(run(['export', path.join(dir, 'index.html'), '--out', out]).code, 0);
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  assert.equal(manifest.renderer.outputColorSpace, 'srgb-linear');
  assert.deepEqual(manifest.environment.background, { type: 'Color', color: [0, 0, 0] });
  assert.equal(manifest.cameras[0].name, 'Player');
  assert.equal(manifest.lights.length, 1);
  assert.equal(manifest.stats.meshCount, 1);
  const glb = fs.readFileSync(path.join(out, 'scene.glb'));
  const gltf = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)));
  assert.ok(!gltf.nodes.some((n) => n.name === 'Lost'));
  assert.equal(gltf.materials[0].occlusionTexture.texCoord, 1);
});

test('a page bundling a newer three.js gives its environment, and code behind an unset #ifdef is no error', (t) => {
  const dir = tmp(t), build = path.join(REPO_ROOT, 'node_modules/three/build');
  const newer = (file, from, to) => {
    const src = fs.readFileSync(path.join(build, file), 'utf8');
    assert.ok(src.includes(from));
    fs.writeFileSync(path.join(dir, file), src.replace(from, to));
  };
  newer('three.core.js', '\tdeterminant() {\n\n\t\tconst te = this.elements;\n\n\t\tconst n11 = te[ 0 ], n12 = te[ 4 ], n13', '\tdeterminantAffine() { return this.determinant(); }\n\tdeterminant() {\n\n\t\tconst te = this.elements;\n\n\t\tconst n11 = te[ 0 ], n12 = te[ 4 ], n13');
  newer('three.module.js', 'object.matrixWorld.determinant()', 'object.matrixWorld.determinantAffine()');
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><script type="module">
import * as THREE from './three.module.js';
const scene = new THREE.Scene(), renderer = new THREE.WebGLRenderer(), camera = new THREE.PerspectiveCamera();
document.body.append(renderer.domElement);
camera.position.z = 5;
const room = new THREE.Scene();
room.background = new THREE.Color(0.2, 0.4, 0.9);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(room).texture;
const wall = new THREE.MeshStandardMaterial();
wall.onBeforeCompile = (s) => {
  s.fragmentShader = s.fragmentShader
    .replace('#include <common>', '#include <common>\\n#ifdef USE_BRICKS\\nuniform sampler2D tBricks;\\n#endif')
    .replace('#include <color_fragment>', '#include <color_fragment>\\n#ifdef USE_BRICKS\\ndiffuseColor.rgb = texture2D(tBricks, vec2(0.5)).rgb;\\n#endif\\ndiffuseColor.g *= 0.5;');
};
scene.add(new THREE.Mesh(new THREE.BoxGeometry(), wall));
renderer.setAnimationLoop(() => renderer.render(scene, camera));
</script>`);
  const out = path.join(dir, 'newer.t2u');
  const { code, json } = run(['export', path.join(dir, 'index.html'), '--out', out]);
  assert.equal(code, 0, JSON.stringify(json));
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  assert.ok(manifest.textures.some((x) => x.sourceType === 'HdrEquirect'), JSON.stringify(manifest.warnings));
});

test('composer passes after the scene are followed, and a per-triangle seed is not interpolated', (t) => {
  const page = (passes) => `<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js","jsm/":"/node_modules/three/examples/jsm/"}}</script>
<script type="module">
import * as THREE from 'three';
import { EffectComposer } from 'jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'jsm/postprocessing/OutputPass.js';
const scene = new THREE.Scene(), renderer = new THREE.WebGLRenderer(), camera = new THREE.PerspectiveCamera();
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.append(renderer.domElement);
camera.position.z = 5;
const g = new THREE.BoxGeometry().toNonIndexed();
g.setAttribute('aSeed', new THREE.BufferAttribute(Float32Array.from({ length: 36 }, (_, i) => Math.floor(i / 6) * 0.137), 1));
g.setAttribute('aHeat', new THREE.BufferAttribute(Float32Array.from({ length: 36 }, (_, i) => i), 1));
scene.add(new THREE.Mesh(g, new THREE.ShaderMaterial({
  vertexShader: 'attribute float aSeed, aHeat; varying float vSeed, vHeat; void main() { vSeed = aSeed; vHeat = aHeat; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'varying float vSeed, vHeat; void main() { gl_FragColor = vec4(vec3(fract(sin(vSeed * 91.7) * 43758.5)), 1.0) + vHeat * 0.001; }' })));
const vertexShader = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const shader = (line) => new ShaderPass({ uniforms: { tDiffuse: { value: null } }, vertexShader, fragmentShader: 'uniform sampler2D tDiffuse; varying vec2 vUv; void main() { vec3 c = texture2D(tDiffuse, vUv).rgb; ' + line + ' gl_FragColor = vec4(c, 1.0); }' });
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
${passes}
renderer.setAnimationLoop(() => composer.render());
</script>`;
  const dir = tmp(t);
  const read = (name, passes) => {
    fs.mkdirSync(path.join(dir, name));
    fs.writeFileSync(path.join(dir, name, 'index.html'), page(passes));
    const out = path.join(dir, `${name}.t2u`);
    assert.equal(run(['export', path.join(dir, name, 'index.html'), '--out', out]).code, 0);
    const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
    return { manifest, shader: fs.readFileSync(path.join(out, manifest.shaders[0].unityShaderFile), 'utf8') };
  };

  // Two plain copies and no OutputPass: the page shows its linear values
  const raw = read('raw', "composer.addPass(shader('')); composer.addPass(shader(''));");
  assert.equal(raw.manifest.renderer.displayLut, null);
  assert.equal(raw.manifest.renderer.outputColorSpace, 'srgb-linear');
  assert.match(raw.shader, /nointerpolation float vSeed/);
  assert.doesNotMatch(raw.shader, /nointerpolation float vHeat/);

  // A grade after the tone mapping, with a glow on the left of the screen
  const { renderer } = read('graded', "composer.addPass(new OutputPass()); composer.addPass(shader('c = c.bgr + vec3(0.0, step(vUv.x, 0.6) * 0.3, 0.0);'));").manifest;
  const { size, values } = renderer.displayLut;
  assert.equal(renderer.toneMapping, 'None');
  assert.ok(Math.max(...values.slice(0, 3)) < 4, 'the glow is not in the table');
  const red = values.slice((size - 1) * 3, size * 3);
  assert.ok(red[2] > 240 && red[2] > red[0] + 40, `red became ${red}`);
});

test('scan with nothing to compare is a failure and leaves no folder behind', (t) => {
  const dir = tmp(t);
  const { code } = run(['scan', 'missing-map'], dir);
  assert.equal(code, 1);
  assert.deepEqual(fs.readdirSync(dir), []);

  fs.mkdirSync(path.join(dir, 'image-reference/empty/threejs'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'image-reference/empty/unity'), { recursive: true });
  assert.equal(run(['scan', 'empty'], dir).code, 1);
});

test('patched materials keep their texture, a fixed sky stays put and dark edges are measured', (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
<script type="module">
import * as THREE from 'three';
const scene = new THREE.Scene(), renderer = new THREE.WebGLRenderer();
renderer.setSize(innerWidth, innerHeight);
document.body.append(renderer.domElement);
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 500);
camera.position.set(30, 5, 40);
const leaf = new THREE.DataTexture(new Uint8Array([40, 200, 90, 255]), 1, 1);
leaf.repeat.set(2, 3);
scene.fog = new THREE.Fog('white', 1, 300);
leaf.needsUpdate = true;
const mat = new THREE.MeshStandardMaterial({ map: leaf, alphaTest: 0.5 });
mat.name = 'Swaying';
mat.onBeforeCompile = (s) => { s.vertexShader = s.vertexShader.replace('#include <begin_vertex>', 'vec3 transformed = position + vec3(0.0, sin(position.x), 0.0);'); };
scene.add(new THREE.Mesh(new THREE.PlaneGeometry(20, 20, 4, 4), mat));
const dome = (name, follows, place = 'viewMatrix * modelMatrix') => {
  const m = new THREE.ShaderMaterial({ name, side: THREE.BackSide, depthWrite: false,
    vertexShader: 'varying vec3 vW; void main() { vW = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * ' + place + ' * vec4(position, 1.0); }',
    fragmentShader: 'varying vec3 vW; void main() { gl_FragColor = vec4(normalize(vW) * 0.5 + 0.5, 1.0); }' });
  const o = new THREE.Mesh(new THREE.SphereGeometry(300, 8, 6), m);
  if (follows) o.position.copy(camera.position);
  scene.add(o);
  return o;
};
dome('WorldSky', false);
dome('CameraSky', true);
dome('ShaderSky', false, 'mat4(mat3(viewMatrix))');
dome('HookSky', false).onBeforeRender = function (r, s, c) { this.matrixWorld.copyPosition(c.matrixWorld); };
const target = new THREE.WebGLRenderTarget(innerWidth, innerHeight, { type: THREE.HalfFloatType });
const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: { tScene: { value: target.texture } }, depthTest: false,
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
  fragmentShader: 'uniform sampler2D tScene; varying vec2 vUv; void main() { vec3 c = texture2D(tScene, vUv).rgb; vec2 d = vUv - 0.5; c *= 1.0 - 0.8 * dot(d, d); gl_FragColor = vec4(pow(c / (c + 0.5), vec3(0.6)), 1.0); }' }));
const last = new THREE.Scene();
last.add(quad);
const flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
renderer.setAnimationLoop(() => {
  renderer.setRenderTarget(target);
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  renderer.render(last, flat);
});
</script>`);
  const out = path.join(dir, 'map.t2u');
  assert.equal(run(['export', path.join(dir, 'index.html'), '--out', out]).code, 0);
  const { shaders, renderer } = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  const by = (name) => shaders.find((s) => s.name === name);
  assert.deepEqual(by('Swaying').uniforms.t2u_mapAxes.value, [2, 0, 0, 3]);
  const hlsl = (name) => fs.readFileSync(path.join(out, by(name).unityShaderFile), 'utf8');
  assert.match(hlsl('Swaying'), /diffuseColor \*= SAMPLE_TEXTURE2D\(_t2u_map/);
  assert.match(hlsl('Swaying'), /t2u_sceneFog\(input\._t2u_worldPos, outgoingLight\)/);
  assert.doesNotMatch(hlsl('WorldSky'), /t2u_sceneFog/);
  assert.match(hlsl('Swaying'), /if \(diffuseColor\.a < 0\.5000\)/);
  assert.equal(by('WorldSky').fixedSky, true);
  for (const name of ['CameraSky', 'ShaderSky', 'HookSky']) assert.ok(!by(name).fixedSky, name);
  assert.match(hlsl('WorldSky'), /UNITY_RAW_FAR_CLIP_VALUE/);
  assert.doesNotMatch(hlsl('WorldSky'), /_WorldSpaceCameraPos \+/);
  assert.match(hlsl('CameraSky'), /_WorldSpaceCameraPos \+/);
  const { intensity, smoothness, rounded } = renderer.vignette;
  assert.equal(rounded, false);
  for (const d2 of [0.0625, 0.25, 0.4]) {
    assert.ok(Math.abs((1 - (3 * intensity) ** 2 * d2) ** (5 * smoothness) - (1 - 0.8 * d2)) < 0.04);
  }
});

test('clips written for their own object move that object, and points draw without vertex colours', (t) => {
  const out = path.join(tmp(t), 'animation.t2u');
  assert.equal(run(['export', 'examples/torture/animation.html', '--out', out]).code, 0);
  const glb = fs.readFileSync(path.join(out, 'scene.glb'));
  const { animations, nodes } = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString());
  const moved = Object.fromEntries(animations.map((a) => [a.name, a.channels.map((c) => `${nodes[c.target.node]?.name}.${c.target.path}`)]));
  assert.deepEqual(moved.SignSteps, ['SteppedSign.rotation']);
  assert.deepEqual(moved.StoneBreath, ['ScaledStone.scale']);
  assert.deepEqual(moved.FlagWave, ['MorphFlag.weights']);
  assert.deepEqual(moved.CraneWork, ['Crane_Arm.rotation', 'Crane_Hook.translation']);

  const day = run(['export', 'examples/torture/light-day.html', '--out', path.join(tmp(t), 'day.t2u')]);
  assert.equal(day.code, 0);
  assert.doesNotMatch(JSON.stringify(day), /Shader Error/);
});

test('hidden lamps, turned skies, back sides, smooth clips and Neutral tone mapping', (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
<script type="module">
import * as THREE from 'three';
const renderer = new THREE.WebGLRenderer();
renderer.toneMapping = THREE.NeutralToneMapping;
document.body.append(renderer.domElement);
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
camera.position.z = 8;
scene.fog = new THREE.Fog(0x8899aa, 2, 40);
const faces = ['#f00', '#0f0', '#00f', '#ff0', '#0ff', '#f0f'].map((c) => {
  const f = Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
  const g = f.getContext('2d'); g.fillStyle = c; g.fillRect(0, 0, 256, 256);
  return f;
});
const cube = new THREE.CubeTexture(faces);
cube.colorSpace = THREE.SRGBColorSpace;
cube.needsUpdate = true;
scene.background = scene.environment = cube;
scene.environmentRotation.y = Math.PI / 2;
const off = new THREE.PointLight(0xffffff, 5); off.name = 'Off'; off.visible = false;
const group = new THREE.Group(); group.visible = false;
const inside = new THREE.PointLight(0xffffff, 5); inside.name = 'InHiddenGroup'; group.add(inside);
const panel = new THREE.RectAreaLight(0xffffff, 3, 2, 4); panel.name = 'Panel';
scene.add(off, group, panel, new THREE.DirectionalLight());
const back = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshStandardMaterial({ side: THREE.BackSide, name: 'Inside' })); back.name = 'BackOnly';
const foggy = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.ShaderMaterial({ name: 'Foggy', fog: true, uniforms: THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
  vertexShader: '#include <fog_pars_vertex>\\nvoid main(){ vec4 mvPosition = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mvPosition;\\n#include <fog_vertex>\\n}',
  fragmentShader: '#include <fog_pars_fragment>\\nvoid main(){ gl_FragColor = vec4(0.5);\\n#include <tonemapping_fragment>\\n#include <colorspace_fragment>\\n#include <fog_fragment>\\n}' }));
const mover = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()); mover.name = 'Mover';
scene.add(back, foggy, mover);
const track = new THREE.VectorKeyframeTrack('Mover.position', [0, 1, 2], [0, 0, 0, 0, 3, 0, 0, 0, 0], THREE.InterpolateSmooth);
const mixer = new THREE.AnimationMixer(scene);
scene.animations = [new THREE.AnimationClip('Bob', 2, [track])];
mixer.clipAction(scene.animations[0]).play();
renderer.setAnimationLoop(() => { mixer.update(0.01); renderer.render(scene, camera); });
</script>`);
  const out = path.join(dir, 'out.t2u');
  const { code, stderr } = run(['export', path.join(dir, 'index.html'), '--out', out]);
  assert.equal(code, 0, stderr);
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.lights.map((l) => l.type).sort(), ['DirectionalLight', 'RectAreaLight']);
  const panel = manifest.lights.find((l) => l.type === 'RectAreaLight');
  assert.deepEqual([panel.width, panel.height], [2, 4]);

  const { envTurn, envIrradiance } = manifest.environment;
  assert.equal(envTurn.length, 9);
  assert.ok(Math.abs(envTurn[0]) < 1e-6 && Math.abs(Math.abs(envTurn[2]) - 1) < 1e-6, String(envTurn));
  // The faces above and below have different colours
  assert.equal(envIrradiance.length, 9);
  assert.notDeepEqual(envIrradiance.slice(0, 3).map((v) => v > 0.3), envIrradiance.slice(6).map((v) => v > 0.3));

  assert.equal(manifest.renderer.toneMapping, 'None');
  assert.equal(manifest.renderer.displayLut.size, 33);

  const glb = fs.readFileSync(path.join(out, 'scene.glb'));
  const gltf = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
  assert.ok(gltf.nodes.some((n) => n.name === 'BackOnly' && n.mesh !== undefined));
  const sampler = gltf.animations[0].samplers[0];
  assert.notEqual(sampler.interpolation, 'STEP');
  assert.ok(gltf.accessors[sampler.input].count > 20, 'a smooth track keeps its curve');

  const fog = manifest.shaders.find((s) => s.name === 'Foggy');
  assert.match(fs.readFileSync(path.join(out, fog.unityShaderFile), 'utf8'), /t2u_sceneFog\(/);
});

test('vertex attributes of instanced meshes, defaults of missing ones and see-through render targets', (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
<script type="module">
import * as THREE from 'three';
const renderer = new THREE.WebGLRenderer({ alpha: true });
document.body.style.background = '#204060';
document.body.append(renderer.domElement);
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
camera.position.z = 8;
const target = new THREE.WebGLRenderTarget(16, 16);
renderer.setRenderTarget(target); renderer.setClearColor(0x336699, 0.5); renderer.clear(); renderer.setRenderTarget(null);
const material = new THREE.ShaderMaterial({ name: 'Walls', uniforms: { seen: { value: target.texture } },
  vertexShader: 'attribute vec4 bay, coat; attribute float cell; varying vec4 v; void main(){ v = bay * coat + cell; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }',
  fragmentShader: 'uniform sampler2D seen; varying vec4 v; void main(){ gl_FragColor = v + texture2D(seen, vec2(0.5)); }' });
material.defaultAttributeValues.coat = [1, 1, 1, 0];
const box = new THREE.BoxGeometry();
box.setAttribute('bay', new THREE.BufferAttribute(new Float32Array(96).fill(0.5), 4));
box.setAttribute('cell', new THREE.BufferAttribute(new Float32Array(24).fill(3), 1));
const towers = new THREE.InstancedMesh(box, material, 3); towers.name = 'Towers';
for (let i = 0; i < 3; i++) towers.setMatrixAt(i, new THREE.Matrix4().makeTranslation(i * 2, 0, 0));
scene.add(towers);
renderer.setAnimationLoop(() => renderer.render(scene, camera));
</script>`);
  const out = path.join(dir, 'out.t2u');
  const { code, stderr } = run(['export', path.join(dir, 'index.html'), '--out', out]);
  assert.equal(code, 0, stderr);
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));

  const entry = manifest.meshAttributes.find((a) => a.prefabMeshFile);
  assert.equal(entry.prefabMeshFile, manifest.instancedMeshes[0].prefabMeshFile);
  assert.deepEqual(entry.channels.map((c) => c.name), ['bay', 'cell']);
  const values = new Float32Array(new Uint8Array(fs.readFileSync(path.join(out, entry.file))).buffer);
  assert.equal(values[0], 0.5);
  assert.equal(values[24 * 4], 3);

  // half #336699 over the page's #204060
  const linear = (v) => ((v / 255 + 0.055) / 1.055) ** 2.4;
  manifest.environment.background.color.forEach((v, i) => assert.ok(Math.abs(v - linear([42, 83, 125][i])) < 0.01, `${v}`));

  assert.deepEqual(manifest.shaders[0].constantAttributes.coat.value, [1, 1, 1, 0]);
  assert.equal(manifest.shaders[0].constantAttributes.bay, undefined);

  const seen = manifest.textures.find((x) => x.width === 16);
  assert.equal(seen.format, 'RGBA32');
  assert.ok(Math.abs(fs.readFileSync(path.join(out, seen.file))[3] - 128) <= 1);
});

test('pictures glTF cannot hold are copied instead of breaking the export, and losses are reported', (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
<script type="module">
import * as THREE from 'three';
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), renderer = new THREE.WebGLRenderer();
camera.position.z = 9;
document.body.append(renderer.domElement);
const add = (name, geometry, material) => {
  const m = new THREE.Mesh(geometry, material);
  m.name = material.name = name;
  scene.add(m);
};
const mirror = new THREE.WebGLRenderTarget(2048, 8);
renderer.setClearColor(0x808080);
renderer.setRenderTarget(mirror);
renderer.clear();
renderer.setRenderTarget(null);
add('Mirror', new THREE.PlaneGeometry(), new THREE.MeshStandardMaterial({ map: mirror.texture }));

const video = document.createElement('video');
add('Screen', new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial({ map: new THREE.VideoTexture(video) }));

const half = new THREE.DataTexture(new Float32Array([0.5, 0.5, 0.5, 1]), 1, 1, THREE.RGBAFormat, THREE.FloatType);
half.needsUpdate = true;
add('Float', new THREE.PlaneGeometry(), new THREE.MeshStandardMaterial({ roughnessMap: half }));

const shared = new THREE.PlaneGeometry(1, 1, 1, 1);
const relief = (v) => {
  const x = new THREE.DataTexture(new Float32Array([v, 0, 0, 1]), 1, 1, THREE.RGBAFormat, THREE.FloatType);
  x.needsUpdate = true;
  return x;
};
add('Low', shared, new THREE.MeshStandardMaterial({ displacementMap: relief(1) }));
add('High', shared, new THREE.MeshStandardMaterial({ displacementMap: relief(2) }));

const painted = new THREE.PlaneGeometry();
painted.setAttribute('color', new THREE.BufferAttribute(new Float32Array(12), 3));
add('Plain', painted, new THREE.MeshStandardMaterial());
add('Painted', painted, new THREE.MeshStandardMaterial({ vertexColors: true }));
add('PaintedByShader', painted, new THREE.ShaderMaterial({ vertexColors: true,
  vertexShader: 'varying vec3 vCol; void main() { vCol = color; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'varying vec3 vCol; void main() { gl_FragColor = vec4(vCol, 1.0); }' }));

const holes = document.createElement('canvas');
holes.width = holes.height = 4;
const alpha = new THREE.CanvasTexture(holes);
alpha.wrapS = alpha.wrapT = THREE.RepeatWrapping;
alpha.repeat.set(5, 5);
add('Fence', new THREE.PlaneGeometry(), new THREE.MeshStandardMaterial({ alphaMap: alpha, alphaTest: 0.5 }));
renderer.setAnimationLoop(() => renderer.render(scene, camera));
</script>`);
  const out = path.join(dir, 'pictures.t2u');
  const { code, json, stderr } = run(['export', path.join(dir, 'index.html'), '--out', out]);
  assert.equal(code, 0, stderr);
  const glb = fs.readFileSync(path.join(out, 'scene.glb'));
  const gltf = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
  const material = (name) => gltf.materials.find((m) => m.name === name);
  const primitive = (name) => gltf.meshes[gltf.nodes.find((n) => n.name === name).mesh].primitives[0];
  assert.ok(material('Mirror').pbrMetallicRoughness.baseColorTexture);
  assert.ok(material('Float').pbrMetallicRoughness.metallicRoughnessTexture);
  const fence = material('Fence').pbrMetallicRoughness.baseColorTexture;
  assert.deepEqual(fence.extensions.KHR_texture_transform.scale, [5, 5]);
  const view = gltf.bufferViews[gltf.images[gltf.textures[fence.index].source].bufferView];
  const png = glb.subarray(28 + glb.readUInt32LE(12)).subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
  const data = [];
  for (let at = 8; at + 12 <= png.length; at += 12 + png.readUInt32BE(at)) {
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  }
  const pixels = zlib.inflateSync(Buffer.concat(data));
  assert.deepEqual([...pixels.subarray(1, 5)], [255, 255, 255, 1], 'holes stay white, for the mipmaps');
  assert.equal(gltf.accessors[primitive('Low').attributes.POSITION].max[2], 1);
  assert.equal(gltf.accessors[primitive('High').attributes.POSITION].max[2], 2);
  assert.equal(primitive('Plain').attributes.COLOR_0, undefined);
  assert.notEqual(primitive('Painted').attributes.COLOR_0, undefined);
  assert.notEqual(primitive('PaintedByShader').attributes.COLOR_0, undefined);
  assert.ok(json.warnings.some((w) => w.includes('Screen')), JSON.stringify(json.warnings));
  assert.match(fs.readFileSync(path.join(out, 'ai-handoff.md'), 'utf8'), /Screen/);
});

test('patched and special materials keep their maps, their placement and their blending', (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
<script type="module">
import * as THREE from 'three';
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), renderer = new THREE.WebGLRenderer();
camera.position.z = 9;
document.body.append(renderer.domElement);
const sun = new THREE.DirectionalLight();
sun.castShadow = renderer.shadowMap.enabled = true;
scene.add(sun);
const tex = (r = 1) => {
  const x = new THREE.DataTexture(new Uint8Array([200, 120, 250, 255]), 1, 1);
  x.repeat.set(r, r);
  x.needsUpdate = true;
  return x;
};
const add = (name, material, geometry = new THREE.PlaneGeometry()) => {
  const m = new THREE.Mesh(geometry, material);
  m.name = material.name = name;
  scene.add(m);
  return m;
};
const patched = (from, to, options = {}) => {
  const m = new THREE.MeshStandardMaterial(options);
  m.onBeforeCompile = (s) => {
    for (const k of ['vertexShader', 'fragmentShader']) s[k] = s[k].replace(from, to);
  };
  return m;
};
add('AtMap', patched('#include <map_fragment>', '#include <map_fragment>\\ndiffuseColor.rgb *= vec3(0.111, 0.5, 0.5);', { map: tex(3) })).receiveShadow = true;
add('AtDither', patched('#include <dithering_fragment>', 'gl_FragColor.rgb *= 0.222;'));
add('AtNormal', patched('#include <beginnormal_vertex>', 'vec3 objectNormal = normalize(normal + vec3(0.333, 0.0, 0.0));'));
add('AtColor', patched('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( diffuse * 0.444, opacity );'));
add('AtDirect', patched('vec3 totalDiffuse = reflectedLight.directDiffuse', 'vec3 totalDiffuse = 0.555 * reflectedLight.directDiffuse'));
add('Maps', patched('#include <begin_vertex>', 'vec3 transformed = position * 1.01;', { normalMap: tex(), roughnessMap: tex(), metalnessMap: tex(), emissiveMap: tex(), aoMap: tex(), emissive: 0xffffff }));
add('Bumpy', patched('#include <begin_vertex>', 'vec3 transformed = position * 1.01;', { bumpMap: tex(), flatShading: true, vertexColors: true }));
add('AtLight', patched('#include <lights_fragment_begin>', '#include <lights_fragment_begin>\\nreflectedLight.directDiffuse += 0.999 * irradiance * material.roughness;'));
add('Inside', patched('#include <lights_fragment_begin>', '#include <lights_fragment_begin>\\nreflectedLight.directDiffuse += texture2D(envMap, vec2(0.5)).rgb;'));
add('Nowhere', patched('#include <no_such_chunk>', 'x'));
add('Switched', patched('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\\n#ifdef USE_ROUGHNESSMAP\\nroughnessFactor *= 0.666 * texture2D(roughnessMap, vRoughnessMapUv).r;\\n#endif', { roughnessMap: tex() }));
add('Handed', patched(/#include <(common|map_fragment)>/g, (all, name) => all + (name === 'common' ? '\\nvec4 pick(sampler2D from, vec2 at) { return texture2D(from, at * 0.777); }' : '\\n#ifdef USE_MAP\\ndiffuseColor *= pick(map, vMapUv);\\n#endif'), { map: tex() }));
add('Framed', patched('#include <normal_fragment_maps>', 'vec3 mine = vec3(0.0, 0.888, 1.0);\\nnormal = normalize(tbn * mine);', { normalMap: tex() }));
add('Toon', new THREE.MeshToonMaterial({ map: tex(4), alphaTest: 0.5 }));
add('Matcap', new THREE.MeshMatcapMaterial({ matcap: tex(), map: tex(5), normalMap: tex() }));
const lit = add('Baked', new THREE.MeshStandardMaterial({ lightMap: tex(), map: tex(6), normalMap: tex() })).geometry;
lit.setAttribute('uv1', lit.attributes.uv);
add('CutOff', new THREE.MeshStandardMaterial({ clippingPlanes: [new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)], metalness: 1 }));
add('Darken', new THREE.MeshBasicMaterial({ blending: THREE.SubtractiveBlending, transparent: true }));
add('Glow', new THREE.ShaderMaterial({ blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, transparent: true,
  uniforms: { tint: { value: new Float32Array([1, 0.5, 0.25]) }, turn: { value: [1, 2, 3, 4] }, list: { value: new Float32Array([7, 8, 9]) } },
  vertexShader: 'void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'uniform vec3 tint; uniform mat2 turn; uniform float list[3]; void main(){ gl_FragColor = vec4(tint.xy * turn, list[2], 1.0); }' }));
const twice = (k, body) => 'const float K = ' + k + '; float f(float x) { return ' + body + '; } float g(float x) { return f(x) + K; }';
add('Water', new THREE.ShaderMaterial({
  vertexShader: twice('2.0', 'x * 2.0') + ' varying float v; void main(){ v = g(position.x); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: twice('5.0', 'x * 0.125') + ' varying float v; void main(){ gl_FragColor = vec4(g(v)); }' }));
add('water', new THREE.ShaderMaterial({ fragmentShader: 'void main(){ gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0); }' }));
renderer.setAnimationLoop(() => renderer.render(scene, camera));
</script>`);
  const out = path.join(dir, 'materials.t2u');
  const { code, json, stderr } = run(['export', path.join(dir, 'index.html'), '--out', out]);
  assert.equal(code, 0, stderr + JSON.stringify(json?.shaders?.failed));
  const { shaders } = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  const by = (name) => shaders.find((s) => s.name === name);
  const hlsl = (name) => fs.readFileSync(path.join(out, by(name).unityShaderFile), 'utf8');
  for (const [name, mark] of [['AtMap', '0.111'], ['AtDither', '0.222'], ['AtNormal', '0.333'], ['AtColor', '0.444'], ['AtDirect', '0.555'], ['Switched', '0.666'], ['Handed', '0.777'], ['Framed', '0.888'], ['AtLight', '0.999']]) assert.ok(hlsl(name).includes(mark), name);
  for (const map of ['normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap']) assert.match(hlsl('Maps'), new RegExp(`SAMPLE_TEXTURE2D\\(_t2u_${map},`), map);
  assert.match(hlsl('Bumpy'), /SAMPLE_TEXTURE2D\(_t2u_bumpMap,/);
  assert.equal(by('Inside'), undefined);
  for (const name of ['Inside', 'Nowhere']) assert.ok(json.warnings.some((w) => w.includes(`"${name}"`)), name);
  for (const [name, r] of [['AtMap', 3], ['Toon', 4], ['Matcap', 5], ['Baked', 6]]) assert.deepEqual(by(name).uniforms.t2u_mapAxes.value, [r, 0, 0, r], name);
  assert.match(hlsl('Toon'), /if \(diffuseColor\.a < 0\.5000\)/);
  assert.match(hlsl('Toon'), /_t2u_ml\.direction/);
  assert.match(hlsl('Baked'), /_t2u_normalMap/);
  assert.equal(by('CutOff'), undefined, 'planes do nothing while localClippingEnabled is off');
  assert.match(hlsl('Darken'), /Blend Zero OneMinusSrcColor/);
  assert.match(hlsl('Glow'), /Blend One One/);
  assert.deepEqual(by('Glow').uniforms.tint.value, [1, 0.5, 0.25]);
  assert.deepEqual(by('Glow').uniforms.list.value, [7, 8, 9]);
  assert.match(hlsl('Water'), /t2uFrag_g\(/);
  assert.match(hlsl('Water'), /x \* 0\.125/);
  const files = shaders.map((s) => s.unityShaderFile.toLowerCase());
  assert.equal(new Set(files).size, files.length);
  assert.equal(by('AtMap').receivesShadow, true);
  assert.equal(by('AtDither').receivesShadow, false);
});

test('instances keep their colours, materials and skew; batches, points and sprites their place', (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
<script type="module">
import * as THREE from 'three';
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), renderer = new THREE.WebGLRenderer();
camera.position.z = 9;
document.body.append(renderer.domElement);
const place = (x) => new THREE.Matrix4().makeTranslation(x, 0, 0);
const group = (name, material, count, skew = 0) => {
  const m = new THREE.InstancedMesh(new THREE.BoxGeometry(), material, count);
  m.name = name;
  for (let i = 0; i < count; i++) m.setMatrixAt(i, place(i).multiply(new THREE.Matrix4().makeShear(skew, 0, 0, 0, 0, 0)));
  scene.add(m);
  return m;
};
const colours = group('Colours', new THREE.MeshStandardMaterial({ name: 'Painted' }), 3);
[0xff0000, 0x00ff00, 0x0000ff].forEach((c, i) => colours.setColorAt(i, new THREE.Color(c)));
group('Plain', new THREE.MeshStandardMaterial(), 3);
group('Skewed', new THREE.MeshStandardMaterial(), 2, 0.5);
const leaf = new THREE.ShaderMaterial({ name: 'Leaf', vertexShader: 'void main(){ gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }', fragmentShader: 'void main(){ gl_FragColor = vec4(1.0); }' });
const bark = new THREE.MeshStandardMaterial({ name: 'Bark' });
group('Tree', [bark, bark, bark, bark, bark, leaf], 300);

const batch = new THREE.BatchedMesh(4, 200, 400, new THREE.MeshStandardMaterial({ name: 'Batch' }));
batch.name = 'Batch';
const shapes = [batch.addGeometry(new THREE.BoxGeometry()), batch.addGeometry(new THREE.SphereGeometry(0.5, 6, 4))];
for (let i = 0; i < 4; i++) batch.setMatrixAt(batch.addInstance(shapes[i % 2]), place(i * 3));
scene.add(batch);

const dots = new THREE.BufferGeometry();
dots.setAttribute('position', new THREE.BufferAttribute(new Float32Array(30), 3));
dots.setAttribute('weight', new THREE.BufferAttribute(new Float32Array(10).fill(1), 1));
dots.setDrawRange(0, 3);
const stars = new THREE.Points(dots, new THREE.ShaderMaterial({ name: 'Stars',
  vertexShader: 'attribute float weight; void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_PointSize = 7.0 * weight; }',
  fragmentShader: 'void main(){ if (length(gl_PointCoord - 0.5) > 0.5) discard; gl_FragColor = vec4(1.0, 0.0, 1.0, 1.0); }' }));
stars.name = 'Stars';
scene.add(stars);
const atlas = new THREE.DataTexture(new Uint8Array(16).fill(255), 2, 2);
atlas.repeat.set(0.5, 0.5); atlas.offset.set(0.5, 0); atlas.needsUpdate = true;
const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: atlas }));
sprite.name = 'Icon';
scene.add(sprite);

const house = new THREE.Group();
house.name = 'House';
const walls = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
walls.name = 'House';
house.add(walls);
scene.add(house);
for (let i = 0; i < 2; i++) {
  const lod = new THREE.LOD();
  lod.name = 'Rock';
  for (const d of [0, 50]) {
    const level = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    level.name = 'High';
    lod.addLevel(level, d);
  }
  scene.add(lod);
}
renderer.setAnimationLoop(() => renderer.render(scene, camera));
</script>`);
  const out = path.join(dir, 'instances.t2u');
  const { code, json, stderr } = run(['export', path.join(dir, 'index.html'), '--out', out]);
  assert.equal(code, 0, stderr + JSON.stringify(json?.shaders?.failed));
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  const { shaders, instancedMeshes, instancedProcedural, lods, colliders } = manifest;
  const drawn = (name) => instancedProcedural.find((i) => i.meshName === name);
  const colour = drawn('Colours').attributes.find((a) => a.name === 'instanceColor');
  const values = new Float32Array(new Uint8Array(fs.readFileSync(path.join(out, colour.file))).buffer);
  assert.deepEqual([...values.slice(0, 8)], [1, 0, 0, 1, 0, 1, 0, 1]);
  assert.ok(instancedMeshes.some((i) => i.name === 'Plain'));
  assert.equal(drawn('Skewed').instanceCount, 2);
  const trees = [...instancedMeshes.filter((i) => i.name.startsWith('Tree')), ...instancedProcedural.filter((i) => i.meshName.startsWith('Tree'))];
  assert.equal(trees.length, 6);
  assert.deepEqual(trees.map((i) => i.materialName).sort(), ['Bark', 'Bark', 'Bark', 'Bark', 'Bark', 'Leaf']);
  const batches = instancedMeshes.filter((i) => i.name.startsWith('Batch'));
  assert.deepEqual(batches.map((b) => b.count), [2, 2]);
  assert.deepEqual(batches.flatMap((b) => b.matrices.map((m) => m[12])).sort((a, b) => a - b), [0, 3, 6, 9]);

  const glb = fs.readFileSync(path.join(out, 'scene.glb'));
  const gltf = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
  const node = (name) => gltf.nodes.filter((n) => n.name === name);
  const points = gltf.meshes[node('Stars_T2U_Points')[0].mesh].primitives[0];
  assert.equal(gltf.accessors[points.attributes.POSITION].count, 12);
  const star = shaders.find((s) => s.name === 'Stars');
  assert.ok(Math.abs(star.uniforms.t2uPixel.value - 1 / 150) < 1e-6);
  assert.match(fs.readFileSync(path.join(out, star.unityShaderFile), 'utf8'), /_t2u_pointCoord/);
  assert.deepEqual(shaders.find((s) => s.name.startsWith('Icon')).uniforms.uMapOffset.value, [0.5, 0]);
  assert.equal(node('House').length, 1);
  assert.equal(node(colliders.find((c) => c.name.startsWith('House')).name).length, 1);
  for (const lod of lods) for (const { childName } of lod.levels) assert.equal(node(childName).length, 1, childName);
  assert.equal(run(['verify', out]).code, 0);
});

test('bones the page hid or took out, tables and pictures kept as data, and grading after passes that read depth', (t) => {
  const dir = tmp(t);
  for (const f of ['three.module.js', 'three.core.js']) fs.copyFileSync(path.join(REPO_ROOT, 'node_modules/three/build', f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><script type="module">
import * as THREE from './three.module.js';
const scene = new THREE.Scene(), renderer = new THREE.WebGLRenderer(), camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 100);
renderer.setSize(innerWidth, innerHeight);
document.body.append(renderer.domElement);
camera.position.z = 5;
const skinned = (name, lose) => {
  const g = new THREE.BoxGeometry(), n = g.attributes.position.count;
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4), 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Float32Array.from({ length: n * 4 }, (_, i) => (i % 4 ? 0 : 1)), 4));
  const root = new THREE.Group(), bone = new THREE.Bone();
  root.position.x = 2;
  root.add(bone, new THREE.Mesh(new THREE.SphereGeometry(), new THREE.MeshBasicMaterial({ name: name + 'Body' })));
  scene.add(root);
  const m = new THREE.SkinnedMesh(g, new THREE.MeshBasicMaterial({ name }));
  m.name = name;
  m.frustumCulled = false;
  scene.add(m);
  scene.updateMatrixWorld(true);
  m.bind(new THREE.Skeleton([bone]));
  lose(root);
};
skinned('HiddenBones', (root) => { root.visible = false; });
skinned('LostBones', (root) => { root.removeFromParent(); });
const data = (mips) => {
  const x = new THREE.DataTexture(Uint8Array.from({ length: 64 }, (_, i) => i * 4), 4, 4);
  if (mips) Object.assign(x, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
  x.needsUpdate = true;
  return x;
};
scene.add(new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.ShaderMaterial({ name: 'Tables', uniforms: { picture: { value: data(true) }, table: { value: data(false) } },
  vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'uniform sampler2D picture, table; void main() { gl_FragColor = texture2D(picture, vec2(0.5)) + texture2D(table, vec2(0.5)); }' })));
for (const color of [0xff0000, 0x0000ff]) scene.add(new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial({ name: 'Glow' + color, color, blending: THREE.AdditiveBlending, transparent: true })));
const target = () => new THREE.WebGLRenderTarget(innerWidth, innerHeight, { type: THREE.HalfFloatType });
const drawn = target(), hazy = target(), glow = target();
drawn.depthTexture = new THREE.DepthTexture(innerWidth, innerHeight);
const flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const pass = (inputs, body) => {
  const names = Object.keys(inputs);
  const s = new THREE.Scene();
  s.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ depthTest: false, uniforms: Object.fromEntries(names.map((n) => [n, { value: inputs[n] }])),
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: names.map((n) => 'uniform sampler2D ' + n + ';').join('') + ' varying vec2 vUv; void main() { ' + body + ' }' })));
  return s;
};
const haze = pass({ tDepth: drawn.depthTexture, tScene: drawn.texture }, 'gl_FragColor = texture2D(tScene, vUv) + 0.0001 * texture2D(tDepth, vUv).r;');
const bright = pass({ tScene: hazy.texture }, 'gl_FragColor = max(texture2D(tScene, vUv) - 1.0, 0.0);');
const film = pass({ tGlow: glow.texture, tScene: hazy.texture }, 'vec3 c = texture2D(tScene, vUv).rgb + texture2D(tGlow, vUv).rgb; gl_FragColor = vec4(pow(c / (c + 0.5), vec3(0.5, 0.6, 0.7)), 1.0);');
renderer.setAnimationLoop(() => {
  for (const [what, by, to] of [[scene, camera, drawn], [haze, flat, hazy], [bright, flat, glow], [film, flat, null]]) {
    renderer.setRenderTarget(to);
    renderer.render(what, by);
  }
});
</script>`);
  const out = path.join(dir, 'bones.t2u');
  const { code, json, stderr } = run(['export', path.join(dir, 'index.html'), '--out', out]);
  assert.equal(code, 0, stderr + JSON.stringify(json?.shaders?.failed));
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  const glb = fs.readFileSync(path.join(out, 'scene.glb'));
  const gltf = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
  assert.equal(gltf.skins.length, 2);
  for (const s of gltf.skins) assert.ok(Number.isInteger(s.joints[0]));
  assert.ok(!gltf.materials.some((m) => /Body$/.test(m.name)), 'what the page hid stays out');
  const glows = manifest.shaders.filter((s) => /^Glow/.test(s.name));
  assert.equal(glows.length, 2);
  assert.equal(glows[0].unityShaderFile, glows[1].unityShaderFile, 'only their colour differs');
  const tables = manifest.shaders.find((s) => s.name === 'Tables').uniforms;
  const mips = (n) => manifest.textures.find((x) => x.id === tables[n].value).generateMipmaps;
  assert.deepEqual([mips('picture'), mips('table')], [true, false]);
  const lut = manifest.renderer.displayLut;
  assert.ok(lut, 'the last pass is measured');
  const grey = Math.round(lut.size / 2), at = 3 * (grey * lut.size ** 2 + grey * lut.size + grey);
  const v = ((grey / (lut.size - 1) + 0.055) / 1.055) ** 2.4 * lut.scale;
  for (const [c, p] of [0.5, 0.6, 0.7].entries()) assert.ok(Math.abs(lut.values[at + c] - 255 * (v / (v + 0.5)) ** p) < 4, `${lut.values.slice(at, at + 3)}`);
});

test('AgX is measured, and an envMap of one material becomes the reflections', (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
<script type="module">
import * as THREE from 'three';
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), renderer = new THREE.WebGLRenderer();
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.AgXToneMapping;
scene.background = new THREE.Color(0x4080c0);
camera.position.z = 9;
document.body.append(renderer.domElement);
const face = Object.assign(document.createElement('canvas'), { width: 64, height: 64 });
Object.assign(face.getContext('2d'), { fillStyle: '#fa0' }).fillRect(0, 0, 64, 64);
const cube = new THREE.CubeTexture(Array(6).fill(face));
cube.colorSpace = THREE.SRGBColorSpace;
cube.needsUpdate = true;
scene.add(new THREE.Mesh(new THREE.SphereGeometry(), new THREE.MeshStandardMaterial({ envMap: cube, metalness: 1, roughness: 0 })), new THREE.DirectionalLight());
renderer.setAnimationLoop(() => renderer.render(scene, camera));
</script>`);
  const out = path.join(dir, 'agx.t2u');
  assert.equal(run(['export', path.join(dir, 'index.html'), '--out', out]).code, 0);
  const { renderer, environment } = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  const { size, scale, values } = renderer.displayLut;
  assert.equal(size, 33);
  assert.ok(values[0] < 10 && values.at(-1) > 240, `${values.slice(0, 3)} to ${values.slice(-3)}`);
  assert.equal(environment.envReflectionsOnly, true);
  assert.ok(environment.envMapTextureId);
  // The background reaches the screen untouched in three.js: its light, once through the table, must give it back
  const toSrgb = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
  const near = environment.background.color.slice(0, 3).map((v) => Math.round(toSrgb(v / scale) * 32));
  const shown = values.slice(((near[2] * 33 + near[1]) * 33 + near[0]) * 3).slice(0, 3);
  [0x40, 0x80, 0xc0].forEach((v, i) => assert.ok(Math.abs(shown[i] - v) < 16, `${shown}`));
});

test('clips kept only in a mixer are exported, each copy of a model with its own', (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
<script type="module">
import * as THREE from 'three';
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), renderer = new THREE.WebGLRenderer();
camera.position.z = 9;
document.body.append(renderer.domElement);
const clip = (name, y) => new THREE.AnimationClip(name, 1, [new THREE.VectorKeyframeTrack('Arm.position', [0, 1], [0, 0, 0, 0, y, 0])]);
const clips = [clip('Idle', 1), clip('Wave', 2)];
const mixers = ['Left', 'Right'].map((name, i) => {
  const root = new THREE.Group();
  root.name = name;
  const arm = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
  arm.name = 'Arm';
  root.add(arm);
  scene.add(root);
  const mixer = new THREE.AnimationMixer(root);
  for (const c of clips) mixer.clipAction(c);
  mixer.clipAction(clips[i]).play();
  return mixer;
});
new THREE.AnimationMixer(new THREE.Group()).clipAction(clip('Elsewhere', 3)).play();
renderer.setAnimationLoop(() => { for (const m of mixers) m.update(0.01); renderer.render(scene, camera); });
</script>`);
  const out = path.join(dir, 'mixer.t2u');
  assert.equal(run(['export', path.join(dir, 'index.html'), '--out', out]).code, 0);
  const glb = fs.readFileSync(path.join(out, 'scene.glb'));
  const { animations, nodes } = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString());
  const parent = (i) => nodes.find((n) => n.children?.includes(i)).name;
  assert.deepEqual(animations.map((a) => `${a.name}:${parent(a.channels[0].target.node)}`), ['Idle:Left', 'Wave:Left', 'Wave:Right', 'Idle:Right']);
});

test('mirrors, reflections of their own, facets, soft shadows and casters nobody sees reach the bundle', (t) => {
  const dir = tmp(t);
  for (const f of ['build/three.module.js', 'build/three.core.js', 'examples/jsm/objects/Reflector.js']) {
    fs.writeFileSync(path.join(dir, path.basename(f)), fs.readFileSync(path.join(REPO_ROOT, 'node_modules/three', f), 'utf8').replace(/from 'three'/g, "from './three.module.js'"));
  }
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><script type="module">
import * as THREE from './three.module.js';
import { Reflector } from './Reflector.js';
const scene = new THREE.Scene(), renderer = new THREE.WebGLRenderer(), camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 100);
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
document.body.append(renderer.domElement);
camera.position.set(0, 3, 8);
camera.lookAt(0, 0, 0);
const sun = new THREE.DirectionalLight(0xffffff, 3);
sun.position.set(5, 10, 5);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left: -20, right: 20, top: 20, bottom: -20, near: 1, far: 41 });
scene.add(sun, sun.target);
const room = (r, g, b) => {
  const x = new THREE.DataTexture(Float32Array.from({ length: 128 * 64 * 4 }, (_, i) => [r, g, b, 1][i % 4]), 128, 64, THREE.RGBAFormat, THREE.FloatType);
  x.mapping = THREE.EquirectangularReflectionMapping;
  x.needsUpdate = true;
  return x;
};
scene.environment = room(0.2, 0.2, 0.2);
const add = (name, geometry, material, x) => {
  const m = new THREE.Mesh(geometry, material);
  m.name = material.name = name;
  m.position.x = x;
  scene.add(m);
  return m;
};
const ground = add('Ground', new THREE.PlaneGeometry(40, 40).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial(), 0);
ground.receiveShadow = true;
add('Glass', new THREE.SphereGeometry(), new THREE.MeshStandardMaterial({ roughness: 0, envMap: room(1, 0, 0), envMapIntensity: 2 }), 3);
const rock = add('Rock', new THREE.IcosahedronGeometry(1, 1).deleteAttribute('uv'), new THREE.MeshStandardMaterial({ flatShading: true }), -3);
rock.geometry.computeVertexNormals();
add('Ghost', new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }), 0).castShadow = true;
add('Unlit', new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }), 1);
const mirror = new Reflector(new THREE.PlaneGeometry(2, 2), { textureWidth: 128, textureHeight: 64 });
mirror.name = 'Mirror';
mirror.position.z = -4;
scene.add(mirror);
renderer.setAnimationLoop(() => renderer.render(scene, camera));
</script>`);
  const out = path.join(dir, 'looks.t2u');
  const { code, stderr } = run(['export', path.join(dir, 'index.html'), '--out', out]);
  assert.equal(code, 0, stderr);
  const { shaders, mirrors, shadowOnly } = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  const source = (sh) => fs.readFileSync(path.join(out, sh.unityShaderFile), 'utf8');
  assert.deepEqual(mirrors.map((m) => [m.width, m.height, m.plane[2]]), [[128, 64, 1]]);
  assert.deepEqual(shadowOnly, ['Ghost']);

  const glass = shaders.find((s) => s.materialName === 'Glass');
  assert.equal(glass.ownEnv.intensity, 2);
  assert.ok(glass.ownEnv.ambient[0] > 1 && glass.ownEnv.ambient[1] < 0, String(glass.ownEnv.ambient));
  assert.match(source(glass), /t2u_ownReflection/);

  const floor = shaders.find((s) => s.materialName === 'Ground');
  const reach = floor.shadowBlur.filter((_, i) => i % 2), texel = 40 / 1024;
  assert.ok(reach.every((r) => r > texel * 0.5 && r < texel * 3), String(reach));
  assert.match(source(floor), /t2u_pageShadow/);

  const glb = fs.readFileSync(path.join(out, 'scene.glb')), start = 28 + glb.readUInt32LE(12);
  const gltf = JSON.parse(glb.subarray(20, start - 8).toString());
  const named = (name) => gltf.nodes.find((n) => n.name === name);
  assert.ok(named('Ghost'));
  assert.equal(named('Unlit'), undefined);
  const { attributes, indices } = gltf.meshes[named('Rock').mesh].primitives[0];
  assert.equal(indices, undefined);
  const { bufferView, byteOffset = 0, count } = gltf.accessors[attributes.NORMAL];
  const at = start + (gltf.bufferViews[bufferView].byteOffset ?? 0) + byteOffset;
  for (let i = 0; i < count; i += 3) assert.ok(glb.subarray(at + i * 12, at + i * 12 + 12).equals(glb.subarray(at + i * 12 + 24, at + i * 12 + 36)), `face ${i / 3}`);
  assert.equal(run(['verify', out]).code, 0);
});

test('a page that was never built, or that needs the internet, says so quickly', (t) => {
  const dir = tmp(t);
  const page = (name, html) => { fs.writeFileSync(path.join(dir, name), html); return path.join(dir, name); };
  for (const [entry, advice] of [
    [page('vite.html', '<!doctype html><script type="module">import * as THREE from "three"; new THREE.Scene();</script>'), /add --build/],
    [page('cdn.html', '<!doctype html><script type="importmap">{"imports":{"three":"https://unpkg.com/three@0.175.0/build/three.module.js"}}</script><script type="module">import * as THREE from "three"; new THREE.Scene();</script>'), /--allow-network/],
  ]) {
    const start = Date.now();
    const { code, json } = run(['export', entry, '--out', path.join(dir, 'x.t2u')]);
    assert.equal(code, 1);
    assert.match(json.error, advice);
    assert.ok(Date.now() - start < 80000, 'it waited the full 90 s for a scene');
  }
});
