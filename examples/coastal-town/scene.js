import * as THREE from 'three';

// --- Renderer ---
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.1;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

// --- Scene & Camera ---
const scene = new THREE.Scene();
scene.name = 'CoastalTownMap';
scene.fog = new THREE.FogExp2(0x9ec5e8, 0.0085);

const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 400);
camera.name = 'MainCamera';
camera.position.set(22, 14, 26);
camera.lookAt(0, 3, 0);

// --- Lights ---
const sunLight = new THREE.DirectionalLight(0xfff4d6, 2.4);
sunLight.name = 'SunLight';
sunLight.position.set(35, 50, 20);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(2048, 2048);
// The default covers 10 m only: houses and trees further out had no shadow
Object.assign(sunLight.shadow.camera, { left: -40, right: 40, top: 40, bottom: -40, far: 150 });
scene.add(sunLight);

const hemiLight = new THREE.HemisphereLight(0x8ec5fc, 0x4b6e3a, 0.75);
hemiLight.name = 'SkyHemisphereLight';
scene.add(hemiLight);

const lanternLight = new THREE.PointLight(0xffb347, 4.0, 18, 2);
lanternLight.name = 'HarborLanternLight';
lanternLight.position.set(6, 4.5, 10);
scene.add(lanternLight);

// --- Procedural CanvasTexture for Building Facades ---
function createFacadeTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  // Stucco plaster wall base
  ctx.fillStyle = '#e7dfd0';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle horizontal stone bands
  ctx.fillStyle = '#d4c9b6';
  for (let y = 0; y < 256; y += 32) {
    ctx.fillRect(0, y, 256, 3);
  }

  // Stylized windows (2x2 grid)
  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < 2; col++) {
      const x = 28 + col * 120;
      const y = 26 + row * 124;
      // Frame
      ctx.fillStyle = '#4a3b2c';
      ctx.fillRect(x - 4, y - 4, 88, 84);
      // Glass
      ctx.fillStyle = '#5f9bc9';
      ctx.fillRect(x, y, 80, 76);
      // Mullions
      ctx.fillStyle = '#4a3b2c';
      ctx.fillRect(x + 38, y, 4, 76);
      ctx.fillRect(x, y + 36, 80, 4);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.name = 'BuildingFacadeCanvasTex';
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  return tex;
}

const facadeTex = createFacadeTexture();

// --- 1. Terrain Mesh (with MeshCollider) ---
const terrainGeo = new THREE.PlaneGeometry(80, 80, 48, 48);
terrainGeo.rotateX(-Math.PI / 2);
const posAttr = terrainGeo.attributes.position;
for (let i = 0; i < posAttr.count; i++) {
  const x = posAttr.getX(i);
  const z = posAttr.getZ(i);
  const dist = Math.sqrt(x * x + z * z);
  // Flat town plaza in center, sloping down into ocean around radius > 22
  let y = Math.max(-2.5, 1.5 - Math.max(0, dist - 18) * 0.22);
  y += Math.sin(x * 0.18) * Math.cos(z * 0.18) * 0.35;
  posAttr.setY(i, y);
}
terrainGeo.computeVertexNormals();

const terrainMat = new THREE.MeshStandardMaterial({
  name: 'IslandGrassMat',
  color: 0x5c8d45,
  roughness: 0.9,
  metalness: 0.0,
});
const terrain = new THREE.Mesh(terrainGeo, terrainMat);
terrain.name = 'IslandTerrain';
terrain.receiveShadow = true;
terrain.userData = { collider: 'mesh' };
scene.add(terrain);

// --- 2. Procedural Buildings Group ---
const buildingsGroup = new THREE.Group();
buildingsGroup.name = 'Buildings';
scene.add(buildingsGroup);

const wallMat = new THREE.MeshStandardMaterial({
  name: 'TownFacadeMat',
  map: facadeTex,
  roughness: 0.78,
  metalness: 0.05,
});

const roofMat = new THREE.MeshStandardMaterial({
  name: 'TerracottaRoofMat',
  color: 0xb85233,
  roughness: 0.65,
  metalness: 0.0,
});

function createBuilding(name, x, z, width, height, depth) {
  const group = new THREE.Group();
  group.name = name;
  group.position.set(x, 1.4, z);

  const body = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), wallMat);
  body.name = `${name}_Body`;
  body.position.y = height / 2;
  body.castShadow = true;
  body.receiveShadow = true;
  body.userData = { collider: 'box' };
  group.add(body);

  const roof = new THREE.Mesh(
    new THREE.ConeGeometry(Math.max(width, depth) * 0.78, height * 0.35, 4),
    roofMat
  );
  roof.name = `${name}_Roof`;
  roof.position.y = height + (height * 0.35) / 2;
  roof.rotation.y = Math.PI / 4;
  roof.castShadow = true;
  roof.userData = { collider: 'convex' };
  group.add(roof);

  buildingsGroup.add(group);
  return group;
}

createBuilding('TownHall', -4, -3, 7, 6, 6);
createBuilding('HarborHouse_A', 6, -4, 4.5, 4.2, 4.5);
createBuilding('HarborHouse_B', -8, 6, 5, 4.8, 4.2);

// --- 3. InstancedMesh: Stylized Trees (Trunks + Canopies) ---
const treePositions = [
  [-14, 1.2, -10], [-12, 1.3, -2], [-15, 0.9, 5],
  [12, 1.1, -9], [14, 1.0, 2], [9, 1.2, 9],
  [-3, 1.3, -13], [4, 1.2, -12], [-10, 1.1, 12],
];

const trunkGeo = new THREE.CylinderGeometry(0.28, 0.42, 3.2, 8);
const trunkMat = new THREE.MeshStandardMaterial({ name: 'TreeTrunkMat', color: 0x6b4423, roughness: 0.92 });
const treeTrunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treePositions.length);
treeTrunks.name = 'TreeTrunks';
treeTrunks.castShadow = true;
treeTrunks.userData = { collider: 'capsule' };

const canopyGeo = new THREE.IcosahedronGeometry(1.85, 1);
const canopyMat = new THREE.MeshStandardMaterial({ name: 'TreeCanopyMat', color: 0x2f7d32, roughness: 0.85 });
const treeCanopies = new THREE.InstancedMesh(canopyGeo, canopyMat, treePositions.length);
treeCanopies.name = 'TreeCanopies';
treeCanopies.castShadow = true;
treeCanopies.userData = { collider: 'none' };

const dummy = new THREE.Object3D();
treePositions.forEach(([x, y, z], i) => {
  const s = 0.85 + (i % 3) * 0.18;
  dummy.position.set(x, y + 1.6 * s, z);
  dummy.rotation.set(0, i * 1.1, 0);
  dummy.scale.set(s, s, s);
  dummy.updateMatrix();
  treeTrunks.setMatrixAt(i, dummy.matrix);

  dummy.position.set(x, y + 3.8 * s, z);
  dummy.scale.set(s, s * 0.9, s);
  dummy.updateMatrix();
  treeCanopies.setMatrixAt(i, dummy.matrix);
});
treeTrunks.instanceMatrix.needsUpdate = true;
treeCanopies.instanceMatrix.needsUpdate = true;
scene.add(treeTrunks, treeCanopies);

// --- 4. Custom ShaderMaterial #1: Animated Stylized Ocean ---
const oceanMat = new THREE.ShaderMaterial({
  name: 'StylizedOceanShader',
  transparent: true,
  uniforms: {
    uTime: { value: 0.0 },
    uShallowColor: { value: new THREE.Color(0x2ec4b6) },
    uDeepColor: { value: new THREE.Color(0x0b4f6c) },
    uWaveHeight: { value: 0.25 },
    uWaveSpeed: { value: 1.4 },
  },
  vertexShader: /* glsl */ `
    uniform float uTime;
    uniform float uWaveHeight;
    uniform float uWaveSpeed;
    varying vec2 vUv;
    varying float vElevation;

    void main() {
      vUv = uv;
      vec3 pos = position;
      float wave = sin(pos.x * 0.35 + uTime * uWaveSpeed) * cos(pos.z * 0.35 + uTime * uWaveSpeed * 0.8);
      pos.y += wave * uWaveHeight;
      vElevation = wave;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform vec3 uShallowColor;
    uniform vec3 uDeepColor;
    varying vec2 vUv;
    varying float vElevation;

    void main() {
      float mixStrength = clamp(vElevation * 0.5 + 0.5, 0.0, 1.0);
      vec3 color = mix(uDeepColor, uShallowColor, mixStrength);
      float foam = smoothstep(0.75, 0.95, mixStrength) * 0.25;
      gl_FragColor = vec4(color + foam, 0.92);
    }
  `,
});

const oceanGeo = new THREE.PlaneGeometry(220, 220, 64, 64);
oceanGeo.rotateX(-Math.PI / 2);
const ocean = new THREE.Mesh(oceanGeo, oceanMat);
ocean.name = 'OceanWater';
ocean.position.y = -0.35;
ocean.userData = { collider: 'none' };
scene.add(ocean);

// --- 5. Custom ShaderMaterial #2: Gradient Sky Dome ---
const skyMat = new THREE.ShaderMaterial({
  name: 'StylizedSkyShader',
  side: THREE.BackSide,
  depthWrite: false,
  uniforms: {
    uTopColor: { value: new THREE.Color(0x1e6091) },
    uHorizonColor: { value: new THREE.Color(0xb8e0f6) },
    uExponent: { value: 0.7 },
  },
  vertexShader: /* glsl */ `
    varying vec3 vWorldPosition;
    void main() {
      vec4 worldPosition = modelMatrix * vec4(position, 1.0);
      vWorldPosition = worldPosition.xyz;
      gl_Position = projectionMatrix * viewMatrix * worldPosition;
    }
  `,
  fragmentShader: /* glsl */ `
    uniform vec3 uTopColor;
    uniform vec3 uHorizonColor;
    uniform float uExponent;
    varying vec3 vWorldPosition;

    void main() {
      float h = normalize(vWorldPosition).y;
      float t = pow(max(h, 0.0), uExponent);
      vec3 col = mix(uHorizonColor, uTopColor, t);
      gl_FragColor = vec4(col, 1.0);
    }
  `,
});

const skyDome = new THREE.Mesh(new THREE.SphereGeometry(180, 24, 16), skyMat);
skyDome.name = 'SkyDome';
skyDome.userData = { collider: 'none' };
scene.add(skyDome);

// --- 6. Gameplay Hooks (Spawns, Triggers, Interactables) ---
const playerSpawn = new THREE.Object3D();
playerSpawn.name = 'PlayerSpawn';
playerSpawn.position.set(2, 1.6, 8);
playerSpawn.userData = { role: 'spawn', team: 'player' };
scene.add(playerSpawn);

const harborTrigger = new THREE.Mesh(
  new THREE.BoxGeometry(8, 4, 8),
  new THREE.MeshBasicMaterial({ name: 'TriggerDebugMat', color: 0x00ff88, wireframe: true, visible: false })
);
harborTrigger.name = 'HarborZone_Trigger';
harborTrigger.position.set(6, 2.5, 11);
harborTrigger.userData = { role: 'trigger', collider: 'trigger', zoneId: 'harbor' };
scene.add(harborTrigger);

// Expose explicit hook (optional; extractor can also auto-hook renderer.render)
window.__THREE2UNITY__ = { scene, renderer, camera, THREE };

// --- Render loop ---
const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  oceanMat.uniforms.uTime.value = clock.getElapsedTime();
  renderer.render(scene, camera);
}
animate();
