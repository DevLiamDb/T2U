import * as THREE from 'three';
import { paint, put, run, seeded, start, std } from './kit.js';

const app = start({ position: [0, 12, 30], target: [0, 2, -4], fov: 60 });
const { scene, renderer } = app;
scene.background = new THREE.Color('#8fa3b5');
const room = new THREE.Scene();
room.background = new THREE.Color('#5a6878');
for (const [x, y, z, w, c] of [[0, 9, 0, 9, '#ffffff'], [-9, 2, 3, 5, '#ffd9a0'], [9, 3, -4, 5, '#a0c8ff']]) {
  put(room, 'Panel', new THREE.BoxGeometry(w, 0.5, w), new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(4) }), x, y, z);
}
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(room, 0.02).texture;
const sun = new THREE.DirectionalLight('#fff4e0', 2.2);
sun.position.set(18, 30, 22);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -34, right: 34, top: 34, bottom: -34, far: 100 });
sun.shadow.normalBias = 0.04;
scene.add(sun);

// Reads differently when turned, mirrored or in the wrong colour space
const chart = (more) => paint(256, 256, (c) => {
  ['#d8433b', '#e8b83a', '#3f9e58', '#3a6fd0'].forEach((f, i) => { c.fillStyle = f; c.fillRect((i % 2) * 128, (i >> 1) * 128, 128, 128); });
  for (let i = 0; i < 8; i++) { c.fillStyle = `rgb(${i * 36},${i * 36},${i * 36})`; c.fillRect(i * 32, 116, 32, 24); }
  c.fillStyle = '#fff';
  c.font = 'bold 92px sans-serif';
  c.fillText('F', 30, 98);
  c.fillText('R', 160, 230);
}, more);
const random = seeded(5);
const bricks = (kind) => paint(512, 512, (c) => {
  c.fillStyle = { color: '#8d8579', height: '#303030', rough: '#f0f0f0' }[kind];
  c.fillRect(0, 0, 512, 512);
  for (let y = 0; y < 8; y++) for (let x = -1; x < 4; x++) {
    const v = random();
    c.fillStyle = kind === 'color' ? `hsl(${12 + v * 12},45%,${32 + v * 16}%)` : kind === 'height' ? `rgb(${190 + v * 50},0,0)`.replace(/,0,0/, `,${190 + v * 50},${190 + v * 50}`) : `rgb(0,${120 + v * 90},0)`;
    c.fillRect(x * 128 + (y % 2) * 64 + 4, y * 64 + 4, 120, 56);
  }
}, { srgb: kind === 'color', repeat: [1, 1] });
function normalsFrom(texture, strength) {
  const { width: w, height: h } = texture.image;
  const from = texture.image.getContext('2d').getImageData(0, 0, w, h).data;
  return paint(w, h, (c) => {
    const out = c.createImageData(w, h), n = new THREE.Vector3(), v = (x, y) => from[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      n.set((v(x - 1, y) - v(x + 1, y)) * strength, (v(x, y + 1) - v(x, y - 1)) * strength, 1).normalize();
      out.data.set([n.x * 127 + 128, n.y * 127 + 128, n.z * 127 + 128, 255], (y * w + x) * 4);
    }
    c.putImageData(out, 0, 0);
  }, { srgb: false, repeat: [1, 1] });
}
const color = bricks('color'), height = bricks('height'), rough = bricks('rough'), normal = normalsFrom(height, 3);
const grain = paint(256, 256, (c) => { for (let i = 0; i < 5000; i++) { const v = 90 + random() * 165; c.fillStyle = `rgb(${v},${v},${v})`; c.fillRect(random() * 256, random() * 256, 4, 4); } }, { srgb: false, repeat: [2, 2] });

const plate = new THREE.BoxGeometry(3, 3, 0.3), ball = new THREE.SphereGeometry(1.5, 64, 40);
let index = 0;
const COLUMNS = 9;
function show(name, geometry, material, tune = () => {}) {
  material.name ||= name;
  const x = ((index % COLUMNS) - (COLUMNS - 1) / 2) * 4.4, row = Math.floor(index++ / COLUMNS);
  put(scene, `${name}_Foot`, new THREE.BoxGeometry(3.6, 0.6 + row * 0.7, 2.4), std('#6d6a66', 0.95), x, 0.3 + row * 0.35, 12 - row * 7);
  const mesh = put(scene, name, geometry, material, x, 2.2 + row * 0.7, 12 - row * 7);
  tune(mesh);
  return mesh;
}
const mapped = (tune, more = {}) => { const t = chart(); tune(t); return std('#ffffff', 0.8, 0, { map: t, ...more }); };

// Placement
show('Map_Repeat', plate, mapped((t) => { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(3, 2); }));
show('Map_Mirror', plate, mapped((t) => { t.wrapS = t.wrapT = THREE.MirroredRepeatWrapping; t.repeat.set(2, 2); }));
show('Map_ClampOffset', plate, mapped((t) => { t.repeat.set(2, 2); t.offset.set(-0.5, -0.5); }));
show('Map_Turned30', plate, mapped((t) => { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.center.set(0.5, 0.5); t.rotation = Math.PI / 6; }));
show('Map_NotFlipped', plate, mapped((t) => { t.flipY = false; }));
show('Map_Nearest', plate, std('#ffffff', 0.8, 0, { map: (() => { const t = paint(8, 8, (c) => { for (let i = 0; i < 64; i++) { c.fillStyle = `hsl(${i * 47},70%,${35 + (i % 5) * 10}%)`; c.fillRect(i % 8, i >> 3, 1, 1); } }); t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestFilter; return t; })() }));
show('Map_OddSize', plate, std('#ffffff', 0.8, 0, { map: paint(300, 77, (c) => { for (let i = 0; i < 30; i++) { c.fillStyle = i % 2 ? '#222' : '#eed'; c.fillRect(i * 10, 0, 10, 77); } c.fillStyle = '#e33'; c.fillRect(0, 0, 40, 30); }) }));
show('Map_LinearAsColour', plate, std('#ffffff', 0.8, 0, { map: chart({ srgb: false }) }));
show('Map_TimesTint', plate, mapped(() => {}, { color: '#ff9f5a' }));
// Depth and surface
show('Surface_Normal', ball, std('#ffffff', 0.8, 0, { map: color, normalMap: normal, roughnessMap: rough }));
show('Surface_NormalInverted', ball, std('#ffffff', 0.8, 0, { map: color, normalMap: normal, normalScale: new THREE.Vector2(1, -1) }));
show('Surface_NormalStrong', ball, std('#ffffff', 0.8, 0, { map: color, normalMap: normal, normalScale: new THREE.Vector2(2.5, 2.5) }));
show('Surface_Bump', ball, std('#ffffff', 0.8, 0, { map: color, bumpMap: height, bumpScale: 3 }));
show('Surface_Displaced', new THREE.PlaneGeometry(3, 3, 128, 128), std('#ffffff', 0.8, 0, { map: color, displacementMap: height, displacementScale: 0.4 }));
show('Surface_RoughMetalMaps', ball, std('#ffffff', 1, 1, { roughnessMap: grain, metalnessMap: grain }));
show('Surface_OcclusionUv2', plate, std('#ffffff', 0.8, 0, { map: chart(), aoMap: (() => { const t = paint(64, 64, (c) => { const g = c.createRadialGradient(32, 32, 4, 32, 32, 34); g.addColorStop(0, '#fff'); g.addColorStop(1, '#000'); c.fillStyle = g; c.fillRect(0, 0, 64, 64); }, { srgb: false }); t.channel = 1; return t; })() }), (m) => { m.geometry = plate.clone(); m.geometry.setAttribute('uv1', m.geometry.attributes.uv.clone()); });
show('Surface_EmissiveMap', plate, std('#202428', 0.7, 0, { emissive: '#ffffff', emissiveIntensity: 1.5, emissiveMap: chart() }));
show('Surface_TwoRepeats', ball, std('#ffffff', 0.8, 0, { map: (() => { const t = color.clone(); t.repeat.set(4, 2); return t; })(), normalMap: (() => { const t = normal.clone(); t.repeat.set(1, 1); return t; })() }));
// Physical extras
const glossy = (more) => new THREE.MeshPhysicalMaterial({ color: '#b83a34', roughness: 0.5, ...more });
show('Physical_Clearcoat', ball, glossy({ clearcoat: 1, clearcoatRoughness: 0.04, normalMap: normal }));
show('Physical_Sheen', ball, glossy({ color: '#2a2f55', roughness: 0.9, sheen: 1, sheenColor: '#9fb0ff', sheenRoughness: 0.35 }));
show('Physical_Glass', ball, glossy({ color: '#ffffff', roughness: 0.05, transmission: 1, thickness: 1.2, ior: 1.5 }));
show('Physical_TintedGlass', ball, glossy({ color: '#ffffff', roughness: 0.25, transmission: 1, thickness: 2, attenuationColor: '#2f9e6a', attenuationDistance: 1.5 }));
show('Physical_Iridescent', ball, glossy({ color: '#222222', roughness: 0.15, metalness: 1, iridescence: 1, iridescenceIOR: 1.8 }));
show('Physical_BrushedMetal', ball, glossy({ color: '#c9ccd2', roughness: 0.35, metalness: 1, anisotropy: 1 }));
show('Physical_Specular', ball, glossy({ color: '#333333', roughness: 0.2, specularIntensity: 1, specularColor: '#ff8a30' }));
show('Phong_SpecularMap', ball, new THREE.MeshPhongMaterial({ color: '#50607a', shininess: 80, specular: '#ffffff', specularMap: grain }));
show('Lambert_LightMap', plate, new THREE.MeshLambertMaterial({ color: '#ffffff', map: color, lightMap: (() => { const t = chart(); t.channel = 1; return t; })(), lightMapIntensity: 1.5 }), (m) => { m.geometry = plate.clone(); m.geometry.setAttribute('uv1', m.geometry.attributes.uv.clone()); });
// See-through and mixing
const fade = paint(128, 128, (c) => { const g = c.createLinearGradient(0, 0, 128, 0); g.addColorStop(0, 'rgba(255,140,60,1)'); g.addColorStop(1, 'rgba(255,140,60,0)'); c.fillStyle = g; c.fillRect(0, 0, 128, 128); });
const flat = new THREE.PlaneGeometry(3, 3);
const through = (name, more) => show(name, flat, new THREE.MeshStandardMaterial({ map: fade, transparent: true, side: THREE.DoubleSide, depthWrite: false, ...more }));
through('Alpha_Fade', {});
through('Alpha_Additive', { blending: THREE.AdditiveBlending });
through('Alpha_Multiply', { blending: THREE.MultiplyBlending });
through('Alpha_Hash', { alphaHash: true, transparent: false, depthWrite: true });
through('Alpha_Cut', { alphaTest: 0.5, transparent: false, depthWrite: true });
through('Side_BackOnly', { map: chart(), side: THREE.BackSide, transparent: false, depthWrite: true }).rotation.y = Math.PI + 0.5;
show('VertexColours', new THREE.BoxGeometry(3, 3, 3, 1, 1, 1), std('#ffffff', 0.8, 0, { vertexColors: true }), (m) => {
  const p = m.geometry.attributes.position;
  m.geometry.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: p.count }, (_, i) => [p.getX(i) / 3 + 0.5, p.getY(i) / 3 + 0.5, p.getZ(i) / 3 + 0.5]).flat(), 3));
});
show('SeveralMaterials', new THREE.BoxGeometry(3, 3, 3), std('#ffffff'), (m) => { m.material = ['#d8433b', '#e8b83a', '#3f9e58', '#3a6fd0', '#a04fc0', '#eeeeee'].map((c, i) => Object.assign(std(c, 0.6), { name: `Side_${i}` })); m.rotation.y = 0.6; });
show('Decal_PolygonOffset', plate, std('#c8c4ba', 0.9), (m) => {
  const d = put(m, 'Decal', new THREE.PlaneGeometry(2, 2), new THREE.MeshStandardMaterial({ map: chart(), polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }), 0, 0, 0.15);
  d.castShadow = false;
});
// Rock coloured by where it stands, not by its own coordinates
show('Triplanar_Patched', new THREE.DodecahedronGeometry(1.8, 2), Object.assign(std('#ffffff', 0.95, 0, { flatShading: false }), {
  onBeforeCompile(s) {
    s.uniforms.uRock = { value: color };
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWp; varying vec3 vWn;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvWp = (modelMatrix * vec4(position, 1.0)).xyz; vWn = normalize(mat3(modelMatrix) * normal);');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D uRock; varying vec3 vWp; varying vec3 vWn;').replace('#include <color_fragment>', `#include <color_fragment>
      vec3 w = pow(abs(vWn), vec3(4.0)); w /= w.x + w.y + w.z;
      diffuseColor.rgb *= texture2D(uRock, vWp.yz * 0.4).rgb * w.x + texture2D(uRock, vWp.xz * 0.4).rgb * w.y + texture2D(uRock, vWp.xy * 0.4).rgb * w.z;`);
  },
}));

// Seen at a flat angle to the horizon: mip levels and anisotropy
const paving = chart();
paving.wrapS = paving.wrapT = THREE.RepeatWrapping;
paving.repeat.set(40, 40);
put(scene, 'Floor_ManyRepeats', new THREE.PlaneGeometry(160, 160).rotateX(-Math.PI / 2), std('#9a9a9a', 0.95, 0, { map: paving }));
run(app);
