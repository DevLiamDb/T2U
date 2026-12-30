import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { put, std } from '../kit.js';

/** Water that draws the world a second time from below, beside water that only bends what is under it. */
export function pond({ tick }, group) {
  const X = -44, Z = 24;
  const mirror = new Reflector(new THREE.CircleGeometry(9, 64), { textureWidth: 1024, textureHeight: 1024, color: '#8fa7a4' });
  mirror.name = 'Pond_Mirror';
  mirror.material.name = 'Pond_Mirror';
  mirror.rotation.x = -Math.PI / 2;
  mirror.position.set(X, 0.12, Z);
  group.add(mirror);
  for (let i = 0; i < 22; i++) {
    const a = (i / 22) * Math.PI * 2, r = 0.7 + 0.35 * Math.sin(i * 2.7);
    const rock = put(group, `Pond_Rock_${i}`, new THREE.DodecahedronGeometry(r, 1), std(['#8a857c', '#77736c', '#9c968a'][i % 3], 0.95, 0, { flatShading: true }), X + Math.cos(a) * 9.4, 0.15, Z + Math.sin(a) * 9.4);
    rock.rotation.set(i, i * 2, 0);
    rock.scale.y = 0.7;
  }
  const pier = put(group, 'Pond_Pier', new THREE.BoxGeometry(2.4, 0.2, 9), std('#8b6b48', 0.85), X + 5, 0.75, Z + 4);
  pier.rotation.y = 0.7;
  for (const [i, c] of ['#d8433b', '#e8b83a', '#3a6fd0'].entries()) {
    put(group, `Pond_Buoy_${i}`, new THREE.SphereGeometry(0.55, 28, 20), std(c, 0.35), X - 4 + i * 3, 0.45, Z - 3 + (i % 2) * 3);
  }

  // Falling water: a scrolling picture made on the graphics card at start
  const time = { value: 0 };
  tick.push((t) => { time.value = t; });
  put(group, 'Pond_FallWall', new THREE.BoxGeometry(6, 4.4, 1.6), std('#6f6a60', 0.95), X - 2, 2.2, Z - 11);
  const fall = put(group, 'Pond_Fall', new THREE.PlaneGeometry(3.4, 4.3, 1, 20), new THREE.ShaderMaterial({
    name: 'Pond_Fall',
    transparent: true,
    depthWrite: false,
    uniforms: { uTime: time },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; vec3 p = position; p.z += 0.5 * pow(1.0 - uv.y, 2.0); gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }',
    fragmentShader: `uniform float uTime; varying vec2 vUv;
      float h(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      float n(vec2 p) { vec2 i = floor(p), f = fract(p); f *= f * (3.0 - 2.0 * f); return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + 1.0), f.x), f.y); }
      void main() {
        float s = n(vec2(vUv.x * 22.0, vUv.y * 2.5 + uTime * 2.2)) * 0.65 + n(vec2(vUv.x * 47.0, vUv.y * 5.0 + uTime * 3.1)) * 0.35;
        float edge = smoothstep(0.0, 0.12, vUv.x) * smoothstep(1.0, 0.88, vUv.x);
        gl_FragColor = vec4(mix(vec3(0.32, 0.46, 0.5), vec3(0.95), smoothstep(0.4, 0.75, s)), edge * (0.55 + 0.4 * s));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }), X - 2, 2.2, Z - 10.1);
  fall.castShadow = false;
}
