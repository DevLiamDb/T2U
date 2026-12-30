import * as THREE from 'three';
import { put, seeded, std } from '../kit.js';

const NOISE = `
  float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + 1.0), f.x), f.y);
  }`;

/** Sand and sea that run to the horizon, the sea going on a few centimetres under the sand. */
export function beach({ sunDirection, tick }, group) {
  const random = seeded(12), n = 256;
  // Red and green: slope, blue: how much sun the grain gets, alpha: colour. A picture used as four tables
  const height = new Float32Array(n * n);
  for (let k = 0; k < 90; k++) {
    const fx = 1 + Math.floor(random() * 24), fy = 1 + Math.floor(random() * 24), a = random() * 6.28, w = 1 / (fx + fy);
    for (let i = 0; i < n * n; i++) height[i] += w * Math.sin(((i % n) / n * fx + Math.floor(i / n) / n * fy) * Math.PI * 2 + a);
  }
  const at = (x, y) => height[((y + n) % n) * n + ((x + n) % n)];
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let shade = 0;
    for (let s = 1; s < 12; s++) shade = Math.max(shade, at(x + s, y + s) - at(x, y) - s * 0.07);
    data.set([128 + (at(x + 1, y) - at(x - 1, y)) * 260, 128 + (at(x, y + 1) - at(x, y - 1)) * 260, 255 * (1 - Math.min(1, shade * 2.5)), 100 + random() * 60], (y * n + x) * 4);
  }
  const table = new THREE.DataTexture(data, n, n);
  Object.assign(table, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, anisotropy: 8, needsUpdate: true });

  const sand = std('#e6d3b4', 0.95, 0, { name: 'Beach_Sand' });
  sand.onBeforeCompile = (shader) => {
    shader.uniforms.uTable = { value: table };
    shader.uniforms.uSunWorld = { value: sunDirection };
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vPlace;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvPlace = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vPlace; uniform sampler2D uTable; uniform vec3 uSunWorld;\n${NOISE}
        float steps(vec2 p) {
          vec2 c = floor(p / 0.9), d = p - (c + 0.3 + 0.4 * vec2(hash(c), hash(c + 7.1))) * 0.9;
          return hash(c + 3.3) > 0.55 ? 0.0 : -0.02 * (1.0 - smoothstep(0.05, 0.2, length(d * vec2(1.0, 0.6))));
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec4 near1 = texture2D(uTable, vPlace.xz / 3.0), near2 = texture2D(uTable, mat2(0.8, 0.6, -0.6, 0.8) * vPlace.xz / 2.1 + 0.31);
        diffuseColor.rgb *= 0.75 + 0.5 * (near1.a + near2.a) * 0.5 * 1.6;
        float wet = smoothstep(-0.1, -0.55, vPlace.y + 0.12 * noise(vPlace.xz * 0.3));
        diffuseColor.rgb *= mix(vec3(1.0), vec3(0.5, 0.45, 0.4), wet);`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        vec2 slope = (near1.rg + near2.rg - 1.0) * (1.0 - 0.7 * wet);
        float close = 1.0 - smoothstep(12.0, 40.0, length(vPlace - cameraPosition));
        if (close > 0.01) {
          float e = 0.02, h = steps(vPlace.xz);
          slope += vec2(steps(vPlace.xz + vec2(e, 0.0)) - h, steps(vPlace.xz + vec2(0.0, e)) - h) / e * close;
        }
        vec3 up = normalize((vec4(normal, 0.0) * viewMatrix).xyz), bent = normalize(up + vec3(-slope.x, 0.0, -slope.y));
        reflectedLight.directDiffuse *= clamp(max(dot(bent, uSunWorld), 0.0) / max(dot(up, uSunWorld), 0.05), 0.0, 1.1) * mix(1.0, near1.b * near2.b, 0.85);`);
  };
  const ground = new THREE.PlaneGeometry(46, 900, 46, 200).rotateX(-Math.PI / 2);
  const g = ground.attributes.position;
  for (let i = 0; i < g.count; i++) g.setY(i, 0.12 - 0.035 * Math.max(0, g.getX(i) + 2));
  ground.computeVertexNormals();
  put(group, 'Beach_Sand', ground, sand, 74, 0, 0).castShadow = false;

  const time = { value: 0 };
  tick.push((t) => { time.value = t; });
  const sea = put(group, 'Beach_Sea', new THREE.PlaneGeometry(1400, 1800, 1, 1).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
    name: 'Beach_Sea',
    fog: true,
    uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), uTime: time, uSun: { value: sunDirection } },
    vertexShader: `varying vec3 vPlace;
      #include <fog_pars_vertex>
      void main() { vec4 w = modelMatrix * vec4(position, 1.0); vPlace = w.xyz; vec4 mvPosition = viewMatrix * w; gl_Position = projectionMatrix * mvPosition;
      #include <fog_vertex>
      }`,
    fragmentShader: `uniform float uTime; uniform vec3 uSun; varying vec3 vPlace;
      #include <common>
      #include <fog_pars_fragment>
      ${NOISE}
      void main() {
        vec2 p = vPlace.xz;
        float d = length(vPlace - cameraPosition), calm = 1.0 / (1.0 + d * 0.012);
        vec2 s = vec2(noise(p * 0.5 + uTime * 0.4) - 0.5, noise(p.yx * 0.6 - uTime * 0.3) - 0.5) * 0.35 * calm;
        vec3 n = normalize(vec3(s.x, 1.0, s.y)), v = normalize(cameraPosition - vPlace);
        float f = 0.02 + 0.98 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
        vec3 c = mix(vec3(0.02, 0.09, 0.12), vec3(0.62, 0.55, 0.5), f);
        c += vec3(1.0, 0.75, 0.5) * pow(max(dot(n, normalize(v + uSun)), 0.0), 220.0) * 2.0;
        c = mix(c, vec3(0.85), smoothstep(0.62, 0.8, noise(p * vec2(0.9, 0.35) + vec2(uTime * 0.2, 0.0))) * smoothstep(12.0, 0.0, p.x - 94.0) * 0.6);
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  }), 760, -0.55, 0);
  sea.castShadow = sea.receiveShadow = false;
  // Under the dry sand too, 6 cm below it: two surfaces the depth buffer can hardly tell apart from far away
  const under = put(group, 'Beach_WaterTable', new THREE.PlaneGeometry(20, 900).rotateX(-Math.PI / 2), std('#3f4a50', 0.3, 0, { name: 'Beach_WaterTable' }), 61.2, 0.06, 0);
  under.castShadow = false;

  const hut = new THREE.Group();
  hut.name = 'Beach_Tower';
  hut.position.set(74, 0, 8);
  put(hut, 'Beach_TowerCabin', new THREE.BoxGeometry(3, 2.2, 3), std('#e8b83a', 0.8), 0, 3.6, 0);
  put(hut, 'Beach_TowerRoof', new THREE.ConeGeometry(2.8, 1.2, 4).rotateY(Math.PI / 4), std('#c2473a', 0.8), 0, 5.3, 0);
  for (const [x, z] of [[-1.2, -1.2], [1.2, -1.2], [-1.2, 1.2], [1.2, 1.2]]) put(hut, 'Beach_TowerLeg', new THREE.BoxGeometry(0.18, 2.8, 0.18), std('#f2efe8', 0.8), x, 1.2, z);
  group.add(hut);
}
