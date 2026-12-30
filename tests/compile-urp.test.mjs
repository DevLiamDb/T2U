import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileThreeShaderToURP } from '../src/shaders/compile-urp.js';
import { fixMissingAttributes, resolveBranches } from '../src/shaders/glsl-branches.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function compile(vert, frag, overrides = {}) {
  const meta = {
    id: overrides.id || 'TestShader',
    name: overrides.name || 'TestShader',
    type: overrides.type || 'ShaderMaterial',
    transparent: false,
    depthWrite: true,
    blending: 'Normal',
    side: 'Front',
    defines: {},
    uniforms: {},
    usedByInstancedMesh: false,
    ...overrides,
  };
  return compileThreeShaderToURP(meta, vert, frag);
}

function assertCleanHlsl(hlsl, label) {
  // Strip comments before checking for untranslated GLSL tokens
  const stripped = hlsl.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(stripped, /\bgl_FragColor\b/, `${label}: stray gl_FragColor`);
  assert.doesNotMatch(stripped, /\btexture2D\s*\(/, `${label}: stray texture2D(`);
  assert.doesNotMatch(stripped, /\b(?:vec[234]|ivec[234]|uvec[234]|mat[234])\b/, `${label}: stray GLSL vector/matrix type`);
  assert.doesNotMatch(stripped, /\bmix\s*\(/, `${label}: stray GLSL mix(`);
  assert.doesNotMatch(stripped, /\bfract\s*\(/, `${label}: stray GLSL fract(`);
}

test('ZD#1 + ZD#10: GLSL3 custom fragment out and multi-decl on one line', () => {
  const vert = `#version 300 es
    in vec2 uv;
    out vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  const frag = `#version 300 es
    precision highp float;
    in vec2 vUv; out vec4 fragOut;
    void main() { fragOut = vec4(vUv, 0.5, 1.0); }`;
  const { hlslSource } = compile(vert, frag, { name: 'Glsl3MultiDecl' });
  assertCleanHlsl(hlslSource, 'Glsl3MultiDecl');
  assert.match(hlslSource, /float2 vUv : TEXCOORD0;/);
  assert.doesNotMatch(hlslSource, /\bfragOut\b/);
  assert.match(hlslSource, /return\s+t2u_out\(float4\(/);
});

test('ZD#2: Column-major mat2/mat3/mat4 constructors become transpose(floatNxN)', () => {
  const vert = `varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  const frag = `varying vec2 vUv;
    void main() {
      mat2 m = mat2(0.0, 1.0, -1.0, 0.0);
      vec2 p = m * vUv;
      gl_FragColor = vec4(p, 0.0, 1.0);
    }`;
  const { hlslSource } = compile(vert, frag, { name: 'ColMajorMat' });
  assertCleanHlsl(hlslSource, 'ColMajorMat');
  assert.match(hlslSource, /transpose\(float2x2\(/);
  assert.match(hlslSource, /mul\(m,\s*input\.vUv\)/);
});

test('ZD#3: Single-arg ivecN / uvecN broadcasts', () => {
  const vert = `void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  const frag = `void main() {
      ivec2 a = ivec2(3);
      uvec3 b = uvec3(1u);
      gl_FragColor = vec4(float(a.x) * 0.1, float(b.y), 0.0, 1.0);
    }`;
  const { hlslSource } = compile(vert, frag, { name: 'IvecBroadcast' });
  assertCleanHlsl(hlslSource, 'IvecBroadcast');
  assert.match(hlslSource, /\(\(int2\)\(3\)\)/);
  assert.match(hlslSource, /\(\(uint3\)\(1u\)\)/);
});

test('ZD#4 + ZD#5: Chained projectionMatrix*viewMatrix*m and positive projectionMatrix[1][1]', () => {
  const vert = `uniform float uScale;
    void main() {
      mat4 m = modelMatrix;
      float fy = projectionMatrix[1][1];
      gl_Position = projectionMatrix * viewMatrix * m * vec4(position * uScale, 1.0);
      gl_Position.y += fy * 0.0001;
    }`;
  const frag = `void main() { gl_FragColor = vec4(1.0); }`;
  const { hlslSource } = compile(vert, frag, {
    name: 'ProjChain',
    uniforms: { uScale: { type: 'float', value: 1 } },
  });
  assertCleanHlsl(hlslSource, 'ProjChain');
  assert.match(hlslSource, /abs\(T2U_MATRIX_P\[1\]\[1\]\)/);
  assert.match(hlslSource, /TransformWorldToHClip\(mul\(m,\s*float4\(/);
});

test('ZD#6: sampler2DArray maps to TEXTURE2D_ARRAY / SAMPLE_TEXTURE2D_ARRAY', () => {
  const vert = `varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  const frag = `uniform sampler2DArray uAtlas;
    varying vec2 vUv;
    void main() {
      vec4 c = texture(uAtlas, vec3(vUv, 2.0));
      gl_FragColor = c;
    }`;
  const { hlslSource } = compile(vert, frag, {
    name: 'Tex2DArray',
    uniforms: { uAtlas: { type: 'sampler2DArray', value: 'tex_arr_0' } },
  });
  assertCleanHlsl(hlslSource, 'Tex2DArray');
  assert.match(hlslSource, /TEXTURE2D_ARRAY\(_uAtlas\);/);
  assert.match(hlslSource, /SAMPLE_TEXTURE2D_ARRAY\(_uAtlas,\s*sampler_uAtlas,/);
});

test('ZD#8: Matrix-returning helper functions multiply vectors with mul()', () => {
  const vert = `varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  const frag = `varying vec2 vUv;
    mat2 rot2(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
    void main() {
      vec3 p = vec3(vUv, 1.0);
      p.xz *= rot2(0.5);
      vec2 q = rot2(0.25) * p.xy;
      gl_FragColor = vec4(q, p.z, 1.0);
    }`;
  const { hlslSource } = compile(vert, frag, { name: 'MatHelperRaymarch' });
  assertCleanHlsl(hlslSource, 'MatHelperRaymarch');
  assert.match(hlslSource, /p\.xz\s*=\s*mul\(p\.xz,\s*rot2\(0\.5\)\)/);
  assert.match(hlslSource, /mul\(rot2\(0\.25\),\s*p\.xy\)/);
});

test('ZD#11: sampler2DShadow translates cleanly to t2u_shadowSample', () => {
  const vert = `varying vec3 vP;
    void main() { vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  const frag = `uniform sampler2DShadow uSunShadow;
    varying vec3 vP;
    void main() {
      float lit = texture(uSunShadow, vP);
      gl_FragColor = vec4(vec3(lit), 1.0);
    }`;
  const { hlslSource } = compile(vert, frag, {
    name: 'ShadowSampler',
    uniforms: { uSunShadow: { type: 'sampler2DShadow', value: null } },
  });
  assertCleanHlsl(hlslSource, 'ShadowSampler');
  assert.match(hlslSource, /t2u_shadowSample\(_uSunShadow,/);
  assert.match(hlslSource, /GetMainLight\(_t2u_sc\)/);
});

test('ZD#12: Skip double-gamma t2u_out on Linear/HDR shaders with THREE.Color uniforms or fog_fragment', () => {
  const vert = `void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  const fragLinear = `uniform vec3 uZenith;
    void main() { gl_FragColor = vec4(uZenith, 1.0); }`;
  const resLinear = compile(vert, fragLinear, {
    name: 'SkyLinear',
    uniforms: { uZenith: { type: 'color', value: [0.02, 0.01, 0.06, 1] } },
  });
  assertCleanHlsl(resLinear.hlslSource, 'SkyLinear');
  assert.doesNotMatch(resLinear.hlslSource, /t2u_out\(/, 'Linear THREE.Color shader must NOT apply double-gamma t2u_out');

  const fragSrgb = `void main() { gl_FragColor = vec4(0.5, 0.2, 0.1, 1.0); }`;
  const resSrgb = compile(vert, fragSrgb, { name: 'RawSrgb' });
  assert.match(resSrgb.hlslSource, /t2u_out\(/, 'Plain sRGB constant shader should keep t2u_out');
});

test('Shader variant hygiene: no multi_compile_fog, gated multi_compile_instancing', () => {
  const vert = `void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  const frag = `void main() { gl_FragColor = vec4(1.0); }`;
  const nonInst = compile(vert, frag, { name: 'StaticMat', usedByInstancedMesh: false });
  assert.doesNotMatch(nonInst.hlslSource, /multi_compile_fog/);
  assert.doesNotMatch(nonInst.hlslSource, /multi_compile_instancing/);

  const inst = compile(vert, frag, { name: 'InstMat', usedByInstancedMesh: true });
  assert.match(inst.hlslSource, /#pragma multi_compile_instancing/);
});

test('ZD#14: premultiplied AdditiveBlending produces Blend One One, ZWrite Off, Queue=Transparent', () => {
  const vert = `varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  const frag = `uniform sampler2D map; uniform vec3 uColor; varying vec2 vUv;
    void main() { vec4 t = texture2D(map, vUv); gl_FragColor = vec4(t.rgb * uColor * t.a, t.a); }`;
  const { hlslSource } = compile(vert, frag, {
    name: 'GlowAdditive',
    premultipliedAlpha: true,
    transparent: true,
    depthWrite: false,
    blending: 'Additive',
    uniforms: {
      map: { type: 'sampler2D', value: 'tex_glow' },
      uColor: { type: 'color', value: [0.1, 0.8, 1.0, 1.0] },
    },
  });
  assertCleanHlsl(hlslSource, 'GlowAdditive');
  assert.match(hlslSource, /Blend One One/);
  assert.match(hlslSource, /ZWrite Off/);
  assert.match(hlslSource, /"Queue" = "Transparent"/);
});

test('ZD#16: onBeforeCompile t2u_urpPbr emits full URP Forward+ & Additional Lights loop', () => {
  const vert = `varying vec3 vT2uWorldNormal;
    void main() {
      vT2uWorldNormal = normalize(mat3(modelMatrix) * normal);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`;
  const frag = `varying vec3 vT2uWorldNormal;
    void main() {
      vec3 outgoingLight = t2u_urpPbr(vec3(0.5), normalize(vT2uWorldNormal), 0.4, 0.2, vec3(0.0));
      gl_FragColor = vec4(outgoingLight, 1.0);
    }`;
  const { hlslSource } = compile(vert, frag, { name: 'PbrLit' });
  assertCleanHlsl(hlslSource, 'PbrLit');
  assert.match(hlslSource, /#pragma multi_compile _ _ADDITIONAL_LIGHTS/);
  assert.match(hlslSource, /#pragma multi_compile _ _CLUSTER_LIGHT_LOOP/);
  assert.match(hlslSource, /LIGHT_LOOP_BEGIN\(pixelLightCount\)/);
  assert.match(hlslSource, /t2u_urpPbrEval\(input\._t2u_worldPos,\s*input\.positionCS,\s*_t2u_ml,/);
});

test('ZD#18: samplerCube / textureCube / textureCubeLodEXT translate to TEXTURECUBE & SAMPLE_TEXTURECUBE', () => {
  const vert = `varying vec3 vDir;
    void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  const frag = `uniform samplerCube uEnv;
    varying vec3 vDir;
    void main() {
      vec3 c1 = textureCube(uEnv, vDir).rgb;
      vec3 c2 = textureCubeLodEXT(uEnv, vDir, 2.0).rgb;
      gl_FragColor = vec4(mix(c1, c2, 0.5), 1.0);
    }`;
  const { hlslSource } = compile(vert, frag, {
    name: 'CubeEnv',
    uniforms: { uEnv: { type: 'samplerCube', value: null } },
  });
  assertCleanHlsl(hlslSource, 'CubeEnv');
  assert.match(hlslSource, /_uEnv \("uEnv", Cube\) = "" \{\}/);
  assert.match(hlslSource, /TEXTURECUBE\(_uEnv\);/);
  assert.match(hlslSource, /SAMPLE_TEXTURECUBE\(_uEnv,\s*sampler_uEnv,/);
  assert.match(hlslSource, /SAMPLE_TEXTURECUBE_LOD\(_uEnv,\s*sampler_uEnv,/);
});

test('ZD#19: gl_PointCoord synthesizes _t2u_pointCoord varying with WebGL top-left Y flip', () => {
  const vert = `void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  const frag = `void main() {
      float d = length(gl_PointCoord - vec2(0.5));
      if (d > 0.5) discard;
      gl_FragColor = vec4(1.0, 0.5, 0.2, 1.0);
    }`;
  const { hlslSource } = compile(vert, frag, { name: 'PointSprites' });
  assertCleanHlsl(hlslSource, 'PointSprites');
  assert.doesNotMatch(hlslSource, /\bgl_PointCoord\b/);
  assert.match(hlslSource, /float2 _t2u_pointCoord : TEXCOORD/);
  assert.match(hlslSource, /output\._t2u_pointCoord = float2\(input\.uv\.x, 1\.0 - input\.uv\.y\);/);
  assert.match(hlslSource, /clip\(-1\);/);
});

test('ZD#21: dFdx/dFdy, equal/notEqual, and roundEven translate cleanly to HLSL', () => {
  const vert = `varying vec3 vW; varying vec2 vUv;
    void main() { vW = (modelMatrix * vec4(position, 1.0)).xyz; vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  const frag = `varying vec3 vW; varying vec2 vUv;
    void main() {
      vec3 n = normalize(cross(dFdx(vW), dFdy(vW)));
      bvec2 eq = equal(vec2(roundEven(vUv.x)), vec2(1.0));
      bvec2 ne = notEqual(vec2(vUv.y), vec2(0.0));
      gl_FragColor = vec4(n * (any(eq) && all(ne) ? 1.0 : 0.5), 1.0);
    }`;
  const { hlslSource } = compile(vert, frag, { name: 'DerivAndCompare' });
  assertCleanHlsl(hlslSource, 'DerivAndCompare');
  assert.match(hlslSource, /\bddx\(/);
  assert.match(hlslSource, /\bddy\(/);
  assert.match(hlslSource, /\bround\(/);
  assert.doesNotMatch(hlslSource, /\b(?:dFdx|dFdy|equal|notEqual|roundEven)\s*\(/);
});

test('ZD#31 + ZD#32: depthTest:false -> ZTest Always, renderOrder -> Queue+N, gl_FragCoord Y-flip, mod() -> t2u_mod()', () => {
  const vert = `varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  const frag = `varying vec2 vUv;
    void main() {
      vec2 m = mod(vUv - 1.5, 0.5);
      float sy = gl_FragCoord.y / 720.0;
      gl_FragColor = vec4(m.x, m.y, sy, 0.8);
    }`;
  const { hlslSource } = compile(vert, frag, {
    name: 'OverlayFragCoordMod',
    transparent: true,
    depthWrite: false,
    depthTest: false,
    renderOrder: 15,
  });
  assertCleanHlsl(hlslSource, 'OverlayFragCoordMod');
  assert.match(hlslSource, /ZTest Always/);
  assert.match(hlslSource, /"Queue" = "Transparent\+15"/);
  assert.match(hlslSource, /_ScreenParams\.y - input\.positionCS\.y/);
  assert.match(hlslSource, /t2u_mod\(/);
  assert.match(hlslSource, /float2 t2u_mod\(float2 x, float y\)/);
});

test('ZD#43 + ZD#44 + ZD#45: sampler3D -> TEXTURE3D, Stencil block, and local clippingPlanes', () => {
  const vert = `#version 300 es
    out vec3 vP;
    void main() { vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  const frag = `#version 300 es
    precision highp float;
    precision highp sampler3D;
    uniform sampler3D uVol;
    in vec3 vP;
    out vec4 outCol;
    void main() { outCol = texture(uVol, vP); }`;
  const { hlslSource } = compile(vert, frag, {
    name: 'VolStencilClip',
    uniforms: { uVol: { type: 'sampler3D', value: 'tex_vol_0' } },
    stencil: { ref: 7, readMask: 255, writeMask: 255, comp: 'Equal', pass: 'Replace', fail: 'Keep', zFail: 'Keep' },
    clippingPlanes: [[0, -1, 0, 2.3]],
  });
  assertCleanHlsl(hlslSource, 'VolStencilClip');
  assert.match(hlslSource, /TEXTURE3D\(_uVol\);/);
  assert.match(hlslSource, /SAMPLE_TEXTURE3D\(_uVol,\s*sampler_uVol,/);
  assert.match(hlslSource, /Stencil\s*\{[\s\S]*Ref 7[\s\S]*Comp Equal[\s\S]*Pass Replace/);
  assert.match(hlslSource, /clip\(dot\(input\._t2u_clipWorldPos,\s*float3\(0,\s*-1,\s*0\)\)\s*\+\s*2\.3\);/);
});

test('ZD#47: HLSL static top-level const/matrix globals, vec*=mat, iGlobalTime, cameraPos, and multi-write gl_FragColor', () => {
  const vert = `varying vec3 vWorldPos;
    void main() {
      vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`;
  const frag = `
    uniform float iGlobalTime;
    uniform vec3 cameraPos;
    varying vec3 vWorldPos;
    const vec3 UP = vec3(0.0, 1.0, 0.0);
    const float PI = 3.1415;
    mat2 octave_m = mat2(1.6, 1.2, -1.2, 1.6);
    void main() {
      vec2 uv = vWorldPos.xz;
      uv *= octave_m;
      vec3 dir = normalize(vWorldPos - cameraPos);
      gl_FragColor = vec4(dir * 0.5 + 0.5 + UP * sin(iGlobalTime + PI), 1.0);
      gl_FragColor.a = 0.85;
    }`;
  const { hlslSource } = compile(vert, frag, {
    name: 'SkyOceanTest',
    side: 'Back',
    uniforms: {
      iGlobalTime: { type: 'float', value: 1.0 },
      cameraPos: { type: 'vec3', value: [0, 10, 0] },
    },
  });
  assertCleanHlsl(hlslSource, 'SkyOceanTest');
  assert.match(hlslSource, /static const float3 UP = float3\(/);
  assert.match(hlslSource, /static const float _t2u_PI = 3\.1415;/);
  assert.match(hlslSource, /static float2x2 octave_m = float2x2\(1\.6, -1\.2, 1\.2, 1\.6\);/);
  assert.match(hlslSource, /uv = mul\(uv, octave_m\);/);
  assert.match(hlslSource, /_Time\.y/);
  assert.match(hlslSource, /_WorldSpaceCameraPos/);
  assert.match(hlslSource, /_t2u_fragColor\.a = 0\.85;/);
  assert.doesNotMatch(hlslSource, /Name "ShadowCaster"/);
});

test('ZD#52: vec3 * (mat3(A) * mat3(B)) emits valid 2-arg mul() and T2UMapImporter allows .t2utex + auto-creates Main Camera', () => {
  const vert = `
    varying vec3 vUpL;
    void main() {
      vUpL = normalize((vec3(0.0, 1.0, 0.0) * (mat3(modelMatrix) * mat3(instanceMatrix))) / vec3(1.0));
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`;
  const frag = `varying vec3 vUpL; void main() { gl_FragColor = vec4(vUpL * 0.5 + 0.5, 1.0); }`;
  const { hlslSource } = compile(vert, frag, {
    name: 'NestedMatMulTest',
    hasInstancedMatrix: true,
  });
  assertCleanHlsl(hlslSource, 'NestedMatMulTest');
  assert.match(hlslSource, /mul\(float3\(0\.0, 1\.0, 0\.0\),\s*\(+float3x3\)\(_t2u_im\)+/);
  assert.doesNotMatch(hlslSource, /mul\(float3\([^)]*\)\s*\*/);

  const importerCs = fs.readFileSync(
    path.join(REPO_ROOT, 'unity-package/com.three2unity.importer/Editor/T2UMapImporter.cs'),
    'utf8'
  );
  assert.match(importerCs, /"\.t2utex"/);
  assert.match(importerCs, /new GameObject\("Main Camera"\)/);
});

test('ZD#54 & ZD#55: Three.js ShaderChunk #include expansion, inverseTransformDirection helper, and raw NDC fullscreen background quad Reverse-Z remap', () => {
  // ZD #54: Three.js Matcap-style shader using #include chunks & inverseTransformDirection
  const matcapVert = `
    #define MATCAP
    varying vec3 vViewPosition;
    varying vec3 vNormal;
    varying vec3 vWorldPosition;
    void main() {
      #include <beginnormal_vertex>
      #include <defaultnormal_vertex>
      vNormal = normalize(transformedNormal);
      #include <begin_vertex>
      #include <project_vertex>
      vViewPosition = -mvPosition.xyz;
      vec4 worldPosition = modelMatrix * vec4(transformed, 1.0);
      vWorldPosition = worldPosition.xyz;
    }`;
  const matcapFrag = `
    uniform sampler2D matcap;
    varying vec3 vViewPosition;
    varying vec3 vNormal;
    void main() {
      #include <normal_fragment_begin>
      vec3 viewDir = normalize(vViewPosition);
      vec3 x = normalize(vec3(viewDir.z, 0.0, -viewDir.x));
      vec3 y = cross(viewDir, x);
      vec2 uv = vec2(dot(x, normal), dot(y, normal)) * 0.495 + 0.5;
      vec3 worldN = inverseTransformDirection(normal, viewMatrix);
      gl_FragColor = vec4(texture2D(matcap, uv).rgb + worldN * 0.01, 1.0);
    }`;
  const r54 = compile(matcapVert, matcapFrag, {
    name: 'MatcapChunkTest',
    uniforms: { matcap: { type: 'sampler2D', value: null } },
  });
  assertCleanHlsl(r54.hlslSource, 'MatcapChunkTest');
  assert.match(r54.hlslSource, /float3 objectNormal = \(\(float3\)\(input\.normalOS\)\);/);
  assert.match(r54.hlslSource, /float3 transformed = \(\(float3\)\(input\.positionOS\.xyz\)\);/);
  assert.match(r54.hlslSource, /float3 inverseTransformDirection\(/);
  assert.doesNotMatch(r54.hlslSource, /#include\s*<begin_vertex>/);

  // ZD #55: Raw WebGL NDC fullscreen background quad writing z = 1.0 (WebGL far plane -> Reverse-Z near!)
  const ndcVert = `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      vec3 newPosition = position;
      newPosition.z = 1.0;
      gl_Position = vec4(newPosition, 1.0);
    }`;
  const ndcFrag = `
    uniform sampler2D tBackground;
    varying vec2 vUv;
    void main() {
      gl_FragColor = texture2D(tBackground, vUv);
    }`;
  const r55 = compile(ndcVert, ndcFrag, {
    name: 'FloorNdcQuadTest',
    uniforms: { tBackground: { type: 'sampler2D', value: null } },
  });
  assertCleanHlsl(r55.hlslSource, 'FloorNdcQuadTest');
  assert.match(r55.hlslSource, /#if defined\(UNITY_REVERSED_Z\)/);
  assert.match(r55.hlslSource, /"Queue"\s*=\s*"Background\+10"/);
  assert.match(r55.hlslSource, /ZWrite Off/);
  assert.match(r55.hlslSource, /ZTest Always/);
  assert.doesNotMatch(r55.hlslSource, /Name "ShadowCaster"/);
});

test('2-Agent Audit Compiler Fixes: uniform int/uint/ivec/uvec with JS float meta, MultiplyBlending, helper gl_PointCoord & balanced instanced TransformObjectToHClip', () => {
  const vert = `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0) + vec4(0.0, 0.1, 0.0, 0.0);
    }`;
  const frag = `
    uniform int uMode;
    uniform uint uFlags;
    uniform ivec2 uGrid;
    uniform uvec3 uSeed;
    varying vec2 vUv;
    float helperDot() {
      return length(gl_PointCoord - vec2(0.5));
    }
    void main() {
      float d = helperDot();
      float m = float((uMode & 1) + int(uFlags & 1u) + uGrid.x + int(uSeed.z));
      gl_FragColor = vec4(vUv, d + m * 0.01, 1.0);
    }`;
  const res = compile(vert, frag, {
    name: 'AuditFixesShader',
    blending: 'Multiply',
    hasInstancedMatrix: true,
    uniforms: {
      uMode: { type: 'float', value: 3 }, // browser-probe emits JS numbers as float
      uFlags: { type: 'float', value: 5 },
      uGrid: { type: 'vec2', value: [4, 4] },
      uSeed: { type: 'vec3', value: [1, 2, 3] },
    },
  });
  assertCleanHlsl(res.hlslSource, 'AuditFixesShader');
  assert.match(res.hlslSource, /int _uMode;/, 'uniform int must compile as int even when JS meta.type is float');
  assert.match(res.hlslSource, /uint _uFlags;/, 'uniform uint must be declared');
  assert.match(res.hlslSource, /int4 _uGrid;/, 'uniform ivec2 must be declared as int4');
  assert.match(res.hlslSource, /uint4 _uSeed;/, 'uniform uvec3 must be declared as uint4');
  assert.match(res.hlslSource, /Blend DstColor Zero/, 'MultiplyBlending must emit Blend DstColor Zero');
  assert.match(res.hlslSource, /static float2 _t2u_pointCoord;/, 'gl_PointCoord in frag helper must declare static bridge');
  assert.match(res.hlslSource, /_t2u_pointCoord = input\._t2u_pointCoord;/, 'gl_PointCoord in frag helper must assign bridge');
  assert.match(res.hlslSource, /TransformWorldToHClip\(mul\(_t2u_im, float4\([^;]+\)\)\.xyz\)\s*\+\s*float4\(0\.0, 0\.1, 0\.0, 0\.0\)/, 'Compound TransformObjectToHClip expression must keep trailing + float4 outside');
});

test('Display-space materials: raw writes are decoded, taken out of ACES, and blended like three.js', () => {
  const vert = 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
  const frag = 'uniform vec3 uTint; void main() { gl_FragColor = vec4(uTint, 0.5); }';
  const uniforms = { uTint: { type: 'color', value: [0.2, 0.4, 0.6] } };

  const raw = compile(vert, frag, { name: 'RawAces', uniforms, displayReferred: true, untonemapExposure: 1.8 }).hlslSource;
  assert.match(raw, /pow\(max\(c\.rgb, 0\.0\), 2\.2\)/);
  assert.match(raw, /c\.rgb = t2u_untonemap\(c\.rgb, 1\.80000\)/);
  assert.doesNotMatch(raw, /float cover/, 'opaque materials keep their alpha');

  const glass = compile(vert, frag, { name: 'RawGlass', uniforms, transparent: true, displayReferred: true }).hlslSource;
  assert.match(glass, /float cover/);
  assert.doesNotMatch(glass, /t2u_untonemap/);

  const composed = compile(vert, frag, { name: 'Offscreen', uniforms, displayReferred: false, untonemapExposure: 0 }).hlslSource;
  assert.doesNotMatch(composed, /t2u_out/, 'an EffectComposer target is linear and tone mapped later');
});

test('Three.js space: X, clip Y, mat3 uniforms and instanceMatrix of small InstancedMeshes', () => {
  const { hlslSource } = compile(`
      varying vec3 vW;
      void main() {
        vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vW = w.xyz - cameraPosition;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`, `
      varying vec3 vW;
      uniform mat3 uRot;
      void main() { gl_FragColor = vec4(uRot * vW + dFdy(vW), gl_FragCoord.y); }`, { name: 'Space', uniforms: {} });
  const vert = hlslSource.slice(hlslSource.indexOf('Varyings vert('));
  assert.match(vert, /input\.positionOS\.x = -input\.positionOS\.x;/);
  assert.match(vert, /T2U_WorldSpaceCameraPos/);
  assert.match(vert, /T2U_TransformWorldToHClip/);
  assert.match(vert, /output\.positionCS\.y \*= _ProjectionParams\.x;\s*return output;/);
  assert.doesNotMatch(vert, /T2U_MATRIX_M\b/, 'the instance GameObject already carries modelMatrix');
  assert.match(vert, /_t2u_im/);
  assert.match(hlslSource, /float4x4 _uRot;/);
  assert.match(hlslSource, /mul\(\(\(float3x3\)_uRot\), input\.vW\)/);
  assert.match(hlslSource, /t2u_dFdy\(input\.vW\)/);
});

test('sine hashes give one value per cell, other sines are left alone', () => {
  const { hlslSource } = compile('void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }', `
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      void main() { gl_FragColor = vec4(hash(gl_FragCoord.xy), fract(sin(gl_FragCoord.x) * 2.0), sin(gl_FragCoord.y), 1.0); }`, { name: 'Hash', uniforms: {} });
  assert.match(hlslSource, /frac\(t2u_steadySin\(dot\(/);
  assert.match(hlslSource, /float2 t2u_steadySin\(float2 x\) \{ precise float2/);
  assert.equal(hlslSource.match(/t2u_steadySin\(/g).length, 5, 'four overloads and one call');
});

test('materials without fog are marked for T2UDisplayFog, foggy ones are not', () => {
  const vert = 'void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
  const shader = (meta, frag = 'void main(){ gl_FragColor = vec4(1.0); }') => compile(vert, frag, { depthWrite: true, sceneFog: true, ...meta }).hlslSource;
  assert.match(shader({}), /Stencil \{ Ref 1 WriteMask 1 Comp Always Pass Replace \}/);
  assert.match(shader({}), /"Queue" = "AlphaTest\+20"/);
  assert.doesNotMatch(shader({ fog: true }, 'void main(){ gl_FragColor = vec4(1.0);\n#include <fog_fragment>\n}'), /Stencil/);
  assert.doesNotMatch(shader({ transparent: true }), /Stencil/);
  assert.doesNotMatch(shader({ sceneFog: false }), /Stencil/);
});

test('only the #if branches the page compiles are kept', () => {
  const src = '#ifdef FOLDED\nfloat a;\n#elif defined(USE_COLOR_ALPHA)\nfloat b;\n#else\nfloat c;\n#endif\n#if TAPS > 4\nfloat d;\n#endif\n';
  assert.match(resolveBranches(src, { FOLDED: 1, TAPS: 8 }), /float a;[\s\S]*float d;/);
  assert.doesNotMatch(resolveBranches(src, { FOLDED: 1, TAPS: 8 }), /float [bc];/);
  const off = resolveBranches(src, { FOLDED: false, USE_COLOR_ALPHA: false, TAPS: 2 });
  assert.match(off, /float c;/);
  assert.doesNotMatch(off, /float [abd];/);
});

test('an attribute the geometry lacks reads as the material\'s default', () => {
  const out = fixMissingAttributes('attribute vec4 bay, coat; attribute vec2 shine;', { coat: { type: 'vec4', value: [1, 1, 1, 0] } });
  assert.match(out, /attribute vec4 bay;/);
  assert.match(out, /const vec4 coat=vec4\(1\.0,1\.0,1\.0,0\.0\);/);
  assert.match(out, /attribute vec2 shine;/);
});

test('a shader that reads bones itself finds them at rest', () => {
  const { hlslSource } = compile('#include <skinning_pars_vertex>\nvoid main() {\n#include <skinbase_vertex>\nvec3 p = mat3(boneMatX) * position;\ngl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }',
    'void main() { gl_FragColor = vec4(1.0); }');
  assert.match(hlslSource, /boneMatX\s*=\s*t2u_mat4\(1\.0\)/);
});
