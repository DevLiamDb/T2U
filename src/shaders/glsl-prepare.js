/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
import { applyTypedGlslPass } from './glsl-typed-pass.js';

// Helpers from the three.js <common> and <packing> chunks (MIT, see CREDITS.md).
// Only the ones a shader calls are injected, so nothing collides with URP's own library.
const CHUNK_LIBRARY = new Map(Object.entries({
  PI: '#define PI 3.141592653589793',
  PI2: '#define PI2 6.283185307179586',
  PI_HALF: '#define PI_HALF 1.5707963267948966',
  RECIPROCAL_PI: '#define RECIPROCAL_PI 0.3183098861837907',
  RECIPROCAL_PI2: '#define RECIPROCAL_PI2 0.15915494309189535',
  EPSILON: '#define EPSILON 1e-6',
  whiteComplement: '#define whiteComplement( a ) ( 1.0 - saturate( a ) )',
  pow2: 'float pow2( float x ) { return x*x; }\nvec3 pow2( vec3 x ) { return x*x; }',
  pow3: 'float pow3( float x ) { return x*x*x; }',
  pow4: 'float pow4( float x ) { float x2 = x*x; return x2*x2; }',
  max3: 'float max3( vec3 v ) { return max( max( v.x, v.y ), v.z ); }',
  average: 'float average( vec3 v ) { return dot( v, vec3( 0.3333333 ) ); }',
  rand: 'float rand( vec2 uv ) { float dt = dot( uv.xy, vec2( 12.9898, 78.233 ) ); float sn = mod( dt, 3.141592653589793 ); return fract( sin( sn ) * 43758.5453 ); }',
  precisionSafeLength: 'float precisionSafeLength( vec3 v ) { float maxComponent = max3( abs( v ) ); return length( v / maxComponent ) * maxComponent; }',
  transformDirection: 'vec3 transformDirection( vec3 dir, mat4 m ) { return normalize( ( m * vec4( dir, 0.0 ) ).xyz ); }',
  transposeMat3: 'mat3 transposeMat3( mat3 m ) { return transpose( m ); }',
  isPerspectiveMatrix: 'bool isPerspectiveMatrix( mat4 m ) { return m[ 2 ][ 3 ] == - 1.0; }',
  equirectUv: 'vec2 equirectUv( vec3 dir ) { float u = atan( dir.z, dir.x ) * 0.15915494309189535 + 0.5; float v = asin( clamp( dir.y, - 1.0, 1.0 ) ) * 0.3183098861837907 + 0.5; return vec2( u, v ); }',
  BRDF_Lambert: 'vec3 BRDF_Lambert( vec3 diffuseColor ) { return 0.3183098861837907 * diffuseColor; }',
  F_Schlick: 'vec3 F_Schlick( vec3 f0, float f90, float dotVH ) { float fresnel = exp2( ( - 5.55473 * dotVH - 6.98316 ) * dotVH ); return f0 * ( 1.0 - fresnel ) + ( f90 * fresnel ); }\nfloat F_Schlick( float f0, float f90, float dotVH ) { float fresnel = exp2( ( - 5.55473 * dotVH - 6.98316 ) * dotVH ); return f0 * ( 1.0 - fresnel ) + ( f90 * fresnel ); }',
  packNormalToRGB: 'vec3 packNormalToRGB( vec3 n ) { return normalize( n ) * 0.5 + 0.5; }',
  unpackRGBToNormal: 'vec3 unpackRGBToNormal( vec3 rgb ) { return 2.0 * rgb.xyz - 1.0; }',
  packDepthToRGBA: `vec4 packDepthToRGBA( float v ) {
  if( v <= 0.0 ) return vec4( 0.0, 0.0, 0.0, 0.0 );
  if( v >= 1.0 ) return vec4( 1.0, 1.0, 1.0, 1.0 );
  float vuf;
  float af = modf( v * 16777216.0, vuf );
  float bf = modf( vuf / 256.0, vuf );
  float gf = modf( vuf / 256.0, vuf );
  return vec4( vuf / 255.0, gf * 256.0 / 255.0, bf * 256.0 / 255.0, af );
}`,
  unpackRGBAToDepth: 'float unpackRGBAToDepth( vec4 v ) { return dot( v, vec4( 255.0 / 256.0, 255.0 / 65536.0, 255.0 / 16777216.0, 1.0 / 16777216.0 ) ); }',
  pack2HalfToRGBA: 'vec4 pack2HalfToRGBA( vec2 v ) { vec4 r = vec4( v.x, fract( v.x * 255.0 ), v.y, fract( v.y * 255.0 ) ); return vec4( r.x - r.y / 255.0, r.y, r.z - r.w / 255.0, r.w ); }',
  unpackRGBATo2Half: 'vec2 unpackRGBATo2Half( vec4 v ) { return vec2( v.x + ( v.y / 255.0 ), v.z + ( v.w / 255.0 ) ); }',
  viewZToOrthographicDepth: 'float viewZToOrthographicDepth( float viewZ, float near, float far ) { return ( viewZ + near ) / ( near - far ); }',
  orthographicDepthToViewZ: 'float orthographicDepthToViewZ( float depth, float near, float far ) { return depth * ( near - far ) - near; }',
  viewZToPerspectiveDepth: 'float viewZToPerspectiveDepth( float viewZ, float near, float far ) { return ( ( near + viewZ ) * far ) / ( ( far - near ) * viewZ ); }',
  perspectiveDepthToViewZ: 'float perspectiveDepthToViewZ( float depth, float near, float far ) { return ( near * far ) / ( ( far - near ) * depth - far ); }',
}));

const LIBRARY_CHUNKS = new Set(['common', 'packing']);
// Expanded in compile-urp.js, or replaced by a URP feature (tonemapping volume, linear output, clip planes)
const HANDLED_CHUNKS = new Set([
  'beginnormal_vertex', 'defaultnormal_vertex', 'begin_vertex', 'project_vertex', 'worldpos_vertex', 'normal_fragment_begin',
  'colorspace_fragment', 'encodings_fragment', 'tonemapping_fragment', 'colorspace_pars_fragment', 'tonemapping_pars_fragment',
  'logdepthbuf_pars_vertex', 'logdepthbuf_vertex', 'logdepthbuf_pars_fragment', 'logdepthbuf_fragment',
  'clipping_planes_pars_vertex', 'clipping_planes_vertex', 'clipping_planes_pars_fragment', 'clipping_planes_fragment',
  'fog_pars_vertex', 'fog_vertex', 'fog_pars_fragment', 'fog_fragment',
  'dithering_pars_fragment', 'dithering_fragment', 'uv_pars_vertex', 'uv_vertex', 'uv_pars_fragment',
]);

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, '');

/** texture2DProj divides the place it reads by its last coordinate; HLSL has no such call. */
function writeOutProjection(src) {
  let n = 0;
  const out = src.replace(/\b(?:texture2DProj|textureProj)\s*\(\s*(\w+)\s*,/g, (_all, tex) => {
    n++;
    return `t2uProjected(${tex},`;
  });
  if (!n) return src;
  // Rewritten call by call: the place may itself hold commas and parentheses
  let done = out;
  for (let at; (at = done.indexOf('t2uProjected(')) >= 0;) {
    const open = at + 't2uProjected('.length;
    let depth = 1, end = open, comma = -1, bias = -1;
    for (; end < done.length; end++) {
      const c = done[end];
      if (c === '(') depth++;
      else if (c === ')' && --depth === 0) break;
      else if (c === ',' && depth === 1) [comma, bias] = comma < 0 ? [end, bias] : [comma, end];
    }
    const place = done.slice(comma + 1, bias < 0 ? end : bias).trim();
    done = `${done.slice(0, at)}texture2D(${done.slice(open, comma)}, t2uFlatten(${place}))${done.slice(end + 1)}`;
  }
  return `vec2 t2uFlatten( vec3 p ) { return p.xy / p.z; }\nvec2 t2uFlatten( vec4 p ) { return p.xy / p.w; }\n${done}`;
}

function definesName(src, name) {
  const n = escapeRe(name);
  return new RegExp(`#\\s*define\\s+${n}\\b|\\bconst\\s+(?:\\w+\\s+)+${n}\\b|\\b(?:float|bool|vec[234]|mat[234])\\s+${n}\\s*\\([^)]*\\)\\s*\\{`).test(src);
}

function injectLibraryChunks(src) {
  const first = /^[ \t]*#\s*include\s+<(?:common|packing)>[^\n]*$/m.exec(src);
  if (!first) return src;
  const clean = stripComments(src);
  const needed = new Set();
  const visit = (text) => {
    for (const [name, def] of CHUNK_LIBRARY) {
      if (needed.has(name) || definesName(clean, name) || !new RegExp(`\\b${name}\\b`).test(text)) continue;
      visit(def.replace(new RegExp(`\\b${name}\\b`, 'g'), ''));
      needed.add(name);
    }
  };
  visit(clean);
  const block = [...needed].map((n) => CHUNK_LIBRARY.get(n)).join('\n');
  return src.slice(0, first.index) + block + src.slice(first.index + first[0].length);
}

/** `uniform Block { vec4 tint; } b;` -> `uniform vec4 tint;`, with `b.tint` -> `tint`. */
function flattenUniformBlocks(src, warn) {
  let out = src;
  const re = /(?:\blayout\s*\([^)]*\)\s*)?\buniform\s+([A-Za-z_]\w*)\s*\{([^{}]*)\}\s*([A-Za-z_]\w*)?\s*;/;
  let m;
  while ((m = re.exec(out)) !== null) {
    const fields = stripComments(m[2]).split(';').map((s) => s.replace(/\blayout\s*\([^)]*\)/, '').trim()).filter(Boolean);
    let rest = out.slice(m.index + m[0].length);
    if (m[3]) rest = rest.replace(new RegExp(`\\b${m[3]}\\s*\\.\\s*`, 'g'), '');
    out = out.slice(0, m.index) + fields.map((f) => `uniform ${f};`).join('\n') + rest;
    warn('UBO_FLATTENED', `uniform block ${m[1]} converted to plain material properties`, 'INFO');
  }
  return out;
}

/** Unity's forward pass writes one target: keep location 0 and turn the others into plain globals. */
function keepFirstRenderTarget(src, warn) {
  let out = src;
  const re = /(?:\blayout\s*\(\s*location\s*=\s*(\d+)\s*\)\s*)?\bout\s+(?:(?:lowp|mediump|highp)\s+)?(vec4)\s+([A-Za-z_]\w*)\s*;/g;
  const outs = [...out.matchAll(re)].map((m) => ({ text: m[0], loc: m[1] === undefined ? 0 : Number(m[1]), name: m[3] }));
  if (outs.length > 1) {
    const main = outs.reduce((a, b) => (b.loc < a.loc ? b : a));
    for (const o of outs) {
      if (o !== main) out = out.replace(o.text, `vec4 ${o.name};`);
    }
    warn('MRT_TARGET_DROPPED', `only render target 0 (${main.name}) is kept; ignored: ${outs.filter((o) => o !== main).map((o) => o.name).join(', ')}`);
  }
  if (/\bgl_FragData\s*\[/.test(out)) {
    const extra = new Set([...out.matchAll(/\bgl_FragData\s*\[\s*([1-9]\d*)\s*\]/g)].map((m) => m[1]));
    out = out.replace(/\bgl_FragData\s*\[\s*0\s*\]/g, 'gl_FragColor').replace(/\bgl_FragData\s*\[\s*([1-9]\d*)\s*\]/g, 't2u_target$1');
    if (extra.size) {
      out = `${[...extra].map((i) => `vec4 t2u_target${i};`).join('\n')}\n${out}`;
      warn('MRT_TARGET_DROPPED', `only gl_FragData[0] is kept; ignored: ${[...extra].join(', ')}`);
    }
  }
  return out;
}

// URP names its functions and structs in PascalCase (Pow4, SafeNormalize, Light...); a shader that
// defines the same name fails with "redefinition" in Unity only, so those names get a prefix.
function prefixPascalCaseNames(src) {
  const clean = stripComments(src);
  const names = new Set([
    ...[...clean.matchAll(/\b[A-Za-z_]\w*\s+([A-Z]\w*)\s*\([^(){};]*\)\s*\{/g)].map((m) => m[1]),
    ...[...clean.matchAll(/\bstruct\s+([A-Z]\w*)\s*\{/g)].map((m) => m[1]),
  ]);
  if (names.size === 0) return src;
  return src.replace(new RegExp(`\\b(?:${[...names].join('|')})\\b`, 'g'), 't2u_$&');
}

export function prepareGlsl(src, stage) {
  const diagnostics = [];
  const warn = (code, detail, severity = 'WARNING') => {
    if (!diagnostics.some((d) => d.code === code && d.detail === detail)) diagnostics.push({ severity, code, detail });
  };

  for (const m of src.matchAll(/^[ \t]*#\s*include\s+<([A-Za-z0-9_]+)>/gm)) {
    if (!LIBRARY_CHUNKS.has(m[1]) && !HANDLED_CHUNKS.has(m[1])) warn('CHUNK_IGNORED', `#include <${m[1]}> has no URP translation and was removed`);
  }
  // Bones are not converted: a shader that reads them itself finds each at rest
  const bones = ['boneMatX', 'boneMatY', 'boneMatZ', 'boneMatW', 'skinMatrix'].filter((n) => new RegExp(`\\b${n}\\b`).test(src));
  const posed = src.replace(/^[ \t]*#\s*include\s+<skinbase_vertex>[^\n]*$/m, (line) => (bones.length ? `mat4 ${bones.map((n) => `${n}=mat4(1.0)`).join(', ')};` : line));
  let out = injectLibraryChunks(posed);
  out = writeOutProjection(flattenUniformBlocks(out, warn));
  if (stage === 'fragment') out = keepFirstRenderTarget(out, warn);

  const typed = applyTypedGlslPass(prefixPascalCaseNames(out));
  for (const w of typed.warnings) warn('PARTIAL_TRANSLATION', w);
  return { code: typed.code, diagnostics };
}
