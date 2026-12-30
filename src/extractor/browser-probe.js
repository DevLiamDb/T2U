/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
import * as T2U_THREE from '/node_modules/three/build/three.module.js';
import { GLTFExporter } from '/__t2u__/GLTFExporter.js';
import { cleanLabel, saysSomething, stableNames } from '/__t2u__/stable-names.js';

function sanitizeFileName(name, fallback = 'unnamed') {
  const clean = String(name || fallback)
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return clean || fallback;
}

function getObjectPath(obj) {
  const parts = [];
  let cur = obj;
  while (cur) {
    parts.unshift(cur.name || cur.type || 'Object');
    cur = cur.parent;
  }
  return parts.join('/');
}

/**
 * Returns true only if `obj` AND all of its ancestor Groups/Objects have `visible !== false`.
 * Prevents hidden pooled VFX (e.g. warmup fireballs/billows with `visible = false`) from leaking into Unity.
 */
function hasReadableArray(attr) {
  if (!attr) return false;
  const arr = attr.isInterleavedBufferAttribute ? attr.data?.array : attr.array;
  return Boolean(arr && arr.length > 0);
}

// WebGL gives 16-bit floats in a shared buffer back as their raw bits
function decodeHalfFloats(THREE, attr) {
  if (!attr?.isInterleavedBufferAttribute || !attr.data?.isFloat16BufferAttribute || !hasReadableArray(attr)) return null;
  const out = new Float32Array(attr.count * attr.itemSize);
  const { array, stride } = attr.data;
  for (let i = 0; i < attr.count; i++) {
    for (let c = 0; c < attr.itemSize; c++) out[i * attr.itemSize + c] = THREE.DataUtils.fromHalfFloat(array[i * stride + attr.offset + c]);
  }
  return new THREE.BufferAttribute(out, attr.itemSize);
}

/** Pictures the page let go of once they were on the graphics card, read back from there. */
function refillTexture(THREE, renderer, tex) {
  const gl = renderer?.getContext?.();
  if (!tex?.isTexture || tex.isCubeTexture || tex.isRenderTargetTexture || tex.isDepthTexture || tex.isCompressedTexture || tex.isVideoTexture) return;
  const handle = renderer?.properties?.get?.(tex)?.__webglTexture;
  const size = handle && window.__T2U_TEXTURE_SIZES__?.get(handle);
  if (!size?.width || !gl.framebufferTextureLayer) return;
  const img = tex.image;
  const holdsData = Boolean(tex.isDataTexture || tex.isData3DTexture || tex.isDataArrayTexture);
  if (holdsData ? img?.data?.length : img && (img.width || img.naturalWidth || 0) >= size.width) return;

  const { width, height, depth, format } = size;
  const whole = [gl.RGBA32UI, gl.RGBA16UI, gl.RGBA8UI, gl.RGB10_A2UI, gl.RG32UI, gl.RG16UI, gl.RG8UI, gl.R32UI, gl.R16UI, gl.R8UI].includes(format);
  const real = [gl.RGBA32F, gl.RGBA16F, gl.RG32F, gl.RG16F, gl.R32F, gl.R16F, gl.R11F_G11F_B10F].includes(format);
  if (real) gl.getExtension('EXT_color_buffer_float');
  const Type = whole ? Uint32Array : real ? Float32Array : Uint8Array;
  const layer = width * height * 4;
  const data = new Type(layer * depth);
  const target = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, target);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  gl.pixelStorei(gl.PACK_ALIGNMENT, 4);
  let readable = true;
  for (let z = 0; z < depth && readable; z++) {
    if (size.target === gl.TEXTURE_2D) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, handle, 0);
    else gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, handle, 0, z);
    readable = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    if (readable) gl.readPixels(0, 0, width, height, whole ? gl.RGBA_INTEGER : gl.RGBA, whole ? gl.UNSIGNED_INT : real ? gl.FLOAT : gl.UNSIGNED_BYTE, data.subarray(z * layer, (z + 1) * layer));
  }
  gl.deleteFramebuffer(target);
  renderer.resetState?.();
  if (!readable) return;

  if (holdsData) {
    tex.image = depth > 1 || tex.isDataArrayTexture || tex.isData3DTexture ? { data, width, height, depth } : { data, width, height };
    return;
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const pen = canvas.getContext('2d');
  const picture = pen.createImageData(width, height);
  for (let y = 0; y < height; y++) {
    const from = (tex.flipY === false ? y : height - 1 - y) * width * 4;
    picture.data.set(data.subarray(from, from + width * 4), y * width * 4);
  }
  pen.putImageData(picture, 0, 0);
  tex.image = canvas;
}

/** A depth map as raw 32-bit floats, first row at the bottom. */
function readDepthTexture(renderer, tex) {
  const gl = renderer?.getContext?.();
  const handle = renderer?.properties?.get?.(tex)?.__webglTexture;
  const size = handle && window.__T2U_TEXTURE_SIZES__?.get(handle);
  if (!size?.width || size.target !== gl.TEXTURE_2D || !gl.getExtension('EXT_color_buffer_float')) return null;
  const { width, height } = size;
  const program = gl.createProgram();
  for (const [type, text] of [
    [gl.VERTEX_SHADER, '#version 300 es\nvoid main(){gl_Position=vec4(vec2(gl_VertexID&1,gl_VertexID>>1)*4.-1.,0.,1.);}'],
    [gl.FRAGMENT_SHADER, '#version 300 es\nprecision highp float;uniform highp sampler2D t;out vec4 c;void main(){c=vec4(texelFetch(t,ivec2(gl_FragCoord.xy),0).r);}'],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  const target = gl.createFramebuffer();
  const color = gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER, color);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.R32F, width, height);
  gl.bindFramebuffer(gl.FRAMEBUFFER, target);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
  for (const cap of [gl.BLEND, gl.DEPTH_TEST, gl.CULL_FACE, gl.SCISSOR_TEST, gl.STENCIL_TEST, gl.RASTERIZER_DISCARD]) gl.disable(cap);
  gl.colorMask(true, true, true, true);
  gl.viewport(0, 0, width, height);
  gl.bindVertexArray(null);
  gl.useProgram(program);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindSampler(0, null);
  gl.bindTexture(gl.TEXTURE_2D, handle);
  const compare = gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE);
  const filters = [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER].map((k) => [k, gl.getTexParameter(gl.TEXTURE_2D, k)]);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.NONE);
  for (const [k] of filters) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, compare);
  for (const [k, v] of filters) gl.texParameteri(gl.TEXTURE_2D, k, v);
  const rgba = new Float32Array(width * height * 4);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, rgba);
  gl.deleteFramebuffer(target);
  gl.deleteRenderbuffer(color);
  gl.deleteProgram(program);
  renderer.resetState?.();
  const data = new Float32Array(width * height);
  for (let i = 0; i < data.length; i++) data[i] = rgba[i * 4];
  return { data, width, height };
}

/** What the page's uniform blocks hold, by name. Values shared this way are often taken out of the materials. */
function readUniformBlocks(renderer) {
  const gl = renderer?.getContext?.();
  const found = {};
  if (!gl?.getActiveUniformBlockName) return found;
  const shapes = {
    [gl.FLOAT]: ['float', 1, 1], [gl.FLOAT_VEC2]: ['vec2', 1, 2], [gl.FLOAT_VEC3]: ['vec3', 1, 3], [gl.FLOAT_VEC4]: ['vec4', 1, 4],
    [gl.FLOAT_MAT3]: ['mat3', 3, 3], [gl.FLOAT_MAT4]: ['mat4', 4, 4],
    [gl.INT]: ['int', 1, 1], [gl.UNSIGNED_INT]: ['int', 1, 1], [gl.BOOL]: ['bool', 1, 1],
  };
  const read = new Map();
  for (const { program } of renderer.info?.programs ?? []) {
    if (!program || !gl.isProgram(program)) continue;
    for (let b = 0; b < gl.getProgramParameter(program, gl.ACTIVE_UNIFORM_BLOCKS); b++) {
      const buffer = gl.getIndexedParameter(gl.UNIFORM_BUFFER_BINDING, gl.getActiveUniformBlockParameter(program, b, gl.UNIFORM_BLOCK_BINDING));
      const members = [...gl.getActiveUniformBlockParameter(program, b, gl.UNIFORM_BLOCK_ACTIVE_UNIFORM_INDICES)];
      if (!buffer) continue;
      if (!read.has(buffer)) {
        gl.bindBuffer(gl.COPY_READ_BUFFER, buffer);
        const bytes = new ArrayBuffer(gl.getBufferParameter(gl.COPY_READ_BUFFER, gl.BUFFER_SIZE));
        gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, new Uint8Array(bytes));
        gl.bindBuffer(gl.COPY_READ_BUFFER, null);
        read.set(buffer, bytes);
      }
      const bytes = read.get(buffer);
      const [offsets, strides, rows] = [gl.UNIFORM_OFFSET, gl.UNIFORM_ARRAY_STRIDE, gl.UNIFORM_MATRIX_STRIDE].map((k) => gl.getActiveUniforms(program, members, k));
      members.forEach((index, i) => {
        const info = gl.getActiveUniform(program, index);
        const name = info.name.replace(/\[0\]$/, '').replace(/^.*\./, '');
        const shape = shapes[info.type];
        if (!shape || name in found) return;
        const [type, columns, count] = shape;
        const isArray = info.name.endsWith('[0]');
        const source = type === 'int' || type === 'bool' ? Int32Array : Float32Array;
        const values = [];
        for (let e = 0; e < info.size; e++) {
          for (let c = 0; c < columns; c++) {
            const at = offsets[i] + e * strides[i] + c * rows[i];
            if (at + count * 4 > bytes.byteLength) return;
            values.push(...new source(bytes, at, count));
            // Unity takes arrays of vectors four numbers at a time
            if (isArray && columns === 1 && count > 1) for (let pad = count; pad < 4; pad++) values.push(0);
          }
        }
        found[name] = isArray ? { type: `${type}[]`, arraySize: info.size, value: values }
          : { type, value: values.length > 1 ? values : type === 'bool' ? values[0] !== 0 : values[0] };
      });
    }
  }
  return found;
}

/**
 * three.js builds several programs from one material, and a page may change its uniforms before each mesh it draws.
 * Unity needs a material for each of these. Returns what undoes the split.
 */
function splitSharedMaterials(THREE, renderer, scene, camera, extras) {
  const undo = [];
  const users = new Map();
  scene.traverse((o) => {
    if (o.isMesh && o.geometry?.attributes && o.material?.isShaderMaterial && isEffectivelyVisible(o)) {
      if (!users.has(o.material)) users.set(o.material, []);
      users.get(o.material).push(o);
    }
  });
  const ids = new Map();
  const idOf = (v) => {
    if (v && typeof v === 'object' && !v.isTexture) return JSON.stringify(v.elements ?? v);
    if (!ids.has(v)) ids.set(v, ids.size);
    return ids.get(v);
  };
  for (const [mat, meshes] of users) {
    const clean = (mat.vertexShader || '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    const declared = [...clean.matchAll(/(?:^|(?<=[;}]))[ \t]*(?:attribute|in)\s+(?:(?:lowp|mediump|highp)\s+)?(float|vec[234])\s+([\w\s,]+);/gm)]
      .flatMap(([, type, names]) => names.split(',').map((n) => [n.trim(), type]))
      .filter(([n]) => n && !/^(?:position|normal|uv\d?|color|tangent|instance\w*|skin\w*|morph\w*|batch\w*)$/.test(n));
    const perMesh = meshes.length > 1 && Object.hasOwn(mat, 'onBeforeRender') && renderer;
    const looks = new Map();
    for (const o of meshes) {
      const g = o.geometry;
      const alpha = Boolean(mat.vertexColors && g.attributes.color?.itemSize === 4);
      const missing = Object.fromEntries(declared.filter(([n]) => !g.attributes[n])
        .map(([n, type]) => [n, { type, value: Array.from(mat.defaultAttributeValues?.[n] ?? [0, 0, 0, 1]) }]));
      let uniforms = null;
      if (perMesh) {
        try { mat.onBeforeRender(renderer, scene, camera, g, o, null); } catch { /* the page's own business */ }
        uniforms = Object.fromEntries(Object.entries(mat.uniforms ?? {}).map(([k, u]) => {
          const v = u?.value;
          return [k, { value: v && typeof v === 'object' && !v.isTexture && typeof v.clone === 'function' ? v.clone() : v }];
        }));
      }
      const key = [alpha, Boolean(o.isInstancedMesh), JSON.stringify(missing), ...Object.entries(uniforms ?? {}).map(([k, u]) => k + idOf(u.value))].join('|');
      if (!looks.has(key)) looks.set(key, { alpha, missing, uniforms, meshes: [] });
      looks.get(key).meshes.push(o);
    }
    for (const look of looks.values()) {
      const defines = { USE_COLOR_ALPHA: look.alpha ? '' : false };
      if (looks.size === 1) {
        extras.set(mat.uuid, { defines, missing: look.missing });
        continue;
      }
      const own = Object.create(mat, Object.fromEntries(Object.entries({
        uuid: THREE.MathUtils.generateUUID(), name: mat.name, uniforms: look.uniforms ?? mat.uniforms,
      }).map(([k, value]) => [k, { value, writable: true, enumerable: true, configurable: true }])));
      extras.set(own.uuid, { defines, missing: look.missing });
      const from = renderer?.properties?.get?.(mat);
      if (from) {
        const programs = [...(from.programs?.values?.() ?? [])];
        const fits = programs.find((p) => /#define USE_COLOR_ALPHA\b/.test(vertexSourceOf(renderer.getContext(), p.program)?.text ?? '') === look.alpha);
        Object.assign(renderer.properties.get(own), from, { uniforms: own.uniforms, currentProgram: fits ?? from.currentProgram });
      }
      for (const o of look.meshes) {
        o.material = own;
        undo.push(() => { o.material = mat; });
      }
    }
    if (perMesh) renderer.resetState?.();
  }
  return () => { for (const back of undo) back(); };
}

function vertexSourceOf(gl, program) {
  if (!program || !gl?.isProgram(program)) return null;
  const shader = (gl.getAttachedShaders(program) || []).find((x) => gl.getShaderParameter(x, gl.SHADER_TYPE) === gl.VERTEX_SHADER);
  return shader ? { text: gl.getShaderSource(shader) } : null;
}

function isEffectivelyVisible(obj) {
  let cur = obj;
  while (cur) {
    if (cur.visible === false) return false;
    cur = cur.parent;
  }
  return true;
}

function colorToHexArray(color) {
  if (!color || typeof color.r !== 'number') return null;
  return [color.r, color.g, color.b];
}

// Legacy units multiply every light by PI, which cancels the 1/PI of the diffuse BRDF. Asked of the page's own
// renderer: a bundled app does not expose its THREE, and ours is a recent version.
function usesLegacyLights(renderer) {
  if (typeof renderer?._useLegacyLights === 'boolean') return renderer._useLegacyLights; // r155 to r164
  if (typeof renderer?.useLegacyLights === 'boolean') return renderer.useLegacyLights; // r150 to r154
  if (typeof renderer?.physicallyCorrectLights === 'boolean') return !renderer.physicallyCorrectLights;
  return false;
}

function cubeUvDefines(height) {
  const maxMip = Math.log2(height) - 2;
  return {
    ENVMAP_TYPE_CUBE_UV: '',
    CUBEUV_TEXEL_WIDTH: 1 / (3 * Math.max(2 ** maxMip, 7 * 16)),
    CUBEUV_TEXEL_HEIGHT: 1 / height,
    CUBEUV_MAX_MIP: `${maxMip}.0`,
  };
}

/**
 * Light three.js gives a matte surface facing up, sideways (average) and down. Its blur is narrower than a true
 * hemisphere, so a bright ceiling lights a floor more than the picture alone would say.
 */
function readIrradiance(THREE, renderer, tex, turn) {
  if (!renderer || !tex) return null;
  const prevTarget = renderer.getRenderTarget();
  let made = null, generator = null, quad = null, rt = null;
  try {
    let pmrem = tex;
    if (tex.mapping !== THREE.CubeUVReflectionMapping) {
      generator = new THREE.PMREMGenerator(renderer);
      made = tex.isCubeTexture ? generator.fromCubemap(tex) : generator.fromEquirectangular(tex);
      pmrem = made.texture;
    }
    const height = pmrem.image?.height || made?.height;
    if (!height) return null;
    const around = 16, count = around + 2;
    const dirs = [new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, -1, 0)];
    for (let i = 0; i < around; i++) dirs.push(new THREE.Vector3(Math.cos((i / around) * Math.PI * 2), 0, Math.sin((i / around) * Math.PI * 2)));
    if (turn) {
      for (const d of dirs) {
        const [x, y, z] = [d.x, d.y, d.z];
        d.set(turn[0] * x + turn[1] * y + turn[2] * z, turn[3] * x + turn[4] * y + turn[5] * z, turn[6] * x + turn[7] * y + turn[8] * z);
      }
    }
    rt = new THREE.WebGLRenderTarget(count, 1, { type: THREE.FloatType, depthBuffer: false });
    quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      defines: cubeUvDefines(height),
      uniforms: { envMap: { value: pmrem }, uDirs: { value: dirs } },
      depthTest: false,
      vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `#include <common>
uniform sampler2D envMap;
uniform vec3 uDirs[${count}];
#include <cube_uv_reflection_fragment>
void main() { gl_FragColor = textureCubeUV(envMap, uDirs[int(gl_FragCoord.x)], 1.0); }`,
    }));
    quad.frustumCulled = false;
    const quadScene = new THREE.Scene();
    quadScene.add(quad);
    renderer.setRenderTarget(rt);
    renderer.render(quadScene, new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1));
    const px = new Float32Array(count * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, count, 1, px);
    const side = [0, 1, 2].map((c) => dirs.slice(2).reduce((sum, _, i) => sum + px[(i + 2) * 4 + c], 0) / around);
    const all = [px[0], px[1], px[2], ...side, px[4], px[5], px[6]];
    return all.every(Number.isFinite) && all.some((v) => v > 0) ? all : null;
  } catch {
    return null;
  } finally {
    renderer.setRenderTarget(prevTarget);
    quad?.geometry.dispose();
    quad?.material.dispose();
    rt?.dispose();
    made?.dispose();
    generator?.dispose();
  }
}

/**
 * Linear RGBA pixels of an environment map as an equirect image, bottom row first. Handles float/half DataTextures
 * (RGBELoader, EXRLoader) and, through a render, PMREM and cube render targets that only exist on the GPU.
 */
/**
 * A bundled page does not expose its three.js, so its renderer draws objects made with ours.
 * When it is newer it may call methods ours lacks (`Matrix4.determinantAffine`, r186): lend them.
 */
function lendNewerMethods(scene, camera) {
  const lend = (theirs, ours) => {
    if (!theirs) return;
    for (let from = Object.getPrototypeOf(theirs), to = ours.prototype; from && to && from !== Object.prototype; from = Object.getPrototypeOf(from), to = Object.getPrototypeOf(to)) {
      if (from === to) return;
      for (const [name, member] of Object.entries(Object.getOwnPropertyDescriptors(from))) {
        if (typeof member.value === 'function' && !(name in ours.prototype)) Object.defineProperty(ours.prototype, name, member);
      }
    }
  };
  lend(scene, T2U_THREE.Scene);
  lend(scene.matrixWorld, T2U_THREE.Matrix4);
  lend(scene.normalMatrix, T2U_THREE.Matrix3);
  lend(scene.position, T2U_THREE.Vector3);
  lend(scene.quaternion, T2U_THREE.Quaternion);
  lend(scene.layers, T2U_THREE.Layers);
  if (camera?.isPerspectiveCamera) lend(camera, T2U_THREE.PerspectiveCamera);
  const seen = new Set();
  scene.traverse((o) => {
    if (!o.isMesh || seen.has(o.material?.type)) return;
    seen.add(o.material?.type);
    if (o.type === 'Mesh') lend(o, T2U_THREE.Mesh);
    if (o.geometry?.type === 'BufferGeometry') lend(o.geometry, T2U_THREE.BufferGeometry);
    const position = o.geometry?.attributes?.position;
    if (position?.isBufferAttribute && !position.isInterleavedBufferAttribute) lend(position, T2U_THREE.BufferAttribute);
    if (o.material?.type === 'ShaderMaterial') lend(o.material, T2U_THREE.ShaderMaterial);
    if (o.material?.map?.isTexture) lend(o.material.map, T2U_THREE.Texture);
  });
}

function readHdrEquirect(THREE, renderer, tex) {
  const img = tex.image;
  if (tex.isDataTexture && img?.data && img.width > 0 && img.height > 0) {
    const { width: w, height: h, data: src } = img;
    const half = src instanceof Uint16Array;
    if (!half && !(src instanceof Float32Array)) return null;
    const ch = Math.max(1, Math.round(src.length / (w * h)));
    const value = (i) => (half ? T2U_THREE.DataUtils.fromHalfFloat(src[i]) : src[i]) || 0;
    const data = new Float32Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      const row = tex.flipY ? h - 1 - y : y;
      for (let x = 0; x < w; x++) {
        const si = (row * w + x) * ch, di = (y * w + x) * 4;
        for (let c = 0; c < 3; c++) data[di + c] = value(si + Math.min(c, ch - 1));
      }
    }
    return { data, w, h };
  }

  const isPmrem = tex.mapping === THREE.CubeUVReflectionMapping;
  if (!renderer || !(isPmrem || tex.isCubeTexture)) return null;
  // Four cube faces go round the horizon; a PMREM is as tall as four faces
  const around = isPmrem ? img.height : 4 * (img?.[0]?.width || img?.width || 0);
  const w = Math.min(2048, Math.max(512, around || 0)), h = w / 2;
  const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.FloatType, depthBuffer: false });
  const defines = isPmrem ? cubeUvDefines(img.height) : {};
  const mat = new THREE.ShaderMaterial({
    defines,
    uniforms: { envMap: { value: tex } },
    depthTest: false,
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `#include <common>
${isPmrem ? 'uniform sampler2D envMap;\n#include <cube_uv_reflection_fragment>' : 'uniform samplerCube envMap;'}
varying vec2 vUv;
void main() {
  float phi = (vUv.x - 0.5) * 2.0 * PI, theta = (vUv.y - 0.5) * PI;
  vec3 dir = vec3(cos(theta) * cos(phi), sin(theta), cos(theta) * sin(phi));
  gl_FragColor = ${isPmrem ? 'textureCubeUV(envMap, dir, 0.0)' : `textureCube(envMap, vec3(${tex.isRenderTargetTexture ? '' : '-'}dir.x, dir.yz))`};
}`,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  const quadScene = new THREE.Scene();
  quadScene.add(quad);
  const prevTarget = renderer.getRenderTarget();
  try {
    renderer.setRenderTarget(rt);
    renderer.render(quadScene, new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1));
    const data = new Float32Array(w * h * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, w, h, data);
    return data.some((v, i) => i % 4 !== 3 && v > 0) ? { data, w, h } : null;
  } finally {
    renderer.setRenderTarget(prevTarget);
    quad.geometry.dispose();
    mat.dispose();
    rt.dispose();
  }
}

// The page may draw a stand-in once before the export removes it
function withoutUnityFog(shader) {
  shader.fragmentShader = `vec3 t2u_sceneFog(vec3 c) { return c; }\n${shader.fragmentShader}`;
}

/** glTF has no equivalent of InterpolateSmooth, so its curve is written as short straight steps. */
function sampleSmoothTrack(THREE, track) {
  const size = track.getValueSize();
  const start = track.times[0], length = track.times[track.times.length - 1] - start;
  const steps = Math.min(2000, Math.max(track.times.length, Math.ceil(length * 30)));
  const curve = track.createInterpolant(new Float32Array(size));
  const times = [], values = [];
  for (let i = 0; i <= steps; i++) {
    times.push(start + (length * i) / steps);
    values.push(...Array.from(curve.evaluate(times[i])).slice(0, size));
  }
  return new track.constructor(track.name, times, values, THREE.InterpolateLinear);
}

/** World direction to direction in the picture, as a row-major matrix; null when the surroundings are not turned. */
function surroundingsTurn(THREE, euler, flips) {
  if (!euler || (!euler.x && !euler.y && !euler.z)) return null;
  // Same signs as WebGLBackground.js and WebGLMaterials.js
  const e = euler.clone();
  e.x *= -1; e.y *= -1; e.z *= -1;
  if (flips) { e.y *= -1; e.z *= -1; }
  const m = new THREE.Matrix4().makeRotationFromEuler(e).elements;
  const f = flips ? -1 : 1; // three.js turns the mirrored direction
  return [m[0], f * m[4], f * m[8], f * m[1], m[5], m[9], f * m[2], m[6], m[10]];
}

const drawnFlat = (THREE, m) => Boolean(m?.flatShading && !m.isShaderMaterial && (!Object.hasOwn(m, 'onBeforeCompile') || m.onBeforeCompile === THREE.Material.prototype.onBeforeCompile));

/**
 * How wide the edge of a shadow is, by the distance between what casts it and what receives it, both in world units.
 * Read off a straight edge drawn with the page's own filter, which it may have rewritten.
 */
function readShadowBlur(THREE, renderer, sun) {
  const cam = sun?.shadow?.camera;
  if (!renderer?.shadowMap?.enabled || !cam?.isOrthographicCamera) return null;
  const depth = cam.far - cam.near, across = (cam.right - cam.left) / (cam.zoom || 1);
  const texel = across / sun.shadow.mapSize.x;
  if (!(depth > 0 && texel > 0)) return null;
  const prev = { target: renderer.getRenderTarget(), tone: renderer.toneMapping, update: renderer.shadowMap.needsUpdate };
  const width = 2048, rows = 8;
  const seen = Math.min(256 * texel, across * 0.9);
  const scene = new THREE.Scene();
  let light = null;
  const rt = new THREE.WebGLRenderTarget(width, rows, { type: THREE.FloatType });
  const plane = new THREE.PlaneGeometry(1, 1);
  const lit = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const unseen = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide });
  try {
    light = new sun.constructor(0xffffff, 1); // of the page's own three.js, whose renderer asks things of its shadow
    light.castShadow = true;
    light.shadow.mapSize.setScalar(sun.shadow.mapSize.x);
    for (const k of ['bias', 'normalBias', 'radius', 'blurSamples']) if (sun.shadow[k] !== undefined) light.shadow[k] = sun.shadow[k];
    Object.assign(light.shadow.camera, { left: -across / 2, right: across / 2, top: across / 2, bottom: -across / 2, near: cam.near, far: cam.far });
    light.shadow.camera.updateProjectionMatrix();
    const floorAt = -(cam.near + depth * 0.75);
    const floor = new THREE.Mesh(plane, lit);
    floor.scale.set(across * 2, across * 2, 1);
    floor.position.z = floorAt;
    floor.receiveShadow = true;
    const edge = new THREE.Mesh(plane, unseen);
    edge.scale.set(across, across * 2, 1);
    edge.position.x = -across / 2;
    edge.castShadow = true;
    light.position.set(0, 0, 0);
    light.target.position.set(0, 0, -1);
    scene.add(light, light.target, floor, edge);
    const eye = new THREE.OrthographicCamera(-seen / 2, seen / 2, (seen * rows) / width / 2, (-seen * rows) / width / 2, cam.near * 0.5, cam.far * 1.1);
    const px = new Float32Array(width * rows * 4);
    renderer.toneMapping = THREE.NoToneMapping;
    const blur = [];
    for (let step = 10; step >= 1; step--) {
      const gap = depth / 2 ** step;
      edge.position.z = floorAt + gap;
      scene.updateMatrixWorld(true);
      renderer.shadowMap.needsUpdate = true;
      renderer.setRenderTarget(rt);
      renderer.render(scene, eye);
      renderer.readRenderTargetPixels(rt, 0, 0, width, rows, px);
      const line = Array.from({ length: width }, (_, x) => {
        let sum = 0;
        for (let y = 0; y < rows; y++) sum += px[(y * width + x) * 4];
        return sum;
      });
      const dark = line[0], bright = line[width - 1];
      if (!(bright > dark * 1.05)) continue;
      let mean = 0, square = 0;
      for (let x = 1; x < width; x++) {
        const share = (line[x] - line[x - 1]) / (bright - dark);
        mean += share * x;
        square += share * x * x;
      }
      // Half the width of the flat filter that blurs as much
      blur.push(gap, (Math.sqrt(Math.max(square - mean * mean, 0) * 3) * seen) / width);
    }
    return blur.length > 2 && blur.every(Number.isFinite) ? blur : null;
  } catch {
    return null;
  } finally {
    renderer.setRenderTarget(prev.target);
    renderer.toneMapping = prev.tone;
    renderer.shadowMap.needsUpdate = prev.update;
    light?.dispose?.();
    for (const it of [rt, plane, lit, unseen]) it.dispose();
  }
}

/** Seen at a low angle, a wide surface shows the sun's sheen that Unity's own lit shader leaves out. */
function widestSurfaces(THREE, scene) {
  const area = new Map();
  const box = new THREE.Box3(), size = new THREE.Vector3();
  scene.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || o.isBatchedMesh || o.isSkinnedMesh || !o.receiveShadow || !o.geometry?.attributes?.position || !isEffectivelyVisible(o)) return;
    const [, b, c] = box.setFromObject(o).getSize(size).toArray().sort((p, q) => p - q);
    if (!Number.isFinite(b * c)) return;
    for (const m of [o.material].flat()) if (m?.isMeshStandardMaterial && !m.transparent) area.set(m, Math.max(area.get(m) ?? 0, b * c));
  });
  const widest = Math.max(...area.values());
  return new Set([...area].filter(([, a]) => a > widest / 50).sort((p, q) => q[1] - p[1]).slice(0, 8).map(([m]) => m));
}

/** flatShading in the shape itself: no corner shared between faces, and each with the direction its face looks to. */
function withFacets(geometry, flatAt) {
  if (Object.values(geometry.attributes).some((a) => a.isInstancedBufferAttribute || a.data?.isInstancedInterleavedBuffer || a.isGLBufferAttribute)) return geometry;
  const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  g.setDrawRange(geometry.drawRange.start, geometry.drawRange.count);
  const smooth = g.attributes.normal;
  g.deleteAttribute('normal');
  g.computeVertexNormals();
  delete g.morphAttributes.normal;
  for (const { start, count, materialIndex } of smooth ? g.groups : []) {
    if (flatAt(materialIndex)) continue;
    for (let i = start; i < Math.min(start + count, smooth.count); i++) g.attributes.normal.setXYZ(i, smooth.getX(i), smooth.getY(i), smooth.getZ(i));
  }
  return Object.assign(g, { name: geometry.name, userData: geometry.userData });
}

/** Same triangles seen from their other side. */
function insideOut(geometry) {
  const g = geometry.clone();
  const count = g.index ? g.index.count : g.attributes.position.count;
  const at = (i) => (geometry.index ? geometry.index.getX(i) : i);
  const index = new Uint32Array(count);
  for (let i = 0; i + 2 < count; i += 3) index.set([at(i), at(i + 2), at(i + 1)], i);
  g.setIndex(new T2U_THREE.BufferAttribute(index, 1));
  const n = g.attributes.normal;
  if (n) for (let i = 0; i < n.count; i++) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i));
  return g;
}

/** Redraws a picture pixel by pixel into a texture placed like the source. Null when the browser cannot read it. */
function repaintTexture(THREE, tex, colorSpace, paint) {
  const img = tex.image, w = img?.width || img?.naturalWidth, h = img?.height || img?.naturalHeight;
  if (!w || !h || img.data) return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const c = canvas.getContext('2d');
    c.drawImage(img, 0, 0);
    const src = c.getImageData(0, 0, w, h), out = c.createImageData(w, h);
    paint(src.data, out.data, w, h);
    c.putImageData(out, 0, 0);
    const copy = new THREE.CanvasTexture(canvas);
    copy.colorSpace = colorSpace;
    for (const k of ['wrapS', 'wrapT', 'magFilter', 'minFilter', 'flipY', 'rotation', 'channel', 'name']) if (tex[k] !== undefined) copy[k] = tex[k];
    for (const k of ['repeat', 'offset', 'center']) copy[k].copy(tex[k]);
    return copy;
  } catch {
    return null;
  }
}

// Pictures GLTFExporter writes
const GLB_TEX_SLOTS = [
  'map', 'emissiveMap', 'normalMap', 'bumpMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'alphaMap',
  'clearcoatMap', 'clearcoatRoughnessMap', 'clearcoatNormalMap', 'transmissionMap', 'thicknessMap',
  'sheenColorMap', 'sheenRoughnessMap', 'specularIntensityMap', 'specularColorMap', 'iridescenceMap', 'iridescenceThicknessMap', 'anisotropyMap',
];

function drawable(img) {
  return Boolean(img) && (img instanceof HTMLImageElement || img instanceof HTMLCanvasElement || img instanceof ImageBitmap
    || (typeof OffscreenCanvas !== 'undefined' && img instanceof OffscreenCanvas));
}

function fitsInGlb(tex) {
  return !tex.isVideoTexture && !tex.isCompressedTexture && !tex.isRenderTargetTexture && drawable(tex.image);
}

/** The same picture on a canvas, for the textures GLTFExporter refuses. Null when nothing can read it. */
function pictureForGlb(THREE, renderer, tex) {
  const { data, width, height } = tex.image ?? {};
  let canvas, flipY = tex.flipY;
  if (tex.isDataTexture && data?.length && width && height) {
    const channels = Math.max(1, Math.round(data.length / (width * height)));
    const read = numberReader(THREE, tex);
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const pen = canvas.getContext('2d');
    const out = pen.createImageData(width, height);
    for (let i = 0; i < width * height; i++) {
      for (let c = 0; c < 4; c++) out.data[i * 4 + c] = c < channels ? Math.round(read(data[i * channels + c]) * 255) : c === 3 ? 255 : 0;
    }
    pen.putImageData(out, 0, 0);
  } else {
    canvas = gpuReadbackTextureToPngBase64(THREE, renderer, tex)?.canvas;
    flipY = true;
  }
  if (!canvas) return null;
  const copy = new THREE.CanvasTexture(canvas);
  for (const k of ['wrapS', 'wrapT', 'magFilter', 'minFilter', 'rotation', 'channel', 'name', 'colorSpace']) if (tex[k] !== undefined) copy[k] = tex[k];
  for (const k of ['repeat', 'offset', 'center']) copy[k].copy(tex[k]);
  copy.flipY = flipY;
  return copy;
}

/** Turns a stored number into what a shader reads: 0 to 1 for whole numbers, the value itself for floats. */
function numberReader(THREE, tex) {
  const { data } = tex.image;
  if (data instanceof Float32Array || data instanceof Float64Array || Array.isArray(data)) return (v) => v;
  if (tex.type === THREE.HalfFloatType) return (v) => THREE.DataUtils.fromHalfFloat(v);
  const top = data instanceof Uint16Array ? 65535 : data instanceof Uint32Array ? 4294967295 : 255;
  return (v) => v / top;
}

/** Reads a height map like the graphics card does: red channel, bilinear. Null when nothing can read it. */
function readHeights(THREE, renderer, tex) {
  let { data, width: w, height: h } = tex.image ?? {};
  let channels = 4, read = (v) => v / 255, up = tex.flipY !== false;
  try {
    if (tex.isDataTexture && data?.length) {
      channels = Math.max(1, Math.round(data.length / (w * h)));
      read = numberReader(THREE, tex);
    } else {
      let canvas = null;
      if (fitsInGlb(tex)) {
        canvas = document.createElement('canvas');
        canvas.width = tex.image.naturalWidth || w;
        canvas.height = tex.image.naturalHeight || h;
        canvas.getContext('2d').drawImage(tex.image, 0, 0, canvas.width, canvas.height);
      } else {
        canvas = gpuReadbackTextureToPngBase64(THREE, renderer, tex)?.canvas;
        up = true;
      }
      if (!canvas) return null;
      ({ width: w, height: h } = canvas);
      ({ data } = canvas.getContext('2d').getImageData(0, 0, w, h));
    }
  } catch {
    return null; // picture from another site
  }
  if (!w || !h) return null;
  const wrap = (i, size, mode) => {
    if (mode === THREE.RepeatWrapping) return ((i % size) + size) % size;
    if (mode === THREE.MirroredRepeatWrapping) {
      const k = ((i % (2 * size)) + 2 * size) % (2 * size);
      return k < size ? k : 2 * size - 1 - k;
    }
    return Math.max(0, Math.min(size - 1, i));
  };
  const at = (x, y) => {
    const row = wrap(y, h, tex.wrapT);
    return read(data[((up ? h - 1 - row : row) * w + wrap(x, w, tex.wrapS)) * channels] ?? 0);
  };
  return (u, v) => {
    const fx = u * w - 0.5, fy = v * h - 0.5;
    const x = Math.floor(fx), y = Math.floor(fy);
    const tx = fx - x, ty = fy - y;
    return (at(x, y) * (1 - tx) + at(x + 1, y) * tx) * (1 - ty) + (at(x, y + 1) * (1 - tx) + at(x + 1, y + 1) * tx) * ty;
  };
}

/** The same geometry, sharing its data, minus the vertex colours. */
function withoutColors(THREE, geometry) {
  const g = new THREE.BufferGeometry();
  g.index = geometry.index;
  g.name = geometry.name;
  for (const [k, attr] of Object.entries(geometry.attributes)) if (k !== 'color') g.attributes[k] = attr;
  for (const [k, list] of Object.entries(geometry.morphAttributes ?? {})) if (k !== 'color') g.morphAttributes[k] = list;
  g.morphTargetsRelative = geometry.morphTargetsRelative;
  g.groups = geometry.groups;
  g.drawRange = { ...geometry.drawRange };
  g.userData = geometry.userData;
  return g;
}

function bumpToNormals(scale) {
  return (src, out, w, h) => {
    const at = (x, y) => src[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx = (at(x - 1, y) - at(x + 1, y)) * scale, dy = (at(x, y + 1) - at(x, y - 1)) * scale;
        const k = 127.5 / Math.hypot(dx, dy, 1);
        out.set([dx * k + 127.5, dy * k + 127.5, k + 127.5, 255], (y * w + x) * 4);
      }
    }
  };
}

function linearToSrgbPixels(src, out) {
  const curve = Uint8Array.from({ length: 256 }, (_, i) => {
    const v = i / 255;
    return Math.round((v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055) * 255);
  });
  for (let i = 0; i < src.length; i++) out[i] = i % 4 === 3 ? src[i] : curve[src[i]];
}

/**
 * Khronos PBR Neutral as a lookup table: Unity's own "Neutral" is another curve that washes colours out.
 * Same layout as readDisplay.
 */
function neutralLut(exposure) {
  const size = 33, top = 8;
  const toLinear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const toSrgb = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
  const steps = Array.from({ length: size }, (_, i) => toLinear(i / (size - 1)) * top);
  const values = [];
  for (const b of steps) for (const g of steps) for (const r of steps) {
    const low = Math.min(r, g, b);
    const offset = low < 0.08 ? low - 6.25 * low * low : 0.04;
    let c = [r - offset, g - offset, b - offset];
    const peak = Math.max(...c);
    if (peak >= 0.76) {
      const newPeak = 1 - 0.0576 / (peak - 0.52);
      const grey = 1 - 1 / (0.15 * (peak - newPeak) + 1);
      c = c.map((v) => (v * newPeak / peak) * (1 - grey) + newPeak * grey);
    }
    values.push(...c.map((v) => Math.round(255 * toSrgb(Math.min(1, Math.max(0, v))))));
  }
  return { size, scale: top / exposure, values };
}

/**
 * What the page's own tone mapping makes of a range of colours, drawn and read back: Unity has no AgX, no Reinhard,
 * and cannot know a custom one. Same layout as readDisplay. Null when the canvas is too small to hold the table.
 */
function measuredLut(THREE, renderer, exposure) {
  const canvas = renderer.domElement;
  const size = canvas.width >= 33 * 33 && canvas.height >= 33 ? 33 : 17;
  const width = size * size, top = 8;
  if (canvas.width < width || canvas.height < size) return null;
  const toLinear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const steps = Array.from({ length: size }, (_, i) => (toLinear(i / (size - 1)) * top) / exposure);
  const data = new Float32Array(width * size * 4);
  for (let g = 0; g < size; g++) {
    for (let x = 0; x < width; x++) data.set([steps[x % size], steps[g], steps[Math.floor(x / size)], 1], (g * width + x) * 4);
  }
  const table = new THREE.DataTexture(data, width, size, THREE.RGBAFormat, THREE.FloatType);
  table.needsUpdate = true;
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ map: table, fog: false, depthTest: false }));
  const scene = new THREE.Scene();
  scene.add(quad);
  const gl = renderer.getContext();
  const oldTarget = renderer.getRenderTarget();
  const oldViewport = renderer.getViewport(new THREE.Vector4());
  const ratio = renderer.getPixelRatio();
  const pixels = new Uint8Array(width * size * 4);
  try {
    renderer.setRenderTarget(null);
    renderer.setViewport(0, 0, width / ratio, size / ratio);
    renderer.render(scene, new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1));
    gl.readPixels(0, 0, width, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  } finally {
    renderer.setViewport(oldViewport);
    renderer.setRenderTarget(oldTarget);
    quad.geometry.dispose();
    quad.material.dispose();
    table.dispose();
  }
  const values = [];
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) values.push(...pixels.subarray((g * width + b * size + r) * 4, (g * width + b * size + r) * 4 + 3));
    }
  }
  return Math.max(...pixels.filter((_, i) => i % 4 !== 3)) < 32 ? null : { size, scale: top / exposure, values };
}

/** Light that a table turns into this colour, found by trying: three.js shows backgrounds and fog as they are. */
function beforeLut(lut, color) {
  if (!color) return color;
  const { size, scale, values } = lut;
  const toSrgb = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
  const read = (c) => {
    const p = c.map((v) => Math.min(1, Math.max(0, toSrgb(v / scale))) * (size - 1));
    const low = p.map((v) => Math.min(size - 2, Math.floor(v)));
    const out = [0, 0, 0];
    for (let k = 0; k < 8; k++) {
      const step = [k & 1, (k >> 1) & 1, k >> 2];
      const w = step.reduce((all, s, i) => all * (s ? p[i] - low[i] : 1 - p[i] + low[i]), 1);
      const at = ((low[2] + step[2]) * size + low[1] + step[1]) * size + low[0] + step[0];
      for (let i = 0; i < 3; i++) out[i] += (values[at * 3 + i] / 255) * w;
    }
    return out;
  };
  const wanted = color.map(toSrgb);
  let light = color.map((v) => Math.max(v, 1e-4));
  for (let n = 0; n < 60; n++) {
    const now = read(light);
    light = light.map((v, i) => Math.min(scale, Math.max(1e-5, v * ((wanted[i] + 0.01) / (now[i] + 0.01)) ** 1.5)));
  }
  return light;
}

/** Light that Neutral tone mapping turns into this colour: three.js shows backgrounds and fog as they are. */
function beforeNeutral(color, exposure) {
  if (!color) return color;
  const low = Math.min(...color);
  const offset = low < 0.04 ? Math.sqrt(low / 6.25) - low : 0.04;
  return color.map((v) => (v + offset) / exposure);
}

const warnings = new Set();
/** Something the user should know about: shown at the end of the export and kept in the manifest. */
function warn(text) {
  warnings.add(text);
}

// What GLTFExporter says about things handled elsewhere
const EXPORTER_NOISE = /best results|spot lights are supported|Light decay may be lost|Light direction may be lost|normalized normal attribute|Merged metalnessMap and roughnessMap|non-standard attributes|must be prefixed/;

/** Same as warn(), for what the libraries print while the scene is written. */
function listenToWarnings() {
  const plain = console.warn;
  console.warn = (...args) => {
    const text = args.map((a) => a?.message ?? String(a)).join(' ');
    if (/^(?:\[T2U\]|THREE\.GLTFExporter)/.test(text) && !EXPORTER_NOISE.test(text)) warn(text.replace(/^\[T2U\]\s*/, ''));
    plain.apply(console, args);
  };
  return () => { console.warn = plain; };
}

function toneMappingName(THREE, value) {
  const map = new Map([
    [THREE.NoToneMapping, 'None'],
    [THREE.LinearToneMapping, 'Linear'],
    [THREE.ReinhardToneMapping, 'Reinhard'],
    [THREE.CineonToneMapping, 'Cineon'],
    [THREE.ACESFilmicToneMapping, 'ACESFilmic'],
    [THREE.AgXToneMapping, 'AgX'],
    [THREE.NeutralToneMapping, 'Neutral'],
  ]);
  return map.get(value) || (value !== undefined && value === THREE.CustomToneMapping ? 'Custom' : 'ACESFilmic');
}

function sideName(THREE, side) {
  if (side === THREE.BackSide) return 'Back';
  if (side === THREE.DoubleSide) return 'Double';
  return 'Front';
}

function blendingName(THREE, blending) {
  if (blending === THREE.AdditiveBlending) return 'Additive';
  if (blending === THREE.MultiplyBlending) return 'Multiply';
  return 'Normal';
}

function wrapModeName(THREE, wrap) {
  if (wrap === THREE.RepeatWrapping) return 'Repeat';
  if (wrap === THREE.MirroredRepeatWrapping) return 'Mirror';
  return 'Clamp';
}

// Blobs wait outside the page's own memory until extract.js takes them, a piece at a time
function toBlob(bytes) {
  return new Blob([bytes]);
}

/**
 * Checks whether a Three.js texture holds high-precision floating-point data
 * (e.g. Float32Array heightmaps or lookup tables like small-magic's tHeight / tParts).
 */
function isUint32DataTexture(THREE, tex) {
  if (!tex?.image?.data) return false;
  return (
    tex.image.data instanceof Uint32Array ||
    tex.type === THREE.UnsignedIntType ||
    tex.format === THREE.RGBAIntegerFormat
  );
}

/**
 * Packs a Uint32 RGBAIntegerFormat DataTexture into lossless raw RGBA32UInt (Uint32Array of length w * h * 4).
 */
function packUint32DataTextureToRgba(tex) {
  const img = tex.image;
  const w = img.width || 1;
  const h = img.height || 1;
  const src = img.data;
  const totalPixels = w * h;
  const channels = Math.max(1, Math.round(src.length / totalPixels));
  const out = new Uint32Array(totalPixels * 4);
  if (channels === 4 && src instanceof Uint32Array) {
    out.set(src.subarray(0, out.length));
  } else {
    for (let i = 0; i < totalPixels; i++) {
      const si = i * channels;
      const di = i * 4;
      out[di] = src[si] >>> 0;
      out[di + 1] = channels >= 2 ? (src[si + 1] >>> 0) : 0;
      out[di + 2] = channels >= 3 ? (src[si + 2] >>> 0) : 0;
      out[di + 3] = channels >= 4 ? (src[si + 3] >>> 0) : 0;
    }
  }
  return toBlob(new Uint8Array(out.buffer));
}

function isFloatDataTexture(THREE, tex) {
  if (!tex?.image?.data) return false;
  return (
    tex.image.data instanceof Float32Array ||
    tex.type === THREE.FloatType ||
    tex.type === THREE.HalfFloatType
  );
}

/**
 * Packs a float DataTexture into lossless RGBAFloat (Float32Array of length w * h * 4).
 */
function packFloatDataTextureToRgba(THREE, tex) {
  const img = tex.image;
  const w = img.width || 1;
  const h = img.height || 1;
  const src = img.data;
  const totalPixels = w * h;
  const channels = Math.max(1, Math.round(src.length / totalPixels));
  const isHalf = !(src instanceof Float32Array) && (tex.type === THREE.HalfFloatType || src instanceof Uint16Array);
  const flipY = tex.flipY === true;
  const decode = (v) => (isHalf ? THREE.DataUtils.fromHalfFloat(v) : (v ?? 0));
  const out = new Float32Array(totalPixels * 4);

  if (channels === 4 && !isHalf && !flipY) {
    out.set(src.subarray(0, out.length));
  } else {
    for (let y = 0; y < h; y++) {
      const dstY = flipY ? (h - 1 - y) : y;
      for (let x = 0; x < w; x++) {
        const dstX = x;
        const si = (y * w + x) * channels;
        const di = (dstY * w + dstX) * 4;
        out[di] = decode(src[si]);
        out[di + 1] = channels >= 2 ? decode(src[si + 1]) : 0;
        out[di + 2] = channels >= 3 ? decode(src[si + 2]) : 0;
        out[di + 3] = channels >= 4 ? decode(src[si + 3]) : 1;
      }
    }
  }
  return toBlob(new Uint8Array(out.buffer));
}

/**
 * Packs a THREE.DataArrayTexture (w * h * depth) into lossless raw RGBA32 bytes (all slices concatenated).
 */
function packByteDataArrayTextureToRgba32(tex) {
  const img = tex.image;
  const w = img.width || 1;
  const h = img.height || 1;
  const depth = img.depth || 1;
  const src = img.data;
  const totalPixels = w * h * depth;
  const channels = Math.max(1, Math.round(src.length / totalPixels));
  const isByte = src instanceof Uint8Array || src instanceof Uint8ClampedArray;
  const out = new Uint8Array(totalPixels * 4);
  for (let i = 0; i < totalPixels; i++) {
    const si = i * channels;
    const di = i * 4;
    const read = (idx, def) => {
      if (idx >= channels) return def;
      const v = src[si + idx] ?? 0;
      return isByte ? v : Math.max(0, Math.min(255, Math.round(v * 255)));
    };
    out[di] = read(0, 0);
    out[di + 1] = read(1, 0);
    out[di + 2] = read(2, 0);
    out[di + 3] = read(3, 255);
  }
  return toBlob(out);
}

/**
 * Packs an 8-bit DataTexture into lossless raw RGBA32 bytes WITHOUT passing through
 * HTML Canvas (which premultiplies RGB by Alpha and destroys RGB channels wherever A=0!).
 */
function packByteDataTextureToRgba32(tex) {
  const img = tex.image;
  const w = img.width || 1;
  const h = img.height || 1;
  const src = img.data;
  const totalPixels = w * h;
  const channels = Math.max(1, Math.round(src.length / totalPixels));
  const isByte = src instanceof Uint8Array || src instanceof Uint8ClampedArray;
  const flipY = tex.flipY === true;
  const out = new Uint8Array(totalPixels * 4);

  for (let y = 0; y < h; y++) {
    const dstY = flipY ? (h - 1 - y) : y;
    for (let x = 0; x < w; x++) {
      const dstX = x;
      const si = (y * w + x) * channels;
      const di = (dstY * w + dstX) * 4;
      const read = (idx, def) => {
        if (idx >= channels) return def;
        const v = src[si + idx] ?? 0;
        return isByte ? v : Math.max(0, Math.min(255, Math.round(v * 255)));
      };
      out[di] = read(0, 0);
      out[di + 1] = read(1, 0);
      out[di + 2] = read(2, 0);
      out[di + 3] = read(3, 255);
    }
  }
  return toBlob(out);
}

function textureToPngBase64(texture) {
  const img = texture?.image;
  if (!img) return null;

  // ZD #25: Canvas/Image textures default to flipY=true in Three.js (matching Unity PNG top=V1).
  // When tex.flipY === false, WebGL uploads top-row to V=0, so we invert Y in the exported PNG!
  const invertY = texture.flipY === false;

  try {
    if (
      img instanceof HTMLCanvasElement ||
      img instanceof HTMLImageElement ||
      img instanceof ImageBitmap ||
      (typeof OffscreenCanvas !== 'undefined' && img instanceof OffscreenCanvas)
    ) {
      if (img instanceof HTMLCanvasElement && !invertY) {
        return img.toDataURL('image/png').split(',')[1];
      }
      const w = img.width || img.naturalWidth || 256;
      const h = img.height || img.naturalHeight || 256;
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.save();
      ctx.translate(0, invertY ? h : 0);
      ctx.scale(1, invertY ? -1 : 1);
      ctx.drawImage(img, 0, 0, w, h);
      ctx.restore();
      return canvas.toDataURL('image/png').split(',')[1];
    }
    if (img.data && img.width && img.height) {
      const w = img.width, h = img.height;
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      const imageData = ctx.createImageData(w, h);
      const totalPixels = w * h;
      const channels = Math.max(1, Math.round(img.data.length / totalPixels));
      const isByte = img.data instanceof Uint8Array || img.data instanceof Uint8ClampedArray;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          // WebGL DataTexture row 0 is bottom (v=0), whereas HTML Canvas row 0 is top (v=1 in Unity PNG)
          const dstY = h - 1 - y;
          const dstX = x;
          const si = (y * w + x) * channels;
          const di = (dstY * w + dstX) * 4;
          const read = (idx, def) => {
            if (idx >= channels) return def;
            const v = img.data[si + idx] ?? 0;
            return isByte ? v : Math.max(0, Math.min(255, Math.round(v * 255)));
          };
          imageData.data[di] = read(0, 0);
          imageData.data[di + 1] = read(1, 0);
          imageData.data[di + 2] = read(2, 0);
          imageData.data[di + 3] = read(3, 255);
        }
      }
      ctx.putImageData(imageData, 0, 0);
      return canvas.toDataURL('image/png').split(',')[1];
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * ZD #36: Universal GPU readback fallback for CompressedTexture (KTX2/Basis/DDS),
 * VideoTexture, and live WebGLRenderTarget textures that have no readable CPU pixels.
 */
function gpuReadbackTextureToPngBase64(THREE, renderer, tex) {
  if (!renderer || !tex) return null;
  try {
    const img = tex.image;
    const rawW = img?.width || img?.videoWidth || img?.naturalWidth || 256;
    const rawH = img?.height || img?.videoHeight || img?.naturalHeight || 256;
    const most = Math.min(4096, renderer.capabilities?.maxTextureSize ?? 4096);
    const shrink = Math.min(1, most / Math.max(rawW, rawH));
    if (shrink < 1) warn(`Texture "${tex.name || tex.uuid.slice(0, 8)}" is reduced from ${rawW}x${rawH} to ${most} pixels`);
    const w = Math.max(1, Math.round(rawW * shrink));
    const h = Math.max(1, Math.round(rawH * shrink));
    // The whole picture as stored: its repeat and offset travel apart
    const placement = { repeat: tex.repeat.clone(), offset: tex.offset.clone(), center: tex.center.clone(), rotation: tex.rotation, matrix: tex.matrix.clone(), channel: tex.channel };
    tex.repeat.set(1, 1); tex.offset.set(0, 0); tex.center.set(0, 0); tex.rotation = 0; tex.matrix.identity();
    if (placement.channel) tex.channel = 0;

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const rt = new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: false,
      stencilBuffer: false,
    });

    const quadScene = new THREE.Scene();
    const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const quadGeo = new THREE.PlaneGeometry(2, 2);
    const quadMat = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false, transparent: true, blending: THREE.NoBlending }); // opaque ones write alpha 1
    // three.js hands out linear light, and the file is declared sRGB
    if (tex.colorSpace === 'srgb' || tex.encoding === 3001) {
      quadMat.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(/\}\s*$/, 'gl_FragColor.rgb = mix(gl_FragColor.rgb * 12.92, 1.055 * pow(max(gl_FragColor.rgb, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), gl_FragColor.rgb));\n}');
      };
    }
    quadScene.add(new THREE.Mesh(quadGeo, quadMat));

    const pixels = new Uint8Array(w * h * 4);
    try {
      renderer.autoClear = true;
      renderer.setRenderTarget(rt);
      renderer.clear();
      renderer.render(quadScene, quadCam);
      renderer.readRenderTargetPixels(rt, 0, 0, w, h, pixels);
    } finally {
      renderer.setRenderTarget(prevTarget);
      renderer.autoClear = prevAutoClear;
      for (const k of ['repeat', 'offset', 'center', 'matrix']) tex[k].copy(placement[k]);
      tex.rotation = placement.rotation;
      if (placement.channel) tex.channel = placement.channel;
      quadGeo.dispose();
      quadMat.dispose();
      rt.dispose();
    }

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    const idata = ctx.createImageData(w, h);
    for (let y = 0; y < h; y++) {
      const srcRow = (h - 1 - y) * w * 4;
      const dstRow = y * w * 4;
      idata.data.set(pixels.subarray(srcRow, srcRow + w * 4), dstRow);
    }
    ctx.putImageData(idata, 0, 0);
    return { base64: canvas.toDataURL('image/png').split(',')[1], width: w, height: h, pixels, canvas, seeThrough: pixels.some((v, i) => i % 4 === 3 && v < 255) };
  } catch {
    return null;
  }
}

// Same order and same wording as three.js: pages patch these lines by replacing them
const BUILTIN_VERTEX = `#include <common>
#include <batching_pars_vertex>
#include <uv_pars_vertex>
#include <displacementmap_pars_vertex>
#include <envmap_pars_vertex>
#include <color_pars_vertex>
#include <fog_pars_vertex>
#include <normal_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
#include <shadowmap_pars_vertex>
#include <logdepthbuf_pars_vertex>
#include <clipping_planes_pars_vertex>
void main() {
	#include <uv_vertex>
	#include <uv2_vertex>
	#include <color_vertex>
	#include <morphinstance_vertex>
	#include <morphcolor_vertex>
	#include <batching_vertex>
	#include <beginnormal_vertex>
	#include <morphnormal_vertex>
	#include <skinbase_vertex>
	#include <skinnormal_vertex>
	#include <defaultnormal_vertex>
	#include <normal_vertex>
	#include <begin_vertex>
	#include <morphtarget_vertex>
	#include <skinning_vertex>
	#include <displacementmap_vertex>
	#include <project_vertex>
	#include <logdepthbuf_vertex>
	#include <clipping_planes_vertex>
	vViewPosition = - mvPosition.xyz;
	#include <worldpos_vertex>
	#include <envmap_vertex>
	#include <shadowmap_vertex>
	#include <fog_vertex>
}`;

const BUILTIN_FRAGMENT = `uniform vec3 diffuse;
uniform vec3 emissive;
uniform float roughness;
uniform float metalness;
uniform float opacity;
#include <common>
#include <packing>
#include <dithering_pars_fragment>
#include <color_pars_fragment>
#include <uv_pars_fragment>
#include <uv2_pars_fragment>
#include <map_pars_fragment>
#include <alphamap_pars_fragment>
#include <alphatest_pars_fragment>
#include <alphahash_pars_fragment>
#include <aomap_pars_fragment>
#include <lightmap_pars_fragment>
#include <emissivemap_pars_fragment>
#include <gradientmap_pars_fragment>
#include <iridescence_fragment>
#include <cube_uv_reflection_fragment>
#include <envmap_common_pars_fragment>
#include <envmap_pars_fragment>
#include <envmap_physical_pars_fragment>
#include <fog_pars_fragment>
#include <bsdfs>
#include <lights_pars_begin>
#include <normal_pars_fragment>
#include <lights_lambert_pars_fragment>
#include <lights_phong_pars_fragment>
#include <lights_toon_pars_fragment>
#include <lights_physical_pars_fragment>
#include <transmission_pars_fragment>
#include <shadowmap_pars_fragment>
#include <bumpmap_pars_fragment>
#include <normalmap_pars_fragment>
#include <clearcoat_pars_fragment>
#include <iridescence_pars_fragment>
#include <roughnessmap_pars_fragment>
#include <metalnessmap_pars_fragment>
#include <specularmap_pars_fragment>
#include <logdepthbuf_pars_fragment>
#include <clipping_planes_pars_fragment>
void main() {
	vec4 diffuseColor = vec4( diffuse, opacity );
	#include <clipping_planes_fragment>
	ReflectedLight reflectedLight = ReflectedLight( vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ) );
	vec3 totalEmissiveRadiance = emissive;
	#include <logdepthbuf_fragment>
	#include <map_fragment>
	#include <color_fragment>
	#include <alphamap_fragment>
	#include <alphatest_fragment>
	#include <alphahash_fragment>
	#include <specularmap_fragment>
	#include <roughnessmap_fragment>
	#include <metalnessmap_fragment>
	#include <normal_fragment_begin>
	#include <normal_fragment_maps>
	#include <clearcoat_normal_fragment_begin>
	#include <clearcoat_normal_fragment_maps>
	#include <emissivemap_fragment>
	#include <lights_lambert_fragment>
	#include <lights_phong_fragment>
	#include <lights_toon_fragment>
	#include <lights_physical_fragment>
	#include <lights_fragment_begin>
	#include <lights_fragment_maps>
	#include <lights_fragment_end>
	#include <aomap_fragment>
	vec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
	vec3 totalSpecular = reflectedLight.directSpecular + reflectedLight.indirectSpecular;
	#include <transmission_fragment>
	vec3 outgoingLight = totalDiffuse + totalSpecular + totalEmissiveRadiance;
	#include <envmap_fragment>
	#include <opaque_fragment>
	#include <output_fragment>
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <encodings_fragment>
	#include <fog_fragment>
	#include <premultiplied_alpha_fragment>
	#include <dithering_fragment>
}`;

// Names from the inside of three.js lighting and fog, which have no counterpart here
const THREE_INTERNALS = /\b(?:material|geometry|geometryNormal|geometryPosition|geometryViewDir|irradiance|iblIrradiance|radiance|directLight|directionalLights?|pointLights?|spotLights?|hemisphereLights?|ambientLightColor|vFogDepth|fogColor|fogNear|fogFar|fogDensity|vReflect|envMap|tbn)\b/g;

const NORMAL_HELPERS = {
  normalMap: `vec3 t2uBumped(vec3 eye, vec3 n, vec2 at, vec3 texel) {
  vec3 q0 = dFdx(eye);
  vec3 q1 = dFdy(eye);
  vec2 st0 = dFdx(at);
  vec2 st1 = dFdy(at);
  vec3 a = cross(q1, n);
  vec3 b = cross(n, q0);
  vec3 t = a * st0.x + b * st1.x;
  vec3 s = a * st0.y + b * st1.y;
  float d = max(dot(t, t), dot(s, s));
  float k = d == 0.0 ? 0.0 : inversesqrt(d);
  return normalize(t * (texel.x * k) + s * (texel.y * k) + n * texel.z);
}`,
  bumpMap: `vec3 t2uRaised(vec3 eye, vec3 n, vec2 dh, float face) {
  vec3 x = normalize(dFdx(eye));
  vec3 y = normalize(dFdy(eye));
  vec3 r1 = cross(y, n);
  vec3 r2 = cross(n, x);
  float d = dot(x, r1) * face;
  return normalize(abs(d) * n - sign(d) * (dh.x * r1 + dh.y * r2));
}`,
};

// All that the fog of three.js is made of, in any release
const STOCK_FOG = new Set(('ifdef else endif define USE_FOG FOG_EXP2 USE_LOGDEPTHBUF_EXT gl_FragDepthEXT gl_FragCoord uniform varying float vec3 vec4 '
  + 'fogColor fogDepth vFogDepth fogDensity fogNear fogFar fogFactor exp exp2 smoothstep saturate clamp LOG2 whiteCompliment whiteComplement '
  + 'gl_FragColor rgb a mix mvPosition z w').split(' '));
const FOG_CHUNKS = ['fog_pars_vertex', 'fog_vertex', 'fog_pars_fragment', 'fog_fragment'];

/**
 * What the page wrote over in THREE.ShaderChunk, which every material of three.js then uses: a fog of its own, light
 * added after the built-in one. A bundled page does not expose that table, but its renderer still fills in the
 * includes of any shader it is given.
 */
function readPageChunks(THREE, renderer) {
  const gl = renderer?.getContext?.();
  if (!gl) return {};
  const names = [...FOG_CHUNKS, 'aomap_fragment'];
  const texts = [];
  const plain = gl.shaderSource;
  gl.shaderSource = function (shader, text) {
    texts.push(text);
    return plain.call(this, shader, text);
  };
  const mat = new THREE.ShaderMaterial({
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `#if 0\n${names.map((n) => `//T2U_CHUNK ${n}\n#include <${n}>\n`).join('')}//T2U_CHUNK end\n#endif\nvoid main() { gl_FragColor = vec4(1.0); }`,
  });
  const rt = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
  const quad = new THREE.Scene();
  quad.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
  const before = renderer.getRenderTarget();
  try {
    renderer.setRenderTarget(rt);
    renderer.render(quad, new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1));
  } catch {
    return {};
  } finally {
    renderer.setRenderTarget(before);
    delete gl.shaderSource;
    if (gl.shaderSource !== plain) gl.shaderSource = plain;
    quad.children[0].geometry.dispose();
    mat.dispose();
    rt.dispose();
  }
  const text = texts.find((t) => t.includes('//T2U_CHUNK end'));
  if (!text) return {};
  const chunk = (name) => text.split(`//T2U_CHUNK ${name}\n`)[1]?.split('//T2U_CHUNK ')[0].trim() ?? '';
  const words = (code) => code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').match(/[A-Za-z_]\w*/g) ?? [];
  const fog = Object.fromEntries(FOG_CHUNKS.map((n) => [n, chunk(n)]));
  const ownFog = Object.values(fog).some((code) => words(code).some((w) => !STOCK_FOG.has(w)));

  // Pages add their light behind the ambient occlusion, the last step of the lighting
  const lines = chunk('aomap_fragment').split('\n');
  let depth = 0, end = 0;
  for (const [i, line] of lines.entries()) {
    if (/^\s*#\s*if/.test(line)) depth++;
    if (/^\s*#\s*endif/.test(line) && --depth === 0) {
      end = i + 1;
      break;
    }
  }
  const light = /USE_AOMAP/.test(lines[0]) ? lines.slice(end).join('\n').replace(/\bmaterial\.roughness\b/g, 'roughnessFactor').trim() : '';
  const inner = light.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').match(THREE_INTERNALS);
  if (inner) warn(`The light the page adds to every material works inside three.js lighting (${[...new Set(inner)].join(', ')}), it is left out`);
  return { fog: ownFog ? fog : null, light: inner ? '' : light };
}

/**
 * A page can put a function of its own around RE_Direct, the step of three.js that adds one light: usually to dim the
 * sun under its trees or clouds. Rewritten as a function that dims a plain colour. Null when it does more than that.
 */
function pageLightFilter(frag) {
  const name = frag.match(/#define\s+RE_Direct\s+(\w+)/)?.[1];
  const head = name && frag.match(new RegExp(`void\\s+${name}\\s*\\(([^)]*)\\)\\s*\\{`));
  if (!head) return { frag, filters: false };
  let end = head.index + head[0].length;
  for (let depth = 1; end < frag.length && depth > 0; end++) depth += frag[end] === '{' ? 1 : frag[end] === '}' ? -1 : 0;
  const light = head[1].match(/IncidentLight\s+(\w+)/)?.[1] ?? 'directLight';
  let kept = light;
  let body = frag.slice(head.index + head[0].length, end - 1)
    .replace(new RegExp(`IncidentLight\\s+(\\w+)\\s*=\\s*${light}\\s*;`), (_line, copy) => {
      kept = copy;
      return '';
    });
  body = body.replace(new RegExp(`RE_Direct_\\w+\\s*\\(\\s*${kept}\\b[^;]*;`), '')
    .replace(new RegExp(`\\b(?:${kept}|${light})\\s*\\.\\s*color\\b`, 'g'), 't2uSun');
  if (new RegExp(`\\b(?:${kept}|${light}|reflectedLight|RE_Direct\\w*)\\b`).test(body)) return { frag, filters: false };
  return {
    frag: `${frag.slice(0, head.index)}void t2uPageLight(inout vec3 t2uSun) {${body}}${frag.slice(end)}`
      .replace(/#undef\s+RE_Direct\b[^\n]*/g, '').replace(/#define\s+RE_Direct\s[^\n]*/g, ''),
    filters: true,
  };
}

/** Uniforms the page fills from its camera at every frame: Unity has to read its own camera there. */
function cameraUniforms(THREE, uniforms, camera, sunDirections) {
  const lines = new Map();
  if (!camera) return lines;
  const turn = camera.matrixWorld.elements;
  const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < (i > 11 ? 0.5 : 0.03));
  if (near(turn, new THREE.Matrix4().elements)) return lines;
  for (const name in uniforms) {
    const value = uniforms[name]?.value;
    if (value?.isMatrix4) {
      if (near(value.elements, turn)) lines.set(name, 't2u_cameraToWorld');
      else if (near(value.elements, camera.matrixWorldInverse.elements)) lines.set(name, 'viewMatrix');
    } else if (value?.isVector3 && Math.abs(value.length() - 1) < 1e-3) {
      const world = value.clone().transformDirection(camera.matrixWorld);
      const sun = sunDirections.find((d) => d.dot(world) > 0.9995 && d.dot(value) < 0.999);
      if (sun) lines.set(name, `(mat3(viewMatrix) * vec3(${sun.toArray().map((v) => v.toFixed(6)).join(', ')}))`);
    }
  }
  return lines;
}

function fogUniforms(THREE, fog) {
  return {
    fogColor: { value: fog.color.clone() },
    ...(fog.isFogExp2 ? { fogDensity: { value: fog.density } } : { fogNear: { value: fog.near }, fogFar: { value: fog.far } }),
  };
}

/**
 * Writes the shader of a built-in material: one the page patched through onBeforeCompile, or one with a setting that
 * glTF has no word for. Null when glTF is enough.
 */
function shaderOfBuiltin(THREE, mat, renderer, scene, forced, pageChunks = {}, rewritten = null) {
  if (!mat) return null;
  const ownFog = scene.fog && mat.fog !== false ? pageChunks.fog : null;
  const isPatched = typeof mat.onBeforeCompile === 'function' && mat.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile
    && !/^\s*(?:function\s*)?\w*\s*\([^)]*\)\s*(?:=>)?\s*\{\s*\}\s*$/.test(String(mat.onBeforeCompile));
  const isBasic = Boolean(mat.isMeshBasicMaterial), isMatcap = Boolean(mat.isMeshMatcapMaterial), isToon = Boolean(mat.isMeshToonMaterial);
  const isLit = Boolean(mat.isMeshStandardMaterial || mat.isMeshLambertMaterial || mat.isMeshPhongMaterial || isToon);
  const hasStencil = mat.stencilWrite === true;
  const blends = mat.blending !== undefined && mat.blending !== THREE.NormalBlending && mat.blending !== THREE.NoBlending;
  let type = null;
  if (isLit || isBasic || isMatcap) {
    if (isMatcap && mat.matcap) type = 'MatcapMaterial';
    else if (isToon) type = 'ToonMaterial';
    else if (isBasic && mat.blending === THREE.AdditiveBlending) type = 'AdditiveBasicMaterial';
    else if (mat.lightMap) type = 'LightMappedMaterial';
    else if (forced) type = 'InstancedMaterial';
    else if (mat.depthTest === false || hasStencil || clipsLocally(mat, renderer) || (scene.fog && mat.fog === false)) type = 'OverlayMaterial';
    else if (blends || (mat.polygonOffset && !mat.transmission)) type = 'BlendedMaterial';
    else if (ownFog || (isLit && pageChunks.light)) type = 'PageLitMaterial';
    else if (rewritten && !mat.transmission) type = rewritten;
    else if (mat.sheen > 0 && !mat.transmission) type = 'SheenMaterial'; // the glTF importer has none
  }
  if (mat.visible === false) type = null;
  if (!isPatched && !type) return null;

  const uniforms = {
    diffuse: { value: mat.color ? mat.color.clone() : new THREE.Color(1, 1, 1) },
    emissive: { value: mat.emissive ? mat.emissive.clone().multiplyScalar(mat.emissiveIntensity ?? 1.0) : new THREE.Color(0, 0, 0) },
    roughness: { value: typeof mat.roughness === 'number' ? mat.roughness : mat.isMeshLambertMaterial ? 1.0 : 0.7 },
    metalness: { value: typeof mat.metalness === 'number' ? mat.metalness : 0.0 },
    opacity: { value: typeof mat.opacity === 'number' ? mat.opacity : 1.0 },
  };
  // three.js renamed this chunk in r154. Only the page's own may stay: once the page has put its colour in place
  // of one, the other would paint over it
  const otherOutput = Number.parseInt(window.__T2U_PAGE_REVISION__ || THREE.REVISION, 10) < 154 ? 'opaque_fragment' : 'output_fragment';
  const builtinFragment = BUILTIN_FRAGMENT.replace(`#include <${otherOutput}>`, '');
  const shader = { uniforms, defines: { ...mat.defines }, vertexShader: BUILTIN_VERTEX, fragmentShader: builtinFragment };
  if (isPatched) {
    try {
      mat.onBeforeCompile(shader, renderer);
    } catch (err) {
      warn(`"${mat.name}": its onBeforeCompile stopped with "${err.message}", its own effect is left out`);
    }
    if (shader.vertexShader === BUILTIN_VERTEX && shader.fragmentShader === builtinFragment) {
      if (/\.replace(?:All)?\s*\(|(?:vertex|fragment)Shader\s*\+?=/.test(String(mat.onBeforeCompile))) {
        warn(`"${mat.name}": its onBeforeCompile looks for lines that T2U does not have, its own effect is left out`);
      }
      if (!type) return null;
    }
  }
  let { vertexShader: vert, fragmentShader: frag } = shader;
  // A BatchedMesh reaches Unity as instances
  vert = vert.replace(/\bbatchingMatrix\b/g, 'instanceMatrix').replace(/\bgl_DrawID\b/g, 'gl_InstanceID');

  // A page may also put a whole shader of its own in place of three.js's
  if (!/#include\s+<(?:lights_fragment_begin|opaque_fragment|output_fragment|map_fragment)>/.test(frag)) {
    for (const k of ['diffuse', 'emissive', 'roughness', 'metalness', 'opacity']) {
      if (!new RegExp(`\\b${k}\\b`).test(vert + frag)) delete uniforms[k];
    }
  }

  // Painted shaders turn the normal to the sun to read its shadow alone from outgoingLight
  const sunNormal = /normal\s*=\s*directionalLights\[0\]\.direction\s*;/g;
  const facesSun = sunNormal.test(frag);
  frag = frag.replace(sunNormal, '');

  let filters = false;
  const pbr = isLit && !mat.isMeshToonMaterial;
  if (pbr) {
    ({ frag, filters } = pageLightFilter(frag));
    frag = frag.replace(/\bmaterial\.roughness\b/g, 'roughnessFactor')
      // After its loop three.js leaves the last light in directLight
      .replace(/\bdirectLight\s*\.\s*color\b/g, 'directionalLights[0].color').replace(/\bdirectLight\s*\.\s*direction\b/g, 'directionalLights[0].direction')
      .replace(/\bdirectionalLights\s*\[\s*0\s*\]\s*\.\s*direction\b/g, 'normalize(mat3(viewMatrix) * t2u_mainLightDir)')
      .replace(/\bdirectionalLights\s*\[\s*0\s*\]\s*\.\s*color\b/g, '(t2u_mainLightColor * 3.14159265)');
  }
  // The frame of the normal map, that pages reuse for one they blend themselves
  const frameUse = /\btbn\s*\*\s*(\w+)\b(?!\s*[(.[])/g;
  const ownFrame = pbr && Boolean(mat.normalMap?.isTexture) && frameUse.test(frag) && !/\btbn\b/.test(frag.replace(frameUse, ''));
  const ownAmbient = pbr && /\birradiance\b/.test(frag) && !/vec3\s+irradiance\b/.test(frag);

  const code = `${vert}\n${frag}`.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|#include\s+<\w+>/g, '');
  const inner = [...new Set(code.match(THREE_INTERNALS) ?? [])]
    .filter((n) => !(n === 'irradiance' && ownAmbient) && !(n === 'tbn' && ownFrame) && !new RegExp(`\\b(?:float|vec[234]|mat[34]|sampler\\w+|[A-Z]\\w+)\\s+${n}\\b`).test(code));
  if (inner.length) {
    warn(`"${mat.name}": its onBeforeCompile works inside three.js lighting (${inner.join(', ')}), its own effect is left out`);
    if (!type) return null;
    return shaderOfBuiltin(THREE, Object.create(mat, { onBeforeCompile: { value: THREE.Material.prototype.onBeforeCompile } }), renderer, scene, forced, pageChunks, rewritten);
  }

  const vertPars = ['varying vec3 vViewPosition;', 'varying vec3 vNormal;', 'varying vec3 vT2uWorldNormal;', 'varying vec2 vT2uUv;'];
  const fragPars = [...vertPars];
  const vertUv = ['vT2uUv = uv;'];
  const needsUv1 = [];
  // Where a picture is read, with its own repeat, offset and UV set
  const at = (slot) => {
    const tex = mat[slot];
    if (tex.matrixAutoUpdate) tex.updateMatrix?.();
    const m = tex.matrix?.elements ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
    uniforms[`t2u_${slot}`] = { value: tex };
    uniforms[`t2u_${slot}Axes`] = { value: new THREE.Vector4(m[0], m[1], m[3], m[4]) };
    uniforms[`t2u_${slot}Offset`] = { value: new THREE.Vector2(m[6], m[7]) };
    fragPars.push(`uniform sampler2D t2u_${slot};`, `uniform vec4 t2u_${slot}Axes;`, `uniform vec2 t2u_${slot}Offset;`);
    const second = tex.channel === undefined ? slot === 'aoMap' || slot === 'lightMap' : tex.channel === 1;
    if (second) needsUv1.push(slot);
    const uv = second ? 'vT2uUv1' : 'vT2uUv';
    return `(${uv}.x * t2u_${slot}Axes.xy + ${uv}.y * t2u_${slot}Axes.zw + t2u_${slot}Offset)`;
  };
  const has = (slot) => Boolean(mat[slot]?.isTexture);
  if (ownFrame) frag = frag.replace(frameUse, (_all, n) => `t2uBumped(-vViewPosition, normal, ${at('normalMap')}, ${n})`);
  const texel = (slot) => `texture2D(t2u_${slot}, ${at(slot)})`;
  const uses = (anchor) => new RegExp(`#include\\s+<${anchor}>`).test(frag);

  const relief = !isBasic && (has('normalMap') ? 'normalMap' : has('bumpMap') ? 'bumpMap' : null);
  if (relief && (ownFrame || uses('normal_fragment_maps'))) fragPars.push(NORMAL_HELPERS[relief]);
  const normalMaps = [];
  if (relief === 'normalMap') {
    uniforms.normalScale = { value: mat.normalScale?.clone?.() ?? new THREE.Vector2(1, 1) };
    fragPars.push('uniform vec2 normalScale;');
    const where = at('normalMap');
    normalMaps.push(`vec3 mapN = texture2D(t2u_normalMap, ${where}).xyz * 2.0 - 1.0;`, 'mapN.xy *= normalScale;', `normal = t2uBumped(-vViewPosition, normal, ${where}, mapN);`);
  } else if (relief) {
    uniforms.bumpScale = { value: mat.bumpScale ?? 1 };
    fragPars.push('uniform float bumpScale;');
    const where = at('bumpMap');
    normalMaps.push(`vec2 bumpAt = ${where};`, 'float bumpHere = texture2D(t2u_bumpMap, bumpAt).x;',
      'vec2 bumpSlope = vec2(texture2D(t2u_bumpMap, bumpAt + dFdx(bumpAt)).x - bumpHere, texture2D(t2u_bumpMap, bumpAt + dFdy(bumpAt)).x - bumpHere) * bumpScale;',
      'normal = t2uRaised(-vViewPosition, normal, bumpSlope, faceDirection);');
  }
  const worldNormal = facesSun ? 't2u_mainLightDir'
    : relief || mat.flatShading ? 'inverseTransformDirection(normal, viewMatrix)' : 'normalize(vT2uWorldNormal) * faceDirection';
  const ao = has('aoMap') && uses('lights_fragment_begin') ? `(1.0 + (${texel('aoMap')}.r - 1.0) * ${Number(mat.aoMapIntensity ?? 1).toFixed(4)})` : '1.0';
  const legacy = usesLegacyLights(renderer);

  let light = '', light2 = '';
  const topLayers = [];
  if (isBasic) {
    light = `t2u_indirectDiffuse = diffuseColor.rgb * ${ao}${has('lightMap') ? ` * ${texel('lightMap')}.rgb * ${(Number(mat.lightMapIntensity ?? 1) / Math.PI).toFixed(5)}` : ''};`;
  } else if (isMatcap && has('matcap')) {
    uniforms.matcap = { value: mat.matcap };
    fragPars.push('uniform sampler2D matcap;');
    light = `vec3 eyeDir = normalize(vViewPosition);
vec3 capX = normalize(vec3(eyeDir.z, 0.0, -eyeDir.x));
vec3 capY = cross(eyeDir, capX);
t2u_indirectDiffuse = diffuseColor.rgb * texture2D(matcap, vec2(dot(capX, normal), dot(capY, normal)) * 0.495 + 0.5).rgb;`;
  } else if (isToon) {
    if (has('gradientMap')) {
      uniforms.gradientMap = { value: mat.gradientMap };
      fragPars.push('uniform sampler2D gradientMap;');
    }
    light = `vec3 _t2u_nW = ${worldNormal};
float toonAt = dot(_t2u_nW, t2u_mainLightDir) * 0.5 + 0.5;
vec3 toonBand = ${has('gradientMap') ? 'texture2D(gradientMap, vec2(toonAt, 0.0)).rgb' : 'mix(vec3(0.7), vec3(1.0), smoothstep(0.7 - fwidth(toonAt) * 0.5, 0.7 + fwidth(toonAt) * 0.5, toonAt))'};
t2u_directDiffuse = diffuseColor.rgb * toonBand * t2u_mainLightColor;
t2u_indirectDiffuse = diffuseColor.rgb * t2u_ambient(_t2u_nW) * ${ao};`;
  } else {
    // A page that dims the sun on a wall must not dim the sky there
    const parts = (text) => text.match(/\breflectedLight\s*\.\s*\w+/g)?.length ?? 0;
    const lit = `t2u_urpPbr(diffuseColor.rgb, _t2u_nW, roughnessFactor, metalnessFactor, vec3(0.0), ${ao})`;
    const apart = filters || ownAmbient || parts(frag) > parts(builtinFragment) || parts(pageChunks.light ?? '') > 0;
    light = `vec3 _t2u_nW = ${worldNormal};
${apart ? `vec3 t2uLit = ${lit};
t2u_directDiffuse = t2u_litDirectDiffuse;
t2u_directSpecular = t2u_litDirectSpecular;
t2u_indirectDiffuse = t2u_litIndirectDiffuse;
t2u_indirectSpecular = t2u_litIndirectSpecular;${filters ? `
vec3 t2uSunKept = vec3(1.0);
t2uPageLight(t2uSunKept);
t2u_directDiffuse *= t2uSunKept;
t2u_directSpecular *= t2uSunKept;` : ''}${ownAmbient ? `
vec3 irradiance = t2u_litAmbient * 3.14159265;` : ''}` : `t2u_directDiffuse = ${lit};`}`;
    if (mat.clearcoat > 0) {
      uniforms.clearcoat = { value: mat.clearcoat };
      uniforms.clearcoatRoughness = { value: mat.clearcoatRoughness ?? 0 };
      fragPars.push('uniform float clearcoat;', 'uniform float clearcoatRoughness;');
      light = `t2u_coat = clamp(clearcoat, 0.0, 1.0)${has('clearcoatMap') ? ` * ${texel('clearcoatMap')}.r` : ''};
t2u_coatRough = clamp(clearcoatRoughness${has('clearcoatRoughnessMap') ? ` * ${texel('clearcoatRoughnessMap')}.g` : ''}, 0.0525, 1.0);
t2u_coatNormal = normalize(vT2uWorldNormal) * (gl_FrontFacing ? 1.0 : -1.0);
${light}`;
      topLayers.push('outgoingLight = outgoingLight * (1.0 - t2u_coat * t2u_coatFresnel) + t2u_coatLight * t2u_coat;');
    }
    if (mat.sheen > 0 && mat.sheenColor) {
      uniforms.sheenColor = { value: mat.sheenColor.clone().multiplyScalar(mat.sheen) };
      uniforms.sheenRoughness = { value: mat.sheenRoughness ?? 1 };
      fragPars.push('uniform vec3 sheenColor;', 'uniform float sheenRoughness;');
      light = `t2u_sheenTint = sheenColor${has('sheenColorMap') ? ` * ${texel('sheenColorMap')}.rgb` : ''};
t2u_sheenRough = clamp(sheenRoughness, 0.07, 1.0)${has('sheenRoughnessMap') ? ` * ${texel('sheenRoughnessMap')}.a` : ''};
${light}`;
      topLayers.unshift('outgoingLight = outgoingLight * (1.0 - 0.157 * max(max(t2u_sheenTint.r, t2u_sheenTint.g), t2u_sheenTint.b)) + t2u_sheenLight;');
    }
  }
  if (!isBasic && has('lightMap') && uses('lights_fragment_maps')) {
    light2 = `t2u_indirectDiffuse += diffuseColor.rgb * (1.0 - metalnessFactor) * ${texel('lightMap')}.rgb * ${(Number(mat.lightMapIntensity ?? 1) * (legacy ? 1 : 1 / Math.PI)).toFixed(5)};`;
  }

  const cutout = mat.alphaTest > 0 ? `if (diffuseColor.a < ${Number(mat.alphaTest).toFixed(4)}) discard;` : '';
  const fogged = scene.fog && mat.fog !== false && uses('fog_fragment');
  const output = `gl_FragColor = vec4(${fogged && !ownFog ? 't2u_sceneFog(outgoingLight)' : 'outgoingLight'}, diffuseColor.a);`;
  if (ownFog) Object.assign(uniforms, fogUniforms(THREE, scene.fog));
  const fragChunks = {
    ...(ownFog && { fog_pars_fragment: ownFog.fog_pars_fragment, fog_fragment: ownFog.fog_fragment }),
    aomap_fragment: isLit ? pageChunks.light ?? '' : '',
    envmap_fragment: topLayers.join('\n'),
    map_fragment: has('map') && uses('map_fragment') ? `diffuseColor *= ${texel('map')};` : '',
    color_fragment: '#if defined(USE_COLOR) || defined(USE_INSTANCING_COLOR)\ndiffuseColor.rgb *= vColor;\n#endif',
    alphamap_fragment: has('alphaMap') && uses('alphamap_fragment') ? `diffuseColor.a *= ${texel('alphaMap')}.g;` : '',
    alphatest_fragment: cutout,
    roughnessmap_fragment: `float roughnessFactor = roughness${has('roughnessMap') && uses('roughnessmap_fragment') ? ` * ${texel('roughnessMap')}.g` : ''};`,
    metalnessmap_fragment: `float metalnessFactor = metalness${has('metalnessMap') && uses('metalnessmap_fragment') ? ` * ${texel('metalnessMap')}.b` : ''};`,
    normal_fragment_begin: `float faceDirection = gl_FrontFacing ? 1.0 : -1.0;
vec3 normal = ${mat.flatShading ? 'normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)))' : 'normalize(vNormal) * faceDirection'};
vec3 nonPerturbedNormal = normal;`,
    normal_fragment_maps: normalMaps.join('\n'),
    emissivemap_fragment: has('emissiveMap') && !isBasic && uses('emissivemap_fragment') ? `totalEmissiveRadiance *= ${texel('emissiveMap')}.rgb;` : '',
    lights_fragment_begin: light,
    lights_fragment_maps: light2,
    lights_fragment_end: ownAmbient ? 't2u_indirectDiffuse += (irradiance / 3.14159265 - t2u_litAmbient) * diffuseColor.rgb * (1.0 - metalnessFactor);' : '',
    opaque_fragment: output,
    output_fragment: output,
    premultiplied_alpha_fragment: mat.premultipliedAlpha ? 'gl_FragColor.rgb *= gl_FragColor.a;' : '',
  };
  const userVarying = (name) => new RegExp(`\\b${name}\\b`).test(vert + frag) && !new RegExp(`varying\\s+vec2\\s+[^;]*\\b${name}\\b`).test(vert + frag);
  const mapUv = (slot) => {
    const m = mat[slot].matrix?.elements ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
    return `vec2(uv.x * ${m[0].toFixed(6)} + uv.y * ${m[3].toFixed(6)} + ${m[6].toFixed(6)}, uv.x * ${m[1].toFixed(6)} + uv.y * ${m[4].toFixed(6)} + ${m[7].toFixed(6)})`;
  };
  if (userVarying('vUv')) {
    vertPars.push('varying vec2 vUv;');
    fragPars.push('varying vec2 vUv;');
    // Before r151 it already carried the placement of the picture
    vertUv.push(`vUv = ${has('map') && Number.parseInt(window.__T2U_PAGE_REVISION__, 10) < 151 ? mapUv('map') : 'uv'};`);
  }
  for (const slot of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'alphaMap', 'bumpMap']) {
    const name = `v${slot[0].toUpperCase()}${slot.slice(1)}Uv`;
    if (!has(slot) || !userVarying(name)) continue;
    vertPars.push(`varying vec2 ${name};`);
    fragPars.push(`varying vec2 ${name};`);
    vertUv.push(`${name} = ${mapUv(slot)};`);
  }
  // The page's own code may ask three.js whether there is a picture, and hand that picture to a function of its own
  const switches = {};
  for (const slot of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'alphaMap', 'aoMap', 'bumpMap']) {
    if (has(slot) && new RegExp(`\\bUSE_${slot.toUpperCase()}\\b`).test(vert + frag)) switches[`USE_${slot.toUpperCase()}`] = '';
    if (has(slot) && new RegExp(`\\(\\s*${slot}\\s*[,)]`).test(frag) && !new RegExp(`uniform\\s+sampler2D\\s+${slot}\\b`).test(frag)) {
      uniforms[slot] ??= { value: mat[slot] };
      fragPars.push(`uniform sampler2D ${slot};`);
    }
  }
  if (needsUv1.length) {
    vertPars.push('attribute vec2 uv1;', 'varying vec2 vT2uUv1;');
    fragPars.push('varying vec2 vT2uUv1;');
    vertUv.push('vT2uUv1 = uv1;');
  }
  const colorPars = '#if defined(USE_COLOR) || defined(USE_INSTANCING_COLOR)\nvarying vec3 vColor;\n#endif';
  const vertChunks = {
    ...(ownFog && { fog_pars_vertex: ownFog.fog_pars_vertex, fog_vertex: ownFog.fog_vertex }),
    uv_vertex: vertUv.join('\n'),
    color_vertex: '#if defined(USE_COLOR) && defined(USE_INSTANCING_COLOR)\nvColor = color.rgb * instanceColor;\n#elif defined(USE_COLOR)\nvColor = color.rgb;\n#elif defined(USE_INSTANCING_COLOR)\nvColor = instanceColor;\n#endif',
    beginnormal_vertex: 'vec3 objectNormal = vec3(normal);',
    defaultnormal_vertex: 'vec3 transformedNormal = normalMatrix * objectNormal;',
    normal_vertex: 'vNormal = normalize(transformedNormal);\nvT2uWorldNormal = normalize(mat3(modelMatrix) * objectNormal);',
    begin_vertex: 'vec3 transformed = vec3(position);',
    project_vertex: 'vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);\ngl_Position = projectionMatrix * mvPosition;',
    worldpos_vertex: /\bworldPosition\b/.test(vert) && !/vec4\s+worldPosition\b/.test(vert) ? 'vec4 worldPosition = modelMatrix * vec4(transformed, 1.0);' : '',
  };
  const plain = new Set([...(BUILTIN_VERTEX + BUILTIN_FRAGMENT).matchAll(/#include\s+<(\w+)>/g)].map((m) => m[1]));
  const expand = (text, chunks) => text.replace(/#include\s+<(\w+)>/g, (line, name) => (name === 'common' || name === 'packing' ? line : name in chunks ? chunks[name] : plain.has(name) ? '' : line));
  vert = expand(vert, vertChunks);
  frag = expand(frag, fragChunks)
    .replace(/ReflectedLight\s+reflectedLight\s*=\s*ReflectedLight\s*\([^;]*;/, 'vec3 t2u_directDiffuse = vec3(0.0);\nvec3 t2u_indirectDiffuse = vec3(0.0);\nvec3 t2u_directSpecular = vec3(0.0);\nvec3 t2u_indirectSpecular = vec3(0.0);')
    .replace(/\breflectedLight\s*\.\s*(directDiffuse|indirectDiffuse|directSpecular|indirectSpecular)\b/g, 't2u_$1');
  const own = (text, pars) => pars.filter((p) => !/^uniform|^varying|^attribute/.test(p) || !new RegExp(`(?:uniform|varying|attribute)\\s+(?:(?:lowp|mediump|highp)\\s+)?\\w+\\s+${p.match(/(\w+);$/)[1]}\\s*;`).test(text));
  for (const name of ['transmission', 'iridescence']) {
    if (mat[name] > 0) warn(`"${mat.name}": ${name} is left out, its shader had to be written again`);
  }
  return {
    type: isPatched && (vert !== BUILTIN_VERTEX || !type) ? 'OnBeforeCompileMaterial' : type,
    vertexShader: [...own(vert, vertPars), colorPars, vert].join('\n'),
    fragmentShader: [...own(frag, fragPars), colorPars, frag].join('\n'),
    uniforms,
    defines: { ...switches, ...shader.defines, ...(mat.vertexColors && { USE_COLOR: '' }), ...(ownFog && fogDefines(scene.fog)), ...(/\bNUM_DIR_LIGHTS\b/.test(frag) && { NUM_DIR_LIGHTS: '1' }) },
  };
}

/** Mirrors the page's camera never faced have drawn nothing yet: ask each for its picture from in front of it. */
function wakeMirrors(THREE, renderer, scene, camera) {
  const known = () => window.__T2U_MIRRORS__ ?? new Map();
  scene.traverse((o) => {
    if (!o.isMesh || !Object.hasOwn(o, 'onBeforeRender') || !o.geometry?.attributes.normal || !camera?.isPerspectiveCamera) return;
    const pictures = Object.values([o.material].flat()[0]?.uniforms ?? {}).map((u) => u?.value).filter((v) => v?.isRenderTargetTexture);
    if (!pictures.length || pictures.some((t) => known().has(t))) return;
    const eye = camera.clone(false);
    const at = new THREE.Vector3().setFromMatrixPosition(o.matrixWorld);
    const up = new THREE.Vector3().fromBufferAttribute(o.geometry.attributes.normal, 0).transformDirection(o.matrixWorld);
    eye.position.copy(at).addScaledVector(up, 5).add(new THREE.Vector3(1, 0.5, 2));
    eye.lookAt(at);
    eye.updateMatrixWorld(true);
    window.__T2U_MIRROR_EYE__ = eye;
    const target = renderer.getRenderTarget();
    try {
      o.onBeforeRender(renderer, scene, eye, o.geometry, o.material, null);
    } catch (err) {
      console.warn('[T2U] mirror not readable:', o.name, err.message);
    } finally {
      window.__T2U_MIRROR_EYE__ = null;
      renderer.setRenderTarget(target);
    }
  });
}

/**
 * The material as a mirror: which picture holds the reflection, which matrix places it, and the plane it reflects in.
 * Null when its picture was not drawn from the other side of a plane, as a refraction or a security camera is.
 */
function readMirror(THREE, mat) {
  const uniforms = Object.entries(mat.uniforms ?? {});
  for (const [picture, u] of uniforms) {
    const shot = window.__T2U_MIRRORS__?.get(u?.value);
    if (!shot) continue;
    const from = new THREE.Vector3().setFromMatrixPosition(shot.eye), to = new THREE.Vector3().setFromMatrixPosition(shot.camera.matrixWorld);
    const normal = from.clone().sub(to);
    if (normal.length() < 1e-4) return null;
    normal.normalize();
    const ahead = (m) => new THREE.Vector3(-m.elements[8], -m.elements[9], -m.elements[10]).normalize();
    if (ahead(shot.eye).reflect(normal).distanceTo(ahead(shot.camera.matrixWorld)) > 0.01) return null;
    const plane = [normal.x, normal.y, normal.z, -normal.dot(from.add(to).multiplyScalar(0.5))];

    const half = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    const toWorld = half.multiply(shot.camera.projectionMatrix).multiply(shot.camera.matrixWorld.clone().invert());
    // The third row holds the plane the mirror clips at, which the page may add after or before
    const same = (a, b) => a.elements.every((v, i) => i % 4 === 2 || Math.abs(v - b.elements[i]) <= 1e-3 * (1 + Math.abs(v)));
    for (const [place, p] of uniforms) {
      if (!p?.value?.isMatrix4) continue;
      for (const o of shot.meshes) {
        const space = same(p.value, toWorld) ? 'world' : same(p.value, toWorld.clone().multiply(o.matrixWorld)) ? 'object' : null;
        if (space) return { picture, place, space, plane, width: shot.width, height: shot.height };
      }
    }
    warn(`"${mat.name}": how it places its reflection is unknown, it stays a still picture`);
  }
  return null;
}

const fogDefines = (fog) => ({ USE_FOG: '', ...(fog.isFogExp2 && { FOG_EXP2: '' }) });

function clipsLocally(mat, renderer) {
  return Boolean(renderer?.localClippingEnabled && mat.clippingPlanes?.length);
}

const BLEND_FACTORS = [
  ['ZeroFactor', 'Zero'], ['OneFactor', 'One'], ['SrcColorFactor', 'SrcColor'], ['OneMinusSrcColorFactor', 'OneMinusSrcColor'],
  ['SrcAlphaFactor', 'SrcAlpha'], ['OneMinusSrcAlphaFactor', 'OneMinusSrcAlpha'], ['DstAlphaFactor', 'DstAlpha'],
  ['OneMinusDstAlphaFactor', 'OneMinusDstAlpha'], ['DstColorFactor', 'DstColor'], ['OneMinusDstColorFactor', 'OneMinusDstColor'],
  ['SrcAlphaSaturateFactor', 'SrcAlphaSaturate'],
];
const BLEND_EQUATIONS = [['AddEquation', 'Add'], ['SubtractEquation', 'Sub'], ['ReverseSubtractEquation', 'RevSub'], ['MinEquation', 'Min'], ['MaxEquation', 'Max']];

/** CustomBlending and SubtractiveBlending in Unity's words: [source, destination, operation]. */
function blendFactors(THREE, mat) {
  if (mat.blending === THREE.SubtractiveBlending) return ['Zero', 'OneMinusSrcColor', 'Add'];
  if (mat.blending !== THREE.CustomBlending) return null;
  const word = (list, value, fallback) => list.find(([k]) => THREE[k] === value)?.[1] ?? fallback;
  const src = word(BLEND_FACTORS, mat.blendSrc, null), dst = word(BLEND_FACTORS, mat.blendDst, null);
  if (!src || !dst) {
    warn(`"${mat.name}": Unity has no counterpart for its blending factors`);
    return null;
  }
  return [src, dst, word(BLEND_EQUATIONS, mat.blendEquation, 'Add')];
}

/** The part of a geometry between two places of its index, without the vertices it does not use. */
function partOfGeometry(THREE, g, start, count) {
  const index = new Uint32Array(count);
  const kept = [], places = new Map();
  for (let i = 0; i < count; i++) {
    const v = g.index ? g.index.getX(start + i) : start + i;
    if (!places.has(v)) places.set(v, kept.push(v) - 1);
    index[i] = places.get(v);
  }
  const part = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(g.attributes)) {
    if (name === 'batchId') continue;
    if (attr.isInstancedBufferAttribute) {
      part.setAttribute(name, attr);
      continue;
    }
    if (!hasReadableArray(attr)) continue;
    const from = attr.isInterleavedBufferAttribute ? attr.data.array : attr.array;
    const stride = attr.isInterleavedBufferAttribute ? attr.data.stride : attr.itemSize, offset = attr.offset ?? 0;
    const to = new from.constructor(kept.length * attr.itemSize);
    kept.forEach((v, i) => { for (let c = 0; c < attr.itemSize; c++) to[i * attr.itemSize + c] = from[v * stride + offset + c]; });
    part.setAttribute(name, new THREE.BufferAttribute(to, attr.itemSize, attr.normalized));
  }
  part.setIndex(new THREE.BufferAttribute(index, 1));
  return part;
}

/** A BatchedMesh as one list of instances for each of its shapes. Null when this three.js release keeps them otherwise. */
function readBatches(THREE, mesh) {
  const infos = mesh._instanceInfo ?? mesh._drawInfo;
  const ranges = mesh._geometryInfo ?? mesh._drawRanges;
  if (!Array.isArray(ranges) || typeof mesh.getMatrixAt !== 'function') return null;
  const shapes = new Map();
  const m = new THREE.Matrix4(), c = new THREE.Color();
  for (let i = 0; i < (infos ?? ranges).length; i++) {
    const info = infos?.[i];
    if (info ? info.active === false || info.visible === false : mesh._active?.[i] === false || mesh._visibility?.[i] === false) continue;
    const shape = info ? info.geometryIndex : i;
    if (!(ranges[shape]?.count > 0)) continue;
    if (!shapes.has(shape)) shapes.set(shape, { matrices: [], colors: [] });
    mesh.getMatrixAt(i, m);
    shapes.get(shape).matrices.push(...m.elements);
    if (mesh._colorsTexture) {
      mesh.getColorAt(i, c);
      shapes.get(shape).colors.push(c.r, c.g, c.b);
    }
  }
  return [...shapes].map(([shape, { matrices, colors }]) => ({
    geometry: partOfGeometry(THREE, mesh.geometry, ranges[shape].start, ranges[shape].count),
    material: mesh.material,
    count: matrices.length / 16,
    instanceMatrix: new THREE.InstancedBufferAttribute(new Float32Array(matrices), 16),
    instanceColor: colors.length ? new THREE.InstancedBufferAttribute(new Float32Array(colors), 3) : null,
  }));
}

const MOST_INSTANCE_GROUPS = 500;

/** Big worlds cut their plants into ground tiles to hide the far ones: thousands of groups of the same few shapes. */
function joinTiles(THREE, meshes) {
  const groups = new Map();
  for (const o of meshes) {
    if (!o.isInstancedMesh || Array.isArray(o.material) || o.morphTexture || !hasReadableArray(o.instanceMatrix)) continue;
    if (Object.values(o.geometry.attributes).some((a) => a.isInstancedBufferAttribute)) continue;
    const key = [o.geometry.uuid, o.material.uuid, o.castShadow, o.receiveShadow, o.renderOrder, o.customDepthMaterial?.uuid, JSON.stringify(o.userData)].join();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(o);
  }
  const joined = [];
  const m = new THREE.Matrix4(), c = new THREE.Color();
  for (const from of groups.values()) {
    if (from.length < 2) continue;
    const count = from.reduce((n, o) => n + o.count, 0);
    const matrices = new Float32Array(count * 16);
    const colors = from.some((o) => hasReadableArray(o.instanceColor)) ? new Float32Array(count * 3).fill(1) : null;
    let at = 0;
    for (const o of from) {
      for (let i = 0; i < o.count; i++, at++) {
        o.getMatrixAt(i, m);
        matrices.set(m.premultiply(o.matrixWorld).elements, at * 16);
        if (hasReadableArray(o.instanceColor)) {
          o.getColorAt(i, c);
          colors.set([c.r, c.g, c.b], at * 3);
        }
      }
    }
    const [first] = from;
    const mesh = new THREE.InstancedMesh(first.geometry, first.material, 0);
    mesh.count = count;
    mesh.instanceMatrix = new THREE.InstancedBufferAttribute(matrices, 16);
    if (colors) mesh.instanceColor = new THREE.InstancedBufferAttribute(colors, 3);
    mesh.name = first.name;
    for (const k of ['castShadow', 'receiveShadow', 'renderOrder', 'frustumCulled', 'userData', 'customDepthMaterial']) mesh[k] = first[k];
    mesh.matrixAutoUpdate = false;
    joined.push({ from, mesh });
  }
  return joined;
}

/** A GameObject has a position, a rotation and a scale: no skew. */
function isSkewed(e) {
  const cos = (a, b) => {
    const dot = e[a] * e[b] + e[a + 1] * e[b + 1] + e[a + 2] * e[b + 2];
    return Math.abs(dot) / (Math.hypot(e[a], e[a + 1], e[a + 2]) * Math.hypot(e[b], e[b + 1], e[b + 2]) || 1);
  };
  return Math.max(cos(0, 4), cos(4, 8), cos(0, 8)) > 0.01;
}

const MOST_POINTS = 500000;
const MOST_VERTICES = 2000000;

/** Repeat, offset and rotation of a texture, for the shaders written here. */
function mapPlacement(THREE, tex) {
  if (tex.matrixAutoUpdate) tex.updateMatrix?.();
  const m = tex.matrix?.elements ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
  return { uMapAxes: { value: new THREE.Vector4(m[0], m[1], m[3], m[4]) }, uMapOffset: { value: new THREE.Vector2(m[6], m[7]) } };
}

/**
 * Unity has no points: each becomes a small square, and the page's own shader still runs. It asks for a size in pixels
 * of the page, kept here as a share of the picture's height.
 */
function pointsAsQuads(THREE, renderer, points, mat, vertices) {
  const { attributes } = points.geometry;
  const geometry = new THREE.BufferGeometry();
  const count = vertices.length;
  for (const [name, attr] of Object.entries(attributes)) {
    if (name === 'uv' || !hasReadableArray(attr)) continue;
    const size = attr.itemSize;
    const out = new Float32Array(count * 4 * size);
    vertices.forEach((v, i) => {
      const values = [attr.getX(v), size > 1 ? attr.getY(v) : 0, size > 2 ? attr.getZ(v) : 0, size > 3 ? attr.getW(v) : 0];
      for (let q = 0; q < 4; q++) for (let c = 0; c < size; c++) out[(i * 4 + q) * size + c] = values[c];
    });
    geometry.setAttribute(name, new THREE.BufferAttribute(out, size));
  }
  const corners = new Float32Array(count * 8);
  const index = new Uint32Array(count * 6);
  for (let i = 0; i < count; i++) {
    corners.set([0, 1, 1, 1, 1, 0, 0, 0], i * 8); // gl_PointCoord starts at the top
    index.set([0, 1, 2, 0, 2, 3].map((k) => i * 4 + k), i * 6);
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(corners, 2));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));

  const height = renderer?.getDrawingBufferSize ? renderer.getDrawingBufferSize(new THREE.Vector2()).y : 0;
  const code = mat.vertexShader || '';
  const body = code.search(/\bvoid\s+main\s*\(/), open = code.indexOf('{', body), end = code.lastIndexOf('}');
  const vertexShader = `uniform float t2uPixel;
${code.slice(0, open + 1)}
float t2uPointSize = 1.0;
${code.slice(open + 1, end).replace(/\bgl_PointSize\b/g, 't2uPointSize')}
gl_Position.xy += vec2(uv.x * 2.0 - 1.0, 1.0 - 2.0 * uv.y) * vec2(projectionMatrix[0][0] / projectionMatrix[1][1], 1.0) * (t2uPointSize * t2uPixel * gl_Position.w);
${code.slice(end)}`;
  const Kind = mat.isRawShaderMaterial ? THREE.RawShaderMaterial : THREE.ShaderMaterial;
  const own = new Kind({ vertexShader, fragmentShader: mat.fragmentShader, uniforms: { ...mat.uniforms, t2uPixel: { value: 1 / (height || 720) } }, defines: { ...mat.defines } });
  for (const k of ['name', 'transparent', 'opacity', 'depthTest', 'depthWrite', 'blending', 'blendSrc', 'blendDst', 'blendEquation', 'premultipliedAlpha', 'vertexColors', 'toneMapped', 'glslVersion']) {
    if (mat[k] !== undefined) own[k] = mat[k];
  }
  own.name ||= `${points.name || 'Points'}_PointsMat`;
  own.side = THREE.DoubleSide;
  const proxy = new THREE.Mesh(geometry, own);
  proxy.name = `${points.name || 'Points'}_T2U_Points`;
  proxy.userData.collider = 'none';
  proxy.renderOrder = points.renderOrder;
  proxy.frustumCulled = false;
  proxy.matrixAutoUpdate = false;
  proxy.matrix.copy(points.matrixWorld);
  return proxy;
}

/** Vertices a draw really uses, in order. */
function drawnVertices(geometry) {
  const { index, attributes, drawRange } = geometry;
  const total = index ? index.count : attributes.position.count;
  const start = Math.max(0, drawRange?.start ?? 0);
  const end = Math.min(total, start + (drawRange?.count ?? Infinity));
  return Array.from({ length: Math.max(0, end - start) }, (_, i) => (index ? index.getX(start + i) : start + i));
}

const HASH_CELLS = 256 * 256;
const HASH_WORDS = new Set(['return', 'const', 'highp', 'mediump', 'float', 'vec2', 'vec3', 'vec4', 'fract', 'sin', 'cos', 'dot', 'floor', 'mod', 'abs']);

/** What a GLSL hash returns on the page's GPU for each whole number (float) or whole cell (vec2) around zero. */
function measureHash(gl, name, type, definition) {
  const cell = type === 'float' ? 'float(gl_VertexID - 32768)' : 'vec2(float((gl_VertexID & 255) - 128), float((gl_VertexID >> 8) - 128))';
  const program = gl.createProgram();
  const output = gl.createBuffer();
  const vao = gl.createVertexArray();
  try {
    for (const [stage, text] of [
      [gl.VERTEX_SHADER, `#version 300 es\nprecision highp float;\nout float t2uValue;\n${definition}\nvoid main() { t2uValue = ${name}(${cell}); gl_Position = vec4(0.0); }`],
      [gl.FRAGMENT_SHADER, '#version 300 es\nprecision highp float;\nout vec4 c;\nvoid main() { c = vec4(0.0); }'],
    ]) {
      const shader = gl.createShader(stage);
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.transformFeedbackVaryings(program, ['t2uValue'], gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    const values = new Float32Array(HASH_CELLS);
    gl.useProgram(program);
    gl.bindVertexArray(vao);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, output);
    gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, values.byteLength, gl.STREAM_READ);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArrays(gl.POINTS, 0, HASH_CELLS);
    gl.endTransformFeedback();
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, values);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    return gl.getError() === gl.NO_ERROR && values.every(Number.isFinite) ? values : null;
  } finally {
    gl.useProgram(null);
    gl.bindVertexArray(null);
    gl.deleteProgram(program);
    gl.deleteBuffer(output);
    gl.deleteVertexArray(vao);
  }
}

/**
 * fract(sin(x) * 43758.5) magnifies the last bits of sin(), and those differ from one GPU to the next: the same page
 * grows poppies on one and cornflowers on another. Noise only hashes whole cells, so note what they gave here and let
 * Unity read that. Anything else still goes through the formula.
 */
function pinHashes(THREE, renderer, glsl, uniforms, tables) {
  const gl = renderer?.getContext?.();
  if (!gl?.transformFeedbackVaryings || gl.isContextLost()) return glsl;
  return glsl.replace(/\bfloat\s+(\w+)\s*\(\s*(?:in\s+)?(?:(?:highp|mediump)\s+)?(float|vec2)\s+(\w+)\s*\)\s*\{([^{}]*)\}/g, (definition, name, type, arg, body) => {
    if (!/\bfract\s*\(/.test(body) || !/\bsin\s*\(/.test(body) || !/\b\d{3,}(?:\.\d*)?\b/.test(body)) return definition;
    const code = body.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '');
    const locals = [...code.matchAll(/\b(?:float|vec[234])\s+(\w+)\s*=/g)].map((m) => m[1]);
    const words = code.match(/(?<![\w.])[A-Za-z_]\w*/g) || [];
    if (words.some((w) => w !== arg && !locals.includes(w) && !HASH_WORDS.has(w))) return definition; // needs a uniform or a constant

    if (!tables.has(definition)) {
      const values = measureHash(gl, name, type, definition);
      renderer.resetState?.();
      let texture = null;
      if (values) {
        const texels = new Float32Array(HASH_CELLS * 4);
        values.forEach((v, i) => { texels[i * 4] = v; });
        texture = new THREE.DataTexture(texels, 256, 256, THREE.RGBAFormat, THREE.FloatType);
        texture.name = `hash_${name}`;
        texture.generateMipmaps = false;
      }
      tables.set(definition, texture && { texture, uniform: `t2uHashTable${tables.size}` });
    }
    const table = tables.get(definition);
    if (!table) return definition;
    uniforms[table.uniform] = { value: table.texture };
    const raw = `${name}_t2uFormula`;
    // No branch: FXC is five times slower on noise built from branching hashes
    const [cell, texel, inside] = type === 'float'
      ? ['int', '(t2uCell + 32768) % 256, (t2uCell + 32768) / 256', `float(t2uCell) == ${arg} && abs(${arg}) < 32768.0`]
      : ['ivec2', 't2uCell.x + 128, t2uCell.y + 128', `float(t2uCell.x) == ${arg}.x && float(t2uCell.y) == ${arg}.y && abs(${arg}.x) < 128.0 && abs(${arg}.y) < 128.0`];
    return `uniform sampler2D ${table.uniform};
${definition.replace(/^float\s+\w+/, `float ${raw}`)}
float ${name}(${type} ${arg}) {
  ${cell} t2uCell = ${cell}(${arg});
  float t2uSeen = texelFetch(${table.uniform}, ivec2(${texel}), 0).x;
  return ${inside} ? t2uSeen : ${raw}(${arg});
}`;
  });
}

/**
 * Where the page's own vertex shader puts each vertex, in object space. Terrain is often a flat plane that only the
 * GPU raises, so the CPU geometry makes a flat collider. Returns null when the shader leaves the mesh as it is.
 */
function readDisplacedPositions(THREE, renderer, obj, blocks = {}) {
  const gl = renderer?.getContext?.();
  const position = obj.geometry?.attributes?.position;
  const index = obj.geometry?.index?.array;
  // Without positions of its own, a mesh finds them from the number of each vertex
  let count = position?.count ?? 0;
  if (!position && index) for (let i = 0; i < index.length; i++) if (index[i] >= count) count = index[i] + 1;
  if (!gl?.transformFeedbackVaryings || !renderer.properties?.get || !count || (position && count > MOST_VERTICES)) return null;
  if (obj.isSkinnedMesh || Array.isArray(obj.material)) return null;
  const matProps = renderer.properties.get(obj.material);
  const source = matProps?.currentProgram?.program;
  if (!source || !gl.isProgram(source)) return null;
  // Uniform blocks as plain uniforms, and the view back under the names three.js gives it
  const vsText = vertexSourceOf(gl, source)?.text
    ?.replace(/\blayout\s*\(\s*std140\s*\)\s*uniform\s+\w+\s*\{([^{}]*)\}\s*;/g, (_, fields) => fields.split(';').map((f) => f.trim()).filter(Boolean).map((f) => `uniform ${f};`).join('\n'))
    .replace(/^[ \t]*#define[ \t]+(?:projectionMatrix|viewMatrix|cameraPosition)[ \t]+\w+[ \t]*$/gm, '');
  if (!vsText || !/^\s*#version 300 es/.test(vsText)) return null;

  const cleanup = [];
  try {
    const program = gl.createProgram();
    cleanup.push(() => gl.deleteProgram(program));
    for (const [type, text] of [[gl.VERTEX_SHADER, vsText], [gl.FRAGMENT_SHADER, '#version 300 es\nprecision highp float;\nout vec4 c;\nvoid main() { c = vec4(0.0); }']]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.transformFeedbackVaryings(program, ['gl_Position'], gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) || gl.getProgramParameter(program, gl.ACTIVE_UNIFORM_BLOCKS) > 0) return null;
    gl.useProgram(program);

    // With no view and no projection, gl_Position is the world position
    const identity = new THREE.Matrix4().elements;
    const matrices = { projectionMatrix: identity, viewMatrix: identity, modelMatrix: obj.matrixWorld.elements, modelViewMatrix: obj.matrixWorld.elements };
    const setters = {
      [gl.FLOAT]: '1fv', [gl.FLOAT_VEC2]: '2fv', [gl.FLOAT_VEC3]: '3fv', [gl.FLOAT_VEC4]: '4fv',
      [gl.INT]: '1iv', [gl.BOOL]: '1iv', [gl.INT_VEC2]: '2iv', [gl.INT_VEC3]: '3iv', [gl.INT_VEC4]: '4iv', [gl.UNSIGNED_INT]: '1uiv',
      [gl.FLOAT_MAT2]: 'Matrix2fv', [gl.FLOAT_MAT3]: 'Matrix3fv', [gl.FLOAT_MAT4]: 'Matrix4fv',
    };
    const samplers = {
      [gl.SAMPLER_2D]: gl.TEXTURE_2D, [gl.INT_SAMPLER_2D]: gl.TEXTURE_2D, [gl.UNSIGNED_INT_SAMPLER_2D]: gl.TEXTURE_2D,
      [gl.SAMPLER_3D]: gl.TEXTURE_3D, [gl.SAMPLER_2D_ARRAY]: gl.TEXTURE_2D_ARRAY, [gl.SAMPLER_CUBE]: gl.TEXTURE_CUBE_MAP,
    };
    let unit = 0;
    for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
      const info = gl.getActiveUniform(program, i);
      const base = info.name.replace(/\[0\]$/, '');
      for (let k = 0; k < info.size; k++) {
        const name = info.size > 1 ? `${base}[${k}]` : base;
        const to = gl.getUniformLocation(program, name);
        if (samplers[info.type]) {
          const value = matProps.uniforms?.[base]?.value;
          const texture = Array.isArray(value) ? value[k] : value;
          const handle = texture && renderer.properties.get(texture)?.__webglTexture;
          if (!handle) return null;
          gl.activeTexture(gl.TEXTURE0 + unit);
          gl.bindTexture(samplers[info.type], handle);
          gl.uniform1i(to, unit++);
          continue;
        }
        const setter = setters[info.type];
        const from = gl.getUniformLocation(source, name);
        const shared = !from && blocks[base]?.value;
        const wide = info.size > 1 && Array.isArray(shared) ? shared.length / blocks[base].arraySize : 0;
        const value = matrices[base] ?? (from ? gl.getUniform(source, from) : wide ? shared.slice(k * wide, k * wide + { [gl.FLOAT_VEC2]: 2, [gl.FLOAT_VEC3]: 3 }[info.type] || undefined) : shared);
        if (!setter || value === null || value === undefined) return null;
        const list = typeof value === 'object' ? Array.from(value, Number) : [Number(value)];
        if (setter.startsWith('Matrix')) gl[`uniform${setter}`](to, false, list);
        else gl[`uniform${setter}`](to, list);
      }
    }

    const vao = gl.createVertexArray();
    cleanup.push(() => gl.deleteVertexArray(vao));
    gl.bindVertexArray(vao);
    for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_ATTRIBUTES); i++) {
      const { name } = gl.getActiveAttrib(program, i);
      const at = gl.getAttribLocation(program, name);
      if (at < 0) continue; // gl_VertexID
      const attr = obj.geometry.attributes[name];
      if (!attr) continue; // reads as zero, as it does in three.js
      if (attr.isInstancedBufferAttribute || attr.count !== count) return null;
      const data = new Float32Array(attr.count * attr.itemSize);
      for (let v = 0; v < attr.count; v++) {
        for (let c = 0; c < attr.itemSize; c++) data[v * attr.itemSize + c] = [attr.getX, attr.getY, attr.getZ, attr.getW][c].call(attr, v);
      }
      const buffer = gl.createBuffer();
      cleanup.push(() => gl.deleteBuffer(buffer));
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, attr.itemSize, gl.FLOAT, false, 0, 0);
    }

    const result = new Float32Array(count * 4);
    const output = gl.createBuffer();
    cleanup.push(() => gl.deleteBuffer(output));
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, output);
    gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, result.byteLength, gl.STREAM_READ);
    gl.enable(gl.RASTERIZER_DISCARD);
    const run = (into) => {
      gl.beginTransformFeedback(gl.POINTS);
      gl.drawArrays(gl.POINTS, 0, count);
      gl.endTransformFeedback();
      gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, into);
    };
    run(result);
    // Again from elsewhere: a billboard follows the camera and has no shape to collide with
    const view = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0.4, 0.9, 0.2));
    const seen = new Float32Array(result.length);
    gl.uniformMatrix4fv(gl.getUniformLocation(program, 'viewMatrix'), false, view.elements);
    gl.uniformMatrix4fv(gl.getUniformLocation(program, 'modelViewMatrix'), false, view.clone().multiply(obj.matrixWorld).elements);
    gl.uniform3f(gl.getUniformLocation(program, 'cameraPosition'), 7, 11, 13);
    run(seen);
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    if (gl.getError() !== gl.NO_ERROR) return null;

    const unview = view.clone().invert();
    const toObject = obj.matrixWorld.clone().invert();
    const p = new THREE.Vector3();
    const original = new THREE.Vector3();
    // Faces squeezed into one far point are hidden ones: put them on a corner that shows
    const hidden = new Uint8Array(count);
    if (index) {
      const same = (a, b) => result[a * 4] === result[b * 4] && result[a * 4 + 1] === result[b * 4 + 1] && result[a * 4 + 2] === result[b * 4 + 2];
      const shows = new Uint8Array(count);
      for (let i = 0; i + 2 < index.length; i += 3) {
        const [a, b, c] = [index[i], index[i + 1], index[i + 2]];
        const mark = same(a, b) && same(b, c) ? hidden : shows;
        mark[a] = mark[b] = mark[c] = 1;
      }
      const corner = shows.indexOf(1);
      for (let v = 0; v < count; v++) {
        hidden[v] = hidden[v] && !shows[v] && corner >= 0 ? 1 : 0;
        if (hidden[v]) for (const list of [result, seen]) list.copyWithin(v * 4, corner * 4, corner * 4 + 4);
      }
    }
    const positions = new Float32Array(count * 3);
    let moved = position ? 0 : Infinity;
    for (let v = 0; v < count; v++) {
      if (Math.abs(result[v * 4 + 3] - 1) > 1e-3) return null; // a projection of its own
      p.fromArray(result, v * 4);
      if (original.fromArray(seen, v * 4).applyMatrix4(unview).distanceTo(p) > 1e-2 + p.length() * 1e-4) return null;
      p.applyMatrix4(toObject);
      if (!Number.isFinite(p.x + p.y + p.z)) return null;
      if (position && !hidden[v]) moved = Math.max(moved, p.distanceTo(original.fromBufferAttribute(position, v)));
      p.toArray(positions, v * 3);
    }
    return moved > 1e-3 ? positions : null;
  } catch {
    return null;
  } finally {
    for (const undo of cleanup) undo();
    gl.useProgram(null);
    gl.bindVertexArray(null);
    renderer.resetState?.();
  }
}

/**
 * Pages that draw their scene to a texture often grade it in a fullscreen shader of their own. Feed that shader flat
 * colours and note what reaches the screen: a lookup table Unity can apply, whatever the shader does.
 * Red runs fastest, then green, then blue; steps are even in sRGB and the brightest input is `scale`.
 * `linear` tells that the page shows its linear values as they are: an EffectComposer without OutputPass.
 */
function readDisplay(THREE, renderer) {
  const pass = window.__T2U_FINAL_PASS__;
  const target = window.__T2U_SCENE_TARGET__;
  const gl = renderer?.getContext?.();
  const nothing = { displayLut: null, vignette: null, linear: false };
  if (!pass || !target || !gl?.texStorage2D) return nothing;
  const uniforms = pass.quad.material.uniforms;
  if (uniforms.toneMappingExposure) return nothing; // OutputPass: Unity has these tone mappings
  const sceneTextures = target.textures ?? [target.texture].flat();
  const before = passesBefore(pass, sceneTextures);
  // Glow is added before the tone mapping: only a chain that starts there can be told apart from it
  if (window.__T2U_BLOOM__ && !before[0]?.material.uniforms.toneMappingExposure) return nothing;
  const last = before.at(-1);
  const inputs = last ? [last.output] : before.start ? [before.start] : Object.values(uniforms).filter((u) => u?.value && sceneTextures.includes(u.value));
  if (inputs.length !== 1) return nothing;
  const first = before[0]?.input ?? inputs[0];

  const size = 17;
  const scale = 4;
  const canvas = renderer.domElement;
  if (canvas.width < size * size || canvas.height < size) return nothing;
  const flat = (mips) => {
    // The page's own Texture class: its renderer may be another three.js release and expect other fields
    const t = new sceneTextures[0].constructor({ data: new Float32Array(16), width: 2, height: 2 });
    t.isDataTexture = true;
    t.format = THREE.RGBAFormat;
    t.type = THREE.FloatType;
    t.flipY = false;
    t.generateMipmaps = false;
    // Glow reads the small mip levels: keep them black so it adds nothing
    if (mips) t.mipmaps = [{ data: t.image.data, width: 2, height: 2 }, { data: new Float32Array([0, 0, 0, 1]), width: 1, height: 1 }];
    t.minFilter = mips ? THREE.NearestMipmapNearestFilter : THREE.NearestFilter;
    t.magFilter = THREE.NearestFilter;
    t.needsUpdate = true;
    return t;
  };
  const colour = flat(true);
  const depth = flat(false);
  const black = flat(false);
  const depths = target.depthTexture ? Object.values(uniforms).filter((u) => u?.value === target.depthTexture) : [];
  const sides = [before, ...before].flatMap((b) => b.sides ?? []).filter((u) => !depths.includes(u)); // black too, so that they add nothing
  const saved = [...new Set([...inputs, ...depths, ...sides, ...before.map((b) => b.input)])].map((u) => [u, u.value]);
  const between = before.map(() => new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false }));
  const throughEarlierPasses = () => {
    before.forEach((b, i) => {
      const { quad } = b.call, own = quad.material;
      quad.material = b.material;
      try {
        renderer.setRenderTarget(between[i]);
        renderer.setScissorTest(false);
        renderer.render(b.call.scene, b.call.camera);
      } finally {
        quad.material = own;
      }
    });
    renderer.setRenderTarget(null);
  };
  const oldTarget = renderer.getRenderTarget();
  const oldViewport = renderer.getViewport(new THREE.Vector4());
  const oldScissor = renderer.getScissor(new THREE.Vector4());
  const oldScissorTest = renderer.getScissorTest();
  const ratio = renderer.getPixelRatio();
  const toLinear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const toSrgb = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
  const steps = Array.from({ length: size }, (_, i) => toLinear(i / (size - 1)) * scale);
  const pixels = new Uint8Array(size * size * size * 4);
  let vignette = null;
  try {
    before.forEach((b, i) => { b.output.value = between[i].texture; });
    first.value = colour;
    for (const u of depths) u.value = depth;
    for (const u of sides) u.value = u.value.isDepthTexture ? depth : black;
    renderer.setRenderTarget(null);
    const fullFrame = (grey) => {
      for (let t = 0; t < 4; t++) colour.image.data.set([grey, grey, grey, 1], t * 4);
      colour.needsUpdate = true;
      throughEarlierPasses();
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, canvas.width / ratio, canvas.height / ratio);
      renderer.render(pass.object, pass.camera);
    };
    // Its other pictures are black here: a lens blur would show those, and a haze its own colour. The distance that
    // tells grey from black best has neither
    if (before.start) {
      const middle = (grey) => {
        const seen = new Uint8Array(4);
        fullFrame(grey);
        gl.readPixels(canvas.width >> 1, canvas.height >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, seen);
        return seen[1];
      };
      let best = -1, sharpest = 0;
      for (const d of [0, 0.5, 0.8, 0.9, 0.95, 0.97, 0.98, 0.985, 0.99, 0.993, 0.995, 0.997, 0.998, 0.999, 0.9995, 1]) {
        depth.image.data.fill(d);
        depth.needsUpdate = true;
        const contrast = middle(0.4) - middle(0);
        if (contrast > best + 2) [best, sharpest] = [contrast, d];
      }
      depth.image.data.fill(sharpest);
      depth.needsUpdate = true;
    }
    const [px, py] = clearestSpot(fullFrame, gl, canvas);
    for (let b = 0; b < size; b++) {
      for (let g = 0; g < size; g++) {
        for (let r = 0; r < size; r++) {
          for (let t = 0; t < 4; t++) colour.image.data.set([steps[r], steps[g], steps[b], 1], t * 4);
          colour.needsUpdate = true;
          // The clearest spot of the picture lands on this pixel, away from any vignette or screen glow
          const x = b * size + r;
          throughEarlierPasses();
          renderer.setScissorTest(true);
          renderer.setViewport((x - px) / ratio, (g - py) / ratio, canvas.width / ratio, canvas.height / ratio);
          renderer.setScissor(x / ratio, g / ratio, 1 / ratio, 1 / ratio);
          renderer.render(pass.object, pass.camera);
        }
      }
    }
    gl.readPixels(0, 0, size * size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    vignette = measureVignette(fullFrame, gl, canvas);
  } catch (e) {
    console.warn(`[three2unity] The page's colour grading could not be read: ${e.message}`);
    return nothing;
  } finally {
    for (const [u, value] of saved) u.value = value;
    renderer.setRenderTarget(oldTarget);
    renderer.setViewport(oldViewport);
    renderer.setScissor(oldScissor);
    renderer.setScissorTest(oldScissorTest);
    colour.dispose();
    depth.dispose();
    black.dispose();
    for (const rt of between) rt.dispose();
  }

  // readPixels gives rows of green, each holding red inside blue: put blue outermost
  const values = [];
  let offPlain = 0;
  let offLinear = 0;
  let brightest = 0;
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const at = (g * size * size + b * size + r) * 4;
        [r, g, b].forEach((step, c) => {
          const v = pixels[at + c];
          const x = Math.min(1, steps[step]);
          values.push(v);
          brightest = Math.max(brightest, v);
          offPlain = Math.max(offPlain, Math.abs(v - 255 * toSrgb(x)));
          offLinear = Math.max(offLinear, Math.abs(v - 255 * x));
        });
      }
    }
  }
  // A plain copy, with or without sRGB encoding, needs no table
  if (brightest < 32 || offPlain < 8 || offLinear < 8) {
    const encoded = sceneTextures[0].encoding === 3001 || sceneTextures[0].colorSpace === 'srgb';
    return { displayLut: null, vignette, linear: brightest >= 32 && offLinear < 8 && !encoded };
  }
  return { displayLut: { size, scale, values }, vignette, linear: false };
}

/**
 * What the page's fullscreen passes do to a colour by its distance, up to the last one that reads depth: a haze is
 * `colour * multiply + add`. Measured with flat pictures, on rows that run evenly in log(distance) from near to far.
 * Passes that darken corners between objects or blur by distance leave a flat picture alone, and give null.
 */
function readHaze(THREE, renderer, camera) {
  const pass = window.__T2U_FINAL_PASS__, target = window.__T2U_SCENE_TARGET__;
  const gl = renderer?.getContext?.();
  if (!pass || !target || !gl?.texStorage2D || !camera?.isPerspectiveCamera) return null;
  const sceneTextures = target.textures ?? [target.texture].flat();
  const { back, inputsOf } = wayToScene(pass, window.__T2U_LAST_FRAME__ ?? [], sceneTextures);
  const chain = back?.way.slice(0, back.way.findLastIndex((b) => readsDepth(b.material.uniforms)) + 1) ?? [];
  if (!chain.length || new Set(chain.map((b) => b.material)).size !== chain.length) return null;

  const flat = () => {
    const t = new sceneTextures[0].constructor({ data: new Float32Array([0, 0, 0, 1]), width: 1, height: 1 });
    Object.assign(t, { isDataTexture: true, format: THREE.RGBAFormat, type: THREE.FloatType, flipY: false, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, needsUpdate: true });
    return t;
  };
  const colour = flat(), depth = flat(), black = flat();
  const SIDE = 5, STEPS = 64;
  const between = chain.map(() => new THREE.WebGLRenderTarget(SIDE, SIDE, { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false }));
  const saved = new Map();
  const set = (u, value) => { if (!saved.has(u)) saved.set(u, u.value); u.value = value; };
  const oldTarget = renderer.getRenderTarget(), oldScissorTest = renderer.getScissorTest(), oldAutoClear = renderer.autoClear;
  const { near, far } = camera;
  const zAt = (i) => near * (far / near) ** (i / (STEPS - 1));
  const seen = new Float32Array(SIDE * SIDE * 4);
  const look = (grey, z) => {
    colour.image.data.set([grey, grey, grey, 1]);
    depth.image.data.fill(renderer.capabilities.logarithmicDepthBuffer ? Math.log2(z + 1) / Math.log2(far + 1) : (far * (z - near)) / (z * (far - near)));
    colour.needsUpdate = depth.needsUpdate = true;
    chain.forEach((b, i) => {
      const { quad } = b.call, own = quad.material;
      quad.material = b.material;
      try {
        renderer.setRenderTarget(between[i]);
        renderer.render(b.call.scene, b.call.camera);
      } finally {
        quad.material = own;
      }
    });
    gl.readPixels(0, 0, SIDE, SIDE, gl.RGBA, gl.FLOAT, seen);
    return Array.from({ length: SIDE * SIDE }, (_, p) => [seen[p * 4], seen[p * 4 + 1], seen[p * 4 + 2]]);
  };
  const rows = [];
  let bent = 0;
  try {
    chain.forEach((b, i) => {
      for (const u of inputsOf(b.material.uniforms)) if (u !== b.input) set(u, black);
      for (const u of Object.values(b.material.uniforms)) if (u?.value?.isDepthTexture) set(u, depth);
      set(b.input, i ? between[i - 1].texture : colour);
    });
    renderer.setScissorTest(false);
    renderer.autoClear = true;
    for (let i = 0; i < STEPS; i++) {
      const dark = look(0, zAt(i)), light = look(1, zAt(i));
      rows.push({ dark, light });
      if (i % 9 === 0) {
        look(0.3, zAt(i)).forEach((c, p) => c.forEach((v, k) => { bent = Math.max(bent, Math.abs(v - (dark[p][k] * 0.7 + light[p][k] * 0.3))); }));
      }
    }
  } catch (e) {
    console.warn(`[three2unity] The page's haze could not be read: ${e.message}`);
    return null;
  } finally {
    for (const [u, value] of saved) u.value = value;
    renderer.autoClear = oldAutoClear;
    renderer.setRenderTarget(oldTarget);
    renderer.setScissorTest(oldScissorTest);
    for (const t of [colour, depth, black, ...between]) t.dispose();
  }

  const middle = (SIDE * SIDE - 1) / 2;
  // A pass that keeps a share of the last frame, or exposes the picture, does so at any distance
  const gain = rows[0].light[middle].map((v, k) => v - rows[0].dark[middle][k]);
  if (Math.min(...gain) < 0.02 || !rows.flatMap((r) => [...r.dark, ...r.light]).flat().every(Number.isFinite)) return null;
  const multiply = rows.map((r) => r.light[middle].map((v, k) => (v - r.dark[middle][k]) / gain[k]));
  const add = rows.map((r) => r.dark[middle].map((v, k) => v / gain[k]));
  if (Math.max(...multiply.flat().map((v) => Math.abs(v - 1)), ...add.flat().map(Math.abs)) < 0.02) return null;

  // Distance along the view, or as the crow flies
  const lens = camera.projectionMatrix.elements;
  const stretch = (p) => Math.hypot(1, (((p % SIDE) + 0.5) / SIDE * 2 - 1) / lens[0], ((Math.floor(p / SIDE) + 0.5) / SIDE * 2 - 1) / lens[5]);
  const off = (radial) => {
    let worst = 0;
    rows.forEach((r, i) => r.dark.forEach((c, p) => {
      const at = Math.min(STEPS - 1, i + (radial ? Math.log(stretch(p)) / Math.log(far / near) * (STEPS - 1) : 0)), lo = Math.floor(at), hi = Math.min(STEPS - 1, lo + 1);
      c.forEach((v, k) => { worst = Math.max(worst, Math.abs(v - (rows[lo].dark[middle][k] * (1 - at + lo) + rows[hi].dark[middle][k] * (at - lo))) / gain[k]); });
    }));
    return worst;
  };
  const flatOff = off(false), radialOff = off(true);
  if (Math.min(flatOff, radialOff) > 0.03 || bent > 0.03) {
    warn('The page changes colours with depth in a way a haze by distance cannot follow: that effect is left out');
    return null;
  }
  const round = (v) => Math.round(v * 1e5) / 1e5;
  return { near, far, radial: radialOff < flatOff - 1e-4, steps: STEPS, multiply: multiply.flat().map(round), add: add.flat().map(round) };
}

/** Attributes that hold one value per triangle, such as a window's random seed, on every mesh that uses the material. */
function steadyAttributes(scene) {
  const known = new Map(), byMaterial = new Map();
  const usual = new Set(['position', 'normal', 'tangent', 'uv', 'uv1', 'uv2', 'color', 'skinIndex', 'skinWeight']);
  const steadyOf = (g) => {
    if (known.has(g)) return known.get(g);
    const names = new Set();
    known.set(g, names);
    const count = g.index?.count ?? g.attributes.position?.count ?? 0;
    for (const [name, a] of Object.entries(g.attributes)) {
      if (usual.has(name) || !a?.array) continue;
      if (a.isInstancedBufferAttribute || a.data?.isInstancedInterleavedBuffer) {
        names.add(name);
        continue;
      }
      const vertex = (i) => (g.index ? g.index.getX(i) : i);
      let same = count >= 3;
      for (let i = 0; same && i + 2 < count; i += 3) {
        const v = vertex(i), w = vertex(i + 1), x = vertex(i + 2);
        for (let c = 0; same && c < a.itemSize; c++) same = a.getComponent(v, c) === a.getComponent(w, c) && a.getComponent(v, c) === a.getComponent(x, c);
      }
      if (same) names.add(name);
    }
    return names;
  };
  scene.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes) return;
    for (const m of [o.material].flat()) {
      if (!m) continue;
      const names = steadyOf(o.geometry), so = byMaterial.get(m.uuid);
      byMaterial.set(m.uuid, so ? new Set([...so].filter((n) => names.has(n))) : new Set(names));
    }
  });
  return byMaterial;
}

/** Where black stays darkest and white brightest: the middle, unless the page lays a glow over part of the screen. */
function clearestSpot(draw, gl, canvas) {
  const at = (i) => [Math.floor(canvas.width * (0.1 + 0.2 * (i % 5))), Math.floor(canvas.height * (0.1 + 0.2 * Math.floor(i / 5)))];
  const read = (grey) => {
    draw(grey);
    return Array.from({ length: 25 }, (_, i) => {
      const px = new Uint8Array(4);
      gl.readPixels(...at(i), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px[0] + px[1] + px[2];
    });
  };
  const black = read(0), white = read(1);
  const range = black.map((v, i) => white[i] - v);
  const best = range.indexOf(Math.max(...range));
  // A film grain alone moves these by a few levels
  return range[best] > range[12] + 15 ? at(best) : [Math.floor(canvas.width / 2), Math.floor(canvas.height / 2)];
}

/**
 * The fullscreen passes the picture goes through before the last one, first to last. The tone mapping starts the list
 * when there is one: what comes before it (ambient occlusion, glow) works on the scene's own colours.
 */
function passesBefore(pass, sceneTextures) {
  const calls = window.__T2U_LAST_FRAME__ ?? [];
  const found = [];
  let at = calls.findLastIndex((c) => !c.target && c.quad === pass.quad);
  let uniforms = pass.quad.material.uniforms;
  while (at > 0) {
    let next = -1, output = null;
    for (const u of Object.values(uniforms)) {
      if (!u?.value?.isTexture) continue;
      const writer = calls.findLastIndex((c, i) => i < at && c.quad && c.target && (c.target.textures ?? [c.target.texture].flat()).includes(u.value));
      if (writer > next) [next, output] = [writer, u];
    }
    const call = calls[next];
    if (!call?.material?.uniforms) break;
    uniforms = call.material.uniforms;
    const input = uniforms.tDiffuse ?? Object.values(uniforms).find((u) => u?.value?.isTexture);
    if (!input) break;
    found.unshift({ call, material: call.material, input, output });
    if (uniforms.toneMappingExposure) return found;
    at = next;
  }
  // Without a tone mapping, only passes that each read one picture can be followed back to the scene
  const plain = found.every((b) => Object.values(b.material.uniforms).filter((u) => u?.value?.isTexture).length === 1);
  return plain && found.length && sceneTextures.includes(found[0].input.value) ? found : passesAfterDepth(pass, calls, sceneTextures);
}

const readsDepth = (uniforms) => Object.values(uniforms).some((u) => u?.value?.isDepthTexture);

/** Every pass between the scene and the last one, first to last, however many other pictures they read. */
function wayToScene(pass, calls, sceneTextures) {
  const texturesOf = (c) => c.target.textures ?? [c.target.texture].flat();
  const drawn = new Set(calls.filter((c) => c.target).flatMap(texturesOf));
  const inputsOf = (uniforms) => Object.values(uniforms).filter((u) => u?.value?.isTexture && (drawn.has(u.value) || sceneTextures.includes(u.value)));
  const wayBack = (uniforms, before, depth) => {
    const inputs = inputsOf(uniforms);
    const direct = inputs.find((u) => sceneTextures.includes(u.value));
    if (direct) return { way: [], input: direct };
    // The picture itself takes the shortest way, its glow and its blur take longer ones
    let best = null;
    for (const output of inputs) {
      if (depth > 6) break;
      const at = calls.findLastIndex((c, i) => i < before && c.quad && c.target && c.material?.uniforms && texturesOf(c).includes(output.value));
      if (at < 0) continue;
      const rest = wayBack(calls[at].material.uniforms, at, depth + 1);
      if (rest && !(best?.way.length <= rest.way.length + 1)) best = { way: [...rest.way, { call: calls[at], material: calls[at].material, input: rest.input, output }], input: output };
    }
    return best;
  };
  const last = calls.findLastIndex((c) => !c.target && c.quad === pass.quad);
  return { back: last < 0 ? null : wayBack(pass.quad.material.uniforms, last, 0), inputsOf };
}

/**
 * A longer chain, whose passes also read depth, glow or masks: the way back to the scene is followed, then only what
 * comes after the last pass that reads depth is kept. That end is where pages tone map and grade.
 */
function passesAfterDepth(pass, calls, sceneTextures) {
  const own = pass.quad.material.uniforms;
  const { back, inputsOf } = wayToScene(pass, calls, sceneTextures);
  if (!back || (!back.way.length && !readsDepth(own))) return [];
  const { way } = back;
  const kept = way.slice(way.findLastIndex((b) => readsDepth(b.material.uniforms)) + 1);
  // The same quad material may serve twice with other pictures: its uniforms only hold the last ones
  if (new Set(kept.map((b) => b.material)).size !== kept.length) return [];
  for (const b of kept) b.sides = inputsOf(b.material.uniforms).filter((u) => u !== b.input);
  const start = back.input;
  return Object.assign(kept, { start, sides: Object.values(own).filter((u) => u !== start && (inputsOf(own).includes(u) || u?.value?.isDepthTexture)) });
}

/**
 * How much darker the page's last pass makes the edges of a grey picture, as the settings of Unity's Vignette:
 * light * (1 - (3 * intensity * distance)^2) ^ (5 * smoothness), distance being 0.5 at the middle of an edge.
 */
function measureVignette(draw, gl, canvas) {
  const GREY = 0.25;
  const B = 8;
  const block = new Uint8Array(B * B * 4);
  const read = (x, y) => {
    gl.readPixels(Math.round((0.5 + x) * canvas.width - B / 2), Math.round((0.5 + y) * canvas.height - B / 2), B, B, gl.RGBA, gl.UNSIGNED_BYTE, block);
    let sum = 0;
    for (let i = 0; i < block.length; i += 4) sum += block[i] + block[i + 1] + block[i + 2];
    return sum / (B * B * 3);
  };
  // What the middle shows for less and less light tells how much light an edge lost, whatever the grading does
  const curve = [];
  for (let k = 20; k >= 2; k--) {
    draw((GREY * k) / 20);
    curve.push([k / 20, read(0, 0)]);
  }
  const lightOf = (v) => {
    for (let i = 1; i < curve.length; i++) {
      const [m1, v1] = curve[i - 1];
      const [m2, v2] = curve[i];
      if (v >= v2) return v1 - v2 < 0.01 ? m1 : Math.min(1, m2 + ((m1 - m2) * (v - v2)) / (v1 - v2));
    }
    return curve[curve.length - 1][0];
  };
  draw(GREY);
  const points = [];
  for (const [dx, dy] of [[1, 0], [0, 1], [1, 1]]) {
    for (const d of [0.12, 0.2, 0.28, 0.36, 0.44, 0.48]) {
      const mirrored = [[1, 1], [-1, 1], [1, -1], [-1, -1]].map(([sx, sy]) => read(sx * dx * d, sy * dy * d));
      if (Math.max(...mirrored) - Math.min(...mirrored) > 8) return null; // a gradient or a picture, not a vignette
      points.push({ x: dx * d, y: dy * d, light: lightOf(mirrored.reduce((a, b) => a + b) / 4) });
    }
  }
  if (Math.min(...points.map((p) => p.light)) > 0.97) return null;
  const aspect = canvas.width / canvas.height;
  const dimmest = Math.min(...points.map((p) => p.light));
  let best = null;
  for (const rounded of [false, true]) {
    for (let i = 1; i <= 100; i++) {
      for (let s = 1; s <= 100; s++) {
        // A steep curve can pass through every point and still turn the corners, just beyond the last one, black
        const corner = Math.max(0, 1 - (0.5 * i * 0.03) ** 2 * (1 + (rounded ? aspect ** 2 : 1))) ** (s * 0.05);
        if (corner < dimmest * 0.7) continue;
        let error = 0;
        for (const p of points) {
          const x = p.x * (rounded ? aspect : 1) * i * 0.03;
          const y = p.y * i * 0.03;
          error += (Math.max(0, 1 - x * x - y * y) ** (s * 0.05) - p.light) ** 2;
        }
        if (!best || error < best.error) best = { error, rounded, intensity: i / 100, smoothness: s / 100 };
      }
    }
  }
  if (best && Math.sqrt(best.error / points.length) <= 0.04) return { intensity: best.intensity, smoothness: best.smoothness, rounded: best.rounded };
  // No setting of Unity's follows it: keep the light itself, over a quarter of the picture from its middle
  const SIZE = 17, light = [];
  const clear = lightOf(curve[0][1]);
  // Darkened after the grading, a corner loses the same share of what the screen shows whatever its colour
  const share = (grey) => {
    draw(grey);
    return read(0.44, 0.44) / Math.max(1, read(0, 0));
  };
  const onScreen = Math.abs(share(GREY / 4) - share(GREY * 4)) < 0.02;
  draw(GREY);
  const middle = read(0, 0);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const dx = Math.min(0.495, x / (SIZE - 1) / 2), dy = Math.min(0.495, y / (SIZE - 1) / 2);
      const v = [[1, 1], [-1, 1], [1, -1], [-1, -1]].reduce((sum, [sx, sy]) => sum + read(sx * dx, sy * dy), 0) / 4;
      light.push(Math.round((onScreen ? v / middle : lightOf(v) / clear) * 1e4) / 1e4);
    }
  }
  return { intensity: 0, smoothness: 1, rounded: false, size: SIZE, light, onScreen };
}

/** A sky is a huge shell seen from the inside: nobody should bump into it. */
function isSkyDome(THREE, obj) {
  const m = [obj.material].flat()[0];
  if (!m || !obj.geometry?.attributes?.position) return false;
  if (!obj.geometry.boundingSphere) obj.geometry.computeBoundingSphere();
  if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
  const size = new THREE.Box3().copy(obj.geometry.boundingBox).applyMatrix4(obj.matrixWorld).getSize(new THREE.Vector3());
  const round = /^(?:Sphere|Icosahedron|Octahedron|Dodecahedron)/.test(obj.geometry.type);
  return Math.min(size.x, size.y, size.z) > 100 && (m.side === THREE.BackSide || (m.depthWrite === false && (round || m.fog === false)));
}

/**
 * Names for what the page left unnamed or named twice. `previous` holds the names of the last export.
 * Returns the names given to objects and materials; objects are renamed, materials are not.
 */
function nameEverything(THREE, scene, grounds, skip, animated, previous) {
  const own = new Map();
  const pageNames = new Set();
  const meshes = [], groups = [], lights = [];
  const isGroup = (o) => o !== scene && !o.isLight && !o.isCamera && !o.isBone;
  const at = new THREE.Vector3();
  const placeOf = (o) => at.setFromMatrixPosition(o.matrixWorld).toArray().map((v) => Math.round(v * 100) / 100);
  const vertices = (o) => o.geometry?.attributes?.position?.count ?? 0;
  const parentLabel = (o) => {
    for (let p = o.parent; p && p !== scene; p = p.parent) if (saysSomething(p.name)) return cleanLabel(p.name);
    return '';
  };

  scene.traverse((o) => {
    own.set(o, o.name);
    if (o.name) pageNames.add(o.name);
    if (skip.has(o)) return;
    if (o.isLight) lights.push(o);
    if (o.isMesh) meshes.push(o);
    else if (o.name ? isGroup(o) : o !== scene && o.children.length) groups.push(o);
  });
  // Clips find their object by name and take the first one: that one keeps it
  const held = new Map();
  scene.traverse((o) => { if (animated.has(o.name) && !held.has(o.name)) held.set(o.name, o); });

  const objects = [];
  for (const o of meshes) {
    const shape = `${o.geometry?.type} ${vertices(o)}`;
    const key = [...placeOf(o), o.count ?? 1].join(' ');
    if (o.name) {
      objects.push({ o, own: true, label: o.name, shape, key });
      continue;
    }
    const mats = [o.material].flat().filter(Boolean);
    const from = parentLabel(o);
    const made = cleanLabel(mats.map((m) => m.name).find(saysSomething) ?? '');
    let label = from && made && !from.toLowerCase().includes(made.toLowerCase()) ? `${from}_${made}` : from || made;
    if (!label && saysSomething(o.geometry?.name)) label = cleanLabel(o.geometry.name);
    if (!label && isSkyDome(THREE, o)) label = 'Sky';
    if (!label && mats.some((m) => grounds.has(m))) label = 'Ground';
    if (!label) label = String(o.geometry?.type ?? '').replace(/^Instanced.*/, 'Instances').replace(/(?:Buffer)?Geometry$/, '') || 'Mesh';
    objects.push({ o, own: false, label, shape, key });
  }
  for (const o of groups) {
    let count = 0, first = 0;
    o.traverse((c) => { if (c.isMesh && !count++) first = vertices(c); });
    const label = o.name || (o.isBone ? 'Bone' : o.isLOD ? 'LOD' : 'Group');
    if (o.name || count || o.isBone) objects.push({ o, own: Boolean(o.name), label, shape: `${count} ${first}`, key: placeOf(o).join(' ') });
  }

  // Two ways to number: "tree__1" when the page itself said "tree" twice, "terrain_1" for names made here
  const before = previous?.objects ?? [];
  const isHeld = (i) => held.get(i.o.name) === i.o;
  for (const i of objects) if (isHeld(i)) i.name = i.o.name;
  const twice = objects.filter((i) => i.own && !isHeld(i)), made = objects.filter((i) => !i.own);
  const ownNames = stableNames(twice, before.filter((p) => p.own), { taken: held.keys(), joint: '__' });
  const madeNames = stableNames(made, before.filter((p) => !p.own), { taken: [...pageNames, ...ownNames] });
  twice.forEach((i, n) => { i.name = ownNames[n]; });
  made.forEach((i, n) => { i.name = madeNames[n]; });

  const users = new Map();
  for (const i of objects) {
    if (i.o.isMesh) for (const m of [i.o.material].flat()) if (m) users.set(m, [...(users.get(m) ?? []), i]);
  }
  // A shared material without a name goes by one of the objects that use it: the same one as last time
  const oldLabels = new Set((previous?.materials ?? []).map((p) => p.label));
  const materials = [...users].map(([m, on]) => {
    const user = on.find((i) => oldLabels.has(`${i.name}_Mat`)) ?? on[0];
    const label = m.name || `${user.name}_Mat`;
    const look = [m.color?.getHexString?.(), m.roughness, m.metalness, m.opacity, m.map ? 1 : 0].join(' ');
    return { m, own: true, label, shape: m.type, key: look, family: m.name || `${user.label}_Mat` };
  });
  const materialNames = stableNames(materials, previous?.materials ?? []);

  // Unity makes its lights from the list in the manifest: the objects of the page keep their own names
  const lamps = lights.map((o) => ({ o, own: true, label: cleanLabel(o.name) || o.type, shape: o.type, key: placeOf(o).join(' ') }));
  const lampNames = stableNames(lamps, previous?.lights ?? []);

  const kept = ({ label, shape, key, own: said }, name) => ({ name, label, shape, key, own: said });
  return {
    original: own,
    objects: new Map(objects.map((i) => [i.o, i.name])),
    materials: new Map(materials.map((i, n) => [i.m, { name: materialNames[n], family: i.family }])),
    lights: new Map(lamps.map((i, n) => [i.o, lampNames[n]])),
    record: { lights: lamps.map((i, n) => kept(i, lampNames[n])), objects: objects.map((i) => kept(i, i.name)), materials: materials.map((i, n) => kept(i, materialNames[n])) },
  };
}

function inferCollider(THREE, obj, pageName = obj.name) {
  const ud = obj.userData || {};
  const nameLower = (pageName || '').toLowerCase();

  let mode = ud.collider || null;
  let isTrigger = false;

  if (!mode) {
    if (nameLower.includes('_trigger') || ud.role === 'trigger') {
      mode = 'trigger';
    } else if (nameLower.includes('_nocollider') || isSkyDome(THREE, obj)) {
      mode = 'none';
    } else if (obj.geometry) {
      const gType = obj.geometry.type || '';
      if (gType === 'BoxGeometry') mode = 'box';
      else if (gType === 'SphereGeometry') mode = 'sphere';
      else if (gType === 'CylinderGeometry' || gType === 'CapsuleGeometry') mode = 'capsule';
      else mode = 'mesh';
    } else {
      mode = 'none';
    }
  }

  if (mode === 'trigger') {
    isTrigger = true;
    mode = 'box';
  }
  if (ud.isTrigger) isTrigger = true;
  if (mode === 'none') return null;

  const geo = obj.geometry;
  let center = [0, 0, 0];
  let size = [1, 1, 1];
  if (geo) {
    if (!geo.boundingBox) geo.computeBoundingBox();
    if (geo.boundingBox) {
      const c = new THREE.Vector3();
      const s = new THREE.Vector3();
      geo.boundingBox.getCenter(c);
      geo.boundingBox.getSize(s);
      center = [c.x, c.y, c.z];
      size = [s.x, s.y, s.z];
    }
  }

  return {
    name: obj.name || 'UnnamedMesh',
    path: getObjectPath(obj),
    mode,
    isTrigger,
    geometryType: geo?.type || 'None',
    center,
    size,
  };
}

/** A zone nobody sees is not in scene.glb: Unity gets its place instead. Click helpers stay out, they must not become walls. */
function placeHiddenCollider(THREE, obj, collider) {
  if (!collider || !(collider.isTrigger || obj.userData?.collider) || !['box', 'sphere', 'capsule'].includes(collider.mode)) return false;
  const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
  obj.matrixWorld.decompose(p, q, s);
  Object.assign(collider, { position: p.toArray(), quaternion: q.toArray(), scale: s.toArray() });
  return true;
}

/** Name to GLSL type of the uniforms a shader declares, with [] after the type of arrays. */
function declaredUniforms(glsl) {
  const found = new Map();
  for (const [, type, names] of glsl.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').matchAll(/\buniform\s+(?:(?:lowp|mediump|highp)\s+)?(\w+)\s+([^;{}]+);/g)) {
    for (const n of names.split(',')) found.set(n.replace(/\[.*$/s, '').trim(), n.includes('[') ? `${type}[]` : type);
  }
  return found;
}

/** Uniforms given as plain lists of numbers: only the declaration tells what they hold. Null for anything else. */
function numbersAs(type, value) {
  if (!type || !(ArrayBuffer.isView(value) || Array.isArray(value)) || !value.length || typeof value[0] !== 'number') return null;
  const flat = Array.from(value, Number);
  const base = type.replace('[]', '');
  const size = { float: 1, int: 1, uint: 1, bool: 1, vec2: 2, vec3: 3, vec4: 4, ivec2: 2, ivec3: 3, ivec4: 4, mat2: 4, mat3: 9, mat4: 16 }[base];
  if (!size) return null;
  if (!type.endsWith('[]')) return size === 1 ? { type: base === 'bool' ? 'bool' : 'float', value: flat[0] } : { type: base, value: flat.slice(0, size) };
  if (size === 1) return { type: 'float[]', arraySize: flat.length, value: flat };
  const count = Math.floor(flat.length / size);
  if (size === 4 || size === 16) return { type, arraySize: count, value: flat };
  if (size > 4) return null;
  return { type, arraySize: count, value: Array.from({ length: count }, (_, i) => [0, 1, 2, 3].map((c) => (c < size ? flat[i * size + c] : 0))).flat() };
}

function serializeUniform(THREE, value, registerTexture) {
  if (value === null || value === undefined) return { type: 'unknown', value: null };
  if (typeof value === 'number') return { type: 'float', value };
  if (typeof value === 'boolean') return { type: 'bool', value };
  if (value.isColor || value instanceof THREE.Color) {
    return { type: 'color', value: [value.r, value.g, value.b, 1.0] };
  }
  if (value.isVector2 || value instanceof THREE.Vector2) {
    return { type: 'vec2', value: [value.x, value.y] };
  }
  if (value.isVector3 || value instanceof THREE.Vector3) {
    return { type: 'vec3', value: [value.x, value.y, value.z] };
  }
  if (value.isVector4 || value instanceof THREE.Vector4) {
    return { type: 'vec4', value: [value.x, value.y, value.z, value.w] };
  }
  if (value.isMatrix4 || value instanceof THREE.Matrix4) {
    return { type: 'mat4', value: Array.from(value.elements) };
  }
  if (value.isMatrix3 || value instanceof THREE.Matrix3) {
    return { type: 'mat3', value: Array.from(value.elements) };
  }
  if (value.isTexture || value instanceof THREE.Texture) {
    const texId = registerTexture(value);
    const sType = value.isCubeTexture ? 'samplerCube' : value.isData3DTexture ? 'sampler3D' : value.isDataArrayTexture ? 'sampler2DArray' : 'sampler2D';
    return { type: sType, value: texId };
  }

  // Uniform arrays (vec4[], vec3[], vec2[], float[], mat4[])
  if (Array.isArray(value) && value.length > 0) {
    const first = value[0];
    if (typeof first === 'number') {
      return { type: 'float[]', arraySize: value.length, value: value.map(Number) };
    }
    if (first && (first.isVector4 || first instanceof THREE.Vector4)) {
      const flat = [];
      for (const v of value) flat.push(v.x, v.y, v.z, v.w);
      return { type: 'vec4[]', arraySize: value.length, value: flat };
    }
    if (first && (first.isVector3 || first instanceof THREE.Vector3)) {
      const flat = [];
      for (const v of value) flat.push(v.x, v.y, v.z, 0);
      return { type: 'vec3[]', arraySize: value.length, value: flat };
    }
    if (first && (first.isColor || first instanceof THREE.Color)) {
      const flat = [];
      for (const c of value) flat.push(c.r, c.g, c.b, 1);
      return { type: 'vec3[]', arraySize: value.length, value: flat };
    }
    if (first && (first.isVector2 || first instanceof THREE.Vector2)) {
      const flat = [];
      for (const v of value) flat.push(v.x, v.y, 0, 0);
      return { type: 'vec2[]', arraySize: value.length, value: flat };
    }
    if (first && (first.isMatrix4 || first instanceof THREE.Matrix4)) {
      const flat = [];
      for (const m of value) flat.push(...m.elements);
      return { type: 'mat4[]', arraySize: value.length, value: flat };
    }
  }

  return { type: 'unknown', value: String(value) };
}

function cubeTextureToEquirectPngBase64(cubeTex) {
  try {
    const faces = cubeTex?.image;
    if (!Array.isArray(faces) || faces.length < 6 || !faces[0]) return null;
    const faceCanvas = [];
    for (let f = 0; f < 6; f++) {
      const img = faces[f];
      const fw = img.width || img.naturalWidth || 64;
      const fh = img.height || img.naturalHeight || 64;
      const c = document.createElement('canvas');
      c.width = fw; c.height = fh;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0, fw, fh);
      faceCanvas.push({ data: g.getImageData(0, 0, fw, fh).data, w: fw, h: fh });
    }
    // Four faces go round the horizon
    const W = Math.min(4096, Math.max(512, faceCanvas[0].w * 4)), H = W / 2;
    const out = document.createElement('canvas');
    out.width = W; out.height = H;
    const og = out.getContext('2d');
    const imgData = og.createImageData(W, H);
    const dst = imgData.data;
    for (let y = 0; y < H; y++) {
      const phi = (y + 0.5) / H * Math.PI;
      const sinP = Math.sin(phi), cosP = Math.cos(phi);
      for (let x = 0; x < W; x++) {
        const theta = ((x + 0.5) / W - 0.5) * Math.PI * 2;
        const dx = Math.sin(theta) * sinP;
        const dy = cosP;
        const dz = Math.cos(theta) * sinP;
        const ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz);
        let fi, u, v;
        if (ax >= ay && ax >= az) {
          if (dx > 0) { fi = 0; u = -dz / ax; v = -dy / ax; }
          else        { fi = 1; u =  dz / ax; v = -dy / ax; }
        } else if (ay >= ax && ay >= az) {
          if (dy > 0) { fi = 2; u =  dx / ay; v =  dz / ay; }
          else        { fi = 3; u =  dx / ay; v = -dz / ay; }
        } else {
          if (dz > 0) { fi = 4; u =  dx / az; v = -dy / az; }
          else        { fi = 5; u = -dx / az; v = -dy / az; }
        }
        const fc = faceCanvas[fi];
        const px = Math.min(fc.w - 1, Math.max(0, Math.floor((u * 0.5 + 0.5) * fc.w)));
        const py = Math.min(fc.h - 1, Math.max(0, Math.floor((v * 0.5 + 0.5) * fc.h)));
        const si = (py * fc.w + px) * 4;
        const di = (y * W + x) * 4;
        dst[di] = fc.data[si]; dst[di + 1] = fc.data[si + 1]; dst[di + 2] = fc.data[si + 2]; dst[di + 3] = 255;
      }
    }
    og.putImageData(imgData, 0, 0);
    return out.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
  } catch {
    return null;
  }
}

window.__T2U_EXTRACT__ = async function extractThreeScene(entryLabel) {
  const ctx = window.__THREE2UNITY__;
  if (!ctx || !ctx.scene) {
    throw new Error(
      'No Three.js scene detected. Either render a frame with WebGLRenderer (auto-hooked via __THREE_DEVTOOLS__) or expose `window.__THREE2UNITY__ = { scene, renderer, camera, THREE }`.'
    );
  }

  const { scene, renderer, camera } = ctx;
  const THREE = ctx.THREE || window.THREE || T2U_THREE;
  if (THREE === T2U_THREE) lendNewerMethods(scene, camera);
  warnings.clear();
  const stopListening = listenToWarnings();
  // Our own readback renders below go through the hook that sets this flag
  const offscreen = Boolean(window.__T2U_OFFSCREEN__);
  // Old apps that never set outputEncoding show their linear values as they are, darker and more contrasted than sRGB
  const display = offscreen ? readDisplay(THREE, renderer) : { displayLut: null, vignette: null, linear: false };
  const haze = offscreen ? readHaze(THREE, renderer, camera) : null;
  const linearOutput = display.linear || (renderer?.outputColorSpace === undefined && renderer?.outputEncoding === 3000 && !window.__T2U_ENCODED__);
  scene.updateMatrixWorld(true);
  window.__T2U_REFILL__?.();

  const blocks = readUniformBlocks(renderer);
  const materialExtras = new Map();
  const joinMaterials = splitSharedMaterials(THREE, renderer, scene, camera, materialExtras);
  const putBack = [];
  scene.traverse((o) => {
    const g = o.isMesh && isEffectivelyVisible(o) ? o.geometry : null;
    if (!g?.attributes) return;
    for (const [name, attr] of Object.entries(g.attributes)) {
      const floats = decodeHalfFloats(THREE, attr);
      if (!floats) continue;
      putBack.push(() => { g.attributes[name] = attr; });
      g.attributes[name] = floats;
    }
    if (g.attributes.position || !o.material?.isShaderMaterial) return;
    const positions = readDisplacedPositions(THREE, renderer, o, blocks);
    if (!positions) return;
    g.attributes.position = new THREE.BufferAttribute(positions, 3);
    putBack.push(() => { delete g.attributes.position; });
  });

  const faceted = new Map();
  scene.traverse((o) => {
    const mats = [o.material].flat();
    if (!o.isMesh || o.isBatchedMesh || !o.geometry?.attributes?.position || !isEffectivelyVisible(o) || !mats.some((m) => drawnFlat(THREE, m))) return;
    const smooth = o.geometry, flat = mats.map((m) => drawnFlat(THREE, m));
    const key = `${smooth.uuid}|${flat}`;
    if (!faceted.has(key)) faceted.set(key, withFacets(smooth, (i) => flat[i] ?? flat[0]));
    o.geometry = faceted.get(key);
    putBack.push(() => { o.geometry = smooth; });
  });

  const textureMap = new Map();
  const hdrIds = new Map();
  const texturesMeta = [];
  const textureBlobs = [];

  // Stored as an 8-bit PNG of v / (1 + v), which the importer expands back to HDR
  function registerHdrEquirect(tex) {
    if (hdrIds.has(tex.uuid)) return hdrIds.get(tex.uuid);
    let id = null;
    try {
      const px = readHdrEquirect(THREE, renderer, tex);
      if (px) {
        const { data, w, h } = px;
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const c2d = canvas.getContext('2d');
        const out = c2d.createImageData(w, h);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const si = ((h - 1 - y) * w + x) * 4, di = (y * w + x) * 4;
            for (let c = 0; c < 3; c++) {
              const v = Math.max(0, data[si + c]);
              out.data[di + c] = Number.isFinite(v) ? Math.round((v / (1 + v)) ** (1 / 2.2) * 255) : 255;
            }
            out.data[di + 3] = 255;
          }
        }
        c2d.putImageData(out, 0, 0);
        id = `tex_env_hdri_${hdrIds.size}`;
        const file = `textures/${id}.png`;
        texturesMeta.push({
          id,
          name: tex.name || 'EnvironmentHDRI',
          file,
          format: 'PNG',
          filterMode: 'Bilinear',
          wrapMode: 'Repeat',
          linear: false,
          width: w,
          height: h,
          depth: 1,
          colorSpace: 'srgb',
          repeat: [1, 1],
          offset: [0, 0],
          sourceType: 'HdrEquirect',
        });
        textureBlobs.push({ file, data: canvas.toDataURL('image/png').split(',')[1] });
      }
    } catch (err) {
      console.warn('[T2U] environment map not readable:', err);
    }
    hdrIds.set(tex.uuid, id);
    return id;
  }

  function registerTexture(tex) {
    if (!tex) return null;
    if (textureMap.has(tex.uuid)) return textureMap.get(tex.uuid);
    try { refillTexture(THREE, renderer, tex); } catch (err) { console.warn('[T2U] texture not readable:', tex.name, err.message); }

    const id = `tex_${texturesMeta.length}_${sanitizeFileName(tex.name || tex.uuid.slice(0, 8))}`;
    const isUint32 = isUint32DataTexture(THREE, tex);
    const isFloat = !isUint32 && isFloatDataTexture(THREE, tex);
    const filterMode = tex.magFilter === THREE.NearestFilter ? 'Point' : 'Bilinear';
    const wrapModeU = wrapModeName(THREE, tex.wrapS);
    const wrapModeV = wrapModeName(THREE, tex.wrapT);
    const wrapMode = wrapModeU;
    const isLinear = isFloat || Boolean(tex.isDepthTexture) || tex.colorSpace === THREE.NoColorSpace || tex.colorSpace === '' || tex.colorSpace === 'srgb-linear';

    let file = null;
    let data = null;
    let format = 'PNG';
    let outWidth = tex.image?.width || 0;
    let outHeight = tex.image?.height || 0;

    let depth = 1;
    const depths = tex.isDepthTexture ? readDepthTexture(renderer, tex) : null;
    if (depths) {
      format = 'RFloat';
      file = `textures/${id}.t2utex`;
      data = toBlob(depths.data);
      outWidth = depths.width;
      outHeight = depths.height;
    } else if (tex.isCubeTexture) {
      // ZD #23: Export custom shader samplerCube CubeTextures as equirectangular PNG -> Unity Cubemap
      format = 'CubemapEquirect';
      file = `textures/${id}.png`;
      data = cubeTextureToEquirectPngBase64(tex);
      outWidth = data ? Math.min(4096, Math.max(512, (tex.image[0]?.width || 0) * 4)) : 0;
      outHeight = outWidth / 2;
    } else if (tex.isData3DTexture && tex.image?.data && (tex.image.depth || 0) > 1) {
      // ZD #43: 3D Volumetric DataTexture -> Unity native Texture3D
      format = 'RGBA32Volume';
      depth = tex.image.depth;
      file = `textures/${id}.t2utex`;
      data = packByteDataArrayTextureToRgba32(tex);
    } else if (tex.isDataArrayTexture && tex.image?.data && (tex.image.depth || 0) > 1) {
      format = 'RGBA32Array';
      depth = tex.image.depth;
      file = `textures/${id}.t2utex`;
      data = packByteDataArrayTextureToRgba32(tex);
    } else if (isUint32) {
      format = 'RGBA32UInt';
      file = `textures/${id}.t2utex`;
      data = packUint32DataTextureToRgba(tex);
    } else if (isFloat) {
      format = 'RGBAFloat';
      file = `textures/${id}.t2utex`;
      data = packFloatDataTextureToRgba(THREE, tex);
    } else if (tex.isDataTexture && tex.image?.data) {
      // Export 8-bit DataTextures as raw RGBA32 (.t2utex) so HTML Canvas never premultiplies/destroys RGB when A=0!
      format = 'RGBA32';
      file = `textures/${id}.t2utex`;
      data = packByteDataTextureToRgba32(tex);
    } else {
      file = `textures/${id}.png`;
      const readBack = () => {
        const rb = gpuReadbackTextureToPngBase64(THREE, renderer, tex);
        if (!rb) return;
        data = rb.base64;
        outWidth = rb.width;
        outHeight = rb.height;
        // The page's shader may read colour and alpha apart: a PNG made by a canvas loses the colour under alpha 0
        if (rb.seeThrough) {
          format = 'RGBA32';
          file = `textures/${id}.t2utex`;
          data = toBlob(rb.pixels);
        }
      };
      if (tex.isVideoTexture || tex.isCompressedTexture || tex.isRenderTargetTexture) readBack();
      if (!data) data = textureToPngBase64(tex);
      if (!data && renderer) readBack();
    }

    textureMap.set(tex.uuid, id);
    texturesMeta.push({
      id,
      name: tex.name || id,
      file: data ? file : null,
      format,
      filterMode,
      wrapMode,
      wrapModeU,
      wrapModeV,
      // A data texture is most often a table, whose values must not blend with distance: only if the page asked for both
      generateMipmaps: tex.generateMipmaps !== false && (!tex.isDataTexture || ![THREE.NearestFilter, THREE.LinearFilter].includes(tex.minFilter)),
      flipY: tex.flipY !== false,
      linear: isLinear,
      width: outWidth,
      height: outHeight,
      depth,
      colorSpace: isLinear ? 'linear' : (tex.colorSpace || 'srgb'),
      repeat: tex.repeat ? [tex.repeat.x, tex.repeat.y] : [1, 1],
      offset: tex.offset ? [tex.offset.x, tex.offset.y] : [0, 0],
      sourceType: tex.isCubeTexture
        ? 'CubeTextureEquirect'
        : tex.isData3DTexture
          ? 'Data3DTexture'
          : tex.isDataArrayTexture
          ? 'DataArrayTexture'
          : tex.isCanvasTexture
            ? 'CanvasTexture'
            : tex.isDataTexture
              ? 'DataTexture'
              : 'Texture',
    });

    if (data) {
      textureBlobs.push({ file, data });
    }
    return id;
  }

  const mirrors = [];
  wakeMirrors(THREE, renderer, scene, camera);
  for (const [texture, shot] of window.__T2U_MIRRORS__ ?? []) {
    shot.meshes = [];
    scene.traverse((o) => { if (o.isMesh && [o.material].flat().some((m) => Object.values(m?.uniforms ?? {}).some((u) => u?.value === texture))) shot.meshes.push(o); });
  }

  const materialMap = new Map();
  const materialRenames = [];
  const usedMaterialNames = new Set();
  const usedShaderIds = new Set();
  const materialsMeta = [];
  const shadersMeta = [];
  const shaderFiles = [];
  const customShaderMaterialUuids = new Set();
  const hashTables = new Map();
  const wantsShader = new WeakSet();
  // Unity's reflections come from one picture: scene.environment, or the one most materials share. The others keep
  // theirs in their own shader
  const envUsers = new Map();
  scene.traverse((o) => {
    if (!o.isMesh || !isEffectivelyVisible(o)) return;
    for (const m of [o.material].flat()) if (m?.envMap?.isTexture && m.envMap !== scene.environment) envUsers.set(m.envMap, (envUsers.get(m.envMap) ?? new Set()).add(m));
  });
  const envsByUse = [...envUsers].sort((a, b) => b[1].size - a[1].size);
  const sharedEnv = scene.environment?.isTexture ? null : envsByUse.shift();
  const ownEnvs = new Map();
  for (const [tex, users] of envsByUse.slice(0, 8)) {
    const std = [...users].filter((m) => m.isMeshStandardMaterial);
    const textureId = std.length ? registerHdrEquirect(tex) || (tex.isCubeTexture ? null : registerTexture(tex)) : null;
    if (textureId) for (const m of std) ownEnvs.set(m, { textureId, intensity: m.envMapIntensity ?? 1, turn: surroundingsTurn(THREE, m.envMapRotation, false) });
  }
  const lostEnvs = envsByUse.flatMap(([, users]) => [...users]).filter((m) => !ownEnvs.has(m));
  if (lostEnvs.length) warn(`The envMap of ${lostEnvs.length} material(s) gives way to the picture every other reflection uses in Unity`);
  const grounds = widestSurfaces(THREE, scene);
  let shadowSun = null;
  scene.traverse((o) => { if (o.isDirectionalLight && o.castShadow && isEffectivelyVisible(o) && !(shadowSun?.intensity >= o.intensity)) shadowSun = o; });
  const shadowBlur = readShadowBlur(THREE, renderer, shadowSun);
  const pageChunks = readPageChunks(THREE, renderer);
  const sunDirections = [];
  scene.traverse((o) => {
    if (o.isDirectionalLight && o.target) sunDirections.push(new THREE.Vector3().setFromMatrixPosition(o.matrixWorld).sub(new THREE.Vector3().setFromMatrixPosition(o.target.matrixWorld)).normalize());
  });

  function registerMaterial(mat, meshRenderOrder = 0) {
    if (!mat) return null;
    if (materialMap.has(mat.uuid)) {
      // Update shader renderOrder if a mesh with a non-zero renderOrder references this material
      if (meshRenderOrder) {
        const existing = materialMap.get(mat.uuid);
        const sh = shadersMeta.find((s) => s.materialName === existing.name);
        if (sh && !sh.renderOrder) sh.renderOrder = meshRenderOrder;
      }
      return materialMap.get(mat.uuid);
    }

    // Windows and Unity's asset lookups take "Water" and "water" for the same file
    const given = names.materials.get(mat);
    const wantedName = given?.name || mat.name || mat.type;
    let matName = wantedName;
    for (let n = 1; usedMaterialNames.has(matName.toLowerCase()); n++) matName = `${wantedName}_${n}`;
    usedMaterialNames.add(matName.toLowerCase());
    const id = `mat_${materialsMeta.length}_${sanitizeFileName(matName)}`;
    materialMap.set(mat.uuid, { id, name: matName });
    // The importer finds glTF materials by name, so unnamed and duplicate ones need theirs in the GLB too
    if (mat.name !== matName) {
      materialRenames.push({ mat, name: mat.name });
      mat.name = matName;
    }

    let shaderId = null;
    const isNativeShader = Boolean(mat.isShaderMaterial || mat.isRawShaderMaterial);
    const builtin = isNativeShader ? null : shaderOfBuiltin(THREE, mat, renderer, scene, wantsShader.has(mat), pageChunks, ownEnvs.has(mat) ? 'OwnEnvMaterial' : grounds.has(mat) ? 'GroundMaterial' : null);
    // ZD #35: ShadowMaterial (transparent URP Shadow-Catcher)
    const isShadowCatcher = Boolean(!isNativeShader && !builtin && mat.visible !== false && mat.isShadowMaterial);
    const hasStencil = mat.stencilWrite === true;
    const hasClipPlanes = clipsLocally(mat, renderer);
    const takesFog = Boolean(scene.fog && mat.fog !== false);
    const nativeFog = isNativeShader && takesFog && mat.fog === true ? pageChunks.fog : null;

    const mirror = isNativeShader && readMirror(THREE, mat);
    if (mirror) mirrors.push({ material: matName, ...mirror });

    if (isNativeShader || builtin || isShadowCatcher) {
      customShaderMaterialUuids.add(mat.uuid);
      const base = sanitizeFileName(matName, `shader_${shadersMeta.length}`);
      let shName = base;
      for (let n = shadersMeta.length; usedShaderIds.has(shName.toLowerCase()); n++) shName = `${base}_${n}`;
      usedShaderIds.add(shName.toLowerCase());
      shaderId = shName;
      const vertexFile = `shaders/${shName}.vert.glsl`;
      const fragmentFile = `shaders/${shName}.frag.glsl`;

      let catcher = null;
      if (isShadowCatcher) {
        catcher = {
          type: 'ShadowMaterial',
          uniforms: {
            uColor: { value: mat.color ? mat.color.clone() : new THREE.Color(0, 0, 0) },
            uOpacity: { value: typeof mat.opacity === 'number' ? mat.opacity : 0.6 },
          },
          vertexShader: `varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
          fragmentShader: `uniform sampler2DShadow t2uShadowProbe;
uniform vec3 uColor;
uniform float uOpacity;
varying vec2 vUv;
void main() {
  float lit = texture(t2uShadowProbe, vec3(vUv, 0.0));
  float shadowAlpha = (1.0 - clamp(lit, 0.0, 1.0)) * uOpacity;
  gl_FragColor = vec4(uColor, shadowAlpha);
}`,
        };
      }
      const written = builtin ?? catcher;

      const srcUniforms = isNativeShader ? (mat.uniforms || {}) : written.uniforms;
      const hashUniforms = {};
      const withPageFog = (glsl) => (nativeFog ? glsl.replace(/#include\s+<(fog_\w+)>/g, (line, name) => nativeFog[name] ?? line) : glsl);
      const fromCamera = cameraUniforms(THREE, srcUniforms, camera, sunDirections);
      const withCamera = (glsl) => {
        for (const [name, value] of fromCamera) {
          glsl = glsl.replace(new RegExp(`uniform\\s+(?:(?:lowp|mediump|highp)\\s+)?\\w+\\s+${name}\\s*;`, 'g'), '').replace(new RegExp(`\\b${name}\\b`, 'g'), value);
        }
        return glsl;
      };
      const [vertexText, fragmentText] = (isNativeShader ? [mat.vertexShader || '', mat.fragmentShader || ''].map(withPageFog) : [written.vertexShader, written.fragmentShader])
        .map((glsl) => pinHashes(THREE, renderer, withCamera(glsl), hashUniforms, hashTables));
      const serializedUniforms = Object.create(null);
      const declared = declaredUniforms(`${vertexText}\n${fragmentText}`);
      // Use `for..in` (not `Object.entries`) so prototype-inherited shared uniforms (`Object.create(sharedUniforms)`) are captured!
      for (const uName in srcUniforms) {
        if (uName === '__proto__' || uName === 'constructor' || uName === 'prototype') continue;
        const uObj = srcUniforms[uName];
        if (uObj && typeof uObj === 'object' && 'value' in uObj) {
          serializedUniforms[uName] = numbersAs(declared.get(uName), uObj.value) ?? serializeUniform(THREE, uObj.value, registerTexture);
        }
      }
      for (const [uName, u] of Object.entries(hashUniforms)) serializedUniforms[uName] = serializeUniform(THREE, u.value, registerTexture);
      // Taken out of the material by a page that shares them in a uniform block of its own
      if (isNativeShader) {
        for (const [, names] of `${vertexText}\n${fragmentText}`.matchAll(/\buniform\s+(?:(?:lowp|mediump|highp)\s+)?\w+\s+([^;{}]+);/g)) {
          for (const uName of names.split(',').map((n) => n.replace(/\[.*$/s, '').trim())) {
            if (!(uName in serializedUniforms) && Object.hasOwn(blocks, uName)) serializedUniforms[uName] = blocks[uName];
          }
        }
      }
      // Also capture WebGL2 THREE.UniformsGroup (UBO) uniforms if present on the material
      if (Array.isArray(mat.uniformsGroups)) {
        for (const grp of mat.uniformsGroups) {
          // UniformsGroup entries carry no name of their own: std140 order in the GLSL block is the only link
          const block = new RegExp(`uniform\\s+${String(grp?.name || '').replace(/\W/g, '')}\\s*\\{([^}]*)\\}`)
            .exec(`${mat.vertexShader || ''}\n${mat.fragmentShader || ''}`);
          const fieldNames = block ? [...block[1].replace(/\/\/[^\n]*/g, '').matchAll(/(\w+)\s*(?:\[[^\]]*\])?\s*;/g)].map((f) => f[1]) : [];
          (grp?.uniforms || []).forEach((u, ui) => {
            const uName = u?.name || fieldNames[ui];
            if (uName && uName !== '__proto__' && uName !== 'constructor' && uName !== 'prototype' && !(uName in serializedUniforms) && !Array.isArray(u)) {
              serializedUniforms[uName] = serializeUniform(THREE, u.value, registerTexture);
            }
          });
        }
      }

      const revZSign = renderer?.capabilities?.reversedDepthBuffer ? -1 : 1;
      const mapStencilFunc = (f) => {
        const m = new Map([
          [THREE.NeverStencilFunc, 'Never'], [THREE.LessStencilFunc, 'Less'], [THREE.EqualStencilFunc, 'Equal'],
          [THREE.LessEqualStencilFunc, 'LEqual'], [THREE.GreaterStencilFunc, 'Greater'],
          [THREE.NotEqualStencilFunc, 'NotEqual'], [THREE.GreaterEqualStencilFunc, 'GEqual'], [THREE.AlwaysStencilFunc, 'Always'],
        ]);
        return m.get(f) || 'Always';
      };
      const mapStencilOp = (o) => {
        const m = new Map([
          [THREE.ZeroStencilOp, 'Zero'], [THREE.KeepStencilOp, 'Keep'], [THREE.ReplaceStencilOp, 'Replace'],
          [THREE.IncrementStencilOp, 'IncrSat'], [THREE.DecrementStencilOp, 'DecrSat'],
          [THREE.IncrementWrapStencilOp, 'IncrWrap'], [THREE.DecrementWrapStencilOp, 'DecrWrap'], [THREE.InvertStencilOp, 'Invert'],
        ]);
        return m.get(o) || 'Keep';
      };
      const stencilMeta = hasStencil ? {
        ref: Number(mat.stencilRef || 0),
        readMask: typeof mat.stencilFuncMask === 'number' ? mat.stencilFuncMask : 255,
        writeMask: typeof mat.stencilWriteMask === 'number' ? mat.stencilWriteMask : 255,
        comp: mapStencilFunc(mat.stencilFunc),
        pass: mapStencilOp(mat.stencilZPass),
        fail: mapStencilOp(mat.stencilFail),
        zFail: mapStencilOp(mat.stencilZFail),
      } : null;
      const clipPlanesMeta = hasClipPlanes
        ? mat.clippingPlanes.map((pl) => [-(pl.normal?.x || 0), pl.normal?.y || 0, pl.normal?.z || 0, pl.constant || 0])
        : null;

      const shadowOnly = isShadowCatcher;
      const writesRawColor = isNativeShader && !mat.userData?.t2uBuiltin;
      const onScreen = !offscreen;
      const skipsToneMapping = mat.toneMapped === false || (writesRawColor && !/tonemapping_fragment/.test(mat.fragmentShader || ''));
      const acesExposure = renderer?.toneMapping === THREE.ACESFilmicToneMapping ? (renderer.toneMappingExposure ?? 1) / 0.6 : 0;
      shadersMeta.push({
        displayReferred: writesRawColor && onScreen && !linearOutput,
        baseMapId: isNativeShader ? null : registerTexture(mat.map),
        baseColor: isNativeShader ? null : colorToHexArray(mat.color),
        displayBlend: !writesRawColor && onScreen && !linearOutput && !shadowOnly,
        fog: isNativeShader && takesFog && mat.fog === true && !nativeFog,
        sceneFog: Boolean(scene.fog),
        shadowBlur,
        ownEnv: written && ownEnvs.has(mat) ? { ...ownEnvs.get(mat) } : null,
        untonemapExposure: onScreen && skipsToneMapping ? acesExposure : 0,
        id: shaderId,
        name: matName,
        materialName: matName,
        type: isNativeShader
          ? (mat.isRawShaderMaterial ? 'RawShaderMaterial' : 'ShaderMaterial')
          : written.type,
        vertexFile,
        fragmentFile,
        transparent: isShadowCatcher || Boolean(mat.transparent),
        depthWrite: !isShadowCatcher && mat.depthWrite !== false,
        depthTest: mat.depthTest !== false,
        renderOrder: meshRenderOrder || 0,
        stencil: stencilMeta,
        clippingPlanes: clipPlanesMeta,
        clipIntersection: Boolean(clipPlanesMeta && mat.clipIntersection),
        alphaToCoverage: Boolean(mat.alphaToCoverage),
        polygonOffset: Boolean(mat.polygonOffset),
        polygonOffsetFactor: mat.polygonOffset ? (Number(mat.polygonOffsetFactor) || 0) * revZSign : 0,
        polygonOffsetUnits: mat.polygonOffset ? (Number(mat.polygonOffsetUnits) || 0) * revZSign : 0,
        blending: blendingName(THREE, mat.blending),
        blendFactors: blendFactors(THREE, mat),
        premultipliedAlpha: Boolean(mat.premultipliedAlpha),
        side: sideName(THREE, mat.side),
        defines: { ...(written?.defines ?? mat.defines), ...(nativeFog && fogDefines(scene.fog)), ...materialExtras.get(mat.uuid)?.defines },
        constantAttributes: materialExtras.get(mat.uuid)?.missing ?? {},
        uniforms: serializedUniforms,
      });

      shaderFiles.push({
        file: vertexFile,
        content: vertexText,
      });
      shaderFiles.push({
        file: fragmentFile,
        content: fragmentText,
      });
    }

    materialsMeta.push({
      id,
      name: matName,
      family: given?.family ?? matName,
      type: mat.type,
      color: colorToHexArray(mat.color),
      roughness: typeof mat.roughness === 'number' ? mat.roughness : null,
      metalness: typeof mat.metalness === 'number' ? mat.metalness : null,
      emissive: colorToHexArray(mat.emissive),
      emissiveIntensity: typeof mat.emissiveIntensity === 'number' ? mat.emissiveIntensity : null,
      opacity: typeof mat.opacity === 'number' ? mat.opacity : 1.0,
      transparent: Boolean(mat.transparent),
      side: sideName(THREE, mat.side),
      maps: {
        map: registerTexture(mat.map),
        normalMap: registerTexture(mat.normalMap),
        roughnessMap: registerTexture(mat.roughnessMap),
        metalnessMap: registerTexture(mat.metalnessMap),
        aoMap: registerTexture(mat.aoMap),
        emissiveMap: registerTexture(mat.emissiveMap),
      },
      shaderId,
    });

    return { id, name: matName };
  }

  const lights = [];
  const cameras = [];
  const colliders = [];
  const lodsMeta = [];
  const instancedMeshes = [];
  const instancedProcedural = [];
  const instancedProceduralBlobs = [];
  const instancedAttrsByMatUuid = new Map();
  const displacedShadowMatUuids = new Set();
  const noShadowCast = [];
  const shadowOnly = [];
  const gameplayHooks = [];
  const meshAttributesMeta = [];
  const meshAttrBlobs = [];
  const instancedObjects = [];
  const zeroInstanceHidden = [];
  const pageEffects = window.__T2U_EFFECTS__ ?? new Map();
  const effects = [];
  const shaderSwaps = [];
  const assignedTempNames = [];
  const syntheticProxies = [];
  const usedAttrFiles = new Set();
  const usedPrefabFiles = new Set();
  const usedInstProcFiles = new Set();
  const usedMeshNodeNames = new Set();
  const lodHidden = [];

  function uniqueFile(set, folder, base, ext) {
    let candidate = `${folder}/${base}${ext}`;
    let n = 1;
    while (set.has(candidate.toLowerCase())) {
      candidate = `${folder}/${base}_${n}${ext}`;
      n++;
    }
    set.add(candidate.toLowerCase());
    return candidate;
  }

  const standInMeshes = [];

  // A page may hide a body and keep its shadow, a mesh of its own on the same bones: without the bones it explodes
  const skinned = [];
  scene.traverse((o) => { if (o.isSkinnedMesh && isEffectivelyVisible(o)) skinned.push(o); });
  const broughtBack = new Set();
  for (const o of skinned) {
    for (const bone of o.skeleton?.bones ?? []) {
      let top = bone;
      while (top.parent) top = top.parent;
      if (top !== scene && !broughtBack.has(top)) {
        // Taken out of the scene altogether: back in where it last stood, for its bones only
        broughtBack.add(top);
        const holder = new THREE.Group();
        holder.applyMatrix4(top.matrix.clone().invert().premultiply(top.matrixWorld));
        top.traverse((c) => {
          if (!c.visible || !(c.isMesh || c.isLine || c.isPoints || c.isSprite || c.isLight)) return;
          zeroInstanceHidden.push({ obj: c, visible: true });
          c.visible = false;
        });
        holder.add(top);
        scene.add(holder);
        holder.updateMatrixWorld(true);
        standInMeshes.push(holder);
      }
      for (let p = bone; p; p = p.parent) {
        if (p.visible) continue;
        p.traverse((c) => {
          if (c === p || !c.visible || !(c.isMesh || c.isLine || c.isPoints || c.isSprite || c.isLight)) return;
          zeroInstanceHidden.push({ obj: c, visible: true });
          c.visible = false;
        });
        if (p.isMesh) continue;
        lodHidden.push(p); // shown for the export, hidden again after it
        p.visible = true;
      }
    }
  }

  // A GameObject holds one place, one turn and one scale of one material. Whatever asks more of its instances is
  // rearranged here into plain instanced meshes, drawn straight from their matrices when a material needs it.
  const replacedInstances = new Set();
  const forcedMaterials = new Map();
  const isPlainBuiltin = (m) => m && !m.isShaderMaterial && m.onBeforeCompile === Object.getPrototypeOf(Object.getPrototypeOf(m))?.onBeforeCompile;
  const instanceSources = [];
  scene.traverse((o) => { if ((o.isInstancedMesh || o.isBatchedMesh) && isEffectivelyVisible(o)) instanceSources.push(o); });
  const hideReplaced = (obj) => {
    replacedInstances.add(obj);
    zeroInstanceHidden.push({ obj, visible: obj.visible });
    obj.visible = false;
  };
  if (instanceSources.length > MOST_INSTANCE_GROUPS) {
    for (const { from, mesh } of joinTiles(THREE, instanceSources.filter((o) => !pageEffects.has(o)))) {
      scene.add(mesh);
      mesh.updateMatrixWorld(true);
      standInMeshes.push(mesh);
      from.forEach(hideReplaced);
      instanceSources.push(mesh);
    }
  }
  for (const obj of instanceSources) {
    if (replacedInstances.has(obj)) continue;
    const label = obj.name || obj.type;
    let parts = null;
    if (obj.isBatchedMesh) {
      parts = readBatches(THREE, obj);
      if (!parts) {
        warn(`"${label}": this release of three.js keeps its BatchedMesh in a way T2U cannot read, it is left out`);
        parts = [];
      }
    } else if (Array.isArray(obj.material)) {
      const total = obj.geometry.index?.count ?? obj.geometry.attributes.position?.count ?? 0;
      parts = obj.geometry.groups.filter((g) => obj.material[g.materialIndex]).map((g) => ({
        geometry: partOfGeometry(THREE, obj.geometry, g.start, Math.min(g.count, total - g.start)),
        material: obj.material[g.materialIndex],
      }));
    }
    const colors = hasReadableArray(obj.instanceColor) && obj.instanceColor.array.some((v) => v !== 1) ? obj.instanceColor : null;
    let skewed = false;
    if (obj.isInstancedMesh) {
      const m = new THREE.Matrix4(), w = new THREE.Matrix4();
      for (let i = 0; i < obj.count && !skewed; i++) {
        obj.getMatrixAt(i, m);
        skewed = isSkewed(w.multiplyMatrices(obj.matrixWorld, m).elements);
      }
    }
    const crowded = obj.count > 50000;
    if (!parts) {
      if (!(colors || skewed || crowded) || !isPlainBuiltin(obj.material)) continue;
      parts = [{ geometry: obj.geometry, material: obj.material }];
    }
    parts.forEach((part, i) => {
      let { material } = part;
      const tints = obj.isBatchedMesh ? part.instanceColor : colors;
      if (isPlainBuiltin(material) && (tints || skewed || crowded)) {
        if (!forcedMaterials.has(material)) {
          const own = material.clone();
          own.name = material.name;
          wantsShader.add(own);
          forcedMaterials.set(material, own);
        }
        material = forcedMaterials.get(material);
      }
      const mesh = new THREE.InstancedMesh(part.geometry, material, 0);
      mesh.count = part.count ?? obj.count;
      mesh.instanceMatrix = part.instanceMatrix ?? obj.instanceMatrix;
      mesh.instanceColor = tints ?? null;
      mesh.name = parts.length > 1 ? `${label}_${i}` : obj.name;
      for (const k of ['castShadow', 'receiveShadow', 'renderOrder', 'frustumCulled', 'userData', 'customDepthMaterial']) mesh[k] = obj[k];
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(obj.matrix);
      if (pageEffects.has(obj)) pageEffects.set(mesh, pageEffects.get(obj));
      obj.parent.add(mesh);
      mesh.updateMatrixWorld(true);
      standInMeshes.push(mesh);
    });
    hideReplaced(obj);
  }

  // Convert visible THREE.Points, THREE.Line / THREE.LineSegments, AND THREE.Sprite into clean triangle proxy meshes
  // (billboard quads for Points/Sprites, screen-space ribbons for Lines) so GLTF + Unity URP render them natively!
  const rawPointsAndLines = [];
  const rawSprites = [];
  scene.traverse((obj) => {
    if (!isEffectivelyVisible(obj)) return;
    const m0 = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    if (m0 && m0.visible === false) return;
    if ((obj.isPoints || obj.isLine) && obj.geometry?.attributes?.position) {
      rawPointsAndLines.push(obj);
    } else if (obj.isSprite) {
      rawSprites.push(obj);
    }
  });

  for (let idx = 0; idx < rawPointsAndLines.length; idx++) {
    const obj = rawPointsAndLines[idx];
    const posAttr = obj.geometry.attributes.position;
    if (!hasReadableArray(posAttr) || posAttr.count === 0) continue;
    const label = obj.name || obj.type;
    const colAttr = hasReadableArray(obj.geometry.attributes.color) ? obj.geometry.attributes.color : null;
    const srcMat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    const baseColor = srcMat?.color ? [srcMat.color.r, srcMat.color.g, srcMat.color.b] : [1, 1, 1];
    const opacity = typeof srcMat?.opacity === 'number' ? srcMat.opacity : 1.0;
    const useVCol = Boolean(colAttr && srcMat?.vertexColors !== false);
    const vTmp = new THREE.Vector3();

    if (obj.isPoints) {
      const all = drawnVertices(obj.geometry);
      if (all.length === 0) {
        zeroInstanceHidden.push({ obj, visible: obj.visible });
        continue;
      }
      if (all.length > MOST_POINTS) warn(`"${label}": ${MOST_POINTS} of its ${all.length} points are kept`);
      const count = Math.min(all.length, MOST_POINTS);
      if (srcMat?.isShaderMaterial) {
        const proxy = pointsAsQuads(THREE, renderer, obj, srcMat, all.slice(0, count));
        if (pageEffects.has(obj)) pageEffects.set(proxy, pageEffects.get(obj));
        scene.add(proxy);
        proxy.updateMatrixWorld(true);
        syntheticProxies.push(proxy);
        zeroInstanceHidden.push({ obj, visible: obj.visible });
        continue;
      }
      const positions = new Float32Array(count * 4 * 3);
      const uvs = new Float32Array(count * 4 * 2);
      const colors = new Float32Array(count * 4 * 3);
      const indices = new Uint32Array(count * 6);
      const quadUv = [0, 0, 1, 0, 1, 1, 0, 1];
      for (let i = 0; i < count; i++) {
        const v = all[i];
        vTmp.set(posAttr.getX(v), posAttr.getY(v), posAttr.getZ(v)).applyMatrix4(obj.matrixWorld);
        const r = useVCol ? colAttr.getX(v) * baseColor[0] : baseColor[0];
        const g = useVCol ? colAttr.getY(v) * baseColor[1] : baseColor[1];
        const b = useVCol ? colAttr.getZ(v) * baseColor[2] : baseColor[2];
        const v0 = i * 4;
        for (let q = 0; q < 4; q++) {
          const pOff = (v0 + q) * 3;
          positions[pOff] = vTmp.x;
          positions[pOff + 1] = vTmp.y;
          positions[pOff + 2] = vTmp.z;
          const uOff = (v0 + q) * 2;
          uvs[uOff] = quadUv[q * 2];
          uvs[uOff + 1] = quadUv[q * 2 + 1];
          colors[pOff] = r;
          colors[pOff + 1] = g;
          colors[pOff + 2] = b;
        }
        const iOff = i * 6;
        indices[iOff] = v0; indices[iOff + 1] = v0 + 1; indices[iOff + 2] = v0 + 2;
        indices[iOff + 3] = v0; indices[iOff + 4] = v0 + 2; indices[iOff + 5] = v0 + 3;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geo.setIndex(new THREE.BufferAttribute(indices, 1));
      const ptSize = typeof srcMat?.size === 'number' ? srcMat.size : 0.12;
      const hasPtMap = Boolean(srcMat?.map);
      const isAddPt = srcMat?.blending === THREE.AdditiveBlending;
      // Without attenuation the size is in pixels of the page, kept here as a share of its height
      const perPixel = srcMat?.isPointsMaterial && srcMat.sizeAttenuation === false;
      const pageHeight = renderer?.getSize ? renderer.getSize(new THREE.Vector2()).y : 0;
      const ptUniforms = { uSize: { value: perPixel ? ptSize / (pageHeight || 720) : ptSize * 0.5 }, uOpacity: { value: opacity } };
      const ptFog = scene.fog && srcMat?.fog !== false;
      if (hasPtMap) Object.assign(ptUniforms, { map: { value: srcMat.map }, ...mapPlacement(THREE, srcMat.map) });
      const pMat = new THREE.ShaderMaterial({
        name: `${obj.name || 'Points'}_PointsMat_${idx}`,
        transparent: true,
        depthWrite: false,
        vertexColors: true,
        side: THREE.DoubleSide,
        blending: srcMat?.blending || THREE.NormalBlending,
        premultipliedAlpha: isAddPt,
        toneMapped: srcMat?.toneMapped !== false,
        userData: { t2uBuiltin: true },
        onBeforeCompile: withoutUnityFog,
        uniforms: ptUniforms,
        vertexShader: `
          uniform float uSize;${hasPtMap ? '\nuniform vec4 uMapAxes;\nuniform vec2 uMapOffset;' : ''}
          varying vec2 vQuad;
          varying vec3 vCol;
          void main() {
            vQuad = ${hasPtMap ? 'uv.x * uMapAxes.xy + uv.y * uMapAxes.zw + uMapOffset' : 'uv'};
            vCol = color;
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            mv.xy += (uv * 2.0 - 1.0) * (uSize${perPixel ? ' * -mv.z' : ''} / projectionMatrix[1][1]);
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: `
          ${hasPtMap ? 'uniform sampler2D map;\n' : ''}uniform float uOpacity;
          varying vec2 vQuad;
          varying vec3 vCol;
          void main() {
            ${hasPtMap
              ? `vec4 tex = texture2D(map, vQuad);
            float a = tex.a * uOpacity;
            if (a < 0.01) discard;
            vec3 c = vCol * tex.rgb;
            gl_FragColor = vec4(${ptFog ? 't2u_sceneFog(c)' : 'c'}${isAddPt ? ' * a' : ''}, a);`
              : `float a = uOpacity;
            gl_FragColor = vec4(${ptFog ? 't2u_sceneFog(vCol)' : 'vCol'}${isAddPt ? ' * a' : ''}, a);`}
          }
        `,
      });
      const proxy = new THREE.Mesh(geo, pMat);
      proxy.name = `${obj.name || 'Points'}_T2U_Points`;
      if (pageEffects.has(obj)) pageEffects.set(proxy, pageEffects.get(obj));
      proxy.userData.collider = 'none';
      scene.add(proxy);
      proxy.updateMatrixWorld(true);
      syntheticProxies.push(proxy);
      zeroInstanceHidden.push({ obj, visible: obj.visible });
      continue;
    }

    if (obj.isLine) {
      const drawn = drawnVertices(obj.geometry);
      const isSegments = Boolean(obj.isLineSegments);
      const isLoop = Boolean(obj.isLineLoop);
      const getVertIdx = (k) => drawn[k];
      const totalV = drawn.length;
      const pairs = [];
      if (isSegments) {
        for (let i = 0; i + 1 < totalV; i += 2) pairs.push([getVertIdx(i), getVertIdx(i + 1)]);
      } else {
        for (let i = 0; i + 1 < totalV; i++) pairs.push([getVertIdx(i), getVertIdx(i + 1)]);
        if (isLoop && totalV > 2) pairs.push([getVertIdx(totalV - 1), getVertIdx(0)]);
      }
      if (pairs.length > MOST_POINTS) warn(`"${label}": ${MOST_POINTS} of its ${pairs.length} segments are kept`);
      if (pairs.length > 0) {
        pairs.length = Math.min(pairs.length, MOST_POINTS);
        const segCount = pairs.length;
        const positions = new Float32Array(segCount * 4 * 3);
        const others = new Float32Array(segCount * 4 * 3);
        const corners = new Float32Array(segCount * 4 * 2);
        const colors = new Float32Array(segCount * 4 * 3);
        const indices = new Uint32Array(segCount * 6);
        const vA = new THREE.Vector3();
        const vB = new THREE.Vector3();
        for (let s = 0; s < segCount; s++) {
          const [ia, ib] = pairs[s];
          vA.set(posAttr.getX(ia), posAttr.getY(ia), posAttr.getZ(ia)).applyMatrix4(obj.matrixWorld);
          vB.set(posAttr.getX(ib), posAttr.getY(ib), posAttr.getZ(ib)).applyMatrix4(obj.matrixWorld);
          const cA = useVCol ? [colAttr.getX(ia) * baseColor[0], colAttr.getY(ia) * baseColor[1], colAttr.getZ(ia) * baseColor[2]] : baseColor;
          const cB = useVCol ? [colAttr.getX(ib) * baseColor[0], colAttr.getY(ib) * baseColor[1], colAttr.getZ(ib) * baseColor[2]] : baseColor;
          const v0 = s * 4;
          const verts = [
            [vA, vB, -1, -1, cA],
            [vA, vB, -1,  1, cA],
            [vB, vA,  1, -1, cB],
            [vB, vA,  1,  1, cB],
          ];
          for (let q = 0; q < 4; q++) {
            const [p, o, cx, cy, col] = verts[q];
            const pOff = (v0 + q) * 3;
            positions[pOff] = p.x; positions[pOff + 1] = p.y; positions[pOff + 2] = p.z;
            others[pOff] = o.x; others[pOff + 1] = o.y; others[pOff + 2] = o.z;
            colors[pOff] = col[0]; colors[pOff + 1] = col[1]; colors[pOff + 2] = col[2];
            const cOff = (v0 + q) * 2;
            corners[cOff] = cx; corners[cOff + 1] = cy;
          }
          const iOff = s * 6;
          indices[iOff] = v0; indices[iOff + 1] = v0 + 1; indices[iOff + 2] = v0 + 2;
          indices[iOff + 3] = v0 + 1; indices[iOff + 4] = v0 + 3; indices[iOff + 5] = v0 + 2;
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geo.setAttribute('other', new THREE.BufferAttribute(others, 3));
        geo.setAttribute('corner', new THREE.BufferAttribute(corners, 2));
        geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        geo.setIndex(new THREE.BufferAttribute(indices, 1));
        const lMat = new THREE.ShaderMaterial({
          name: `${obj.name || 'Lines'}_LineMat_${idx}`,
          transparent: opacity < 0.999,
          depthWrite: opacity >= 0.999,
          vertexColors: true,
          side: THREE.DoubleSide,
          toneMapped: srcMat?.toneMapped !== false,
          userData: { t2uBuiltin: true },
          onBeforeCompile: withoutUnityFog,
          uniforms: { uOpacity: { value: opacity } },
          vertexShader: `
            attribute vec3 other;
            attribute vec2 corner;
            varying vec3 vCol;
            void main() {
              vCol = color;
              vec4 a = modelViewMatrix * vec4(position, 1.0);
              vec4 b = modelViewMatrix * vec4(other, 1.0);
              vec2 tangent = b.xy * (-a.z) - a.xy * (-b.z);
              vec2 dir = tangent * inversesqrt(max(1e-8, dot(tangent, tangent)));
              float w = max(0.014, -a.z * 0.0022 / projectionMatrix[1][1]);
              vec2 delta = vec2(-dir.y, dir.x) * (corner.y * w) * corner.x;
              a.xy += delta;
              gl_Position = projectionMatrix * a;
            }
          `,
          fragmentShader: `
            uniform float uOpacity;
            varying vec3 vCol;
            void main() {
              gl_FragColor = vec4(vCol, uOpacity);
            }
          `,
        });
        const proxy = new THREE.Mesh(geo, lMat);
        proxy.name = `${obj.name || 'Lines'}_T2U_Lines`;
        proxy.userData.collider = 'none';
        scene.add(proxy);
        proxy.updateMatrixWorld(true);
        syntheticProxies.push(proxy);
        zeroInstanceHidden.push({ obj, visible: obj.visible });
      }
    }
  }

  // Convert visible THREE.Sprite objects into camera-facing billboard quad meshes (GLTFExporter skips Sprites!)
  for (let idx = 0; idx < rawSprites.length; idx++) {
    const sp = rawSprites[idx];
    const sm = sp.material;
    const wPos = new THREE.Vector3();
    const wQuat = new THREE.Quaternion();
    const wScale = new THREE.Vector3();
    sp.matrixWorld.decompose(wPos, wQuat, wScale);
    const cx = sp.center?.x ?? 0.5;
    const cy = sp.center?.y ?? 0.5;
    const rot = typeof sm?.rotation === 'number' ? sm.rotation : 0;
    const hasMap = Boolean(sm?.map);
    const isAdd = sm?.blending === THREE.AdditiveBlending;
    const spColor = (glsl) => (scene.fog && sm?.fog !== false ? `t2u_sceneFog(${glsl})` : glsl);
    const spUniforms = {
      uColor: { value: sm?.color ? sm.color.clone() : new THREE.Color(1, 1, 1) },
      uOpacity: { value: typeof sm?.opacity === 'number' ? sm.opacity : 1.0 },
      uScale: { value: new THREE.Vector2(wScale.x, wScale.y) },
      uCenter: { value: new THREE.Vector2(cx, cy) },
      uRot: { value: rot },
    };
    if (hasMap) Object.assign(spUniforms, { map: { value: sm.map }, ...mapPlacement(THREE, sm.map) });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
      wPos.x, wPos.y, wPos.z,
      wPos.x, wPos.y, wPos.z,
      wPos.x, wPos.y, wPos.z,
      wPos.x, wPos.y, wPos.z,
    ]), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    const sMat = new THREE.ShaderMaterial({
      name: `${sp.name || 'Sprite'}_SpriteMat_${idx}`,
      transparent: true,
      depthWrite: sm?.depthWrite === true && !isAdd,
      side: THREE.DoubleSide,
      blending: sm?.blending || THREE.NormalBlending,
      premultipliedAlpha: isAdd,
      toneMapped: sm?.toneMapped !== false,
      userData: { t2uBuiltin: true },
      onBeforeCompile: withoutUnityFog,
      uniforms: spUniforms,
      vertexShader: `
        uniform vec2 uScale;
        uniform vec2 uCenter;
        uniform float uRot;${hasMap ? '\nuniform vec4 uMapAxes;\nuniform vec2 uMapOffset;' : ''}
        varying vec2 vUv;
        void main() {
          vUv = ${hasMap ? 'uv.x * uMapAxes.xy + uv.y * uMapAxes.zw + uMapOffset' : 'uv'};
          vec2 off = (uv - uCenter) * uScale;
          float c = cos(uRot);
          float s = sin(uRot);
          vec2 rOff = vec2(off.x * c - off.y * s, off.x * s + off.y * c);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          mv.xy += rOff;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        ${hasMap ? 'uniform sampler2D map;\n' : ''}uniform vec3 uColor;
        uniform float uOpacity;
        varying vec2 vUv;
        void main() {
          ${hasMap
            ? `vec4 t = texture2D(map, vUv);
          float a = t.a * uOpacity;
          if (a < 0.01) discard;
          vec3 col = t.rgb * uColor;
          gl_FragColor = vec4(${spColor('col')}${isAdd ? ' * a' : ''}, a);`
            : `gl_FragColor = vec4(${spColor('uColor')}${isAdd ? ' * uOpacity' : ''}, uOpacity);`}
        }
      `,
    });
    const proxy = new THREE.Mesh(geo, sMat);
    proxy.name = `${sp.name || 'Sprite'}_T2U_Sprite`;
    if (pageEffects.has(sp)) pageEffects.set(proxy, pageEffects.get(sp));
    proxy.userData.collider = 'none';
    scene.add(proxy);
    proxy.updateMatrixWorld(true);
    syntheticProxies.push(proxy);
    zeroInstanceHidden.push({ obj: sp, visible: sp.visible });
  }

  const STANDARD_ATTRS = new Set(['position', 'normal', 'uv', 'uv1', 'uv2', 'color', 'tangent']);
  // Unity finds objects and materials by name, so each needs one of its own before anything is written
  const animated = new Set();
  const tracksOf = (list) => { for (const clip of list ?? []) for (const t of clip?.tracks ?? []) animated.add(t.name.split(/[.[]/)[0]); };
  tracksOf(ctx.animations);
  scene.traverse((o) => { if (Array.isArray(o.animations)) tracksOf(o.animations); });
  animated.delete('');
  const names = nameEverything(THREE, scene, grounds, replacedInstances, animated, window.__T2U_LAST_NAMES__);
  for (const [obj, name] of names.objects) {
    usedMeshNodeNames.add(name);
    if (obj.name === name) continue;
    assignedTempNames.push({ obj, orig: obj.name });
    obj.name = name;
  }

  let meshCount = 0;
  let totalInstanceCount = 0;
  const visitedCameraUuids = new Set();

  // Custom non-standard PER-VERTEX attributes; InstancedBufferAttributes go with their instances
  const exportVertexAttributes = (obj, meshName, materialName, prefabMeshFile) => {
    if (obj.geometry?.attributes) {
      const customAttrNames = Object.keys(obj.geometry.attributes).filter(
        (k) => !STANDARD_ATTRS.has(k) && !obj.geometry.attributes[k]?.isInstancedBufferAttribute
      );
      const vertCount = obj.geometry.attributes.position?.count || 0;
      if (customAttrNames.length > 0 && vertCount > MOST_VERTICES) warn(`"${meshName}": ${vertCount} vertices are too many for the data of its own shader (${customAttrNames.join(', ')})`);
      if (customAttrNames.length > 0 && vertCount > 0 && vertCount <= MOST_VERTICES) {
        const channels = [];
        const packedFloats = new Float32Array(customAttrNames.length * vertCount * 4);
        let validAttrIdx = 0;
        for (const attrName of customAttrNames) {
          const attr = obj.geometry.attributes[attrName];
          if (!attr || attr.count !== vertCount || !hasReadableArray(attr)) continue;
          const itemSize = attr.itemSize || 1;
          const baseOffset = validAttrIdx * vertCount * 4;
          for (let v = 0; v < vertCount; v++) {
            const dst = baseOffset + v * 4;
            const x = attr.getX(v);
            packedFloats[dst] = x;
            packedFloats[dst + 1] = itemSize >= 2 ? attr.getY(v) : 0;
            packedFloats[dst + 2] = itemSize >= 3 ? attr.getZ(v) : 0;
            packedFloats[dst + 3] = itemSize >= 4 ? attr.getW(v) : 0;
          }
          channels.push({ name: attrName, itemSize, channelIndex: validAttrIdx });
          validAttrIdx++;
        }
        if (channels.length > 0) {
          const trimmed = packedFloats.subarray(0, validAttrIdx * vertCount * 4);
          const attrFile = uniqueFile(usedAttrFiles, 'meshes', sanitizeFileName(meshName), '.attrs.bin');
          meshAttrBlobs.push({
            file: attrFile,
            data: toBlob(new Uint8Array(trimmed.buffer, trimmed.byteOffset, trimmed.byteLength)),
          });
          meshAttributesMeta.push({
            meshName,
            materialName,
            vertexCount: vertCount,
            file: attrFile,
            channels,
            ...(prefabMeshFile ? { prefabMeshFile } : {}),
          });
        }
      }
    }
  };

  scene.traverse((obj) => { if (obj.name && !obj.isMesh) usedMeshNodeNames.add(obj.name); });
  const receivesShadow = new Set();
  scene.traverse((obj) => {
    if (replacedInstances.has(obj)) return;
    if (obj.isMesh && obj.receiveShadow && isEffectivelyVisible(obj)) for (const m of [obj.material].flat()) if (m) receivesShadow.add(m.uuid);
    // three.js draws nothing for a NaN matrix, glTF cannot even store it
    if (!obj.matrixWorld.elements.every(Number.isFinite)) {
      zeroInstanceHidden.push({ obj, visible: obj.visible });
      return;
    }
    const worldPos = new THREE.Vector3();
    const worldQuat = new THREE.Quaternion();
    const worldScale = new THREE.Vector3();
    obj.matrixWorld.decompose(worldPos, worldQuat, worldScale);

    if (obj.isLight && isEffectivelyVisible(obj)) {
      const entry = {
        name: names.lights.get(obj) ?? (obj.name || obj.type),
        type: obj.type,
        color: colorToHexArray(obj.color),
        intensity: obj.intensity,
        position: [worldPos.x, worldPos.y, worldPos.z],
        quaternion: [worldQuat.x, worldQuat.y, worldQuat.z, worldQuat.w],
        castShadow: Boolean(obj.castShadow),
      };
      if (obj.target) {
        const tPos = new THREE.Vector3();
        obj.target.getWorldPosition(tPos);
        entry.targetPosition = [tPos.x, tPos.y, tPos.z];
      }
      if (obj.groundColor) entry.groundColor = colorToHexArray(obj.groundColor);
      if (typeof obj.distance === 'number') entry.distance = obj.distance;
      if (typeof obj.decay === 'number') entry.decay = obj.decay;
      if (typeof obj.angle === 'number') entry.angle = obj.angle;
      if (typeof obj.penumbra === 'number') entry.penumbra = obj.penumbra;
      if (obj.isRectAreaLight) Object.assign(entry, { width: obj.width * worldScale.x, height: obj.height * worldScale.y });
      if (obj.isSpotLight && obj.map?.isTexture && obj.castShadow) entry.cookieTextureId = registerTexture(obj.map);
      if (obj.isLightProbe) {
        // Unity ambient takes the average light of the probe, not its direction
        const sh0 = obj.sh.coefficients[0];
        entry.type = 'AmbientLight';
        entry.color = [sh0.x, sh0.y, sh0.z].map((v) => Math.max(0, v) * 0.886227);
      }
      lights.push(entry);
    }

    if (obj.isCamera) {
      visitedCameraUuids.add(obj.uuid);
      // Unity opens on the first camera of the list
      cameras[obj === camera ? 'unshift' : 'push']({
        name: obj.name || obj.type,
        type: obj.type,
        position: [worldPos.x, worldPos.y, worldPos.z],
        quaternion: [worldQuat.x, worldQuat.y, worldQuat.z, worldQuat.w],
        fov: obj.fov ?? null,
        orthoSize: obj.isOrthographicCamera ? Math.abs((obj.top ?? 10) - (obj.bottom ?? -10)) * 0.5 / (obj.zoom || 1) : null,
        near: obj.near ?? 0.1,
        far: obj.far ?? 1000,
      });
    }

    // ZD #37: Capture THREE.LOD levels so Unity reconstructs a real LODGroup instead of Z-fighting all levels!
    if (obj.isLOD && Array.isArray(obj.levels) && obj.levels.length > 0 && isEffectivelyVisible(obj)) {
      const levels = [];
      const ownName = (o, wanted) => {
        let name = wanted, n = 1;
        while (usedMeshNodeNames.has(name)) name = `${wanted}__${n++}`;
        usedMeshNodeNames.add(name);
        if (o.name === name) return;
        assignedTempNames.push({ obj: o, orig: o.name });
        o.name = name;
      };
      ownName(obj, `${obj.name || 'LOD'}_T2U_LOD`);
      for (let li = 0; li < obj.levels.length; li++) {
        const lv = obj.levels[li];
        if (!lv?.object) continue;
        ownName(lv.object, `${obj.name}_L${li}`);
        // Unity needs every level, not just the one on show
        if (!lv.object.visible) lodHidden.push(lv.object);
        lv.object.visible = true;
        levels.push({
          childName: lv.object.name,
          distance: Number(lv.distance || 0),
        });
      }
      if (levels.length > 0) {
        lodsMeta.push({ name: obj.name, levels });
      }
    }

    // three.js draws shadows with the undisplaced mesh unless it is given a depth material that says otherwise
    if (obj.isMesh && obj.customDepthMaterial) {
      for (const m of [obj.material].flat()) if (m) displacedShadowMatUuids.add(m.uuid);
    }

    const ud = obj.userData || {};
    const lowerName = (names.original.get(obj) || '').toLowerCase();
    if (ud.role || lowerName.includes('spawn') || lowerName.includes('trigger') || lowerName.includes('interactable')) {
      const col = obj.isMesh ? inferCollider(THREE, obj, names.original.get(obj)) : null;
      gameplayHooks.push({
        name: obj.name || 'GameplayHook',
        path: getObjectPath(obj),
        role: ud.role || (lowerName.includes('spawn') ? 'spawn' : lowerName.includes('trigger') ? 'trigger' : 'interactable'),
        position: [worldPos.x, worldPos.y, worldPos.z],
        quaternion: [worldQuat.x, worldQuat.y, worldQuat.z, worldQuat.w],
        scale: [worldScale.x, worldScale.y, worldScale.z],
        collider: col,
        userData: ud,
      });
    }

    if (obj.isInstancedMesh) {
      const matsCheck = Array.isArray(obj.material) ? obj.material : [obj.material];
      const allInvisInst = matsCheck.length > 0 && matsCheck.every((m) => m && (m.visible === false || (m.colorWrite === false && m.depthWrite === false)));
      if (!isEffectivelyVisible(obj) || obj.count <= 0 || allInvisInst) {
        zeroInstanceHidden.push({ obj, visible: obj.visible });
        return;
      }
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      const matInfos = mats.map((m) => registerMaterial(m, obj.renderOrder || 0));
      const effect = pageEffects.get(obj);
      const collider = effect ? null : inferCollider(THREE, obj, names.original.get(obj));

      // Check if this InstancedMesh has extra custom InstancedBufferAttributes (e.g. ruin bricks: aLook, aTint, aRound)
      // OR is large (> 250 instances) -> route through GPU InstancedProcedural with StructuredBuffer<float4x4>!
      const extraInstAttrs = [];
      if (obj.geometry?.attributes) {
        for (const [attrName, attr] of Object.entries(obj.geometry.attributes)) {
          if (attr?.isInstancedBufferAttribute) extraInstAttrs.push({ attrName, attr });
        }
      }

      const m4 = new THREE.Matrix4();
      const worldMat = new THREE.Matrix4();
      const tmpPos = new THREE.Vector3();
      const tmpQuat = new THREE.Quaternion();
      const tmpScale = new THREE.Vector3();
      let prefabName = obj.name;
      if (effect) {
        // Unity finds it by name, and instanced meshes may share theirs
        prefabName += `_T2U_Effect${effects.length}`;
        effects.push({ name: prefabName, reason: effect });
      }
      const prefabFile = uniqueFile(usedPrefabFiles, 'prefabs', sanitizeFileName(prefabName), '.glb');

      const hasInstanceColor = Boolean(obj.instanceColor && hasReadableArray(obj.instanceColor));
      const hasCustomShaderMat = matInfos.some((mi) => mi && shadersMeta.some((s) => s.materialName === mi.name));
      const isFiniteMat4 = (els) => {
        for (let k = 0; k < 16; k++) if (!Number.isFinite(els[k])) return false;
        return true;
      };
      // Only route to GPU instancedProcedural (`_t2u_inst_matrix`) when the material actually has a compiled Three2Unity shader
      // (standard PBR InstancedMeshes with count > 250 must stay on the Unity Prefab/Instancing path so they never silently vanish!).
      if (hasCustomShaderMat && (extraInstAttrs.length > 0 || hasInstanceColor || obj.count > 250 || mats.some((m) => wantsShader.has(m)))) {
        // Filter out zero-scale or non-finite unused slots (common in pooled physics InstancedMeshes)
        const activeIndices = [];
        const activeMatrices = [];
        for (let i = 0; i < obj.count; i++) {
          obj.getMatrixAt(i, m4);
          worldMat.multiplyMatrices(obj.matrixWorld, m4);
          if (!isFiniteMat4(worldMat.elements)) continue;
          worldMat.decompose(tmpPos, tmpQuat, tmpScale);
          if (!Number.isFinite(tmpScale.x) || !Number.isFinite(tmpScale.y) || !Number.isFinite(tmpScale.z)) continue;
          if (Math.abs(tmpScale.x) < 1e-5 || Math.abs(tmpScale.y) < 1e-5 || Math.abs(tmpScale.z) < 1e-5) continue;
          activeIndices.push(i);
          for (let k = 0; k < 16; k++) activeMatrices.push(worldMat.elements[k]);
        }

        if (activeIndices.length > 0) {
          const matBinFile = uniqueFile(usedInstProcFiles, 'instanced-procedural', `${sanitizeFileName(prefabName)}_matrix`, '.bin');
          const matFloatArr = new Float32Array(activeMatrices);
          instancedProceduralBlobs.push({
            file: matBinFile,
            data: toBlob(new Uint8Array(matFloatArr.buffer)),
          });

          const instAttrs = [];
          if (hasInstanceColor) {
            const cPacked = new Float32Array(activeIndices.length * 4);
            for (let k = 0; k < activeIndices.length; k++) {
              const srcIdx = activeIndices[k];
              if (srcIdx >= obj.instanceColor.count) continue;
              const dst = k * 4;
              cPacked[dst] = obj.instanceColor.getX(srcIdx);
              cPacked[dst + 1] = obj.instanceColor.getY(srcIdx);
              cPacked[dst + 2] = obj.instanceColor.getZ(srcIdx);
              cPacked[dst + 3] = 1.0;
            }
            const cBinFile = uniqueFile(usedInstProcFiles, 'instanced-procedural', `${sanitizeFileName(prefabName)}_instanceColor`, '.bin');
            instancedProceduralBlobs.push({
              file: cBinFile,
              data: toBlob(new Uint8Array(cPacked.buffer)),
            });
            instAttrs.push({ name: 'instanceColor', itemSize: 3, file: cBinFile });
          }
          for (const { attrName, attr } of extraInstAttrs) {
            if (!hasReadableArray(attr)) continue;
            const itemSize = attr.itemSize || 1;
            const packed = new Float32Array(activeIndices.length * 4);
            for (let k = 0; k < activeIndices.length; k++) {
              const srcIdx = activeIndices[k];
              if (srcIdx >= attr.count) continue;
              const dst = k * 4;
              packed[dst] = attr.getX(srcIdx);
              packed[dst + 1] = itemSize >= 2 ? attr.getY(srcIdx) : 0;
              packed[dst + 2] = itemSize >= 3 ? attr.getZ(srcIdx) : 0;
              packed[dst + 3] = itemSize >= 4 ? attr.getW(srcIdx) : 0;
            }
            const binFile = uniqueFile(usedInstProcFiles, 'instanced-procedural', `${sanitizeFileName(prefabName)}_${sanitizeFileName(attrName)}`, '.bin');
            instancedProceduralBlobs.push({
              file: binFile,
              data: toBlob(new Uint8Array(packed.buffer)),
            });
            instAttrs.push({ name: attrName, itemSize, file: binFile });
          }

          instancedProcedural.push({
            meshName: prefabName,
            path: getObjectPath(obj),
            prefabMeshFile: prefabFile,
            matrixFile: matBinFile,
            shadows: obj.castShadow ? 'on' : 'off',
            materialName: matInfos[0]?.name || '',
            instanceCount: activeIndices.length,
            frustumCulled: obj.frustumCulled !== false,
            collider,
            attributes: instAttrs,
          });
          instancedObjects.push({ obj, prefabFile });
          totalInstanceCount += activeIndices.length;
          exportVertexAttributes(obj, prefabName, matInfos[0]?.name || '', prefabFile);

          for (const m of mats) {
            if (!m) continue;
            const set = instancedAttrsByMatUuid.get(m.uuid) || new Set();
            set.add('__T2U_INST_MATRIX__');
            for (const a of instAttrs) set.add(a.name);
            instancedAttrsByMatUuid.set(m.uuid, set);
          }
        } else {
          zeroInstanceHidden.push({ obj, visible: obj.visible });
        }
        return;
      }

      if (collider) colliders.push(collider);
      const matrices = [];
      const matricesFlat = [];
      for (let i = 0; i < obj.count; i++) {
        obj.getMatrixAt(i, m4);
        worldMat.multiplyMatrices(obj.matrixWorld, m4);
        if (!isFiniteMat4(worldMat.elements)) continue;
        worldMat.decompose(tmpPos, tmpQuat, tmpScale);
        if (!Number.isFinite(tmpScale.x) || !Number.isFinite(tmpScale.y) || !Number.isFinite(tmpScale.z)) continue;
        if (Math.abs(tmpScale.x) < 1e-5 || Math.abs(tmpScale.y) < 1e-5 || Math.abs(tmpScale.z) < 1e-5) continue;
        const elems = Array.from(worldMat.elements);
        matrices.push(elems);
        for (let k = 0; k < 16; k++) matricesFlat.push(elems[k]);
      }
      if (matrices.length === 0) {
        zeroInstanceHidden.push({ obj, visible: obj.visible });
        return;
      }

      for (const m of mats) {
        if (!m) continue;
        const set = instancedAttrsByMatUuid.get(m.uuid) || new Set();
        set.add('__T2U_USED_BY_INSTANCED_MESH__');
        instancedAttrsByMatUuid.set(m.uuid, set);
      }
      instancedMeshes.push({
        name: prefabName,
        path: getObjectPath(obj),
        prefabMeshFile: prefabFile,
        count: matrices.length,
        shadows: obj.castShadow ? 'on' : 'off',
        materialName: matInfos[0]?.name || null,
        collider,
        matrices,
        matricesFlat,
      });
      instancedObjects.push({ obj, prefabFile });
      totalInstanceCount += matrices.length;
      exportVertexAttributes(obj, prefabName, matInfos[0]?.name || '', prefabFile);
      return;
    }

    if (obj.isMesh) {
      if (!isEffectivelyVisible(obj)) {
        const zone = isEffectivelyVisible(obj.parent) ? inferCollider(THREE, obj, names.original.get(obj)) : null;
        if (placeHiddenCollider(THREE, obj, zone)) colliders.push(zone);
        zeroInstanceHidden.push({ obj, visible: obj.visible });
        return;
      }

      // Detect InstancedBufferGeometry (e.g. GPU grass blades, flowers, painted tree foliage dabs, VFX pools)
      let resolvedInstCount = -1;
      if (obj.geometry?.isInstancedBufferGeometry && obj.geometry?.attributes) {
        let attrCount = 0;
        for (const attr of Object.values(obj.geometry.attributes)) {
          if (attr?.isInstancedBufferAttribute && attr.count > 0) {
            attrCount = attr.count;
            break;
          }
        }
        // IMPORTANT: respect explicit `instanceCount === 0` (e.g. idle fire/VFX pools like flames.js)!
        // Never fallback `0 || attrCount` or idle VFX pools would render all allocated slots as ghosts!
        if (Number.isFinite(obj.geometry.instanceCount)) {
          resolvedInstCount = Math.max(0, Math.min(obj.geometry.instanceCount, attrCount));
        } else {
          resolvedInstCount = attrCount;
        }
        if (resolvedInstCount === 0) {
          zeroInstanceHidden.push({ obj, visible: obj.visible });
          return;
        }
      }

      meshCount++;
      if (pageEffects.has(obj)) effects.push({ name: obj.name, reason: pageEffects.get(obj) });
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      const matInfos = mats.map((m) => registerMaterial(m, obj.renderOrder || 0));
      if (resolvedInstCount > 1000000) {
        warn(`"${obj.name}": 1000000 of its ${resolvedInstCount} instances are kept`);
        resolvedInstCount = 1000000;
      }
      const isProceduralInstanced = resolvedInstCount > 1;

      if (isProceduralInstanced && obj.geometry?.attributes) {
        const instCount = resolvedInstCount;
        const instAttrs = [];
        for (const [attrName, attr] of Object.entries(obj.geometry.attributes)) {
          if (!attr?.isInstancedBufferAttribute || !hasReadableArray(attr)) continue;
          const itemSize = attr.itemSize || 1;
          const packed = new Float32Array(instCount * 4);
          const countToRead = Math.min(instCount, attr.count);
          for (let i = 0; i < countToRead; i++) {
            const dst = i * 4;
            const x = attr.getX(i);
            packed[dst] = x;
            packed[dst + 1] = itemSize >= 2 ? attr.getY(i) : 0;
            packed[dst + 2] = itemSize >= 3 ? attr.getZ(i) : 0;
            packed[dst + 3] = itemSize >= 4 ? attr.getW(i) : 0;
          }
          const binFile = uniqueFile(usedInstProcFiles, 'instanced-procedural', `${sanitizeFileName(obj.name)}_${sanitizeFileName(attrName)}`, '.bin');
          instancedProceduralBlobs.push({
            file: binFile,
            data: toBlob(new Uint8Array(packed.buffer)),
          });
          instAttrs.push({ name: attrName, itemSize, file: binFile });
        }

        if (instAttrs.length > 0) {
          instancedProcedural.push({
            meshName: obj.name,
            path: getObjectPath(obj),
            materialName: matInfos[0]?.name || '',
            shadows: obj.castShadow ? 'on' : 'off',
            instanceCount: instCount,
            frustumCulled: obj.frustumCulled !== false,
            attributes: instAttrs,
          });
          for (const m of mats) {
            if (!m) continue;
            const set = instancedAttrsByMatUuid.get(m.uuid) || new Set();
            for (const a of instAttrs) set.add(a.name);
            instancedAttrsByMatUuid.set(m.uuid, set);
          }
        }
      } else {
        if (!obj.castShadow && obj.name) noShadowCast.push(obj.name);
        const collider = pageEffects.has(obj) ? null : inferCollider(THREE, obj, names.original.get(obj));
        if (collider) {
          colliders.push(collider);
          if (mats.every((m) => m && (m.visible === false || (m.colorWrite === false && m.depthWrite === false)))) placeHiddenCollider(THREE, obj, collider);
          const custom = customShaderMaterialUuids.has(obj.material?.uuid);
          const displaced = custom && collider.mode !== 'convex' && !collider.isTrigger ? readDisplacedPositions(THREE, renderer, obj, blocks) : null;
          if (displaced) {
            collider.mode = 'mesh';
            collider.positionsFile = uniqueFile(usedAttrFiles, 'meshes', sanitizeFileName(obj.name), '.collider.bin');
            meshAttrBlobs.push({ file: collider.positionsFile, data: toBlob(new Uint8Array(displaced.buffer)) });
          }
        }
      }

      exportVertexAttributes(obj, obj.name, matInfos[0]?.name || '');
    }
  });

  if (camera && !visitedCameraUuids.has(camera.uuid)) {
    const wp = new THREE.Vector3();
    const wq = new THREE.Quaternion();
    camera.updateMatrixWorld(true);
    camera.getWorldPosition(wp);
    camera.getWorldQuaternion(wq);
    cameras.unshift({
      name: camera.name || 'MainCamera',
      type: camera.type,
      position: [wp.x, wp.y, wp.z],
      quaternion: [wq.x, wq.y, wq.z, wq.w],
      fov: camera.fov ?? 60,
      orthoSize: camera.isOrthographicCamera ? Math.abs((camera.top ?? 10) - (camera.bottom ?? -10)) * 0.5 / (camera.zoom || 1) : null,
      near: camera.near ?? 0.1,
      far: camera.far ?? 1000,
    });
  }

  // ZD #46: Legacy Three.js (< r152, e.g. r113) compatibility normalizer before modern GLTFExporter:
  // Older Three.js releases lack `Texture.userData` (crashing GLTFExporter on `map.userData.mimeType`)
  // and used numeric `encoding` (3001 = sRGBEncoding) instead of `colorSpace`.
  const LEGACY_TEX_SLOTS = [
    'map', 'emissiveMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap',
    'alphaMap', 'bumpMap', 'lightMap', 'displacementMap', 'envMap', 'matcap', 'gradientMap',
    'clearcoatMap', 'clearcoatRoughnessMap', 'clearcoatNormalMap', 'transmissionMap', 'thicknessMap',
  ];
  const normalizeLegacyTex = (tex) => {
    if (!tex || typeof tex !== 'object') return;
    if (!tex.userData) tex.userData = {};
    if (tex.colorSpace === undefined) {
      tex.colorSpace = tex.encoding === 3001 ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    }
  };
  if (scene.background?.isTexture) normalizeLegacyTex(scene.background);
  if (scene.environment?.isTexture) normalizeLegacyTex(scene.environment);
  scene.traverse((obj) => {
    if (!obj.userData) obj.userData = {};
    if (!obj.material) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (!m) continue;
      if (!m.userData) m.userData = {};
      for (const slot of LEGACY_TEX_SLOTS) {
        if (m[slot]) normalizeLegacyTex(m[slot]);
      }
      // Before r151 aoMap and lightMap always read the second UV set, then called uv2
      const uv2 = obj.geometry?.attributes?.uv2;
      for (const slot of ['aoMap', 'lightMap']) {
        const tex = m[slot];
        if (!uv2 || !tex || tex.channel !== undefined) continue;
        if (LEGACY_TEX_SLOTS.some((other) => other !== slot && m[other] === tex)) continue;
        obj.geometry.attributes.uv1 ??= uv2;
        tex.channel = 1;
      }
      if (m.uniforms) {
        for (const u of Object.values(m.uniforms)) {
          if (u?.value?.isTexture) normalizeLegacyTex(u.value);
        }
      }
    }
  });

  const exporter = new GLTFExporter();
  const prefabGlbs = [];
  const wrapMatForGlb = (m) => (
    m && customShaderMaterialUuids.has(m.uuid)
      ? new THREE.MeshStandardMaterial({
          name: materialMap.get(m.uuid)?.name || m.name || 'ShaderPlaceholder',
          vertexColors: true,
        })
      : m
  );
  const glbRestores = [];
  const setForGlb = (target, key, value) => {
    const before = target[key];
    glbRestores.push(() => { target[key] = before; });
    target[key] = value;
  };

  const hiddenInstanced = [];
  for (const entry of zeroInstanceHidden) {
    hiddenInstanced.push(entry);
    entry.obj.visible = false;
  }

  // Hide meshes whose material is explicitly invisible (e.g. raycast/click proxies with `material.visible === false`
  // or `colorWrite === false && depthWrite === false`) — GLTFExporter ignores `material.visible` and would export opaque white boxes!
  scene.traverse((obj) => {
    if (!obj.isMesh || !obj.visible || !obj.material) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const allInvisible = mats.length > 0 && mats.every((m) => m && (m.visible === false || (m.colorWrite === false && m.depthWrite === false)));
    // three.js still gives a shadow to what writes no colour, unless its material is switched off
    if (allInvisible && obj.castShadow && !obj.isInstancedMesh && obj.name && lights.some((l) => l.castShadow) && mats.some((m) => m.visible !== false)) {
      shadowOnly.push(obj.name);
      shaderSwaps.push({ obj, original: obj.material });
      obj.material = new THREE.MeshStandardMaterial({ name: 'T2U_ShadowOnly', side: mats[0].side });
      return;
    }
    if (allInvisible) {
      hiddenInstanced.push({ obj, visible: obj.visible });
      obj.visible = false;
    }
  });

  // Swap ALL custom shader materials (ShaderMaterial, RawShaderMaterial, AND onBeforeCompile!)
  // with named placeholders so scene.glb preserves 100% of material slot names cleanly.
  scene.traverse((obj) => {
    if (obj.isMesh && !obj.isInstancedMesh && obj.material) {
      if (Array.isArray(obj.material)) {
        const hasCustom = obj.material.some((m) => m && customShaderMaterialUuids.has(m.uuid));
        if (hasCustom) {
          shaderSwaps.push({ obj, original: obj.material });
          obj.material = obj.material.map((m) =>
            m && customShaderMaterialUuids.has(m.uuid)
              ? new THREE.MeshStandardMaterial({
                  name: materialMap.get(m.uuid)?.name || m.name || 'ShaderPlaceholder',
                  transparent: Boolean(m.transparent),
                  vertexColors: true, // the shader itself decides what to do with them
                })
              : m
          );
        }
      } else if (customShaderMaterialUuids.has(obj.material.uuid)) {
        shaderSwaps.push({ obj, original: obj.material });
        obj.material = new THREE.MeshStandardMaterial({
          name: materialMap.get(obj.material.uuid)?.name || obj.material.name || 'ShaderPlaceholder',
          transparent: Boolean(obj.material.transparent),
          vertexColors: true,
        });
      }
    }
  });

  // A video, a mirror, a compressed or a float picture makes GLTFExporter give up on the whole scene
  const glbPictures = new Map();
  const preparedMats = new Set();
  scene.traverse((obj) => {
    if (!obj.isMesh || !obj.visible || !obj.material) return;
    for (const mat of [obj.material].flat()) {
      if (!mat || preparedMats.has(mat) || customShaderMaterialUuids.has(mat.uuid)) continue;
      preparedMats.add(mat);
      for (const slot of GLB_TEX_SLOTS) {
        const tex = mat[slot];
        if (!tex?.isTexture || fitsInGlb(tex, slot)) continue;
        if (!glbPictures.has(tex)) glbPictures.set(tex, pictureForGlb(THREE, renderer, tex));
        const picture = glbPictures.get(tex);
        if (!picture) warn(`"${mat.name}": its ${slot} could not be read and is left out`);
        else if (tex.isVideoTexture) warn(`"${mat.name}": only the current picture of its video is kept`);
        setForGlb(mat, slot, picture);
      }
    }
  });

  // ZD #40: GLTFExporter completely ignores `material.alphaMap`! Bake `alphaMap` (green channel)
  // into a temporary RGBA CanvasTexture on `mat.map` so glTF 2.0 & Unity URP render true alpha cutout/blend!
  const alphaMapRestores = [];
  const bakedAlphaByMat = new Set();
  scene.traverse((obj) => {
    if (!obj.isMesh || !obj.visible || !obj.material) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (!mat || !mat.alphaMap || bakedAlphaByMat.has(mat.uuid) || customShaderMaterialUuids.has(mat.uuid)) continue;
      const aImg = mat.alphaMap.image;
      if (!drawable(aImg)) {
        warn(`"${mat.name}": its alphaMap could not be read, holes will be filled`);
        continue;
      }
      const cImg = mat.map?.image;
      const w = cImg?.width || cImg?.naturalWidth || aImg.width || aImg.naturalWidth || 256;
      const h = cImg?.height || cImg?.naturalHeight || aImg.height || aImg.naturalHeight || 256;
      try {
        const cCanvas = document.createElement('canvas');
        cCanvas.width = w; cCanvas.height = h;
        const cCtx = cCanvas.getContext('2d');
        const like = mat.map ?? mat.alphaMap;
        if (drawable(cImg)) {
          cCtx.drawImage(cImg, 0, 0, w, h);
        } else {
          cCtx.fillStyle = '#ffffff';
          cCtx.fillRect(0, 0, w, h);
        }
        const aCanvas = document.createElement('canvas');
        aCanvas.width = w; aCanvas.height = h;
        const aCtx = aCanvas.getContext('2d');
        // The two pictures may be stored in opposite directions
        if ((like.flipY === false) !== (mat.alphaMap.flipY === false)) {
          aCtx.translate(0, h);
          aCtx.scale(1, -1);
        }
        aCtx.drawImage(aImg, 0, 0, w, h);
        const cData = cCtx.getImageData(0, 0, w, h);
        const aData = aCtx.getImageData(0, 0, w, h);
        // A canvas turns fully transparent white into black, which mipmaps then bleed around the shape
        const least = drawable(cImg) ? 0 : 1;
        for (let i = 0; i < cData.data.length; i += 4) {
          cData.data[i + 3] = Math.max(least, Math.round((cData.data[i + 3] / 255) * aData.data[i + 1]));
        }
        cCtx.putImageData(cData, 0, 0);
        const bakedTex = new THREE.CanvasTexture(cCanvas);
        bakedTex.colorSpace = mat.map?.colorSpace || THREE.SRGBColorSpace;
        for (const k of ['wrapS', 'wrapT', 'magFilter', 'minFilter', 'flipY', 'rotation', 'channel']) if (like[k] !== undefined) bakedTex[k] = like[k];
        for (const k of ['repeat', 'offset', 'center']) bakedTex[k].copy(like[k]);
        bakedTex.needsUpdate = true;
        bakedAlphaByMat.add(mat.uuid);
        alphaMapRestores.push({ mat, origMap: mat.map, bakedTex });
        mat.map = bakedTex;
      } catch {
        warn(`"${mat.name}": its alphaMap comes from another site and could not be read`);
      }
    }
  });

  // GLTFExporter ignores displacementMap: move the vertices of a copy. three.js keeps the original normals, so do we.
  const displacedGeos = new Map();
  const heightsByTexture = new Map();
  scene.traverse((obj) => {
    if (!obj.isMesh || !obj.visible || !obj.geometry?.attributes?.position || !obj.material) return;
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    if (!mat?.displacementMap?.isTexture || customShaderMaterialUuids.has(mat.uuid)) return;
    const g = obj.geometry;
    const key = `${g.uuid}/${mat.uuid}`;
    if (!displacedGeos.has(key)) {
      const { position, normal, uv } = g.attributes;
      const tex = mat.displacementMap;
      if (!heightsByTexture.has(tex)) heightsByTexture.set(tex, readHeights(THREE, renderer, tex));
      const heights = heightsByTexture.get(tex);
      if (!heights || ![position, normal, uv].every(hasReadableArray)) {
        warn(`"${obj.name || mat.name}": its displacementMap could not be read, the surface stays flat`);
        return;
      }
      const copy = g.clone();
      const moved = new Float32Array(position.count * 3);
      const scale = mat.displacementScale ?? 1, bias = mat.displacementBias ?? 0;
      const at = new THREE.Vector2();
      if (tex.matrixAutoUpdate) tex.updateMatrix();
      for (let i = 0; i < position.count; i++) {
        at.set(uv.getX(i), uv.getY(i)).applyMatrix3(tex.matrix);
        const d = heights(at.x, at.y) * scale + bias;
        moved.set([position.getX(i) + normal.getX(i) * d, position.getY(i) + normal.getY(i) * d, position.getZ(i) + normal.getZ(i) * d], i * 3);
      }
      copy.setAttribute('position', new THREE.BufferAttribute(moved, 3));
      displacedGeos.set(key, copy);
    }
    glbRestores.push(() => { obj.geometry = g; });
    obj.geometry = displacedGeos.get(key);
  });

  // Sanitize geometries before GLTFExporter:
  // 1) Hide meshes whose position/index buffer was already freed (`array === null`)
  // 2) Temporarily strip custom/broken attributes or convert Float16/Int16 attributes to Float32
  //    so GLTFExporter never throws on WebGL2 vertex-compressed geometries!
  const geomAttrRestores = [];
  scene.traverse((obj) => {
    if (!obj.isMesh || !obj.visible || !obj.geometry?.attributes) return;
    const g = obj.geometry;
    const pos = g.attributes.position;
    if (!hasReadableArray(pos) || (g.index && !hasReadableArray(g.index))) {
      hiddenInstanced.push({ obj, visible: obj.visible });
      obj.visible = false;
      return;
    }
    const saved = {};
    let modified = false;
    for (const [k, attr] of Object.entries(g.attributes)) {
      if (!hasReadableArray(attr)) {
        saved[k] = attr;
        delete g.attributes[k];
        modified = true;
      } else if (
        attr.isFloat16BufferAttribute ||
        (k === 'normal' && !(attr.array instanceof Float32Array)) ||
        (k === 'uv' && !(attr.array instanceof Float32Array)) ||
        (k === 'color' && !(attr.array instanceof Float32Array) && !(attr.array instanceof Uint8Array) && !(attr.array instanceof Uint16Array))
      ) {
        saved[k] = attr;
        const itemSize = attr.itemSize || 3;
        const f32 = new Float32Array(attr.count * itemSize);
        for (let i = 0; i < attr.count; i++) {
          f32[i * itemSize] = attr.getX(i);
          if (itemSize >= 2) f32[i * itemSize + 1] = attr.getY(i);
          if (itemSize >= 3) f32[i * itemSize + 2] = attr.getZ(i);
          if (itemSize >= 4) f32[i * itemSize + 3] = attr.getW(i);
        }
        g.attributes[k] = new THREE.BufferAttribute(f32, itemSize, false);
        modified = true;
      } else if (!STANDARD_ATTRS.has(k)) {
        // Custom attributes (e.g. surface, pigmentKey) are already exported via .attrs.bin;
        // remove from GLTFExporter if non-Float32 to prevent accessor crashes
        const arr = attr.isInterleavedBufferAttribute ? attr.data?.array : attr.array;
        if (!(arr instanceof Float32Array) && !(arr instanceof Uint8Array) && !(arr instanceof Uint16Array)) {
          saved[k] = attr;
          delete g.attributes[k];
          modified = true;
        }
      }
    }
    if (modified) geomAttrRestores.push({ g, saved });
  });

  // What glTF reads differently from three.js, rewritten for the length of the export
  const plain = new Map(), turnedInsideOut = new Map(), repainted = new Map(), placed = new Set(), seenMats = new Set();
  const repaint = (mat, slot, key, colorSpace, paint) => {
    const tex = mat[slot];
    const id = tex.uuid + key;
    if (!repainted.has(id)) repainted.set(id, repaintTexture(THREE, tex, colorSpace, paint));
    return repainted.get(id);
  };
  scene.traverse((obj) => {
    if (!obj.isMesh || !obj.material || !isEffectivelyVisible(obj)) return;
    const mats = [obj.material].flat().filter((m) => m && !customShaderMaterialUuids.has(m.uuid));
    // glTF only knows front faces and both faces
    if (mats.length && mats.length === [obj.material].flat().length && mats.every((m) => m.side === THREE.BackSide)) {
      if (!turnedInsideOut.has(obj.geometry)) turnedInsideOut.set(obj.geometry, insideOut(obj.geometry));
      setForGlb(obj, 'geometry', turnedInsideOut.get(obj.geometry));
    }
    // glTF multiplies by vertex colours whenever there are some, three.js only when the material asks for them
    if (obj.geometry.attributes?.color && !obj.geometry.isInstancedBufferGeometry && mats.length === [obj.material].flat().length && mats.every((m) => !m.vertexColors)) {
      if (!plain.has(obj.geometry)) plain.set(obj.geometry, withoutColors(THREE, obj.geometry));
      setForGlb(obj, 'geometry', plain.get(obj.geometry));
    }
    for (const mat of mats) {
      if (seenMats.has(mat)) continue;
      seenMats.add(mat);
      // Averages to the same see-through surface as three.js' dither
      if (mat.alphaHash && !mat.transparent) setForGlb(mat, 'transparent', true);
      if (mat.bumpMap && !mat.normalMap) {
        const normals = repaint(mat, 'bumpMap', `bump${mat.bumpScale}`, THREE.NoColorSpace, bumpToNormals(mat.bumpScale ?? 1));
        if (normals) {
          setForGlb(mat, 'normalMap', normals);
          if (mat.normalScale) setForGlb(mat, 'normalScale', new THREE.Vector2(1, 1));
        }
      }
      // glTF always decodes colour pictures from sRGB
      for (const slot of ['map', 'emissiveMap']) {
        if (!mat[slot] || (mat[slot].colorSpace !== '' && mat[slot].colorSpace !== 'srgb-linear')) continue;
        const encoded = repaint(mat, slot, 'srgb', THREE.SRGBColorSpace, linearToSrgbPixels);
        if (encoded) setForGlb(mat, slot, encoded);
      }
      // glTF turns pictures around their corner, three.js around `center`
      for (const slot of LEGACY_TEX_SLOTS) {
        const tex = mat[slot];
        if (!tex?.isTexture || !tex.rotation || !tex.center || placed.has(tex)) continue;
        placed.add(tex);
        if (tex.matrixAutoUpdate) tex.updateMatrix();
        const e = tex.matrix.elements;
        setForGlb(tex, 'offset', new THREE.Vector2(e[6], e[7]));
        setForGlb(tex, 'center', new THREE.Vector2(0, 0));
      }
    }
  });

  // Collect all AnimationClips from ctx.animations, scene.animations, and any child Object3D.animations
  const collectedClips = [];
  const seenClipIds = new Set();
  const isSmoothTrack = (t) => t.getInterpolation?.() === THREE.InterpolateSmooth && t.times.length > 2;
  const clipOwners = new Map();
  scene.traverse((obj) => {
    if (obj !== scene && Array.isArray(obj.animations)) for (const clip of obj.animations) if (!clipOwners.has(clip)) clipOwners.set(clip, obj);
  });
  const addClip = (clip) => {
    if (!clip || !Array.isArray(clip.tracks) || clip.tracks.length === 0) return;
    const key = clip.uuid || `${clip.name}_${clip.duration}_${clip.tracks.length}`;
    if (seenClipIds.has(key)) return;
    seenClipIds.add(key);
    // ".position" means the object that owns the clip; GLTFExporter would take the whole scene for it
    const owner = clipOwners.get(clip);
    if (owner && clip.tracks.some((t) => t.name.startsWith('.'))) {
      clip = clip.clone();
      for (const t of clip.tracks) if (t.name.startsWith('.')) t.name = owner.uuid + t.name;
    }
    if (clip.tracks.some(isSmoothTrack)) {
      clip = clip.clone();
      clip.tracks = clip.tracks.map((t) => (isSmoothTrack(t) ? sampleSmoothTrack(THREE, t) : t));
    }
    collectedClips.push(clip);
  };
  // Two copies of a model share their clips and the names in them: each mixer says which copy it moves
  const isRunning = (a) => a.isRunning?.() && (a.getEffectiveWeight?.() ?? 1) > 0;
  for (const mixer of window.__T2U_MIXERS__ ?? []) {
    const actions = [...(mixer._actions ?? [])].sort((a, b) => isRunning(b) - isRunning(a));
    for (const action of actions) {
      const root = action._localRoot ?? mixer._root, clip = action._clip;
      let top = root;
      while (top?.parent) top = top.parent;
      if (top !== scene || !Array.isArray(clip?.tracks)) continue;
      const own = clip.clone();
      own.uuid = `${clip.uuid}_${root.uuid}`;
      for (const [i, t] of own.tracks.entries()) {
        const [, name, property] = /^([^.[\]]*)(\.(?:position|quaternion|rotation|scale|morphTargetInfluences).*)$/.exec(t.name) ?? [];
        const node = property && (action._propertyBindings?.[i]?.binding?.node ?? (name ? THREE.PropertyBinding.findNode(root, name) : root));
        if (node) t.name = node.uuid + property;
      }
      addClip(own);
      seenClipIds.add(clip.uuid);
    }
  }
  if (Array.isArray(ctx.animations)) ctx.animations.forEach(addClip);
  if (Array.isArray(scene.animations)) scene.animations.forEach(addClip);
  scene.traverse((obj) => {
    if (Array.isArray(obj.animations)) obj.animations.forEach(addClip);
  });

  // The page's own loop goes on while this waits, and must not draw what is only dressed up for the export
  window.__T2U_FROZEN__ = true;
  let sceneGlbBuffer;
  try {
    for (const { obj, prefabFile } of instancedObjects) {
      const tempMat = Array.isArray(obj.material)
        ? obj.material.map(wrapMatForGlb)
        : wrapMatForGlb(obj.material);
      const savedPrefabAttrs = {};
      const g = obj.geometry;
      if (g?.attributes) {
        for (const [k, attr] of Object.entries(g.attributes)) {
          if (attr?.isInstancedBufferAttribute || !hasReadableArray(attr)) {
            savedPrefabAttrs[k] = attr;
            delete g.attributes[k];
          }
        }
      }
      try {
        const baseMesh = new THREE.Mesh(g, tempMat);
        baseMesh.name = obj.name || 'PrefabMesh';
        const glbBuffer = await exporter.parseAsync(baseMesh, { binary: true });
        prefabGlbs.push({ file: prefabFile, data: toBlob(glbBuffer) });
      } finally {
        if (g?.attributes) {
          for (const [k, attr] of Object.entries(savedPrefabAttrs)) g.attributes[k] = attr;
        }
      }
    }
    for (const { obj } of instancedObjects) {
      hiddenInstanced.push({ obj, visible: obj.visible });
      obj.visible = false;
    }
    sceneGlbBuffer = await exporter.parseAsync(scene, {
      binary: true,
      onlyVisible: true,
      animations: collectedClips,
    });
  } finally {
    window.__T2U_FROZEN__ = false;
  }

  // Restore scene state
  for (const { g, saved } of geomAttrRestores) {
    for (const [k, attr] of Object.entries(saved)) g.attributes[k] = attr;
  }
  while (glbRestores.length) glbRestores.pop()();
  for (const g of displacedGeos.values()) g.dispose();
  for (const tex of glbPictures.values()) tex?.dispose();
  for (const g of turnedInsideOut.values()) g.dispose();
  for (const tex of repainted.values()) tex?.dispose();
  for (const m of standInMeshes) m.removeFromParent();
  for (const m of forcedMaterials.values()) m.dispose();
  for (const o of lodHidden) o.visible = false;
  for (const p of syntheticProxies) {
    scene.remove(p);
    p.geometry?.dispose?.();
    p.material?.dispose?.();
  }
  for (const { mat, origMap, bakedTex } of alphaMapRestores) {
    mat.map = origMap;
    bakedTex?.dispose?.();
  }
  for (const swap of shaderSwaps) swap.obj.material = swap.original;
  for (const h of hiddenInstanced) h.obj.visible = h.visible;
  joinMaterials();
  for (const back of putBack.reverse()) back();
  for (const n of assignedTempNames.reverse()) n.obj.name = n.orig;
  for (const r of materialRenames) r.mat.name = r.name;

  let fog = null;
  if (scene.fog) {
    fog = {
      type: scene.fog.isFogExp2 ? 'FogExp2' : 'Fog',
      color: colorToHexArray(scene.fog.color),
      near: scene.fog.near ?? null,
      far: scene.fog.far ?? null,
      density: scene.fog.density ?? null,
    };
  }

  let background = null;
  if (scene.background?.isColor) {
    background = { type: 'Color', color: colorToHexArray(scene.background) };
  } else if (scene.background?.isTexture) {
    // ZD #28: Export Three.js Skybox (Equirectangular Texture or 6-face CubeTexture) for Unity RenderSettings.skybox
    const bgTexId = registerHdrEquirect(scene.background) || registerTexture(scene.background);
    if (bgTexId) {
      background = {
        type: scene.background.isCubeTexture ? 'CubeTexture' : 'Texture',
        textureId: bgTexId,
        intensity: typeof scene.backgroundIntensity === 'number' ? scene.backgroundIntensity : 1.0,
        blurriness: typeof scene.backgroundBlurriness === 'number' ? scene.backgroundBlurriness : 0.0,
        turn: surroundingsTurn(THREE, scene.backgroundRotation, scene.background.isCubeTexture && !scene.background.isRenderTargetTexture && !scene.backgroundBlurriness),
      };
    }
  } else if (!scene.background && renderer?.getClearColor) {
    const clear = renderer.getClearColor(new THREE.Color());
    const alpha = renderer.getClearAlpha();
    background = { type: 'Color', color: colorToHexArray(alpha === 1 ? clear : new THREE.Color(window.__T2U_BEHIND__(renderer.domElement, clear.getStyle(), alpha))) };
  }

  // Export HDRI / Equirectangular / CubeTexture environment map for Unity PBR reflections
  let envMapTextureId = null;
  // three.js tone maps linear backgrounds (HDRIs) and leaves sRGB ones and plain colours alone
  const bgTex = scene.background?.isTexture ? scene.background : null;
  const isLinearBackground = Boolean(bgTex && (bgTex.colorSpace === undefined ? bgTex.isDataTexture : bgTex.colorSpace !== 'srgb'));
  let envIntensity = typeof scene.environmentIntensity === 'number' ? scene.environmentIntensity : 1.0;
  let envSource = scene.environment;
  // Pages may light their shiny objects alone, one material at a time. Unity has one sky for all: the most used one,
  // for reflections only so that the rest of the page does not brighten
  let envReflectionsOnly = false;
  if (sharedEnv) {
    envSource = sharedEnv[0];
    envReflectionsOnly = true;
    envIntensity = [...sharedEnv[1]][0].envMapIntensity ?? 1;
  }
  if (envSource && envSource.isTexture) {
    if (envSource === scene.background && background?.textureId) {
      envMapTextureId = background.textureId;
    } else if (envSource.isCubeTexture && Array.isArray(envSource.image) && envSource.image[0]?.width && !envSource.image[0].data) {
      const eqBase64 = cubeTextureToEquirectPngBase64(envSource);
      if (eqBase64) {
        const id = `tex_env_cubemap`;
        const file = `textures/${id}.png`;
        texturesMeta.push({
          id,
          name: envSource.name || 'EnvironmentCubemap',
          file,
          format: 'PNG',
          filterMode: 'Bilinear',
          wrapMode: 'Repeat',
          linear: false,
          width: Math.min(4096, Math.max(512, envSource.image[0].width * 4)),
          height: Math.min(4096, Math.max(512, envSource.image[0].width * 4)) / 2,
          depth: 1,
          colorSpace: 'srgb',
          repeat: [1, 1],
          offset: [0, 0],
          sourceType: 'CubeTextureEquirect',
        });
        textureBlobs.push({ file, data: eqBase64 });
        envMapTextureId = id;
      }
    } else if ((envMapTextureId = registerHdrEquirect(envSource))) {
      // registered
    } else if (envSource.image && (envSource.image.width > 0 || envSource.image.data)) {
      envMapTextureId = registerTexture(envSource);
    }
  }

  // Cascaded shadow maps split one sun into a light per cascade, and each only lights its own depth range
  let usesCsm = false;
  scene.traverse((obj) => {
    usesCsm ||= [obj.material].flat().some((m) => m?.defines?.CSM_CASCADES !== undefined);
  });
  if (usesCsm) {
    const sunKey = (l) => {
      const d = l.targetPosition.map((v, i) => v - l.position[i]);
      const len = Math.hypot(...d) || 1;
      return [...d.map((v) => (v / len).toFixed(3)), l.intensity, ...l.color].join();
    };
    const suns = new Set();
    const kept = lights.filter((l) => {
      if (l.type !== 'DirectionalLight' || !l.targetPosition) return true;
      const key = sunKey(l);
      return !suns.has(key) && suns.add(key);
    });
    lights.splice(0, lights.length, ...kept);
  }

  // No light in Unity will cast the shadows of a page that draws all its own: its maps are the only ones there are
  const ownShadowMaps = !lights.some((l) => l.castShadow);
  for (const sh of shadersMeta) sh.ownShadowMaps = ownShadowMaps;
  const steady = steadyAttributes(scene);
  for (const [uuid, info] of materialMap) {
    const sh = steady.has(uuid) && shadersMeta.find((s) => s.materialName === info.name);
    if (sh) sh.steadyAttributes = [...steady.get(uuid)].sort();
  }

  const envTurn = envSource?.isTexture ? surroundingsTurn(THREE, scene.environmentRotation, false) : null;
  const envFile = texturesMeta.find((t) => t.id === envMapTextureId)?.file;

  // Unity's ambient light already holds what the shared picture gives: a material with its own trades one for the other
  const shared = ownEnvs.size && envSource?.isTexture && !envReflectionsOnly ? readIrradiance(THREE, renderer, envSource, envTurn) : null;
  const ownLight = new Map();
  for (const [uuid, info] of materialMap) {
    const sh = shadersMeta.find((s) => s.materialName === info.name && s.ownEnv);
    const mat = sh && [...ownEnvs.keys()].find((m) => m.uuid === uuid);
    if (!mat) continue;
    if (!ownLight.has(mat.envMap)) ownLight.set(mat.envMap, readIrradiance(THREE, renderer, mat.envMap, sh.ownEnv.turn));
    const own = ownLight.get(mat.envMap);
    sh.ownEnv.ambient = Array.from({ length: 9 }, (_, i) => (own?.[i] ?? 0) * sh.ownEnv.intensity - (shared?.[i] ?? 0) * envIntensity);
  }

  const animationsMeta = collectedClips.map((c) => ({
    name: c.name || 'Clip',
    duration: Number(c.duration || 0),
    trackCount: Array.isArray(c.tracks) ? c.tracks.length : 0,
  }));

  // Attach discovered InstancedBufferAttribute names onto matching shader metadata
  for (const sh of shadersMeta) {
    for (const [uuid, info] of materialMap.entries()) {
      if (info.name === sh.materialName && instancedAttrsByMatUuid.has(uuid)) {
        const list = Array.from(instancedAttrsByMatUuid.get(uuid));
        sh.hasInstancedMatrix = list.includes('__T2U_INST_MATRIX__');
        sh.usedByInstancedMesh = list.includes('__T2U_USED_BY_INSTANCED_MESH__');
        sh.instancedAttributeNames = list.filter((x) => x !== '__T2U_INST_MATRIX__' && x !== '__T2U_USED_BY_INSTANCED_MESH__');
        break;
      }
    }
  }

  // A sky that the page does not carry along with its camera is looked at from where the camera stands in it.
  // The page may carry it by moving the mesh, in the vertex shader, or right before drawing it.
  const eye = camera ? camera.getWorldPosition(new THREE.Vector3()) : null;
  for (const sh of shadersMeta) {
    if (!eye || sh.side !== 'Back' || sh.depthWrite || sh.transparent) continue;
    const uuid = [...materialMap].find(([, info]) => info.name === sh.materialName)?.[0];
    const vertex = shaderFiles.find((f) => f.file === sh.vertexFile)?.content ?? '';
    if (/\bcameraPosition\b|mat3\s*\(\s*(?:modelV|v)iewMatrix/.test(vertex)) continue;
    let users = 0;
    let carried = 0;
    scene.traverse((o) => {
      if (!o.isMesh || ![o.material].flat().some((m) => m?.uuid === uuid)) return;
      const at = o.getWorldPosition(new THREE.Vector3());
      users++;
      if (Math.hypot(at.x - eye.x, at.z - eye.z) < 0.5 || Object.hasOwn(o, 'onBeforeRender')) carried++;
    });
    sh.fixedSky = users > 0 && carried === 0;
  }

  // three.js only lays shadows on the meshes that ask for them
  for (const [uuid, info] of materialMap) {
    const received = receivesShadow.has(uuid);
    materialsMeta.find((m) => m.name === info.name).receiveShadow = received;
    const sh = shadersMeta.find((s) => s.materialName === info.name);
    if (sh && !/Shader|Shadow/.test(sh.type)) sh.receivesShadow = received;
  }
  for (const [uuid, info] of materialMap) {
    const sh = displacedShadowMatUuids.has(uuid) && shadersMeta.find((s) => s.materialName === info.name);
    if (sh) sh.displacedShadow = true;
  }

  // The page's own grading already holds its tone mapping and its encoding
  let { displayLut, vignette } = display;
  if (!displayLut && !window.__T2U_BLOOM__ && !linearOutput && THREE.NeutralToneMapping !== undefined && renderer?.toneMapping === THREE.NeutralToneMapping) {
    const exposure = renderer.toneMappingExposure || 1;
    displayLut = neutralLut(exposure);
    // Drawn straight to the screen, these two skip the tone mapping
    if (fog && !offscreen) fog.color = beforeNeutral(fog.color, exposure);
    if (background?.color && !offscreen) background.color = beforeNeutral(background.color, exposure);
  }
  const toneMapping = renderer ? toneMappingName(THREE, renderer.toneMapping) : 'ACESFilmic';
  if (!displayLut && !linearOutput && !['None', 'Linear', 'ACESFilmic', 'Neutral'].includes(toneMapping)) {
    if (!offscreen && !window.__T2U_BLOOM__) {
      displayLut = measuredLut(THREE, renderer, renderer.toneMappingExposure || 1);
      if (displayLut) {
        if (fog) fog.color = beforeLut(displayLut, fog.color);
        if (background?.color) background.color = beforeLut(displayLut, background.color);
      }
    }
    if (!displayLut) warn(`Tone mapping ${toneMapping} is replaced by the closest one Unity has, colours will differ a little`);
  }

  const manifest = {
    source: {
      entry: entryLabel,
      exportedAt: new Date().toISOString(),
      threeVersion: `r${window.__T2U_PAGE_REVISION__ || THREE.REVISION}`,
    },
    renderer: {
      displayLut,
      vignette,
      haze,
      toneMapping: displayLut ? 'None' : toneMapping === 'Custom' ? 'ACESFilmic' : toneMapping,
      toneMappingExposure: displayLut ? 1.0 : renderer?.toneMappingExposure ?? 1.0,
      ...(window.__T2U_BLOOM__ || {}),
      legacyLights: usesLegacyLights(renderer),
      displayFog: !offscreen,
      untonemapBackground: !offscreen && !isLinearBackground,
      outputColorSpace: linearOutput && !displayLut ? 'srgb-linear' : 'srgb',
      shadowsEnabled: Boolean(renderer?.shadowMap?.enabled ?? true),
    },
    // Unity's default sky stands in for an unreadable environment: a clear colour would hide it
    environment: { fog, background: envSource?.isTexture && !envFile && !scene.background ? null : background, envMapTextureId, envIntensity, envTurn, envReflectionsOnly: Boolean(envReflectionsOnly && envFile), envIrradiance: envFile && !envReflectionsOnly ? readIrradiance(THREE, renderer, envSource, envTurn) : null, envUnreadable: Boolean(envSource?.isTexture && !envFile && !envReflectionsOnly) },
    stats: {
      meshCount,
      instancedMeshCount: instancedMeshes.length,
      totalInstanceCount,
      shaderMaterialCount: shadersMeta.length,
      textureCount: texturesMeta.length,
      lightCount: lights.length,
      colliderCount: colliders.length,
      animationCount: animationsMeta.length,
    },
    lights,
    cameras,
    animations: animationsMeta,
    textures: texturesMeta,
    materials: materialsMeta,
    shaders: shadersMeta,
    instancedMeshes,
    instancedProcedural,
    colliders,
    lods: lodsMeta,
    gameplayHooks,
    names: names.record,
    noShadowCast,
    shadowOnly,
    mirrors,
    effects,
    meshAttributes: meshAttributesMeta,
    warnings: [...warnings],
  };
  stopListening();

  return {
    manifest,
    sceneGlb: toBlob(sceneGlbBuffer),
    prefabGlbs,
    textureBlobs,
    shaderFiles,
    meshAttrBlobs,
    instancedProceduralBlobs,
  };
};
