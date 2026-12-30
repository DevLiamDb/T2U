import * as THREE from 'three';
import { hills, put, run, seeded, start, std } from './kit.js';

// What moves in a landscape, by each of the ways a page can move it
const app = start({ position: [0, 12, 34], target: [0, 4, -4], fov: 55 });
const { scene, renderer, camera } = app;
scene.background = new THREE.Color('#a9cbe0');
scene.fog = new THREE.Fog('#a9cbe0', 60, 260);
scene.add(new THREE.HemisphereLight('#cfe4ff', '#5b5a40', 1.1));
const sun = new THREE.DirectionalLight('#fff0d0', 2.6);
sun.position.set(30, 45, 25);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -45, right: 45, top: 45, bottom: -45, far: 140 });
sun.shadow.normalBias = 0.05;
scene.add(sun);
put(scene, 'Ground', hills(260, 80, 16, 45), std('#7f9152', 1));

const clips = [], mixers = [];
const play = (root, name, seconds, tracks) => {
  const clip = new THREE.AnimationClip(name, seconds, tracks), mixer = new THREE.AnimationMixer(root);
  root.animations = [clip];
  clips.push(clip);
  mixers.push(mixer);
  mixer.clipAction(clip).play();
};
const quats = (axis, angles) => angles.flatMap((a) => new THREE.Quaternion().setFromAxisAngle(axis, a).toArray());
const Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);

// Clips: a parent and its child, stepped and curved keys, stretching
const crane = new THREE.Group();
crane.name = 'Crane';
crane.position.set(-20, 0, 0);
scene.add(crane);
put(crane, 'Crane_Mast', new THREE.BoxGeometry(1, 11, 1), std('#d8a030', 0.6), 0, 5.5, 0);
const arm = put(crane, 'Crane_Arm', new THREE.BoxGeometry(10, 0.7, 0.7), std('#d8a030', 0.6), 0, 11, 0);
const hook = put(arm, 'Crane_Hook', new THREE.BoxGeometry(1.4, 1.4, 1.4), std('#7a3b2a'), 4, -4, 0);
put(hook, 'Crane_Rope', new THREE.CylinderGeometry(0.04, 0.04, 3.4, 6), std('#222222'), 0, 2.3, 0);
play(crane, 'CraneWork', 8, [
  new THREE.QuaternionKeyframeTrack('Crane_Arm.quaternion', [0, 2, 4, 6, 8], quats(Y, [0, 1.6, 3.1, 1.6, 0])),
  new THREE.VectorKeyframeTrack('Crane_Hook.position', [0, 2, 4, 6, 8], [4, -4, 0, 4, -8, 0, 4, -3, 0, 4, -8, 0, 4, -4, 0], THREE.InterpolateSmooth),
]);
const sign = put(scene, 'SteppedSign', new THREE.BoxGeometry(3, 2, 0.3), std('#c43c3c', 0.6), -11, 4, 4);
put(scene, 'SteppedSign_Post', new THREE.CylinderGeometry(0.12, 0.12, 3), std('#444444'), -11, 1.5, 4);
play(sign, 'SignSteps', 4, [new THREE.QuaternionKeyframeTrack('.quaternion', [0, 1, 2, 3, 4], quats(Z, [0, 0.5, 0, -0.5, 0]), THREE.InterpolateDiscrete)]);
const lung = put(scene, 'ScaledStone', new THREE.IcosahedronGeometry(1.5, 1), std('#7d86a0', 0.9), -6, 1.8, 6);
play(lung, 'StoneBreath', 3, [new THREE.VectorKeyframeTrack('.scale', [0, 1.5, 3], [1, 1, 1, 1.5, 0.6, 1.5, 1, 1, 1])]);

// Bones: a five-joint tree bent by the wind
const joints = 5, step = 1.8, trunk = new THREE.CylinderGeometry(0.25, 0.7, joints * step, 14, 30).translate(0, (joints * step) / 2, 0);
const p = trunk.attributes.position, skinIndex = [], skinWeight = [];
for (let i = 0; i < p.count; i++) {
  const t = Math.min(p.getY(i) / step, joints - 1.001), b = Math.floor(t);
  skinIndex.push(b, b + 1, 0, 0);
  skinWeight.push(1 - (t - b), t - b, 0, 0);
}
trunk.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
trunk.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4));
const bones = Array.from({ length: joints }, (_, i) => { const b = new THREE.Bone(); b.name = `TreeBone_${i}`; b.position.y = i ? step : 0; return b; });
bones.reduce((a, b) => (a.add(b), b));
const tree = new THREE.SkinnedMesh(trunk, std('#6b4a35', 0.95));
tree.name = 'SkinnedTree';
tree.castShadow = tree.receiveShadow = true;
tree.position.set(2, 0, 2);
tree.add(bones[0]);
tree.bind(new THREE.Skeleton(bones));
put(bones[joints - 1], 'SkinnedTree_Crown', new THREE.IcosahedronGeometry(2.2, 1), std('#4d7f3d', 0.95), 0, 2, 0);
scene.add(tree);
play(tree, 'TreeWind', 4, bones.slice(1).map((b, i) => new THREE.QuaternionKeyframeTrack(`${b.name}.quaternion`, [0, 1, 2, 3, 4], quats(Z, [0, 0.16, 0, -0.1, 0].map((a) => a * (1 + i * 0.3))))));

// Morphs: a flag with two shapes
const cloth = new THREE.PlaneGeometry(5, 3, 30, 8).translate(2.5, 0, 0), wave = (phase) => {
  const a = cloth.attributes.position.clone();
  for (let i = 0; i < a.count; i++) a.setZ(i, Math.sin(a.getX(i) * 1.8 + phase) * 0.18 * a.getX(i));
  return a;
};
cloth.morphAttributes.position = [wave(0), wave(Math.PI / 2)];
const flag = put(scene, 'MorphFlag', cloth, std('#2f63b8', 0.8, 0, { side: THREE.DoubleSide }), 9, 7, 2);
flag.updateMorphTargets();
put(scene, 'MorphFlag_Pole', new THREE.CylinderGeometry(0.1, 0.1, 9), std('#dddddd', 0.4), 9, 4.5, 2);
play(flag, 'FlagWave', 2, [new THREE.NumberKeyframeTrack('.morphTargetInfluences', [0, 0.5, 1, 1.5, 2], [1, 0, 0, 1, -1, 0, 0, -1, 1, 0])]);

// Moved by code alone, without a clip
const mill = new THREE.Group();
mill.name = 'Windmill';
mill.position.set(19, 0, -4);
scene.add(mill);
put(mill, 'Windmill_Tower', new THREE.CylinderGeometry(1.6, 2.6, 10, 12), std('#e0d8c6', 0.95), 0, 5, 0);
const sails = new THREE.Group();
sails.name = 'Windmill_Sails';
sails.position.set(0, 9, 2.4);
mill.add(sails);
for (let i = 0; i < 4; i++) {
  const s = put(sails, `Windmill_Sail_${i}`, new THREE.BoxGeometry(1.2, 6, 0.12).translate(0, 3.4, 0), std('#a7462f', 0.8));
  s.rotation.z = (i * Math.PI) / 2;
}
const boat = put(scene, 'BobbingBuoy', new THREE.ConeGeometry(0.8, 2, 16), std('#d8432f', 0.5), -4, 1, 16);

// Moved in the vertex shader: water, and grass bending in instances
const time = { value: 0 };
const water = put(scene, 'ShaderWater', new THREE.PlaneGeometry(24, 9, 120, 45).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
  name: 'ShaderWater', transparent: true, fog: false,
  uniforms: { uTime: time, uDeep: { value: new THREE.Color('#12506b') }, uFoam: { value: new THREE.Color('#bfeaf0') } },
  vertexShader: `uniform float uTime; varying float vH;
    void main() { vec3 q = position; vH = sin(q.x * 0.9 + uTime * 1.6) * 0.5 + cos(q.z * 1.3 + uTime * 1.1) * 0.5; q.y += vH * 0.22; gl_Position = projectionMatrix * modelViewMatrix * vec4(q, 1.0); }`,
  fragmentShader: `uniform vec3 uDeep; uniform vec3 uFoam; varying float vH;
    void main() { gl_FragColor = vec4(mix(uDeep, uFoam, smoothstep(0.3, 1.0, vH)), 0.88);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    }`,
}), 0, 0.35, 16);
water.castShadow = false;
const blade = new THREE.PlaneGeometry(0.12, 1.1, 1, 4).translate(0, 0.55, 0), COUNT = 5000;
const lawn = std('#7fae45', 0.9, 0, { side: THREE.DoubleSide });
lawn.name = 'PatchedGrass';
lawn.onBeforeCompile = (s) => {
  s.uniforms.uTime = time;
  s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;').replace('#include <begin_vertex>', `#include <begin_vertex>
    float sway = sin(uTime * 2.0 + instanceMatrix[3][0] * 0.6 + instanceMatrix[3][2] * 0.4) * 0.3;
    transformed.x += sway * position.y * position.y;`);
};
const grass = new THREE.InstancedMesh(blade, lawn, COUNT);
grass.name = 'PatchedGrass_5000';
grass.receiveShadow = true;
const random = seeded(17), m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), s = new THREE.Vector3();
for (let i = 0; i < COUNT; i++) {
  s.setScalar(0.6 + random() * 0.8);
  grass.setMatrixAt(i, m.compose(v.set(-24 + random() * 48, 0, -8 - random() * 14), q.setFromAxisAngle(Y, random() * 6.28), s));
}
scene.add(grass);
// Moved in the picture only: a waterfall that scrolls
const stripes = document.createElement('canvas');
stripes.width = stripes.height = 64;
const c = stripes.getContext('2d');
for (let i = 0; i < 64; i++) { c.fillStyle = `hsl(195,60%,${55 + random() * 35}%)`; c.fillRect(i, 0, 1, 64); c.fillStyle = 'rgba(255,255,255,.5)'; c.fillRect(i, random() * 64, 1, 12); }
const fall = new THREE.CanvasTexture(stripes);
fall.wrapS = fall.wrapT = THREE.RepeatWrapping;
fall.repeat.set(3, 3);
fall.colorSpace = THREE.SRGBColorSpace;
put(scene, 'ScrollingFall', new THREE.PlaneGeometry(5, 9), std('#ffffff', 0.3, 0, { map: fall }), 0, 4.5, -23);
put(scene, 'ScrollingFall_Rock', new THREE.BoxGeometry(9, 9.5, 3), std('#6f6a62', 1), 0, 4.75, -24.8);

window.__THREE2UNITY__ = { scene, renderer, camera, THREE, animations: clips };
run(app, (t, dt) => {
  time.value = t;
  for (const mixer of mixers) mixer.update(dt);
  sails.rotation.z = -t * 0.8;
  boat.position.y = 0.9 + Math.sin(t * 1.6) * 0.25;
  boat.rotation.x = Math.sin(t * 1.1) * 0.15;
  fall.offset.y = t * 0.6;
});
