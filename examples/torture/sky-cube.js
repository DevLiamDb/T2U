import * as THREE from 'three';
import { paint, put, run, start, std } from './kit.js';

// Six faces with their names on: a swapped, mirrored or turned one is read at a glance
const app = start({ position: [0, 5, 20], target: [0, 4, 0], fov: 70, exposure: 1 });
const { scene } = app;
const faces = [['+X', '#b8453a'], ['-X', '#3a8fb8'], ['+Y', '#dfe8f2'], ['-Y', '#4a4238'], ['+Z', '#c9a13b'], ['-Z', '#4f9a57']];
const cube = new THREE.CubeTexture(faces.map(([name, color]) => paint(512, 512, (c) => {
  c.fillStyle = color;
  c.fillRect(0, 0, 512, 512);
  c.strokeStyle = 'rgba(255,255,255,.35)';
  c.lineWidth = 3;
  for (let i = 0; i <= 512; i += 64) { c.beginPath(); c.moveTo(i, 0); c.lineTo(i, 512); c.moveTo(0, i); c.lineTo(512, i); c.stroke(); }
  c.fillStyle = '#fff';
  c.font = 'bold 170px sans-serif';
  c.textAlign = 'center';
  c.fillText(name, 256, 240);
  c.font = 'bold 60px sans-serif';
  c.fillText('up ↑   → right', 256, 380);
}).image));
cube.colorSpace = THREE.SRGBColorSpace;
cube.needsUpdate = true;
cube.name = 'NamedCube';
scene.background = cube;
scene.environment = cube;
// The background and the light it gives are turned and dimmed apart
scene.backgroundRotation.set(0, Math.PI / 6, 0);
scene.backgroundIntensity = 0.7;
scene.environmentRotation.set(0, Math.PI / 6, 0);
scene.environmentIntensity = 1.2;
scene.add(new THREE.DirectionalLight('#ffffff', 1));

put(scene, 'Floor', new THREE.CylinderGeometry(16, 16, 0.4, 64), std('#9a9a9a', 0.9), 0, -0.2, 0);
put(scene, 'MirrorBall', new THREE.SphereGeometry(3.2, 96, 48), std('#ffffff', 0, 1), 0, 4, 0);
put(scene, 'MirrorBox', new THREE.BoxGeometry(4, 4, 4), std('#ffffff', 0.02, 1), -8, 2.2, 0).rotation.y = 0.6;
put(scene, 'HalfRoughBall', new THREE.SphereGeometry(2, 64, 32), std('#ffffff', 0.45, 1), 7, 2.2, 0);
// A turn of its own on top of the scene's, and a material with its own picture of the surroundings
const own = std('#ffffff', 0.05, 1, { envMap: cube, envMapIntensity: 0.6 });
own.envMapRotation.set(0, -Math.PI / 2, 0);
put(scene, 'OwnEnvBall', new THREE.SphereGeometry(1.6, 64, 32), own, 11.5, 1.8, 3);
put(scene, 'WhiteMatte', new THREE.TorusKnotGeometry(1.3, 0.45, 160, 24), std('#ffffff', 1), 5, 2.4, 7);
run(app);
