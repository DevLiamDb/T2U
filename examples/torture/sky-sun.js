import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { forest, heightOf, hills, put, run, start, std } from './kit.js';

// The sky is computed, then photographed to light the scene: no picture file exists anywhere
const app = start({ position: [0, 6, 26], target: [0, 5, -20], far: 20000, exposure: 0.6 });
const { scene, renderer } = app;
const sky = new Sky();
sky.name = 'ComputedSky';
sky.scale.setScalar(10000);
const toSun = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(80), THREE.MathUtils.degToRad(205));
const u = sky.material.uniforms;
u.turbidity.value = 6;
u.rayleigh.value = 2.2;
u.mieCoefficient.value = 0.004;
u.mieDirectionalG.value = 0.82;
u.sunPosition.value.copy(toSun);
const studio = new THREE.Scene();
studio.add(sky);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(studio, 0, 0.1, 20000).texture;
scene.environmentIntensity = 0.6;
scene.add(sky);

const sun = new THREE.DirectionalLight('#ffe2b0', 3);
sun.position.copy(toSun).multiplyScalar(120);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -60, right: 60, top: 60, bottom: -60, near: 1, far: 300 });
sun.shadow.normalBias = 0.05;
scene.add(sun);

put(scene, 'Ground', hills(500, 100, 34, 60), std('#8a8a5c', 1));
forest(scene, 'Forest', 200, 45, 200, heightOf(500, 34, 60));
// Mirrors to rough balls, metal above and plastic below: the sun must sit at the same place in all of them
for (let i = 0; i < 6; i++) {
  put(scene, `Metal_${i}`, new THREE.SphereGeometry(1.5, 64, 32), std('#ffffff', i / 5, 1), -10 + i * 4, 6, 0);
  put(scene, `Plastic_${i}`, new THREE.SphereGeometry(1.5, 64, 32), std('#a03530', i / 5, 0), -10 + i * 4, 2, 0);
}
// Still water that only shows the sky
put(scene, 'Pond', new THREE.CircleGeometry(13, 64).rotateX(-Math.PI / 2), std('#10242c', 0.03, 0.1), 0, 0.05, 15);
run(app);
