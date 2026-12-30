import * as THREE from 'three';
import { put, run, start, std } from './kit.js';
import { forest } from './real-games/forest.js';
import { softShadows, street } from './real-games/street.js';
import { beach } from './real-games/beach.js';
import { crowd } from './real-games/crowd.js';
import { village } from './real-games/village.js';
import { pond } from './real-games/pond.js';
import { mountains } from './real-games/mountains.js';
import { screen } from './real-games/screen.js';

// Each zone repeats something a published game does that T2U once got wrong. Every object carries the name of its zone.
// ?zone=forest shows one alone, ?zone=forest,screen two of them.
const zones = { mountains, forest, street, beach, crowd, village, pond };
const asked = new URLSearchParams(location.search).get('zone')?.split(',');
const wanted = (name) => !asked || asked.includes(name);

if (wanted('street')) softShadows();
const app = start({ position: [0, 6, 42], target: [0, 3, -20], fov: 60, far: 3000, exposure: 1.1 });
const { scene, renderer, camera } = app;

const sunDirection = new THREE.Vector3(0.55, 0.42, 0.5).normalize();
const sky = new THREE.Mesh(new THREE.SphereGeometry(1500, 32, 24), new THREE.ShaderMaterial({
  name: 'Sky',
  side: THREE.BackSide,
  depthWrite: false,
  fog: false,
  uniforms: { uSun: { value: sunDirection } },
  vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `uniform vec3 uSun; varying vec3 vDir;
    void main() {
      vec3 d = normalize(vDir);
      vec3 c = mix(vec3(0.85, 0.66, 0.48), vec3(0.2, 0.38, 0.68), pow(clamp(d.y * 1.4, 0.0, 1.0), 0.55));
      c = mix(c, vec3(0.32, 0.27, 0.22), smoothstep(0.0, -0.12, d.y));
      c += vec3(1.0, 0.72, 0.4) * pow(max(dot(d, uSun), 0.0), 90.0) * 1.4;
      gl_FragColor = vec4(c, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
}));
sky.name = 'Sky_Dome';
sky.frustumCulled = false;
scene.add(sky);
const skyOnly = new THREE.Scene();
skyOnly.add(sky.clone());
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(skyOnly, 0, 0.1, 3000).texture;
scene.environmentIntensity = 0.55;
scene.fog = new THREE.FogExp2('#c9b39c', 0.0013);

const sun = new THREE.DirectionalLight('#ffd9ae', 3.4);
sun.name = 'Sun';
sun.position.copy(sunDirection).multiplyScalar(160);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
Object.assign(sun.shadow.camera, { left: -110, right: 110, top: 110, bottom: -110, near: 1, far: 380 });
sun.shadow.bias = -0.0003;
sun.shadow.normalBias = 0.05;
scene.add(sun, new THREE.HemisphereLight('#a9bddb', '#b08a62', 0.35));

if (!wanted('mountains')) put(scene, 'Ground', new THREE.PlaneGeometry(110, 110).rotateX(-Math.PI / 2), std('#6f7050', 0.95)).castShadow = false;

const world = { ...app, sun, sunDirection, tick: [] };
const draw = wanted('screen') ? screen(world) : () => renderer.render(scene, camera);

// Built a zone at a time between frames, like a game that streams its world in, with one long blocking step first
const until = performance.now() + 1200;
while (performance.now() < until) Math.sqrt(until);
const queue = Object.entries(zones).filter(([name]) => wanted(name));
let frame = 0;
world.tick.push(() => {
  if (frame++ % 12 || !queue.length) return;
  const [name, build] = queue.shift();
  const group = new THREE.Group();
  group.name = `Zone_${name}`;
  scene.add(group);
  build(world, group);
});

run({ scene, camera, renderer: { setAnimationLoop: (f) => renderer.setAnimationLoop(f), render: draw } }, (t, dt) => {
  for (const f of world.tick) f(t, dt);
});
