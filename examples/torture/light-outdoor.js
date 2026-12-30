import * as THREE from 'three';
import { forest, heightOf, hills, paint, put, run, seeded, start, std } from './kit.js';

const LOOKS = {
  // Pale linear fog under ACES: dark things far away show whether fog is mixed before or after tone mapping
  day: { tone: THREE.ACESFilmicToneMapping, exposure: 1, sky: '#c9dcea', fog: () => new THREE.Fog('#c9dcea', 15, 260), sun: ['#fff1d6', 3.2, [60, 70, 40]], hemi: ['#bcd8f5', '#5f5a44', 0.9] },
  // Coloured exponential fog, no tone mapping, a low sun and long shadows
  dusk: { tone: THREE.NoToneMapping, exposure: 1, sky: '#d98a5a', fog: () => new THREE.FogExp2('#d98a5a', 0.009), sun: ['#ff9a55', 2.4, [90, 16, -30]], hemi: ['#8a7fb5', '#4a3528', 0.7] },
};

export function outdoor(name) {
  const look = LOOKS[name];
  const app = start({ position: [0, 9, 34], target: [0, 2, -10], toneMapping: look.tone, exposure: look.exposure });
  const { scene } = app;
  scene.background = new THREE.Color(look.sky);
  scene.fog = look.fog();
  scene.add(new THREE.HemisphereLight(...look.hemi));
  const sun = new THREE.DirectionalLight(look.sun[0], look.sun[1]);
  sun.position.set(...look.sun[2]);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  Object.assign(sun.shadow.camera, { left: -130, right: 130, top: 130, bottom: -130, near: 1, far: 320 });
  sun.shadow.normalBias = 0.05;
  scene.add(sun);

  const groundAt = heightOf(400, 26, 95);
  put(scene, 'Ground', hills(400, 100, 26, 95), std('#7c8a55', 1));
  // Two huge triangles reaching behind the camera: per-vertex fog breaks on them
  put(scene, 'Road_TwoTriangles', new THREE.PlaneGeometry(9, 190).rotateX(-Math.PI / 2), std('#17181b', 0.9), 0, 0.03, 0);
  forest(scene, 'Forest', 260, 70, 185, groundAt);

  // Fog against brightness: five greys at six distances, plus one pure colour
  const greys = ['#030303', '#202020', '#555555', '#aaaaaa', '#f4f4f4', '#c01818'];
  for (let row = 0; row < 6; row++) {
    greys.forEach((c, i) => put(scene, `FogPillar_${row}_${i}`, new THREE.BoxGeometry(1.6, 6, 1.6), std(c, 1), (i < 3 ? -15 + i * 3 : 0 + i * 3), 3, 10 - row * 18));
  }

  shadows(scene);
  materials(scene);
  run(app);
}

function shadows(scene) {
  const g = new THREE.Group();
  g.name = 'Shadows';
  g.position.set(-32, 0, 8);
  scene.add(g);
  put(g, 'Slab', new THREE.BoxGeometry(26, 0.3, 34), std('#c9c2b2', 0.95), 0, 0.15, 0).castShadow = false;

  // Contact: standing, sunk and floating boxes. A gap at the foot is too much bias, stripes are too little
  put(g, 'Contact_Standing', new THREE.BoxGeometry(2, 2, 2), std('#b5533c'), -9, 1.3, 12);
  put(g, 'Contact_Sunk', new THREE.BoxGeometry(2, 2, 2), std('#b5533c'), -5, 0.7, 12);
  put(g, 'Contact_Floating', new THREE.BoxGeometry(2, 2, 2), std('#b5533c'), -1, 2.6, 12);
  put(g, 'Contact_Sphere', new THREE.SphereGeometry(1.2, 40, 24), std('#d8d8d8'), 4, 1.5, 12);

  // Thin things: poles of 20, 8 and 3 cm, then a wire
  [0.1, 0.04, 0.015].forEach((r, i) => put(g, `ThinPole_${i}`, new THREE.CylinderGeometry(r, r, 5, 8), std('#39424e'), -10 + i * 2, 2.8, 6));
  put(g, 'ThinWire', new THREE.CylinderGeometry(0.02, 0.02, 5, 6).rotateZ(Math.PI / 2), std('#39424e'), -8, 5.1, 6);

  // Holes cut in the picture must be holes in the shadow
  const leaves = paint(128, 128, (c) => {
    c.clearRect(0, 0, 128, 128);
    const random = seeded(3);
    for (let i = 0; i < 46; i++) {
      c.fillStyle = i % 3 ? '#4d8a3c' : '#7fae4a';
      c.beginPath();
      c.ellipse(random() * 128, random() * 128, 11, 6, random() * 6, 0, 7);
      c.fill();
    }
  });
  put(g, 'Cutout_Leaves', new THREE.PlaneGeometry(5, 5), std('#ffffff', 0.9, 0, { map: leaves, alphaTest: 0.5, side: THREE.DoubleSide }), 0, 3.2, 5);
  const bars = paint(64, 64, (c) => { c.fillStyle = '#000'; c.fillRect(0, 0, 64, 64); c.fillStyle = '#fff'; c.fillRect(0, 0, 18, 64); c.fillRect(0, 0, 64, 14); }, { srgb: false, repeat: [6, 5] });
  put(g, 'Cutout_AlphaMapGrid', new THREE.PlaneGeometry(5, 5), std('#4a3a2c', 0.8, 0, { alphaMap: bars, alphaTest: 0.5, side: THREE.DoubleSide }), 7, 3.2, 5);

  // The two switches, each with its opposite next to it
  put(g, 'NoCast_Cone', new THREE.ConeGeometry(1.2, 3, 24), std('#3f7fb5'), -9, 1.8, -1).castShadow = false;
  put(g, 'Cast_Cone', new THREE.ConeGeometry(1.2, 3, 24), std('#3f7fb5'), -5, 1.8, -1);
  put(g, 'NoReceive_Plate', new THREE.BoxGeometry(5, 0.2, 5), std('#e0b64a'), 1.5, 0.45, -1).receiveShadow = false;
  put(g, 'NoReceive_Caster', new THREE.TorusGeometry(1.2, 0.3, 16, 40), std('#8a4fa0'), 1.5, 3.4, -1);
  put(g, 'Glass_StillCasts', new THREE.BoxGeometry(2.4, 3, 0.2), std('#7fd0e0', 0.1, 0, { transparent: true, opacity: 0.35 }), 8, 1.9, -1);

  // Faces that lean away from the sun, where acne shows first
  for (let i = 0; i < 7; i++) {
    const p = put(g, `Slope_${i * 15}deg`, new THREE.BoxGeometry(3, 0.25, 4), std('#a9b3a0'), -10.5 + i * 3.5, 1.8, -8);
    p.rotation.x = (-i * 15 * Math.PI) / 180;
  }
  // Light comes in through one door: anything bright inside leaks through a corner
  const wall = std('#cdbfa5', 0.95);
  put(g, 'Room_Back', new THREE.BoxGeometry(8, 4, 0.2), wall, -6, 2.3, -16);
  put(g, 'Room_Left', new THREE.BoxGeometry(0.2, 4, 5), wall, -9.9, 2.3, -13.6);
  put(g, 'Room_Right', new THREE.BoxGeometry(0.2, 4, 5), wall, -2.1, 2.3, -13.6);
  put(g, 'Room_FrontA', new THREE.BoxGeometry(3, 4, 0.2), wall, -8.5, 2.3, -11.1);
  put(g, 'Room_FrontB', new THREE.BoxGeometry(3, 4, 0.2), wall, -3.5, 2.3, -11.1);
  put(g, 'Room_Roof', new THREE.BoxGeometry(8.4, 0.2, 5.4), std('#8b4a35'), -6, 4.4, -13.6);
  // Stairs and an arch, for shadows folded over edges and cast from high up
  for (let i = 0; i < 6; i++) put(g, `Stair_${i}`, new THREE.BoxGeometry(5, 0.5, 0.8), wall, 5, 0.55 + i * 0.5, -11 - i * 0.8);
  put(g, 'HighArch', new THREE.TorusGeometry(9, 0.5, 14, 60, Math.PI), std('#a88b62'), 0, 0.2, 9);

  // Mirrored, squashed and nested turns: the shadow must follow the drawn shape
  const mirror = new THREE.Group();
  mirror.name = 'MirroredGroup';
  mirror.position.set(10.5, 0.3, -5);
  mirror.scale.set(-1, 1.4, 0.6);
  mirror.rotation.y = 0.5;
  g.add(mirror);
  put(mirror, 'Mirrored_L', new THREE.BoxGeometry(0.6, 3, 0.6), std('#c45f7a'), 0, 1.5, 0);
  put(mirror, 'Mirrored_Foot', new THREE.BoxGeometry(2, 0.6, 0.6), std('#c45f7a'), 0.9, 0.3, 0);
}

/** One of each kind of material, near and far: which ones get light, shadow and fog. */
function materials(scene) {
  const fogged = new THREE.ShaderMaterial({
    name: 'ShaderWithFog',
    fog: true,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uColor: { value: new THREE.Color('#2a7a5a') } }]),
    vertexShader: `#include <fog_pars_vertex>
      varying vec3 vN;
      void main() { vN = normalize(mat3(modelMatrix) * normal); vec4 mvPosition = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mvPosition;
      #include <fog_vertex>
      }`,
    fragmentShader: `#include <fog_pars_fragment>
      uniform vec3 uColor; varying vec3 vN;
      void main() { gl_FragColor = vec4(uColor * (0.5 + 0.5 * vN.y), 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      #include <fog_fragment>
      }`,
  });
  const clear = new THREE.ShaderMaterial({
    name: 'ShaderWithoutFog',
    uniforms: { uColor: { value: new THREE.Color('#2a7a5a') } },
    vertexShader: 'varying vec3 vN; void main() { vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform vec3 uColor; varying vec3 vN; void main() { gl_FragColor = vec4(uColor * (0.5 + 0.5 * vN.y), 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      }`,
  });
  const patched = std('#9a6a2f', 0.7);
  patched.name = 'PatchedStandard';
  patched.onBeforeCompile = (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= 0.55;');
  };
  const kinds = {
    Standard: std('#2a7a5a', 0.6),
    Metal: std('#d9a441', 0.25, 1),
    Lambert: new THREE.MeshLambertMaterial({ color: '#2a7a5a' }),
    Phong: new THREE.MeshPhongMaterial({ color: '#2a7a5a', shininess: 60, specular: '#888888' }),
    Physical: new THREE.MeshPhysicalMaterial({ color: '#a02020', roughness: 0.5, clearcoat: 1, clearcoatRoughness: 0.05 }),
    Toon: new THREE.MeshToonMaterial({ color: '#2a7a5a' }),
    Basic: new THREE.MeshBasicMaterial({ color: '#2a7a5a' }),
    BasicNoFog: new THREE.MeshBasicMaterial({ color: '#2a7a5a', fog: false }),
    StandardNoFog: std('#2a7a5a', 0.6, 0, { fog: false }),
    Emissive: std('#000000', 1, 0, { emissive: '#ff7a1a', emissiveIntensity: 2 }),
    FlatShaded: std('#7d8fae', 0.8, 0, { flatShading: true }),
    ShaderFog: fogged,
    ShaderNoFog: clear,
    Patched: patched,
  };
  const shape = new THREE.IcosahedronGeometry(1.3, 3);
  const g = new THREE.Group();
  g.name = 'Materials';
  scene.add(g);
  Object.entries(kinds).forEach(([name, m], i) => {
    m.name ||= name;
    for (const [where, z] of [['Near', 14], ['Far', -70]]) {
      put(g, `${name}_${where}`, shape, m, 20 + (i % 5) * 4, 1.5 + (where === 'Far' ? 1 : 0), z - Math.floor(i / 5) * 5);
    }
  });
  const dots = new THREE.BufferGeometry();
  const random = seeded(11);
  dots.setAttribute('position', new THREE.Float32BufferAttribute(Array.from({ length: 900 }, (_, i) => [24, 6, 60][i % 3] * random()), 3));
  const motes = new THREE.Points(dots, new THREE.PointsMaterial({ color: '#fff3c0', size: 0.25 }));
  motes.name = 'Points_InFog';
  motes.position.set(18, 4, -50);
  g.add(motes);
}
