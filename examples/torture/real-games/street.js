import * as THREE from 'three';
import { paint, put, seeded, std } from '../kit.js';

/** Shadows that soften away from what casts them, written over three.js's own filter for every material of the page. */
export function softShadows() {
  const chunk = THREE.ShaderChunk.shadowmap_pars_fragment;
  const from = chunk.indexOf('#if defined( SHADOWMAP_TYPE_PCF )');
  const to = chunk.indexOf('#endif', chunk.indexOf('#else', from));
  if (from < 0 || to < 0) throw new Error('three.js changed its shadow filter');
  THREE.ShaderChunk.shadowmap_pars_fragment = `${chunk.slice(0, from)}
    vec2 texel = 1.0 / shadowMapSize;
    float found = 0.0, gap = 0.0;
    for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) {
      float there = unpackRGBAToDepth(texture2D(shadowMap, shadowCoord.xy + vec2(i, j) * texel * 5.0));
      if (there < shadowCoord.z) { found += 1.0; gap += shadowCoord.z - there; }
    }
    shadow = 1.0;
    if (found > 0.0) {
      float wide = clamp(gap / found * 260.0, 0.8, 7.0);
      shadow = 0.0;
      for (int i = -3; i <= 3; i++) for (int j = -3; j <= 3; j++) shadow += texture2DCompare(shadowMap, shadowCoord.xy + vec2(i, j) * texel * wide / 3.0, shadowCoord.z);
      shadow /= 49.0;
    }
    ${chunk.slice(to + '#endif'.length)}`;
}

export function street({ renderer, scene }, group) {
  const random = seeded(77);
  // Glass mirrors its own street, not the sky everything else is lit by
  const lounge = new THREE.Scene();
  lounge.background = new THREE.Color('#1b2636');
  for (const [x, y, z, w, c] of [[0, 6, -8, 6, '#ff8a4a'], [-8, 1, 2, 5, '#3f8cff'], [8, 2, 3, 4, '#ffe2b0']]) {
    put(lounge, 'Panel', new THREE.BoxGeometry(w, w * 0.6, 0.4), new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(3), side: THREE.DoubleSide }), x, y, z).lookAt(0, 0, 0);
  }
  const ownRoom = new THREE.PMREMGenerator(renderer).fromScene(lounge, 0.01).texture;
  const glassRoom = std('#20262e', 0.06, 0.9, { envMap: ownRoom, envMapIntensity: 1.3, name: 'Street_GlassOwnRoom' });
  const cube = new THREE.WebGLCubeRenderTarget(256, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
  const glassCube = std('#20262e', 0.03, 1, { envMap: cube.texture, name: 'Street_GlassCubeCamera' });
  const glassSky = std('#20262e', 0.06, 0.9, { name: 'Street_GlassSky' });

  const plaster = paint(256, 256, (c) => {
    c.fillStyle = '#fff';
    c.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 2600; i++) { const v = 205 + random() * 50; c.fillStyle = `rgba(${v},${v},${v},.6)`; c.fillRect(random() * 256, random() * 256, 5, 3); }
  }, { repeat: [3, 3] });
  const cream = std('#efe3cc', 0.85, 0, { name: 'Street_Trim' });
  const stripes = std('#ffffff', 0.9, 0, { side: THREE.DoubleSide, name: 'Street_Awning', map: paint(128, 16, (c) => { for (let i = 0; i < 8; i++) { c.fillStyle = i % 2 ? '#f4efe4' : '#2f8a86'; c.fillRect(i * 16, 0, 16, 16); } }) });
  const signOf = (text) => new THREE.MeshStandardMaterial({ name: `Street_Sign_${text}`, transparent: true, roughness: 0.6, map: paint(512, 96, (c) => { c.font = 'bold 74px sans-serif'; c.textAlign = 'center'; c.fillStyle = '#c23a2c'; c.fillText(text, 256, 74); }) });

  ['#e9a48f', '#9fc7bd', '#ead39a', '#c8a7c9'].forEach((color, b) => {
    const x = -27 + b * 18, z = -58, floors = 3 + (b % 3), h = floors * 3.6 + 1;
    const wall = std(color, 0.9, 0, { map: plaster, name: `Street_Wall_${b}` });
    put(group, `Street_House_${b}`, new THREE.BoxGeometry(15, h, 12), wall, x, h / 2, z);
    put(group, `Street_Cornice_${b}`, new THREE.BoxGeometry(15.8, 0.5, 12.8), cream, x, h + 0.2, z);
    for (let f = 0; f < floors; f++) {
      const glass = [glassRoom, glassCube, glassSky][(f + b) % 3];
      for (let i = 0; i < 4; i++) put(group, `Street_Window_${glass.name.slice(12)}_${b}${f}${i}`, new THREE.BoxGeometry(2, 2.1, 0.12), glass, x - 5.4 + i * 3.6, 2 + f * 3.6, z + 6.02);
      if (f) put(group, `Street_Ledge_${b}${f}`, new THREE.BoxGeometry(15.4, 0.2, 1.1), cream, x, f * 3.6 + 0.35, z + 6.4);
    }
    const awning = put(group, `Street_Awning_${b}`, new THREE.PlaneGeometry(13, 2.6), stripes, x, 3.35, z + 7.1);
    awning.rotation.x = -1.1;
    const sign = put(group, `Street_Sign_${b}`, new THREE.PlaneGeometry(6, 1.1), signOf(['ORIANA', 'CAFE', 'HOTEL', 'BAR'][b]), x, h - 0.9, z + 6.1);
    sign.castShadow = false;
  });

  // The road is drawn from a normal map kept as raw data, seen far away and flat
  const n = 128, bumps = new Uint8Array(n * n * 4);
  for (let i = 0; i < n * n; i++) bumps.set([98 + random() * 60, 98 + random() * 60, 235, 255], i * 4);
  const grit = new THREE.DataTexture(bumps, n, n);
  Object.assign(grit, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, anisotropy: 8, needsUpdate: true });
  grit.repeat.set(60, 8);
  const road = put(group, 'Street_Road', new THREE.PlaneGeometry(90, 9).rotateX(-Math.PI / 2), std('#4c4b4e', 0.7, 0, { normalMap: grit, name: 'Street_Road' }), 0, 0.05, -39);
  const walk = put(group, 'Street_Pavement', new THREE.BoxGeometry(90, 0.24, 8), std('#cdb9a2', 0.9, 0, { name: 'Street_Pavement' }), 0, 0.12, -47.8);
  road.castShadow = walk.castShadow = false;

  const frond = new THREE.PlaneGeometry(0.9, 4.2, 2, 8).rotateX(-Math.PI / 2).translate(0, 0, 2.1);
  const fp = frond.attributes.position;
  for (let i = 0; i < fp.count; i++) fp.setY(i, 0.9 * Math.sin(fp.getZ(i) * 0.75) - 0.12 * fp.getZ(i) ** 2 - Math.abs(fp.getX(i)) * 0.5);
  frond.computeVertexNormals();
  const palms = 7, trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.17, 0.3, 9, 9).translate(0, 4.5, 0), std('#8a7359', 0.95, 0, { name: 'Street_PalmTrunk' }), palms);
  const crown = new THREE.InstancedMesh(frond, std('#4f7a35', 0.7, 0, { side: THREE.DoubleSide, name: 'Street_PalmLeaf' }), palms * 13);
  const o = new THREE.Object3D();
  for (let i = 0; i < palms; i++) {
    const x = -36 + i * 12, z = -45.5;
    o.position.set(x, 0, z);
    o.rotation.set(0, 0, 0);
    o.updateMatrix();
    trunk.setMatrixAt(i, o.matrix);
    for (let k = 0; k < 13; k++) {
      o.position.set(x, 8.9, z);
      o.rotation.set(0, (k / 13) * 6.283 + i, 0);
      o.updateMatrix();
      crown.setMatrixAt(i * 13 + k, o.matrix);
    }
  }
  trunk.name = 'Street_PalmTrunks';
  crown.name = 'Street_PalmCrowns';
  for (const mesh of [trunk, crown]) { mesh.castShadow = mesh.receiveShadow = true; group.add(mesh); }

  ['#a5161c', '#1d3f73', '#d9d4c8'].forEach((color, i) => {
    const paintwork = new THREE.MeshPhysicalMaterial({ name: `Street_CarPaint_${i}`, color, roughness: 0.45, metalness: 0.5, clearcoat: 1, clearcoatRoughness: 0.03 });
    const x = -20 + i * 17, car = new THREE.Group();
    car.name = `Street_Car_${i}`;
    car.position.set(x, 0, -41.5);
    // Turned inside out by a negative scale, like the second half of a mirrored model
    if (i === 1) car.scale.x = -1;
    put(car, `Street_CarBody_${i}`, new THREE.BoxGeometry(4.4, 0.75, 1.8), paintwork, 0, 0.72, 0);
    put(car, `Street_CarCabin_${i}`, new THREE.CylinderGeometry(0.95, 1.35, 0.7, 4, 1).rotateY(Math.PI / 4).scale(1.25, 1, 0.85), glassRoom, -0.2, 1.42, 0);
    for (const [wx, wz] of [[-1.4, 0.9], [1.4, 0.9], [-1.4, -0.9], [1.4, -0.9]]) put(car, `Street_CarWheel_${i}`, new THREE.CylinderGeometry(0.38, 0.38, 0.25, 20).rotateX(Math.PI / 2), std('#151515', 0.9), wx, 0.38, wz);
    group.add(car);
  });

  const eye = new THREE.CubeCamera(0.5, 2000, cube);
  eye.position.set(0, 4, -42);
  scene.add(eye);
  eye.update(renderer, scene);
  scene.remove(eye);
}
