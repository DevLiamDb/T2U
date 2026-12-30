import * as THREE from 'three';
import { hills, paint, put, run, seeded, start, std } from './kit.js';

// A sky made of layers that only come out right in the right order: gradient, stars, moon, clouds, mist, mountains
const app = start({ position: [0, 5, 30], target: [0, 9, -30], fov: 65, far: 3000, exposure: 1.1 });
const { scene, camera } = app;
const layer = (mesh, order) => {
  mesh.renderOrder = order;
  mesh.castShadow = mesh.receiveShadow = false;
  mesh.frustumCulled = false;
  return mesh;
};
// Rides with the camera
const carried = new THREE.Group();
carried.name = 'CarriedByCamera';
scene.add(carried);
layer(put(carried, 'Dome_Gradient', new THREE.SphereGeometry(1000, 48, 24), new THREE.ShaderMaterial({
  name: 'Dome_Gradient', side: THREE.BackSide, depthWrite: false,
  uniforms: { uTop: { value: new THREE.Color('#0b1433') }, uMid: { value: new THREE.Color('#4a4f8f') }, uLow: { value: new THREE.Color('#e79a6a') } },
  vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `uniform vec3 uTop; uniform vec3 uMid; uniform vec3 uLow; varying vec3 vDir;
    void main() {
      float h = normalize(vDir).y;
      vec3 c = mix(uLow, uMid, smoothstep(-0.02, 0.22, h));
      gl_FragColor = vec4(mix(c, uTop, smoothstep(0.2, 0.8, h)), 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
})), -10);
const random = seeded(21);
const stars = new THREE.BufferGeometry(), at = [], tint = [];
for (let i = 0; i < 1400; i++) {
  const v = new THREE.Vector3(random() * 2 - 1, random(), random() * 2 - 1).normalize().multiplyScalar(900);
  at.push(v.x, v.y, v.z);
  const b = 0.4 + random() * 0.6;
  tint.push(b, b, 0.8 * b + 0.2);
}
stars.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
stars.setAttribute('color', new THREE.Float32BufferAttribute(tint, 3));
const starry = layer(new THREE.Points(stars, new THREE.PointsMaterial({ size: 2.2, sizeAttenuation: false, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })), -9);
starry.name = 'Stars_FixedPixelSize';
carried.add(starry);
const moonFace = paint(256, 256, (c) => {
  c.fillStyle = '#f3ecd6';
  c.beginPath(); c.arc(128, 128, 120, 0, 7); c.fill();
  c.fillStyle = 'rgba(120,110,100,.35)';
  [[90, 90, 26], [160, 120, 34], [110, 170, 20], [180, 180, 14]].forEach(([x, y, r]) => { c.beginPath(); c.arc(x, y, r, 0, 7); c.fill(); });
});
const moon = layer(put(carried, 'Moon', new THREE.PlaneGeometry(90, 90), new THREE.MeshBasicMaterial({ map: moonFace, transparent: true, depthWrite: false, fog: false }), 260, 380, -720), -8);
moon.lookAt(0, 0, 0);

// Stays in the world
const puff = paint(256, 128, (c) => {
  for (let i = 0; i < 26; i++) {
    const x = 40 + random() * 176, y = 50 + random() * 40, r = 16 + random() * 26, g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(255,235,225,.5)');
    g.addColorStop(1, 'rgba(255,235,225,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, 256, 128);
  }
});
for (let i = 0; i < 14; i++) {
  const cloud = new THREE.Sprite(new THREE.SpriteMaterial({ map: puff, transparent: true, opacity: 0.75, depthWrite: false, fog: false }));
  cloud.name = `CloudSprite_${i}`;
  const a = i * 0.449;
  cloud.position.set(Math.cos(a) * 420, 110 + (i % 4) * 28, Math.sin(a) * 420);
  cloud.scale.set(170, 80, 1);
  cloud.renderOrder = -5;
  scene.add(cloud);
}
const ridge = paint(1024, 128, (c) => {
  c.fillStyle = '#39365f';
  c.beginPath(); c.moveTo(0, 128);
  for (let x = 0; x <= 1024; x += 8) c.lineTo(x, 70 - 28 * Math.sin((x / 1024) * Math.PI * 6) - 14 * Math.sin((x / 1024) * Math.PI * 22));
  c.lineTo(1024, 128); c.fill();
}, { repeat: [2, 1] });
layer(put(scene, 'Mountains_Cylinder', new THREE.CylinderGeometry(600, 600, 130, 64, 1, true), new THREE.MeshBasicMaterial({ map: ridge, side: THREE.BackSide, transparent: true, depthWrite: false, fog: false }), 0, 40, 0), -6);

scene.fog = new THREE.Fog('#b98078', 40, 420);
scene.add(new THREE.HemisphereLight('#7b86c9', '#6b4a3a', 1.6));
const low = new THREE.DirectionalLight('#ffb98a', 1.6);
low.position.set(-60, 25, -60);
low.castShadow = true;
Object.assign(low.shadow.camera, { left: -50, right: 50, top: 50, bottom: -50, far: 220 });
low.shadow.mapSize.set(2048, 2048);
low.shadow.normalBias = 0.05;
scene.add(low);
put(scene, 'Ground', hills(700, 90, 30, 60), std('#5a5a48', 1));
for (let i = 0; i < 9; i++) put(scene, `Standing_${i}`, new THREE.BoxGeometry(2, 5 + (i % 3) * 2.5, 1.2), std('#77706a', 0.9), -20 + i * 5, 2.5 + (i % 3) * 1.25, -8 - (i % 2) * 6).rotation.y = i;
// See-through things in front of see-through sky
put(scene, 'GlassBeforeClouds', new THREE.BoxGeometry(6, 9, 0.2), std('#9fe0ff', 0.1, 0, { transparent: true, opacity: 0.3 }), 9, 4.5, 6);
run(app, () => carried.position.copy(camera.position));
