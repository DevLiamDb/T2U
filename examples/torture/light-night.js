import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { paint, put, run, start, std } from './kit.js';

// Local lights only: every bay holds one question about reach, falloff, cone, colour or shadow
const app = start({ position: [0, 15, 34], target: [0, 1, -4], toneMapping: THREE.NeutralToneMapping, exposure: 1.1 });
const { scene } = app;
RectAreaLightUniformsLib.init();
scene.background = new THREE.Color('#05070d');
scene.fog = new THREE.FogExp2('#05070d', 0.012);
scene.add(new THREE.AmbientLight('#33415e', 0.5));
put(scene, 'Yard', new THREE.PlaneGeometry(120, 120).rotateX(-Math.PI / 2), std('#8d9096', 0.85)).castShadow = false;

const wall = std('#b9b4a8', 0.9);
function bay(name, column, row) {
  const g = new THREE.Group();
  g.name = name;
  g.position.set((column - 2) * 14, 0, 12 - row * 15);
  scene.add(g);
  put(g, `${name}_Back`, new THREE.BoxGeometry(12, 6, 0.3), wall, 0, 3, -5);
  put(g, `${name}_Side`, new THREE.BoxGeometry(0.3, 6, 10), wall, -6, 3, 0);
  put(g, `${name}_Ball`, new THREE.SphereGeometry(0.9, 40, 24), std('#d5d5d5', 0.35), -1.5, 0.9, 0);
  put(g, `${name}_Post`, new THREE.BoxGeometry(0.5, 2.6, 0.5), std('#d5d5d5', 0.9), 1.8, 1.3, -1.5);
  return g;
}
function lamp(g, light, name, x, y, z, target) {
  light.name = name;
  light.position.set(x, y, z);
  g.add(light);
  if (target) {
    light.target.position.set(...target);
    g.add(light.target);
  }
  const bulb = put(g, `${name}_Bulb`, new THREE.SphereGeometry(0.12, 12, 8), new THREE.MeshBasicMaterial({ color: light.color, fog: false }), x, y, z);
  bulb.castShadow = bulb.receiveShadow = false;
  return light;
}
const shadow = (light, size = 1024) => {
  light.castShadow = true;
  light.shadow.mapSize.set(size, size);
  light.shadow.bias = -0.001;
  light.shadow.normalBias = 0.03;
  return light;
};

// Reach: endless, cut at 9 m, and level up to its cut
lamp(bay('Point_Endless', 0, 0), shadow(new THREE.PointLight('#ffd9a0', 60)), 'PointEndless', 0, 4, 1);
lamp(bay('Point_Cut9m', 1, 0), new THREE.PointLight('#ffd9a0', 60, 9), 'PointCut', 0, 4, 1);
lamp(bay('Point_NoDecay', 2, 0), new THREE.PointLight('#ffd9a0', 2, 9, 0), 'PointNoDecay', 0, 4, 1);
// Two colours that must add up to a third, and one lamp that is off
const mix = bay('Point_ColourMix', 3, 0);
lamp(mix, new THREE.PointLight('#ff2020', 30, 14), 'PointRed', -3, 3, 1);
lamp(mix, new THREE.PointLight('#2040ff', 45, 14), 'PointBlue', 3, 3, 1);
lamp(mix, new THREE.PointLight('#00ff00', 80, 14), 'PointOff', 0, 3, 2).visible = false;
// Very bright and very weak
const range = bay('Point_Strong_Weak', 4, 0);
lamp(range, new THREE.PointLight('#ffffff', 400, 20), 'PointStrong', -2, 5, -1);
lamp(range, new THREE.PointLight('#ffffff', 1.5, 6), 'PointWeak', 4, 1, 1);

// Cone edges: hard, half and fully soft
[0, 0.5, 1].forEach((p, i) => {
  lamp(bay(`Spot_Penumbra_${p}`, i, 1), shadow(new THREE.SpotLight('#cfe4ff', 160, 0, 0.42, p)), `Spot${i}`, 1, 7, 4, [0, 0, -2]);
});
// A narrow and a wide cone crossing
const cones = bay('Spot_Narrow_Wide', 3, 1);
lamp(cones, shadow(new THREE.SpotLight('#ff9ad0', 300, 0, 0.14, 0.2)), 'SpotNarrow', -4, 7, 4, [1.8, 0.5, -1.5]);
lamp(cones, new THREE.SpotLight('#8affc0', 40, 18, 1.2, 0.4), 'SpotWide', 3, 6, 2, [0, 0, -2]);
// A picture thrown by a spot
const slides = lamp(bay('Spot_Picture', 4, 1), shadow(new THREE.SpotLight('#ffffff', 260, 0, 0.5, 0.1)), 'SpotPicture', 0, 5, 5, [0, 2.6, -5]);
slides.map = paint(256, 256, (c) => {
  ['#e33', '#3c3', '#36f', '#fd3'].forEach((f, i) => { c.fillStyle = f; c.fillRect((i % 2) * 128, (i >> 1) * 128, 128, 128); });
  c.fillStyle = '#fff';
  c.font = 'bold 150px sans-serif';
  c.fillText('F', 80, 180);
});

// Panels: wide, thin and turned
[[5, 3, 0], [0.4, 5, 0], [4, 2, 0.6]].forEach(([w, h, turn], i) => {
  const g = bay(`Rect_${i}`, i, 2);
  const panel = new THREE.RectAreaLight(['#fff0d0', '#40e0ff', '#ff70d0'][i], [6, 18, 9][i], w, h);
  panel.name = `RectLight_${i}`;
  panel.position.set(0, 3, 4);
  panel.rotation.set(0, turn, 0);
  g.add(panel);
  const glow = put(g, `RectGlow_${i}`, new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: panel.color, side: THREE.DoubleSide }), 0, 3, 4.02);
  glow.rotation.y = turn;
  glow.castShadow = false;
});
// A closed box with a lamp inside: light gets out by the slot only
const lantern = bay('Lantern', 3, 2);
lamp(lantern, shadow(new THREE.PointLight('#ffb050', 90)), 'LanternLight', 1, 2, 2);
const iron = std('#2b2b2e', 0.7, 0.3);
[[0, 0.75, 0, 1.6, 0.1, 1.6], [0, -0.75, 0, 1.6, 0.1, 1.6], [0.75, 0, 0, 0.1, 1.5, 1.6], [-0.75, 0.5, 0, 0.1, 0.5, 1.6], [-0.75, -0.5, 0, 0.1, 0.5, 1.6], [0, 0, 0.75, 1.6, 1.5, 0.1], [-0.5, 0, -0.75, 0.5, 1.5, 0.1], [0.5, 0, -0.75, 0.5, 1.5, 0.1]]
  .forEach(([x, y, z, w, h, d], i) => put(lantern, `Lantern_Plate${i}`, new THREE.BoxGeometry(w, h, d), iron, 1 + x, 2 + y, 2 + z));
// Sixteen small lamps over a few metres: more than the usual limit per object
const many = bay('Sixteen_Lamps', 4, 2);
for (let i = 0; i < 16; i++) {
  lamp(many, new THREE.PointLight(new THREE.Color().setHSL(i / 16, 1, 0.5), 3, 4), `Mini_${i}`, -4.5 + (i % 4) * 3, 0.6, -3.5 + (i >> 2) * 2.2);
}
run(app);
