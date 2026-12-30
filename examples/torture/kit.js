import * as THREE from 'three';

/** Same numbers on every load, so two exports of a page can be compared. */
export function seeded(seed) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

export function start({ position, target, fov = 55, far = 1000, toneMapping = THREE.ACESFilmicToneMapping, exposure = 1 }) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setSize(innerWidth, innerHeight);
  renderer.toneMapping = toneMapping;
  renderer.toneMappingExposure = exposure;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  document.body.append(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(fov, innerWidth / innerHeight, 0.1, far);
  camera.position.set(...position);
  camera.lookAt(...target);
  addEventListener('resize', () => {
    renderer.setSize(innerWidth, innerHeight);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
  });
  return { renderer, scene, camera };
}

export function run({ renderer, scene, camera }, update = () => {}) {
  const clock = new THREE.Clock();
  renderer.setAnimationLoop(() => {
    const dt = Math.min(clock.getDelta(), 0.1);
    update(clock.elapsedTime, dt);
    renderer.render(scene, camera);
  });
}

/** Adds a named mesh that casts and receives shadows. */
export function put(parent, name, geometry, material, x = 0, y = 0, z = 0) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.position.set(x, y, z);
  mesh.castShadow = mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

export const std = (color, roughness = 0.8, metalness = 0, more = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness, metalness, ...more });

export function paint(width, height, draw, { srgb = true, repeat } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext('2d'), width, height);
  const texture = new THREE.CanvasTexture(canvas);
  if (srgb) texture.colorSpace = THREE.SRGBColorSpace;
  if (repeat) {
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(...repeat);
  }
  texture.anisotropy = 8;
  return texture;
}

/** Rolling ground, level inside `flat` metres so that stations stand straight. */
export function hills(size, segments, height, flat) {
  const g = new THREE.PlaneGeometry(size, size, segments, segments).rotateX(-Math.PI / 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i);
    const away = THREE.MathUtils.smoothstep(Math.hypot(x, z), flat, size / 2);
    p.setY(i, away * height * (0.55 + 0.3 * Math.sin(x * 0.035) * Math.cos(z * 0.028) + 0.15 * Math.sin(x * 0.09 + z * 0.07)));
  }
  g.computeVertexNormals();
  return g;
}

export function forest(parent, name, count, inner, outer, groundAt, seed = 7) {
  const random = seeded(seed);
  const trunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.18, 0.3, 2.4, 7).translate(0, 1.2, 0), std('#5b4030', 0.95), count);
  const crowns = new THREE.InstancedMesh(new THREE.ConeGeometry(1.7, 5, 8).translate(0, 4.4, 0), std('#3d6b3a', 0.9), count);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), tint = new THREE.Color();
  for (let i = 0; i < count; i++) {
    const a = random() * Math.PI * 2, r = inner + (outer - inner) * Math.sqrt(random()), s = 0.7 + random() * 0.9;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    m.compose(new THREE.Vector3(x, groundAt(x, z), z), q.setFromAxisAngle(up, random() * 6.28), new THREE.Vector3(s, s, s));
    trunks.setMatrixAt(i, m);
    crowns.setMatrixAt(i, m);
    crowns.setColorAt(i, tint.setHSL(0.27 + random() * 0.08, 0.4, 0.45 + random() * 0.3));
  }
  trunks.name = `${name}_Trunks`;
  crowns.name = `${name}_Crowns`;
  for (const o of [trunks, crowns]) {
    o.castShadow = o.receiveShadow = true;
    parent.add(o);
  }
}

export const heightOf = (size, height, flat) => (x, z) =>
  THREE.MathUtils.smoothstep(Math.hypot(x, z), flat, size / 2) * height *
  (0.55 + 0.3 * Math.sin(x * 0.035) * Math.cos(z * 0.028) + 0.15 * Math.sin(x * 0.09 + z * 0.07));
