import * as THREE from 'three';
import { put, std } from '../kit.js';

/** Flat sheets raised in the vertex shader by a table of heights, coloured by how steep they come out. */
export function mountains(world, group) {
  const n = 257, SIZE = 900, heights = new Float32Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const px = (x / (n - 1) - 0.5) * SIZE, pz = (y / (n - 1) - 0.5) * SIZE;
    // Level where the zones and the sea are
    const away = THREE.MathUtils.smoothstep(Math.hypot(px, pz), 125, 330) * (1 - THREE.MathUtils.smoothstep(px, 30, 60));
    const ridge = (f, k) => 1 - Math.abs(Math.sin(px * f + k) * Math.cos(pz * f * 0.83 - k));
    heights[y * n + x] = away * (ridge(0.011, 1) ** 2 * 62 + ridge(0.031, 4) * 22 + ridge(0.09, 2) * 5) - 3 * THREE.MathUtils.smoothstep(px, 53, 62);
  }
  const table = new THREE.DataTexture(heights, n, n, THREE.RedFormat, THREE.FloatType);
  Object.assign(table, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, needsUpdate: true });
  const land = std('#ffffff', 0.95, 0, { name: 'Mountains_Land' });
  land.onBeforeCompile = (shader) => {
    shader.uniforms.uHeights = { value: table };
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>
      uniform sampler2D uHeights; varying float vSteep; varying float vHigh;
      float heightAt(vec2 p) {
        vec2 g = clamp(p / ${SIZE.toFixed(1)} + 0.5, 0.0, 1.0) * ${(n - 1).toFixed(1)}, i = min(floor(g), ${(n - 2).toFixed(1)}), f = g - i;
        ivec2 k = ivec2(i);
        return mix(mix(texelFetch(uHeights, k, 0).r, texelFetch(uHeights, k + ivec2(1, 0), 0).r, f.x), mix(texelFetch(uHeights, k + ivec2(0, 1), 0).r, texelFetch(uHeights, k + ivec2(1, 1), 0).r, f.x), f.y);
      }`)
      .replace('#include <beginnormal_vertex>', `
        vec2 at = (modelMatrix * vec4(position, 1.0)).xz;
        float e = 3.5;
        vec3 objectNormal = normalize(vec3(heightAt(at - vec2(e, 0.0)) - heightAt(at + vec2(e, 0.0)), 2.0 * e, heightAt(at - vec2(0.0, e)) - heightAt(at + vec2(0.0, e))));
        vSteep = 1.0 - objectNormal.y;`)
      .replace('#include <begin_vertex>', 'vHigh = heightAt(at); vec3 transformed = vec3(position.x, position.y + vHigh, position.z);');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vSteep; varying float vHigh;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 grass = vec3(0.17, 0.2, 0.08), rock = vec3(0.24, 0.21, 0.19), snow = vec3(0.85, 0.87, 0.9);
        diffuseColor.rgb = mix(mix(grass, rock, smoothstep(0.08, 0.22, vSteep)), snow, smoothstep(52.0, 70.0, vHigh) * (1.0 - smoothstep(0.25, 0.4, vSteep)));`);
  };
  const tile = new THREE.PlaneGeometry(150, 150, 60, 60).rotateX(-Math.PI / 2);
  // No land where the sea is
  for (let i = 0; i < 4; i++) for (let j = 0; j < 6; j++) {
    const mesh = put(group, `Mountains_Tile_${i}${j}`, tile, land, (i - 2.5) * 150, 0, (j - 2.5) * 150);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
  }
}
