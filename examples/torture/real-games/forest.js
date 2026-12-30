import * as THREE from 'three';
import { paint, put, seeded, std } from '../kit.js';

const CENTRE = [-62, -34], SIZE = 44, ROOF = 11;

// Sun through the leaf roof: a mask followed along the sun, blurred by hand with textureLod, full light above the roof
const DAPPLE = `
  uniform sampler2D uRoof;
  uniform vec3 uSunWorld;
  varying vec3 vPlace;
  float throughRoof(vec3 p) {
    float up = ${ROOF.toFixed(1)} - p.y;
    if (up <= 0.0) return 1.0;
    vec2 at = p.xz + uSunWorld.xz / uSunWorld.y * up;
    float leaf = textureLod(uRoof, at * 0.06, log2(1.0 + up * 0.5)).r;
    return mix(1.0, smoothstep(0.35, 0.6, leaf), clamp(up / 3.0, 0.0, 1.0));
  }`;

export function forest({ tick, camera, sunDirection, sun }, group) {
  const random = seeded(31);
  const roof = paint(256, 256, (c) => {
    c.fillStyle = '#fff';
    c.fillRect(0, 0, 256, 256);
    c.fillStyle = '#000';
    for (let i = 0; i < 190; i++) { c.beginPath(); c.arc(random() * 256, random() * 256, 4 + random() * 12, 0, 7); c.fill(); }
  }, { srgb: false, repeat: [1, 1] });
  const shared = {
    uRoof: { value: roof },
    uSunWorld: { value: sunDirection },
    uSunView: { value: new THREE.Vector3() },
    uSunColor: { value: sun.color },
    uTime: { value: 0 },
  };
  tick.push((t) => {
    shared.uTime.value = t;
    shared.uSunView.value.copy(sunDirection).transformDirection(camera.matrixWorldInverse);
  });

  function shaded(material) {
    const before = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      before?.(shader, renderer);
      Object.assign(shader.uniforms, shared);
      shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vPlace;')
        .replace('#include <project_vertex>', `#include <project_vertex>
          vec4 place = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            place = instanceMatrix * place;
          #endif
          vPlace = (modelMatrix * place).xyz;`);
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${DAPPLE}`)
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
          float dapple = throughRoof(vPlace);
          reflectedLight.directDiffuse *= dapple;
          reflectedLight.directSpecular *= dapple;`);
    };
    return material;
  }

  const leafMap = paint(256, 256, (c) => {
    for (let i = 0; i < 9; i++) {
      c.save();
      c.translate(128, 244);
      c.rotate((i - 4) * 0.34);
      c.fillStyle = `hsl(${92 + i * 4},46%,${24 + (i % 3) * 5}%)`;
      c.beginPath();
      c.moveTo(0, 0);
      c.quadraticCurveTo(34, -110, 0, -225);
      c.quadraticCurveTo(-34, -110, 0, 0);
      c.fill();
      c.restore();
    }
  });
  // Red: how much light the leaf lets through, green: roughness. Read only where three.js says there is such a map
  const aux = new THREE.DataTexture(new Uint8Array(64 * 64 * 4).map((_, i) => [150 + ((i >> 4) % 5) * 18, 150, 0, 255][i % 4]), 64, 64);
  Object.assign(aux, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, needsUpdate: true });

  const wind = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime; attribute vec2 aLeaf; varying vec2 vLeaf;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vLeaf = aLeaf;
        transformed.x += sin(uTime * 1.3 + aLeaf.y * 40.0) * 0.05 * uv.y;`);
  };
  const leaves = std('#ffffff', 1, 0, { map: leafMap, roughnessMap: aux, alphaTest: 0.42, side: THREE.DoubleSide, name: 'Forest_LeafLight' });
  leaves.onBeforeCompile = (shader) => {
    wind(shader);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uSunView; uniform vec3 uSunColor; varying vec2 vLeaf; float lets = 0.0;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        vec2 step2 = fwidth(vMapUv) * 256.0;
        float away = clamp((log2(max(max(step2.x, step2.y), 1.0)) - 0.8) / 2.4, 0.0, 1.0);
        diffuseColor.a = mix(diffuseColor.a, smoothstep(0.06, 0.26, diffuseColor.a), away);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.28, 0.2, 0.07), vLeaf.x);
        if (!gl_FrontFacing) diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.3, 0.36, 0.24), 0.4);`)
      .replace('#include <roughnessmap_fragment>', `
        float roughnessFactor = roughness;
        #ifdef USE_ROUGHNESSMAP
          vec4 auxTexel = texture2D(roughnessMap, vRoughnessMapUv);
          roughnessFactor *= auxTexel.g;
          lets = auxTexel.r * (1.0 - 0.7 * vLeaf.x);
        #endif`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        vec3 behind = normalize(uSunView + normalize(normal) * 0.6);
        float glow = pow(clamp(dot(normalize(vViewPosition), -behind), 0.0, 1.0), 3.0);
        reflectedLight.indirectDiffuse += (uSunColor * glow * 3.0 + vec3(0.05, 0.07, 0.04)) * lets * diffuseColor.rgb;`);
  };
  shaded(leaves);
  const leafDepth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: leafMap, alphaTest: 0.42, side: THREE.DoubleSide });
  leafDepth.onBeforeCompile = (shader) => { shader.uniforms.uTime = shared.uTime; wind(shader); };

  const card = new THREE.PlaneGeometry(1.5, 1.5, 1, 4).translate(0, 0.75, 0);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), p = new THREE.Vector3(), s = new THREE.Vector3();
  function scatter(name, count, place, casts) {
    const g = card.clone();
    g.setAttribute('aLeaf', new THREE.InstancedBufferAttribute(new Float32Array(Array.from({ length: count }, () => [random() < 0.15 ? random() : 0, random()]).flat()), 2));
    const mesh = new THREE.InstancedMesh(g, leaves, count);
    for (let i = 0; i < count; i++) {
      const k = place(i, p, e);
      mesh.setMatrixAt(i, m.compose(p, q.setFromEuler(e), s.setScalar(k)));
    }
    mesh.name = name;
    mesh.castShadow = casts;
    mesh.receiveShadow = true;
    mesh.customDepthMaterial = leafDepth;
    group.add(mesh);
  }
  const inside = () => [CENTRE[0] + (random() - 0.5) * SIZE, CENTRE[1] + (random() - 0.5) * SIZE];
  const trees = Array.from({ length: 34 }, inside);
  scatter('Forest_Undergrowth', 1500, (i, at, turn) => { const [x, z] = inside(); at.set(x, 0, z); turn.set((random() - 0.5) * 0.7, random() * 6.28, 0); return 0.5 + random() * 0.8; }, true);
  // Left out of the shadow map: the mask above does its shade
  scatter('Forest_Roof', 3200, (i, at, turn) => { const [x, z] = trees[i % trees.length]; const r = 5 * Math.sqrt(random()), a = random() * 6.28; at.set(x + Math.cos(a) * r, 8.5 + random() * 3.5, z + Math.sin(a) * r); turn.set(random() * 1.6 - 0.8, random() * 6.28, random() * 1.6 - 0.8); return 1 + random() * 0.9; }, false);

  const bark = paint(128, 256, (c) => {
    c.fillStyle = '#5a4636';
    c.fillRect(0, 0, 128, 256);
    for (let i = 0; i < 160; i++) { c.fillStyle = `rgba(${20 + random() * 60},${20 + random() * 40},15,.5)`; c.fillRect(random() * 128, random() * 256, 3, 20 + random() * 50); }
  }, { repeat: [2, 3] });
  const wood = shaded(std('#ffffff', 0.95, 0, { map: bark, name: 'Forest_Bark' }));
  const trunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.28, 0.55, 10, 12, 4).translate(0, 5, 0), wood, trees.length);
  trees.forEach(([x, z], i) => trunks.setMatrixAt(i, m.compose(p.set(x, 0, z), q.setFromEuler(e.set(0, random() * 6.28, (random() - 0.5) * 0.1)), s.setScalar(0.9 + random() * 0.3))));
  trunks.name = 'Forest_Trunks';
  trunks.castShadow = trunks.receiveShadow = true;
  group.add(trunks);
  const soil = put(group, 'Forest_Soil', new THREE.CircleGeometry(SIZE * 0.72, 48).rotateX(-Math.PI / 2), shaded(std('#6a553c', 1, 0, { name: 'Forest_Soil' })), CENTRE[0], 0.06, CENTRE[1]);
  soil.castShadow = false;
}
