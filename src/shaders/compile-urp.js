/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
/**
 * Deterministic (0-AI) GLSL (WebGL1/2 Three.js ShaderMaterial / RawShaderMaterial /
 * onBeforeCompile) -> Unity URP ShaderLab / HLSL Compiler (V2).
 *
 * Key V2 capabilities:
 * - Separate vertex/fragment helper scopes with automatic deduplication (no redefinition errors)
 * - Only substitutes vertex attributes/varyings inside `main()`, never clobbering helper parameters
 * - Automatic escaping of HLSL reserved keywords used as GLSL identifiers (line, point, sample, etc.)
 * - `flat` / `noperspective` varying qualifiers -> `nointerpolation` / `noperspective`
 * - Vertex `color` attribute (`COLOR` semantic) + custom attributes (`TEXCOORD1..7`)
 * - Matrix casts (`mat3(m4)` -> `((float3x3)(m4))`) & matrix multiplication (`mul(M, v)`)
 * - `texelFetch` -> `LOAD_TEXTURE2D_LOD`, `atan(y,x)` -> `atan2`, `mod` -> `t2u_mod`, `discard` -> `clip(-1)`
 * - Uniform arrays (`vec4[]`, `vec3[]`, `float[]`, `mat4[]`)
 * - SRP Batcher (`CBUFFER_START(UnityPerMaterial)`), GPU Instancing, and `ShadowCaster` pass for opaque shaders
 */

import { prepareGlsl } from './glsl-prepare.js';
import { fixMissingAttributes, renameLocalAttributes, resolveBranches } from './glsl-branches.js';
import { TYPED_PASS_HLSL } from './glsl-typed-pass.js';

const HLSL_RESERVED_WORDS = [
  'line', 'point', 'sample', 'linear', 'triangle', 'centroid',
  'half', 'half2', 'half3', 'half4', 'matrix', 'vector',
  'pass', 'technique', 'stateblock', 'Buffer', 'Texture',
  'PI', 'TWO_PI', 'HALF_PI', 'INV_PI', 'FLT_EPSILON', 'FLT_MAX', 'FLT_MIN',
];

const MAX_SHADER_SOURCE_BYTES = 1024 * 1024;
const MAX_ARRAY = 1023; // Material.SetVectorArray and the like
const BLEND_WORDS = /^(?:Zero|One|(?:OneMinus)?(?:Src|Dst)(?:Color|Alpha)|SrcAlphaSaturate|Add|Sub|RevSub|Min|Max)$/;
const MAX_REWRITE_DEPTH = 64;
const SAFE_IDENT_RE = /^[A-Za-z_]\w{0,127}$/;
const SAFE_DEFINE_VAL_RE = /^[A-Za-z0-9_.\-+*\/() \t]{1,256}$/;
const STENCIL_COMP_ALLOW = new Set(['Never', 'Less', 'Equal', 'LEqual', 'Greater', 'NotEqual', 'GEqual', 'Always']);
const STENCIL_OP_ALLOW = new Set(['Keep', 'Zero', 'Replace', 'IncrSat', 'DecrSat', 'Invert', 'IncrWrap', 'DecrWrap']);

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const BLOCKED_SHADERLAB_IDENTS_RE = /^(?:ENDHLSL|ENDCG|HLSLPROGRAM|CGPROGRAM|ENDGLSL|GLSLPROGRAM)$/i;

function isSafeIdent(name) {
  return typeof name === 'string'
    && SAFE_IDENT_RE.test(name)
    && name !== '__proto__'
    && name !== 'constructor'
    && name !== 'prototype'
    && !BLOCKED_SHADERLAB_IDENTS_RE.test(name);
}

function sanitizeCommentText(val) {
  return String(val ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[^a-zA-Z0-9_.\- /():]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

function sanitizeShaderName(name) {
  const clean = String(name || 'CustomShader').replace(/[^a-zA-Z0-9_]+/g, '_');
  return BLOCKED_SHADERLAB_IDENTS_RE.test(clean) ? `T2U_${clean}` : clean;
}

function toUnityPropertyName(uniformName) {
  const clean = isSafeIdent(uniformName) ? uniformName : sanitizeShaderName(uniformName);
  return clean.startsWith('_') ? clean : `_${clean}`;
}

function isTimeUniform(name) {
  return /^(u_?time|u_?now|time|iTime|iGlobalTime)$/i.test(name);
}

function isCameraPosUniform(name, glslType) {
  return glslType === 'vec3' && /^(cameraPos|u_?cameraPos|u_?camPos)$/i.test(name);
}

function formatFloat(n) {
  const num = Number(n);
  return Number.isFinite(num) ? Number(num.toFixed(6)).toString() : '0';
}

function escapeHlslIdent(name) {
  return HLSL_RESERVED_WORDS.includes(name) ? `_t2u_${name}` : name;
}

function glslTypeToHlsl(t) {
  switch (t) {
    case 'vec2': return 'float2';
    case 'vec3': return 'float3';
    case 'vec4': return 'float4';
    case 'ivec2': return 'int2';
    case 'ivec3': return 'int3';
    case 'ivec4': return 'int4';
    case 'uvec2': return 'uint2';
    case 'uvec3': return 'uint3';
    case 'uvec4': return 'uint4';
    case 'bvec2': return 'bool2';
    case 'bvec3': return 'bool3';
    case 'bvec4': return 'bool4';
    case 'mat2': return 'float2x2';
    case 'mat3': return 'float3x3';
    case 'mat4': return 'float4x4';
    default: return t;
  }
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

/**
 * Evaluates top-level `#ifdef`/`#ifndef`/`#elif`/`#else`/`#endif` against `defines`
 * so inactive attribute declarations (e.g. `#ifdef PIGMENT_TABLE attribute float pigmentKey;`)
 * don't consume Unity's limited TEXCOORD1..7 vertex input slots.
 */
function filterActivePreprocessorLines(src, defines) {
  const activeDefs = new Set(
    Object.entries(defines || {})
      .filter(([, v]) => v !== false && v !== undefined && v !== null)
      .map(([k]) => k)
  );
  const stack = [];
  const isActive = () => stack.every((f) => f.active);
  const out = [];
  for (const line of src.split('\n')) {
    const trimmed = line.trim();
    const mIfdef = trimmed.match(/^#\s*ifdef\s+([A-Za-z_]\w*)/);
    if (mIfdef) {
      const taken = activeDefs.has(mIfdef[1]);
      stack.push({ active: isActive() && taken, anyTaken: taken });
      continue;
    }
    const mIfndef = trimmed.match(/^#\s*ifndef\s+([A-Za-z_]\w*)/);
    if (mIfndef) {
      const taken = !activeDefs.has(mIfndef[1]);
      stack.push({ active: isActive() && taken, anyTaken: taken });
      continue;
    }
    const mElif = trimmed.match(/^#\s*elif\s+defined\s*\(\s*([A-Za-z_]\w*)\s*\)/);
    if (mElif && stack.length > 0) {
      const parentActive = stack.slice(0, -1).every((f) => f.active);
      const top = stack[stack.length - 1];
      const taken = !top.anyTaken && activeDefs.has(mElif[1]);
      top.active = parentActive && taken;
      if (taken) top.anyTaken = true;
      continue;
    }
    if (/^#\s*else\b/.test(trimmed) && stack.length > 0) {
      const parentActive = stack.slice(0, -1).every((f) => f.active);
      const top = stack[stack.length - 1];
      top.active = parentActive && !top.anyTaken;
      top.anyTaken = true;
      continue;
    }
    if (/^#\s*endif\b/.test(trimmed) && stack.length > 0) {
      stack.pop();
      continue;
    }
    if (/^#\s*if\b/.test(trimmed)) {
      stack.push({ active: isActive(), anyTaken: true });
      continue;
    }
    if (isActive()) out.push(line);
  }
  return out.join('\n');
}

/**
 * Parses custom `attribute` declarations in vertex GLSL (excluding position, normal, uv, color).
 */
function parseCustomAttributes(vertGlsl, defines = null) {
  const clean = filterActivePreprocessorLines(stripComments(vertGlsl), defines);
  const attrs = [];
  const seen = new Set(['position', 'normal', 'uv', 'color']);
  const regex = /\b(?:attribute|(?<=^|\n)[ \t]*(?:layout\s*\([^)]*\)\s*)?in)\s+(?:(?:lowp|mediump|highp)\s+)?(float|vec2|vec3|vec4|int)\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*;/g;
  let m;
  while ((m = regex.exec(clean)) !== null) {
    const glslType = m[1];
    const names = m[2].split(',').map((s) => s.trim()).filter(Boolean);
    for (const name of names) {
      if (isSafeIdent(name) && !seen.has(name)) {
        seen.add(name);
        attrs.push({ glslType, name });
      }
    }
  }
  return attrs;
}

/**
 * Parses `varying` / `out` declarations in vertex GLSL, preserving `flat` / `noperspective`.
 */
function parseVaryings(vertGlsl, defines = null) {
  const clean = filterActivePreprocessorLines(stripComments(vertGlsl), defines);
  const varyings = [];
  const seen = new Set();
  const regex = /\b(?:(flat|smooth|noperspective)\s+)?(?:varying|out)\s+(?:(?:lowp|mediump|highp)\s+)?(float|vec2|vec3|vec4|int|uint|ivec2|ivec3|ivec4|uvec2|uvec3|uvec4)\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*;/g;
  let m;
  while ((m = regex.exec(clean)) !== null) {
    const interp = m[1] || '';
    const glslType = m[2];
    const isIntType = /^(?:int|uint|ivec|uvec)/.test(glslType);
    const names = m[3].split(',').map((s) => s.trim()).filter(Boolean);
    for (const name of names) {
      if (isSafeIdent(name) && !seen.has(name)) {
        seen.add(name);
        varyings.push({ glslType, name, flat: interp === 'flat' || isIntType, noperspective: interp === 'noperspective' && !isIntType });
      }
    }
  }
  return varyings;
}

/**
 * Parses `uniform` declarations anywhere in GLSL (including arrays and multi-per-line).
 */
function parseDeclaredUniforms(glsl, defines = null) {
  const clean = filterActivePreprocessorLines(stripComments(glsl), defines);
  const result = new Map();
  const regex = /\buniform\s+(?:(?:lowp|mediump|highp)\s+)?(float|int|uint|bool|vec2|vec3|vec4|ivec2|ivec3|ivec4|uvec2|uvec3|uvec4|mat2|mat3|mat4|sampler2DArray|sampler3D|samplerCube|sampler2D|usampler2D|isampler2D|sampler2DShadow)\s+([A-Za-z_]\w*(?:\s*\[\s*\d+\s*\])?(?:\s*,\s*[A-Za-z_]\w*(?:\s*\[\s*\d+\s*\])?)*)\s*;/g;
  let m;
  while ((m = regex.exec(clean)) !== null) {
    const glslType = m[1];
    const entries = m[2].split(',').map((s) => s.trim()).filter(Boolean);
    for (const entry of entries) {
      const arrMatch = entry.match(/^([A-Za-z_]\w*)\s*\[\s*(\d+)\s*\]$/);
      if (arrMatch && isSafeIdent(arrMatch[1])) {
        result.set(arrMatch[1], { glslType, arraySize: Number(arrMatch[2]) });
      } else if (isSafeIdent(entry)) {
        result.set(entry, { glslType, arraySize: null });
      }
    }
  }
  return result;
}

/**
 * Strips top-level GLSL `uniform`, `varying`, `attribute`, `precision`, `#version` statements
 * (including leading `flat`/`smooth`/`noperspective`) and splits helper code from `void main()`.
 */
function splitGlslSections(glsl) {
  // ZD #54: Expand standard Three.js ShaderChunk #includes used inside custom ShaderMaterials
  // (e.g. Matcap / PBR-extending shaders) using a safe Map (immune to Object.prototype lookups).
  const THREE_CHUNK_EXPANSIONS = new Map([
    ['beginnormal_vertex', 'vec3 objectNormal = vec3( normal );'],
    ['defaultnormal_vertex', 'vec3 transformedNormal = normalMatrix * objectNormal;'],
    ['begin_vertex', 'vec3 transformed = vec3( position );'],
    ['project_vertex', 'vec4 mvPosition = vec4( transformed, 1.0 ); mvPosition = modelViewMatrix * mvPosition; gl_Position = projectionMatrix * mvPosition;'],
    ['worldpos_vertex', 'vec4 worldPosition = modelMatrix * vec4( transformed, 1.0 );'],
    ['normal_fragment_begin', 'vec3 normal = normalize( vNormal );'],
  ]);
  let pre = glsl
    .replace(/\\\r?\n/g, '')
    .replace(/^\s*#version[^\n]*\n?/gm, '')
    .replace(/^\s*#\s*include\s+<([A-Za-z0-9_]+)>(?:\s*(?:\/\/[^\n]*)?)$/gm, (_, name) => THREE_CHUNK_EXPANSIONS.get(name) || '')
    .replace(/^\s*#\s*include\b[^\n]*$/gm, '')
    .replace(/#(?:\s|\/\*[\s\S]*?\*\/)*include\w*[^\n*]*/g, '')
    .replace(/^\s*#\s*pragma\b[^\n]*$/gm, '')
    .replace(/\b(?:ENDHLSL|ENDCG|HLSLPROGRAM|CGPROGRAM|ENDGLSL|GLSLPROGRAM)\b/gi, '/*blocked*/')
    .replace(/\bprecision\s+(?:lowp|mediump|highp)\s+\w+\s*;/g, '')
    .replace(/\b(?:(?:flat|smooth|noperspective)\s+)?(?:uniform|varying|attribute)\s+(?:(?:lowp|mediump|highp)\s+)?[A-Za-z_]\w*\s+[^;]+;/g, '')
    .replace(/\b(?:layout\s*\([^)]*\)\s*)?(?:(?:flat|smooth|noperspective)\s+)?(?:in|out)\s+(?:(?:lowp|mediump|highp)\s+)?(?:float|int|uint|bool|vec[234]|ivec[234]|uvec[234]|mat[234])\s+[A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*\s*;/g, '');

  // Support GLSL wrapper pattern: `#define main nearElevation ... void main() { ... } ... #undef main ... void main() { ... }`
  let hasMainAlias = false;
  const aliasMatch = pre.match(/^\s*#\s*define\s+main\s+([A-Za-z_]\w*)\b/m);
  if (aliasMatch) {
    const aliasName = aliasMatch[1];
    const undefRe = /^\s*#\s*undef\s+main\b/m;
    const undefMatch = undefRe.exec(pre);
    if (undefMatch && undefMatch.index > aliasMatch.index) {
      hasMainAlias = true;
      const before = pre.slice(0, aliasMatch.index);
      const mid = pre
        .slice(aliasMatch.index + aliasMatch[0].length, undefMatch.index)
        .replace(/\bvoid\s+main\s*\(\s*(?:void)?\s*\)/, `void ${aliasName}()`);
      const after = pre.slice(undefMatch.index + undefMatch[0].length);
      pre = before + mid + after;
    }
  }

  const cleaned = pre;
  const mainMatch = cleaned.match(/void\s+main\s*\(\s*(?:void)?\s*\)\s*\{/);
  if (!mainMatch) {
    return { helpers: cleaned.trim(), mainBody: '', hasMainAlias };
  }

  const startIdx = mainMatch.index;
  const openBraceIdx = startIdx + mainMatch[0].length - 1;
  let depth = 0;
  let closeBraceIdx = -1;
  for (let i = openBraceIdx; i < cleaned.length; i++) {
    // Skip // and /* */ comments so unmatched braces in comments never truncate main()
    if (cleaned[i] === '/' && cleaned[i + 1] === '/') {
      while (i < cleaned.length && cleaned[i] !== '\n') i++;
      continue;
    }
    if (cleaned[i] === '/' && cleaned[i + 1] === '*') {
      i += 2;
      while (i < cleaned.length && !(cleaned[i] === '*' && cleaned[i + 1] === '/')) i++;
      i++;
      continue;
    }
    if (cleaned[i] === '{') depth++;
    else if (cleaned[i] === '}') {
      depth--;
      if (depth === 0) {
        closeBraceIdx = i;
        break;
      }
    }
  }

  const helpers = closeBraceIdx > openBraceIdx
    ? (cleaned.slice(0, startIdx) + '\n' + cleaned.slice(closeBraceIdx + 1)).trim()
    : cleaned.slice(0, startIdx).trim();
  const mainBody = closeBraceIdx > openBraceIdx
    ? cleaned.slice(openBraceIdx + 1, closeBraceIdx).trim()
    : cleaned.slice(openBraceIdx + 1).trim();

  return { helpers, mainBody, hasMainAlias };
}

/**
 * Extracts top-level C/HLSL declarations (functions, consts, structs, #defines) from a helpers block
 * and deduplicates functions shared between vertex and fragment stages so HLSL never hits
 * `redefinition of 'foo'`.
 */
function mergeHelperBlocks(vertHelpers, fragHelpers) {
  const structNames = new Set([...`${vertHelpers}\n${fragHelpers}`.matchAll(/\bstruct\s+([A-Za-z_]\w*)/g)].map((m) => m[1]));
  const extractItems = (src) => {
    const items = [];
    let i = 0;
    const len = src.length;
    while (i < len) {
      while (i < len && /\s/.test(src[i])) i++;
      if (i >= len) break;

      if (src[i] === '/' && src[i + 1] === '/') {
        const nl = src.indexOf('\n', i);
        i = nl === -1 ? len : nl + 1;
        continue;
      }
      if (src[i] === '/' && src[i + 1] === '*') {
        const end = src.indexOf('*/', i + 2);
        i = end === -1 ? len : end + 2;
        continue;
      }
      if (src[i] === '#') {
        const nl = src.indexOf('\n', i);
        const line = src.slice(i, nl === -1 ? len : nl).trim();
        // NEVER deduplicate preprocessor directives (#if/#ifdef/#else/#endif/#define/#undef)
        // because shaders like Swingverse legitimately do `#define air inlandAir ... #undef air ... #define air spanAir`!
        if (/^#\s*(?:if|ifdef|ifndef|elif|else|endif)\b/.test(line)) {
          items.push({ key: null, ppFlow: line, text: line });
        } else {
          items.push({ key: null, text: line });
        }
        i = nl === -1 ? len : nl + 1;
        continue;
      }

      const start = i;
      let depth = 0;
      let sawBrace = false;
      while (i < len) {
        const ch = src[i];
        if (ch === '{') {
          depth++;
          sawBrace = true;
        } else if (ch === '}') {
          depth--;
          if (sawBrace && depth === 0) {
            i++;
            if (src[i] === ';') i++;
            break;
          }
        } else if (ch === ';' && depth === 0) {
          i++;
          break;
        }
        i++;
      }

      const text = src.slice(start, i).trim();
      if (!text) continue;

      const fnMatch = text.match(/^(?:[A-Za-z_]\w*\s+)+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*\{/);
      if (fnMatch) {
        const paramTypes = fnMatch[2]
          .split(',')
          .map((p) => p.trim().split(/\s+/).slice(0, -1).join(' '))
          .join(',');
        items.push({ key: `fn:${fnMatch[1]}(${paramTypes})`, text });
      } else {
        let fixedText = text;
        // ZD #47: In HLSL (DX12), top-level `const` or initialized globals WITHOUT `static`
        // go into the `$Globals` cbuffer (initialized to 0 by Unity -> NaN/black sky!) or fail
        // to compile when initialized with `transpose(...)`. Pre-transpose literal matrices and
        // emit `static` on all non-struct top-level variable declarations!
        if (!/^struct\b/.test(fixedText) && !/^static\b/.test(fixedText)) {
          fixedText = fixedText.replace(
            /\btranspose\s*\(\s*float([234])x\1\s*\(([^()]+)\)\s*\)/g,
            (full, dimStr, argsRaw) => {
              const dim = Number(dimStr);
              const vals = argsRaw.split(',').map((s) => s.trim());
              if (vals.length !== dim * dim) return full;
              const transposed = [];
              for (let r = 0; r < dim; r++) {
                for (let c = 0; c < dim; c++) {
                  transposed.push(vals[c * dim + r]);
                }
              }
              return `float${dim}x${dim}(${transposed.join(', ')})`;
            }
          );
          if (/^(?:const\s+)?(?:float|half|int|uint|bool)(?:[234]|(?:[234]x[234]))?\s+[A-Za-z_]\w*/.test(fixedText)) {
            fixedText = `static ${fixedText}`;
          }
        }
        const structMatch = fixedText.match(/^struct\s+([A-Za-z_]\w*)/);
        const globalOfStruct = fixedText.match(/^(?:const\s+)?([A-Za-z_]\w*)\s+[A-Za-z_]\w*\s*(?:=|\[|;|,)/);
        if (globalOfStruct && structNames.has(globalOfStruct[1])) fixedText = `static ${fixedText}`;
        const constMatch = fixedText.match(/\b([A-Za-z_]\w*)\s*(?:=|\[|;)/);
        items.push({ key: structMatch ? `struct:${structMatch[1]}` : `decl:${constMatch ? constMatch[1] : fixedText}`, text: fixedText });
      }
    }
    return items;
  };

  const sameText = (text) => text.replace(/\s+/g, '');
  const namesOf = (item) => {
    const [, kind, name] = /^(fn|struct|decl):(\w+)/.exec(item.key) ?? [];
    if (kind !== 'decl') return name ? [name] : [];
    const type = /^(?:(?:static|const)\s+)*\w+\s+/.exec(item.text);
    return type ? splitTopLevelArgs(item.text.slice(type[0].length)).map((d) => /^\w+/.exec(d)?.[0]).filter(Boolean) : [name];
  };
  const list = (raw) => {
    let depth = 0;
    return extractItems(raw || '').map((item) => {
      if (item.ppFlow) {
        if (/^#\s*(?:if|ifdef|ifndef)\b/.test(item.ppFlow)) depth++;
        else if (/^#\s*endif\b/.test(item.ppFlow)) depth = Math.max(0, depth - 1);
      }
      return { ...item, shared: !item.ppFlow && depth === 0 && Boolean(item.key) };
    });
  };
  const vertItems = list(vertHelpers);
  const fragItems = list(fragHelpers);
  const vertTexts = new Map();
  for (const item of vertItems) if (item.shared) vertTexts.set(item.key, [...(vertTexts.get(item.key) ?? []), sameText(item.text)]);

  // GLSL compiles each stage apart: a name may mean one thing in the vertex shader and another in the fragment shader
  const own = new Set();
  for (const item of fragItems) {
    if (item.shared && vertTexts.has(item.key) && !vertTexts.get(item.key).includes(sameText(item.text))) for (const n of namesOf(item)) own.add(n);
  }
  for (let before = -1; before !== own.size;) {
    before = own.size;
    const mentions = own.size ? new RegExp(`\\b(?:${[...own].join('|')})\\b`) : null;
    for (const item of fragItems) if (mentions && item.shared && vertTexts.has(item.key) && mentions.test(item.text)) for (const n of namesOf(item)) own.add(n);
  }
  const fragRenames = new Map([...own].map((n) => [n, `t2uFrag_${n}`]));
  // NEVER delete a second definition inside the same stage (e.g. `#define air inlandAir; vec3 air()... #undef air; vec3 air()...`)
  const fragOnly = fragItems.filter((item) => !item.shared || !vertTexts.has(item.key) || namesOf(item).some((n) => own.has(n)));
  return {
    vertHelpersText: vertItems.map((item) => item.text).join('\n'),
    fragOnlyHelpersText: renameWords(fragOnly.map((item) => item.text).join('\n'), fragRenames),
    fragRenames,
  };
}

function renameWords(code, names) {
  return names.size ? code.replace(new RegExp(`(?<![.\\w])(?:${[...names.keys()].join('|')})\\b`, 'g'), (n) => names.get(n)) : code;
}

function splitTopLevelArgs(argStr) {
  const args = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < argStr.length; i++) {
    const ch = argStr[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      args.push(argStr.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = argStr.slice(start).trim();
  if (tail) args.push(tail);
  return args;
}

function rewriteCalls(src, fnPattern, replacer, depth = 0) {
  if (depth >= MAX_REWRITE_DEPTH) return src;
  let out = '';
  let i = 0;
  const regex = new RegExp(`\\b(${fnPattern})\\s*\\(`, 'g');

  while (i < src.length) {
    regex.lastIndex = i;
    const m = regex.exec(src);
    if (!m) {
      out += src.slice(i);
      break;
    }

    const matchStart = m.index;
    const fnName = m[1];
    const openParen = matchStart + m[0].length - 1;

    let pDepth = 0;
    let closeParen = -1;
    for (let j = openParen; j < src.length; j++) {
      if (src[j] === '(') pDepth++;
      else if (src[j] === ')') {
        pDepth--;
        if (pDepth === 0) {
          closeParen = j;
          break;
        }
      }
    }

    if (closeParen === -1) {
      out += src.slice(i);
      break;
    }

    out += src.slice(i, matchStart);
    const innerRaw = src.slice(openParen + 1, closeParen);
    const innerRewritten = rewriteCalls(innerRaw, fnPattern, replacer, depth + 1);
    const args = splitTopLevelArgs(innerRewritten);
    out += replacer(fnName, args, innerRewritten);
    i = closeParen + 1;
  }

  return out;
}

/**
 * Rewrites GLSL matrix * expr (`M * v` or `M1 * M2`) into HLSL `mul(M, expr)`.
 * Handles balanced parenthesized RHS like `pv * float4(pos, 1.0)` and `((float3x3)(M)) * n`.
 */
function rewriteMatrixMultiplies(code, matrixExprs, matrixFuncs = []) {
  let out = code;
  const matNames = new Set(matrixExprs);
  const matFuncSet = new Set(matrixFuncs);

  // Also collect local matrix variables declared in this code block (exclude function declarations with `(`)
  for (const m of out.matchAll(/\b(?:float2x2|float3x3|float4x4)\s+([A-Za-z_]\w*)(?!\s*\()/g)) {
    matNames.add(m[1]);
  }
  // Collect matrix-returning functions declared in this code block (e.g. `float2x2 rot2(float a)`)
  for (const m of out.matchAll(/\b(?:float2x2|float3x3|float4x4)\s+([A-Za-z_]\w*)\s*\(/g)) {
    matFuncSet.add(m[1]);
  }

  // Rewrite GLSL matrix compound assignment `m *= matExpr;` -> `m = mul(m, matExpr);`
  // (In HLSL `*=` on matrices is component-wise, NOT matrix multiplication!)
  if (matNames.size > 0) {
    const matUnionAssign = Array.from(matNames).map((n) => `(?<!\\.)\\b${n}\\b`).join('|');
    out = out.replace(
      new RegExp(`(${matUnionAssign})\\s*\\*=\\s*([^;]+);`, 'g'),
      (full, lhs, rhs) => {
        const trimRhs = rhs.trim();
        if (/^[\d.\s+-]+$/.test(trimRhs)) return full;
        return `${lhs} = mul(${lhs}, ${trimRhs});`;
      }
    );
  }
  // Rewrite `vec *= rot2(...);` (Shadertoy idiom: multiplying a vector in-place by a matrix-returning function or matrix var)
  if (matFuncSet.size > 0) {
    const fnUnion = Array.from(matFuncSet).map((n) => `\\b${escapeRegExp(n)}\\b`).join('|');
    out = out.replace(
      new RegExp(`([A-Za-z_]\\w*(?:\\.[xyzwrgba]{2,4})?)\\s*\\*=\\s*((?:${fnUnion})\\s*\\([^;]+\\))\\s*;`, 'g'),
      '$1 = mul($1, $2);'
    );
  }

  const patterns = [
    ...Array.from(matNames).map((n) => `(?<!\\.)\\b${escapeRegExp(n)}\\b`),
    '\\(\\(float[234]x[234]\\)\\([^()]+\\)\\)',
    '\\bfloat[234]x[234]\\([^()]+\\)',
    '\\bmul\\(\\s*UNITY_MATRIX_\\w+\\s*,\\s*UNITY_MATRIX_\\w+\\s*\\)',
  ];
  const lhsRe = new RegExp(`(${patterns.join('|')})\\s*\\*\\s*`, 'g');

  // Also handle `float2x2(...) * rhs`, `transpose(float2x2(...)) * rhs`, AND `rot2(...) * rhs` with nested parens!
  out = rewriteMatrixCtorMultiplies(out, Array.from(matFuncSet));

  // Also handle right-side matrix multiply `vecExpr * ((float3x3)(M))` -> `mul(vecExpr, ((float3x3)(M)))`
  // Keep `[^;=\n()]+` so a single `floatN(...)` constructor never greedily swallows an outer `* (` expression (ZD #52).
  out = out.replace(
    /(float[234]\s*\([^;=\n()]+\))\s*\*\s*(\(\(float[234]x[234]\)\([^()]+\)\))/g,
    'mul($1, $2)'
  );

  // Also handle right-side matrix multiply `floatN(...) * matVar`, `(expr) * matVar`, or `vec * matVar` -> `mul(lhs, matVar)`
  if (matNames.size > 0) {
    const matUnion = Array.from(matNames).map((n) => `\\b${escapeRegExp(n)}\\b`).join('|');
    // Rewrite GLSL `vec *= matVar;` -> `vec = mul(vec, matVar);`
    out = out.replace(
      new RegExp(`([A-Za-z_]\\w*(?:\\.[xyzwrgba]{2,4})*)\\s*\\*=\\s*(${matUnion})\\s*;`, 'g'),
      '$1 = mul($1, $2);'
    );
    out = out.replace(
      new RegExp(`((?:float[234]|half[234]|vec[234])\\s*\\([^;\\n()]+\\)|(?<![A-Za-z0-9_])\\([^;\\n()]+\\)|(?<!\\.)\\b[A-Za-z_]\\w*(?:\\.[xyzwrgba]{2,4})*)\\s*\\*\\s*(${matUnion})(?!\\s*[\\[.])`, 'g'),
      (full, lhs, matName) => {
        // Avoid turning scalar member access like `v.x * m` into invalid `mul(v, m)` or `v.mul(x, m)`
        if (/^\s*[A-Za-z_]\w*$/.test(lhs) && new RegExp(`\\b(?:float|half|int|uint)\\s+${escapeRegExp(lhs.trim())}\\b`).test(out)) {
          return full;
        }
        return `mul(${lhs}, ${matName})`;
      }
    );
  }

  // Apply up to 3 passes to handle chained `A * B * C`
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    let result = '';
    let i = 0;
    while (i < out.length) {
      lhsRe.lastIndex = i;
      const m = lhsRe.exec(out);
      if (!m) {
        result += out.slice(i);
        break;
      }
      const matchStart = m.index;
      const lhs = m[1];
      let j = matchStart + m[0].length;

      // Parse one primary RHS expression (optional unary +/-, identifier, member chain, or function/constructor call)
      const rhsStart = j;
      if (out[j] === '-' || out[j] === '+') {
        j++;
        while (j < out.length && /\s/.test(out[j])) j++;
      }
      if (out[j] === '(') {
        let d = 0;
        while (j < out.length) {
          if (out[j] === '(') d++;
          else if (out[j] === ')') {
            d--;
            if (d === 0) { j++; break; }
          }
          j++;
        }
      } else {
        while (j < out.length && /[A-Za-z0-9_.]/.test(out[j])) j++;
        if (out[j] === '(') {
          let d = 0;
          while (j < out.length) {
            if (out[j] === '(') d++;
            else if (out[j] === ')') {
              d--;
              if (d === 0) { j++; break; }
            }
            j++;
          }
        }
        // Optional trailing swizzle or array subscript e.g. `.xyz` or `[i]`
        while (j < out.length && (out[j] === '.' || out[j] === '[')) {
          if (out[j] === '.') {
            j++;
            while (j < out.length && /[A-Za-z0-9_]/.test(out[j])) j++;
          } else {
            let d = 0;
            while (j < out.length) {
              if (out[j] === '[') d++;
              else if (out[j] === ']') { d--; if (d === 0) { j++; break; } }
              j++;
            }
          }
        }
      }

      const rhs = out.slice(rhsStart, j).trim();
      if (!rhs || /^[\d.]+$/.test(rhs)) {
        // Scalar multiplication `M * 0.5` is valid as-is in HLSL
        result += out.slice(i, matchStart + m[0].length);
        i = matchStart + m[0].length;
        continue;
      }

      result += out.slice(i, matchStart) + `mul(${lhs}, ${rhs})`;
      i = j;
      changed = true;
    }
    out = result;
    const folded = rewriteChainedMulProduct(out, matNames);
    if (folded !== out) {
      out = folded;
      changed = true;
    }
    if (!changed) break;
  }

  // ZD #52: After left-side matrix products fold into `mul(M1, M2)`, rewrite right-side vector*matrix products
  // such as `float3(0.0, 1.0, 0.0) * (mul(((float3x3)(UNITY_MATRIX_M)), ((float3x3)(_t2u_im))))`
  // or `float3(...) * (((float3x3)(_t2u_im)))` into valid 2-argument HLSL `mul(vec, mat)`.
  out = out.replace(
    /(float[234]\s*\([^;=\n()]+\))\s*\*\s*\(?\s*(mul\s*\(\s*\(\(float[234]x[234]\)\([^()]+\)\)\s*,\s*\(\(float[234]x[234]\)\([^()]+\)\)\s*\)|\(\(float[234]x[234]\)\([^()]+\)\))\s*\)?/g,
    'mul($1, $2)'
  );
  return out;
}

/**
 * Rewrites `mul(matA, matB) * rhs` (when both arguments of `mul` are matrices) into `mul(mul(matA, matB), rhs)`.
 */
function rewriteChainedMulProduct(code, matNames) {
  const isMatrixExpr = (expr) => {
    const t = expr.trim();
    if (/^\bmul\s*\(/.test(t)) return true;
    if (/float[234]x[234]/.test(t)) return true;
    for (const mn of matNames) {
      if (t === mn) return true;
    }
    return false;
  };
  let out = '';
  let i = 0;
  const re = /\bmul\s*\(/g;
  while (i < code.length) {
    re.lastIndex = i;
    const m = re.exec(code);
    if (!m) {
      out += code.slice(i);
      break;
    }
    const start = m.index;
    let j = start + m[0].length - 1;
    let d = 0;
    while (j < code.length) {
      if (code[j] === '(') d++;
      else if (code[j] === ')') {
        d--;
        if (d === 0) { j++; break; }
      }
      j++;
    }
    const inner = code.slice(start + m[0].length, j - 1);
    const args = splitTopLevelArgs(inner);
    let k = j;
    while (k < code.length && /\s/.test(code[k])) k++;
    if (args.length === 2 && (isMatrixExpr(args[0]) || isMatrixExpr(args[1])) && code[k] === '*' && code[k + 1] !== '=') {
      k++;
      while (k < code.length && /\s/.test(code[k])) k++;
      const rhsStart = k;
      if (code[k] === '(') {
        let rd = 0;
        while (k < code.length) {
          if (code[k] === '(') rd++;
          else if (code[k] === ')') {
            rd--;
            if (rd === 0) { k++; break; }
          }
          k++;
        }
      } else {
        while (k < code.length && /[A-Za-z0-9_.]/.test(code[k])) k++;
        if (code[k] === '(') {
          let rd = 0;
          while (k < code.length) {
            if (code[k] === '(') rd++;
            else if (code[k] === ')') {
              rd--;
              if (rd === 0) { k++; break; }
            }
            k++;
          }
        }
        while (k < code.length && /[A-Za-z0-9_.]/.test(code[k])) k++;
      }
      const rhs = code.slice(rhsStart, k).trim();
      const bothMat = isMatrixExpr(args[0]) && isMatrixExpr(args[1]);
      if (rhs && !/^[\d.]+$/.test(rhs) && (bothMat || isMatrixExpr(rhs))) {
        out += code.slice(i, start) + `mul(${code.slice(start, j)}, ${rhs})`;
        i = k;
        continue;
      }
    }
    out += code.slice(i, start + m[0].length);
    i = start + m[0].length;
  }
  return out;
}

function renameShadowingLocals(code, uniformRenameMap) {
  let out = code;
  for (const origName of uniformRenameMap.keys()) {
    const declRe = new RegExp(`\\b(?:float[234]?|int[234]?|uint[234]?|half[234]?|bool[234]?)\\s+(${origName})\\b(?=\\s*[=;,)])`, 'g');
    let searchFrom = 0;
    while (true) {
      declRe.lastIndex = searchFrom;
      const m = declRe.exec(out);
      if (!m) break;
      const declStart = m.index;
      // Check if this declaration is a function parameter (inside `(...)` immediately followed by `{`)
      let isParam = false;
      let pDepth = 0;
      for (let back = declStart - 1; back >= 0; back--) {
        if (out[back] === ')') pDepth++;
        else if (out[back] === '(') {
          if (pDepth === 0) { isParam = true; break; }
          pDepth--;
        } else if (out[back] === ';' || out[back] === '{' || out[back] === '}') {
          break;
        }
      }
      // Find the closing `}` of the enclosing function/block scope (never leak past it!)
      let depth = 0;
      let startedBody = !isParam;
      let endIdx = out.length;
      for (let j = declStart; j < out.length; j++) {
        if (out[j] === '{') {
          depth++;
          startedBody = true;
        } else if (out[j] === '}') {
          if (!startedBody) { endIdx = j; break; }
          if (depth === 0) { endIdx = j; break; }
          depth--;
          if (isParam && depth === 0) { endIdx = j + 1; break; }
        } else if (!startedBody && out[j] === ';') {
          // Prototype declaration without body
          endIdx = j;
          break;
        }
      }
      const before = out.slice(0, declStart);
      const scope = out.slice(declStart, endIdx).replace(new RegExp(`(?<!\\.)\\b${origName}\\b`, 'g'), `_t2u_loc_${origName}`);
      const after = out.slice(endIdx);
      out = before + scope + after;
      searchFrom = before.length + scope.length;
    }
  }
  return out;
}

function rewriteMatrixCtorMultiplies(code, matrixFuncs = []) {
  let out = '';
  let i = 0;
  const fnPart = matrixFuncs.length > 0 ? `|(?:${matrixFuncs.join('|')})\\s*\\(` : '';
  const re = new RegExp(`\\b(?:(?:transpose\\s*\\(\\s*)?float[234]x[234]\\s*\\(${fnPart})`, 'g');
  while (i < code.length) {
    re.lastIndex = i;
    const m = re.exec(code);
    if (!m) { out += code.slice(i); break; }
    const start = m.index;
    const openOffset = m[0].indexOf('(');
    let j = start + openOffset;
    let d = 0;
    while (j < code.length) {
      if (code[j] === '(') d++;
      else if (code[j] === ')') { d--; if (d === 0) { j++; break; } }
      j++;
    }
    const lhs = code.slice(start, j);
    let k = j;
    while (k < code.length && /\s/.test(code[k])) k++;
    if (code[k] !== '*') {
      out += code.slice(i, j);
      i = j;
      continue;
    }
    k++;
    while (k < code.length && /\s/.test(code[k])) k++;
    const rhsStart = k;
    if (code[k] === '(') {
      let d2 = 0;
      while (k < code.length) {
        if (code[k] === '(') d2++;
        else if (code[k] === ')') { d2--; if (d2 === 0) { k++; break; } }
        k++;
      }
    } else {
      while (k < code.length && /[A-Za-z0-9_.]/.test(code[k])) k++;
      if (code[k] === '(') {
        let d2 = 0;
        while (k < code.length) {
          if (code[k] === '(') d2++;
          else if (code[k] === ')') { d2--; if (d2 === 0) { k++; break; } }
          k++;
        }
      }
    }
    const rhs = code.slice(rhsStart, k).trim();
    if (!rhs || /^[\d.]+$/.test(rhs)) {
      out += code.slice(i, j);
      i = j;
      continue;
    }
    out += code.slice(i, start) + `mul(${lhs}, ${rhs})`;
    i = k;
  }
  return out;
}

const SHADOW_PANCAKING_HLSL = `                // Casters between the sun and a near cascade would be clipped away: flatten them onto its near plane
                #if UNITY_REVERSED_Z
                output.positionCS.z = min(output.positionCS.z, output.positionCS.w * UNITY_NEAR_CLIP_VALUE);
                #else
                output.positionCS.z = max(output.positionCS.z, output.positionCS.w * UNITY_NEAR_CLIP_VALUE);
                #endif
`;

/**
 * fract(sin(dot(p, k)) * 43758.5) is everybody's random number, and it only works if one cell always gives the same
 * bits. FXC folds `p + vec2(1, 0)` into the dot product, so neighbouring cells disagree about their shared corner and
 * noise shows straight cuts. `precise` forbids that.
 */
function steadyHashes(source) {
  let out = '';
  let pos = 0;
  for (const m of source.matchAll(/\bfrac\s*\(/g)) {
    if (m.index < pos) continue;
    const start = m.index + m[0].length;
    let end = start;
    for (let depth = 1; end < source.length && depth > 0; end++) {
      if (source[end] === '(') depth++;
      else if (source[end] === ')') depth--;
    }
    const arg = source.slice(start, end);
    if (!/\bsin\s*\(/.test(arg) || !/\b\d{3,}(?:\.\d*)?\b/.test(arg)) continue;
    out += source.slice(pos, start) + arg.replace(/\bsin\s*\(/g, 't2u_steadySin(');
    pos = end;
  }
  if (pos === 0) return source;
  const helpers = ['float', 'float2', 'float3', 'float4']
    .map((t) => `            ${t} t2u_steadySin(${t} x) { precise ${t} steady = x; return sin(steady); }`)
    .join('\n');
  return (out + source.slice(pos)).replace(/^( *)struct Attributes$/gm, `${helpers}\n\n$1struct Attributes`);
}

/**
 * Translates GLSL code into HLSL.
 * When `isHelper === true`, vertex attributes (`position`, `normal`, `uv`, `color`, customAttrs)
 * and varyings are NOT substituted so helper function parameters (e.g. `float2 uv`) stay intact!
 */
function translateGlslToHlsl(code, { bakesInstanceMatrix = false, stage, isHelper, varyings, customAttributes, uniformRenameMap, textureNames, uintTextureNames = [], arrayTextureNames = [], volumeTextureNames = [], cubeTextureNames = [], shadowTextureNames = [], matrixUniforms, matrixFuncs = [], hasInstancedMatrix = false, fragOutputName = null }) {
  let out = code;

  // Strip GLSL precision qualifiers anywhere (e.g. `highp sampler2DShadow`, `mediump float`)
  out = out.replace(/\b(?:lowp|mediump|highp)\s+/g, '');

  // Map Three.js reversed-depth define to Unity DX12/Vulkan UNITY_REVERSED_Z
  out = out.replace(/\bUSE_REVERSED_DEPTH_BUFFER\b/g, 'UNITY_REVERSED_Z');

  // Escape HLSL reserved words used as GLSL local/helper identifiers (e.g. `float3 line = ...;` -> `_t2u_line`),
  // but NEVER mangle declared uniform/texture names before their own rename/sampler passes run!
  const skipReservedEscape = new Set([
    ...textureNames,
    ...arrayTextureNames,
    ...volumeTextureNames,
    ...cubeTextureNames,
    ...shadowTextureNames,
    ...uniformRenameMap.keys(),
  ]);
  for (const kw of HLSL_RESERVED_WORDS) {
    if (skipReservedEscape.has(kw)) continue;
    out = out.replace(new RegExp(`(?<!\\.)\\b${kw}\\b`, 'g'), `_t2u_${kw}`);
  }

  // Common Three.js matrix * vec4 idioms -> URP helpers using balanced paren scanning
  // (handles nested calls like `modelMatrix * vec4(vec3(pos.xy, 1.0), 1.0)` cleanly!)
  const rewriteMatVec4 = (src, prefixRe, buildReplacement) => {
    let res = '';
    let pos = 0;
    while (pos < src.length) {
      prefixRe.lastIndex = pos;
      const m = prefixRe.exec(src);
      if (!m) { res += src.slice(pos); break; }
      const openParen = m.index + m[0].length - 1;
      let j = openParen + 1;
      let d = 1;
      while (j < src.length && d > 0) {
        if (src[j] === '(') d++;
        else if (src[j] === ')') d--;
        j++;
      }
      if (d !== 0) { res += src.slice(pos, openParen + 1); pos = openParen + 1; continue; }
      const inner = src.slice(openParen + 1, j - 1);
      const args = splitTopLevelArgs(inner);
      if (args.length === 2 && /^1(?:\.0)?$/.test(args[1].trim())) {
        res += src.slice(pos, m.index) + buildReplacement(m, args[0].trim());
        pos = j;
      } else {
        res += src.slice(pos, openParen + 1);
        pos = openParen + 1;
      }
    }
    return res;
  };
  out = rewriteMatVec4(out, /projectionMatrix\s*\*\s*modelViewMatrix\s*\*\s*vec4\s*\(/g, (_m, p3) => `TransformObjectToHClip(${p3})`);
  out = rewriteMatVec4(out, /projectionMatrix\s*\*\s*viewMatrix\s*\*\s*vec4\s*\(/g, (_m, p3) => `TransformWorldToHClip(${p3})`);
  out = rewriteMatVec4(out, /projectionMatrix\s*\*\s*viewMatrix\s*\*\s*([A-Za-z_]\w*)\s*\*\s*vec4\s*\(/g, (m, p3) => `TransformWorldToHClip(mul(${m[1]}, float4(${p3}, 1.0)).xyz)`);
  out = out.replace(
    /projectionMatrix\s*\*\s*viewMatrix\s*\*\s*(?!vec4\b|instanceMatrix\b|modelMatrix\b|modelViewMatrix\b)([A-Za-z_]\w*)(?!\s*\*)/g,
    'TransformWorldToHClip(($1).xyz)'
  );
  out = rewriteMatVec4(out, /modelMatrix\s*\*\s*vec4\s*\(/g, (_m, p3) => `mul(UNITY_MATRIX_M, float4(${p3}, 1.0))`);
  out = rewriteMatVec4(out, /modelViewMatrix\s*\*\s*vec4\s*\(/g, (_m, p3) => `mul(UNITY_MATRIX_MV, float4(${p3}, 1.0))`);

  // GLSL sampler2DShadow parameter & comparison lookup -> HLSL Texture2D + step depth test
  if (/\bsampler2DShadow\b/.test(out)) {
    out = out.replace(/\bsampler2DShadow\b/g, 'Texture2D');
  }

  // Texture sampling: in vertex stage use SAMPLE_TEXTURE2D_LOD(..., 0) so vs_4_0/vs_5_0 always compiles
  for (const texName of arrayTextureNames) {
    const uTex = toUnityPropertyName(texName);
    out = rewriteCalls(out, 'texture', (fn, args, inner) => {
      if (args[0] === texName && args.length >= 2) {
        const uv3 = args[1];
        if (stage === 'vertex') {
          return `SAMPLE_TEXTURE2D_ARRAY_LOD(${uTex}, sampler${uTex}, (${uv3}).xy, (${uv3}).z, 0)`;
        }
        return `SAMPLE_TEXTURE2D_ARRAY(${uTex}, sampler${uTex}, (${uv3}).xy, (${uv3}).z)`;
      }
      return `${fn}(${inner})`;
    });
  }
  for (const texName of volumeTextureNames) {
    const uTex = toUnityPropertyName(texName);
    out = rewriteCalls(out, 'textureLod', (fn, args, inner) => {
      if (args[0] === texName && args.length >= 3) {
        return `SAMPLE_TEXTURE3D_LOD(${uTex}, sampler${uTex}, ${args[1]}, ${args[2]})`;
      }
      return `${fn}(${inner})`;
    });
    out = rewriteCalls(out, 'texture', (fn, args, inner) => {
      if (args[0] === texName && args.length >= 2) {
        if (stage === 'vertex') {
          return `SAMPLE_TEXTURE3D_LOD(${uTex}, sampler${uTex}, ${args[1]}, 0)`;
        }
        return `SAMPLE_TEXTURE3D(${uTex}, sampler${uTex}, ${args[1]})`;
      }
      return `${fn}(${inner})`;
    });
  }
  for (const texName of cubeTextureNames) {
    const uTex = toUnityPropertyName(texName);
    out = rewriteCalls(out, 'textureCubeLodEXT|textureCubeLod|textureLod', (fn, args, inner) => {
      if (args[0] === texName && args.length >= 3) {
        return `SAMPLE_TEXTURECUBE_LOD(${uTex}, sampler${uTex}, ${args[1]}, ${args[2]})`;
      }
      return `${fn}(${inner})`;
    });
    out = rewriteCalls(out, 'textureCube|texture', (fn, args, inner) => {
      if (args[0] === texName && args.length >= 2) {
        if (stage === 'vertex') {
          return `SAMPLE_TEXTURECUBE_LOD(${uTex}, sampler${uTex}, ${args[1]}, 0)`;
        }
        return `SAMPLE_TEXTURECUBE(${uTex}, sampler${uTex}, ${args[1]})`;
      }
      return `${fn}(${inner})`;
    });
  }
  for (const texName of shadowTextureNames) {
    const uTex = toUnityPropertyName(texName);
    out = rewriteCalls(out, 'texture2D|texture', (fn, args, inner) => {
      if (args[0] === texName && args.length >= 2) {
        return `(t2u_shadowSample(${uTex}, ${args[1]}))`;
      }
      return `${fn}(${inner})`;
    });
  }
  for (const texName of textureNames) {
    if (arrayTextureNames.includes(texName) || volumeTextureNames.includes(texName) || cubeTextureNames.includes(texName) || shadowTextureNames.includes(texName)) continue;
    const uTex = toUnityPropertyName(texName);
    if (stage === 'vertex') {
      out = rewriteCalls(out, 'texture2D|texture', (fn, args, inner) => {
        if (args[0] === texName && args.length >= 2) {
          return `SAMPLE_TEXTURE2D_LOD(${uTex}, sampler${uTex}, ${args[1]}, 0)`;
        }
        return `${fn}(${inner})`;
      });
    } else {
      const reTex = new RegExp(`\\b(?:texture2D|texture)\\s*\\(\\s*${escapeRegExp(texName)}\\s*,`, 'g');
      out = rewriteCalls(out, 'texture2D|texture', (fn, args, inner) => {
        if (args[0] === texName && args.length === 2) {
          return `SAMPLE_TEXTURE2D(${uTex}, sampler${uTex}, ${args[1]})`;
        }
        if (args[0] === texName && args.length === 3) {
          return `SAMPLE_TEXTURE2D_BIAS(${uTex}, sampler${uTex}, ${args[1]}, ${args[2]})`;
        }
        return `${fn}(${inner})`;
      });
    }
  }

  // Any remaining `texture(paramTex, vec3)` inside helper functions (only for shadowmap params, not regular sampler2D params)
  if (isHelper && /\btexture\s*\(/.test(out)) {
    const shadowParamSet = new Set();
    for (const pm of code.matchAll(/\bsampler2DShadow\s+([A-Za-z_]\w*)/g)) {
      shadowParamSet.add(pm[1]);
    }
    out = rewriteCalls(out, 'texture', (fn, args, inner) => {
      if (args.length === 2 && (shadowParamSet.has(args[0].trim()) || /(?:shadow|depth)/i.test(args[0]) || /\b(?:float3|vec3)\s*\(/.test(args[1]))) {
        return `(t2u_shadowSample(${args[0]}, ${args[1]}))`;
      }
      return `${fn}(${inner})`;
    });
  }

  // textureGrad(tex, uv, ddx, ddy) -> SAMPLE_TEXTURE2D_GRAD(_tex, sampler_tex, uv, ddx, ddy)
  out = rewriteCalls(out, 'textureGrad', (fn, args) => {
    const texArg = args[0] || '';
    const uTex = textureNames.includes(texArg) ? toUnityPropertyName(texArg) : texArg;
    const uv = args[1] || 'float2(0, 0)';
    const dx = args[2] || 'float2(0, 0)';
    const dy = args[3] || 'float2(0, 0)';
    return `SAMPLE_TEXTURE2D_GRAD(${uTex}, sampler${uTex}, ${uv}, ${dx}, ${dy})`;
  });

  // textureLod(tex, uv, lod) -> SAMPLE_TEXTURE2D_LOD(_tex, sampler_tex, uv, lod)
  out = rewriteCalls(out, 'textureLod', (fn, args) => {
    const texArg = args[0] || '';
    const uTex = textureNames.includes(texArg) ? toUnityPropertyName(texArg) : texArg;
    const uv = args[1] || 'float2(0, 0)';
    const lod = args[2] || '0';
    return `SAMPLE_TEXTURE2D_LOD(${uTex}, sampler${uTex}, ${uv}, ${lod})`;
  });

  // textureSize(tex, lod) -> t2u_textureSize(_tex)
  out = rewriteCalls(out, 'textureSize', (fn, args) => {
    const texArg = args[0] || '';
    const uTex = textureNames.includes(texArg) ? toUnityPropertyName(texArg) : texArg;
    return `t2u_textureSize(${uTex})`;
  });

  // texelFetch(tex, ivec2(x, y), lod) -> asuint/asint(LOAD_TEXTURE2D_LOD(...)) for u/isampler2D, else LOAD_TEXTURE2D_LOD
  out = rewriteCalls(out, 'texelFetch', (fn, args) => {
    const texArg = args[0] || '';
    const uTex = textureNames.includes(texArg) ? toUnityPropertyName(texArg) : texArg;
    const coord = args[1] || 'int2(0, 0)';
    const lod = args[2] || '0';
    if (uintTextureNames.includes(texArg)) {
      return `asuint(LOAD_TEXTURE2D_LOD(${uTex}, ${coord}, ${lod}))`;
    }
    return `LOAD_TEXTURE2D_LOD(${uTex}, ${coord}, ${lod})`;
  });

  // GLSL vector comparison functions -> HLSL operators
  out = rewriteCalls(out, 'greaterThan|lessThan|greaterThanEqual|lessThanEqual|equal|notEqual', (fn, args) => {
    const op = fn === 'greaterThan' ? '>'
      : fn === 'lessThan' ? '<'
      : fn === 'greaterThanEqual' ? '>='
      : fn === 'lessThanEqual' ? '<='
      : fn === 'equal' ? '=='
      : '!=';
    return `((${args[0]}) ${op} (${args[1]}))`;
  });

  // 2-arg atan(y, x) -> atan2(y, x)
  out = rewriteCalls(out, 'atan', (fn, args, inner) => {
    if (args.length === 2) return `atan2(${args[0]}, ${args[1]})`;
    return `atan(${inner})`;
  });

  // Single-argument & column-major matrix constructors:
  // - vecN/ivecN/uvecN(x) -> ((floatN/intN/uintN)(x))
  // - mat2/3/4(scalar) -> diagonal matrix helper (GLSL mat4(1.0) is identity, NOT all-ones!)
  // - mat3(mat4) -> ((float3x3)(mat4))
  // - mat2/3/4(col0, col1, ...) -> transpose(floatNxN(...)) because GLSL constructs by columns whereas HLSL constructs by rows!
  out = rewriteCalls(out, 'vec2|vec3|vec4|ivec2|ivec3|ivec4|uvec2|uvec3|uvec4|bvec2|bvec3|bvec4|mat2|mat3|mat4', (fn, args, inner) => {
    const hlslType = glslTypeToHlsl(fn);
    if (args.length === 1) {
      const a0 = args[0].trim();
      const isMatrixArg = /UNITY_MATRIX_|T2U_CAMERA_TO_WORLD|_t2u_im|\b(?:t2u_cameraToWorld|modelMatrix|viewMatrix|projectionMatrix|modelViewMatrix|instanceMatrix|normalMatrix)\b|float[234]x[234]|mat[234]/.test(a0);
      if (fn === 'mat4' && !isMatrixArg) return `t2u_mat4(${a0})`;
      if (fn === 'mat3' && !isMatrixArg) return `t2u_mat3(${a0})`;
      if (fn === 'mat2' && !isMatrixArg) return `t2u_mat2(${a0})`;
      return `((${hlslType})(${args[0]}))`;
    }
    if (fn === 'mat2' || fn === 'mat3' || fn === 'mat4') {
      return `transpose(${hlslType}(${inner}))`;
    }
    return `${hlslType}(${inner})`;
  });

  // GLSL built-in functions -> HLSL
  out = out
    .replace(/\bmix\s*\(/g, 'lerp(')
    .replace(/\bfract\s*\(/g, 'frac(')
    .replace(/\bmod\s*\(/g, 't2u_mod(')
    .replace(/\binversesqrt\s*\(/g, 'rsqrt(')
    .replace(/\broundEven\s*\(/g, 'round(')
    .replace(/\buintBitsToFloat\s*\(/g, 'asfloat(')
    .replace(/\bintBitsToFloat\s*\(/g, 'asfloat(')
    .replace(/\bfloatBitsToUint\s*\(/g, 'asuint(')
    .replace(/\bunpackHalf2x16\s*\(/g, 't2u_unpackHalf2x16(')
    .replace(/\bunpackSnorm2x16\s*\(/g, 't2u_unpackSnorm2x16(')
    .replace(/\bnot\s*\(/g, '!(')
    .replace(/\bdFdx\s*\(/g, 'ddx(')
    .replace(/\bdFdy\s*\(/g, 't2u_dFdy(')
    .replace(/\bdiscard\s*;/g, 'clip(-1);');

  // Remaining GLSL types -> HLSL types
  out = out
    .replace(/\bvec2\b/g, 'float2')
    .replace(/\bvec3\b/g, 'float3')
    .replace(/\bvec4\b/g, 'float4')
    .replace(/\bivec2\b/g, 'int2')
    .replace(/\bivec3\b/g, 'int3')
    .replace(/\bivec4\b/g, 'int4')
    .replace(/\buvec2\b/g, 'uint2')
    .replace(/\buvec3\b/g, 'uint3')
    .replace(/\buvec4\b/g, 'uint4')
    .replace(/\bbvec2\b/g, 'bool2')
    .replace(/\bbvec3\b/g, 'bool3')
    .replace(/\bbvec4\b/g, 'bool4')
    .replace(/\bmat2\b/g, 'float2x2')
    .replace(/\bmat3\b/g, 'float3x3')
    .replace(/\bmat4\b/g, 'float4x4');

  // GLSL array literal initializers: `const float a[16] = float[16](...);` -> HLSL `static const float a[16] = { ... };`
  // Non-const local array initializers `float w[3] = float[3](vUv.x, ...)` -> `float w[3] = { ... };` (valid with runtime vars!)
  out = out.replace(
    /\b(const\s+)?(float[234]?|int[234]?|uint[234]?)\s+([A-Za-z_]\w*)\s*\[\s*(\d*)\s*\]\s*=\s*(?:float[234]?|int[234]?|uint[234]?)\s*\[\s*\d*\s*\]\s*\(([^;]+)\)\s*;/g,
    (_, isConst, ty, name, sz, elems) => (isConst ? `static const ${ty} ${name}[${sz}] = { ${elems} };` : `${ty} ${name}[${sz}] = { ${elems} };`)
  );

  // Three.js built-ins -> URP equivalents
  // NOTE: projectionMatrix[1][1] is always positive in WebGL but negative on DX12 RenderTextures -> abs(...)
  const instMatExpr = hasInstancedMatrix || bakesInstanceMatrix ? '_t2u_im' : 'UNITY_MATRIX_M';
  out = out
    .replace(/\bprojectionMatrix\s*\[\s*1\s*\]\s*\[\s*1\s*\]/g, 'abs(UNITY_MATRIX_P[1][1])')
    .replace(/\bcameraPosition\b/g, '_WorldSpaceCameraPos')
    .replace(/\bmodelMatrix\b/g, 'UNITY_MATRIX_M')
    .replace(/\binstanceMatrix\b/g, instMatExpr)
    .replace(/\bviewMatrix\b/g, 'UNITY_MATRIX_V')
    .replace(/\bt2u_cameraToWorld\b/g, 'T2U_CAMERA_TO_WORLD')
    .replace(/\bprojectionMatrix\b/g, 'UNITY_MATRIX_P')
    .replace(/\bmodelViewMatrix\b/g, 'UNITY_MATRIX_MV')
    .replace(/\bnormalMatrix\b/g, '((float3x3)(UNITY_MATRIX_IT_MV))');

  // Only substitute stage attributes/varyings inside main(), NEVER inside helper functions!
  if (!isHelper) {
    if (stage === 'vertex') {
      const hasLocalColor = /\b(?:float[234]?|half[234]?)\s+color\b/.test(out);
      out = out
        .replace(/\bgl_Position\b/g, 'output.positionCS')
        .replace(/\bgl_InstanceID\b/g, 'input.t2uInstanceID')
        .replace(/\bgl_VertexID\b/g, 'int(input.t2uVertexID)')
        .replace(/\bgl_PointSize\s*=\s*[^;]+;/g, '/* gl_PointSize */')
        .replace(/\breturn\s*;/g, 'return output;')
        .replace(/(?<!\.)\bposition\b/g, 'input.positionOS.xyz')
        .replace(/(?<!\.)\bnormal\b/g, 'input.normalOS')
        .replace(/(?<!\.)\buv\b/g, '_t2u_uv');
      if (!hasLocalColor) {
        out = out.replace(/(?<!\.)\bcolor\b(\.(?:rgb|rgba|xyz|xyzw|r|g|b|a|x|y|z|w))?/g, (_, sw) => sw ? `input.color${sw}` : 'input.color.rgb');
      } else {
        // When `color` is declared inside an #ifdef branch (e.g. #ifdef RECORDS), still translate
        // non-declaration occurrences (`pigment = color;`, `color.rgb`, `color.a`) safely.
        out = out.replace(/(?<!\.)(?<!\b(?:float[234]?|half[234]?|int[234]?)\s+)\bcolor\b(\.(?:rgb|rgba|a))?/g, (_, sw) => sw ? `input.color${sw}` : 'input.color.rgb');
      }
      for (const a of customAttributes) {
        const esc = escapeHlslIdent(a.name);
        // Never turn a local variable declaration `float3 surface = ...` inside an #ifdef branch into `float3 input.surface = ...`
        out = out.replace(new RegExp(`(?<!\\.)(?<!\\b(?:float[234]?|int[234]?|uint[234]?|half[234]?|bool[234]?)\\s+)\\b${esc}\\b`, 'g'), `input.${esc}`);
      }
      for (const v of varyings) {
        const esc = escapeHlslIdent(v.name);
        out = out.replace(new RegExp(`(?<!\\.)\\b${esc}\\b`, 'g'), `output.${esc}`);
      }
    } else {
      out = out
        .replace(/\bgl_FragCoord\b/g, 'float4(input.positionCS.x, _ProjectionParams.x < 0.0 ? input.positionCS.y : _ScreenParams.y - input.positionCS.y, input.positionCS.z, input.positionCS.w)')
        .replace(/\bgl_FrontFacing\b/g, 't2uFrontFacing');
      // Normalize GLSL3 custom `out vec4 fragColor` to `gl_FragColor` so multi-write, early return, and gl_FragDepth all share the same safe lowering!
      if (fragOutputName) {
        out = out.replace(new RegExp(`(?<!\\.)\\b${fragOutputName}\\b`, 'g'), 'gl_FragColor');
      }
      // ZD #47 + Watchdog: If gl_FragColor is modified in multiple statements, swizzled, paired with gl_FragDepth,
      // or combined with bare `return;`, keep it intact so `usesFragColorBridge` lowers all accesses to `_t2u_fragColor`!
      const fragColorRefs = out.match(/\bgl_FragColor\b/g) || [];
      const hasFragColorSwizzle = /\bgl_FragColor\s*\./.test(out);
      const hasFragDepth = /\bgl_FragDepth\b/.test(out);
      const hasBareReturn = /\breturn\s*;/.test(out);
      const needsBridge = hasFragColorSwizzle || hasFragDepth || hasBareReturn || fragColorRefs.length > 1;
      if (!needsBridge) {
        out = out
          .replace(/gl_FragColor\s*=\s*([^;]+);\s*return\s*;/g, 'return $1;')
          .replace(/gl_FragColor\s*=\s*([^;]+);/g, 'return $1;');
      }
      for (const v of varyings) {
        const esc = escapeHlslIdent(v.name);
        out = out.replace(new RegExp(`(?<!\\.)\\b${esc}\\b`, 'g'), `input.${esc}`);
      }
    }
  }

  // Rename any local variable that shadows a uniform name (e.g. `float3 tone = ...;` when `uniform vec4 tone;` exists)
  // within its enclosing `{ ... }` block BEFORE uniform renaming runs!
  out = renameShadowingLocals(out, uniformRenameMap);

  // Uniform renaming (skip member accesses like `.uTime`)
  for (const [origName, replacement] of uniformRenameMap.entries()) {
    out = out.replace(new RegExp(`(?<!\\.)\\b${origName}\\b`, 'g'), replacement);
  }

  // Rewrite matrix multiplications `M * v` / `M1 * M2` -> `mul(M, v)`
  const allMatrixNames = [
    'UNITY_MATRIX_M', 'UNITY_MATRIX_V', 'UNITY_MATRIX_P', 'UNITY_MATRIX_MV', 'UNITY_MATRIX_VP', 'T2U_CAMERA_TO_WORLD', '_t2u_im',
    ...matrixUniforms,
  ];
  out = rewriteMatrixMultiplies(out, allMatrixNames, matrixFuncs);

  // When rendering a Three.js InstancedMesh via StructuredBuffer<float4x4>, apply _t2u_im
  // universally to vertex projection & normals regardless of intervening statements (ZD #53 / Watchdog Class 2!)
  if (!isHelper && stage === 'vertex' && hasInstancedMatrix) {
    // In HLSL matrix[i] is row i, whereas GLSL mat4[i] is column i -> use column vectors for _t2u_im[0/1/2].xyz
    out = out
      .replace(/_t2u_im\[0\]\.xyz/g, 'float3(_t2u_im._m00, _t2u_im._m10, _t2u_im._m20)')
      .replace(/_t2u_im\[1\]\.xyz/g, 'float3(_t2u_im._m01, _t2u_im._m11, _t2u_im._m21)')
      .replace(/_t2u_im\[2\]\.xyz/g, 'float3(_t2u_im._m02, _t2u_im._m12, _t2u_im._m22)')
      .replace(/_t2u_im\[3\]\.xyz/g, 'float3(_t2u_im._m03, _t2u_im._m13, _t2u_im._m23)')
      // Simplify `mul(UNITY_MATRIX_M, _t2u_im)` -> `_t2u_im` and `mul(UNITY_MATRIX_MV, _t2u_im)` -> `mul(UNITY_MATRIX_V, _t2u_im)`
      .replace(/mul\s*\(\s*UNITY_MATRIX_M\s*,\s*_t2u_im\s*\)/g, '_t2u_im')
      .replace(/mul\s*\(\s*UNITY_MATRIX_MV\s*,\s*_t2u_im\s*\)/g, 'mul(UNITY_MATRIX_V, _t2u_im)')
      .replace(/mul\s*\(\s*\(\(float3x3\)\(UNITY_MATRIX_M\)\)\s*,\s*\(\(float3x3\)\(_t2u_im\)\)\s*\)/g, '((float3x3)(_t2u_im))')
      .replace(/float3\s*\(\s*0\.0\s*,\s*1\.0\s*,\s*0\.0\s*\)\s*\*\s*\(\s*\(\(float3x3\)\(_t2u_im\)\)\s*\)/g, 'mul(float3(0.0, 1.0, 0.0), (float3x3)_t2u_im)');

    // Always route object-space projection & normal transforms through `_t2u_im` when not already applied!
    out = rewriteCalls(out, 'mul', (fn, args, inner) => {
      if (args.length === 2 && args[0].trim() === 'UNITY_MATRIX_MV' && /^float4\s*\(/.test(args[1].trim())) {
        return `mul(UNITY_MATRIX_V, mul(_t2u_im, ${args[1]}))`;
      }
      return `${fn}(${inner})`;
    });
    out = rewriteCalls(out, 'TransformObjectToHClip', (fn, args, inner) => {
      if (args.length === 1) {
        return `TransformWorldToHClip(mul(_t2u_im, float4(${args[0]}, 1.0)).xyz)`;
      }
      return `${fn}(${inner})`;
    });
    out = out
      .replace(/\(\(float3x3\)\(UNITY_MATRIX_M\)\)/g, '((float3x3)(_t2u_im))')
      .replace(/\(\(float3x3\)\(UNITY_MATRIX_IT_MV\)\)/g, 'mul((float3x3)UNITY_MATRIX_V, (float3x3)_t2u_im)');

    // Run one final matrix-multiply pass after simplifying `mul(UNITY_MATRIX_M, _t2u_im)` -> `_t2u_im`
    out = rewriteMatrixMultiplies(out, ['_t2u_im']);
  }

  // In fragment shaders, D3D11/FXC refuses to unroll long dynamic loops containing gradient
  // SAMPLE_TEXTURE2D() calls (e.g. raymarching loops with break/continue). Convert gradient
  // samples inside such loops to explicit LOD 0 and annotate the loop with [loop].
  if (stage === 'fragment' && out.includes('for') && out.includes('SAMPLE_TEXTURE2D(')) {
    out = rewriteDynamicLoopSamples(out);
  }

  return out;
}

/**
 * Rewrites `SAMPLE_TEXTURE2D(tex, samp, uv)` -> `SAMPLE_TEXTURE2D_LOD(tex, samp, uv, 0)`
 * inside dynamic `for` loops (containing `break`/`continue` or large iteration bounds)
 * and prepends `[loop]` so D3D11/FXC never fails with "unable to unroll loop".
 */
function rewriteDynamicLoopSamples(code) {
  let out = '';
  let i = 0;
  const forRe = /\bfor\s*\(/g;

  while (i < code.length) {
    forRe.lastIndex = i;
    const m = forRe.exec(code);
    if (!m) {
      out += code.slice(i);
      break;
    }

    const forStart = m.index;
    const parenOpen = forStart + m[0].length - 1;
    let depth = 0;
    let j = parenOpen;
    while (j < code.length) {
      if (code[j] === '(') depth++;
      else if (code[j] === ')') {
        depth--;
        if (depth === 0) { j++; break; }
      }
      j++;
    }
    const header = code.slice(parenOpen, j);

    // Skip whitespace to find `{`
    let k = j;
    while (k < code.length && /\s/.test(code[k])) k++;
    if (code[k] !== '{') {
      out += code.slice(i, j);
      i = j;
      continue;
    }

    let bDepth = 0;
    let bodyEnd = k;
    while (bodyEnd < code.length) {
      if (code[bodyEnd] === '{') bDepth++;
      else if (code[bodyEnd] === '}') {
        bDepth--;
        if (bDepth === 0) { bodyEnd++; break; }
      }
      bodyEnd++;
    }

    const body = code.slice(k, bodyEnd);
    const hasGradSample = /\bSAMPLE_TEXTURE2D\s*\(/.test(body);
    const isDynamicOrLong = /\b(?:break|continue)\b/.test(body) || /<\s*(?:[2-9]\d|\d{3,})\b/.test(header);

    if (hasGradSample && isDynamicOrLong) {
      const fixedBody = rewriteCalls(body, 'SAMPLE_TEXTURE2D', (fn, args, inner) => {
        if (args.length === 3) {
          return `SAMPLE_TEXTURE2D_LOD(${args[0]}, ${args[1]}, ${args[2]}, 0)`;
        }
        return `${fn}(${inner})`;
      });
      const prefix = code.slice(i, forStart);
      const alreadyAnnotated = /\[(?:loop|unroll[^\]]*)\]\s*$/.test(prefix);
      out += prefix + (alreadyAnnotated ? '' : '[loop] ') + code.slice(forStart, k) + fixedBody;
      i = bodyEnd;
    } else {
      out += code.slice(i, k + 1);
      i = k + 1;
    }
  }

  return out;
}

// Unity compiles a shader once per combination of its keywords when it builds a game, at about 10 s each here.
// A dynamic branch adds none, but URP 17.0 cannot read fog that way
const SCENE_FOG_KEYWORDS = `            #if UNITY_VERSION >= 60000300
            #pragma dynamic_branch _ FOG_LINEAR FOG_EXP FOG_EXP2
            #else
            #pragma multi_compile_fog
            #endif
`;

const THREE_SPACE_HLSL = `
            // Three.js world and object space are Unity's with X mirrored. Unity also turns clip Y over when it
            // draws to a texture (_ProjectionParams.x is -1): vert() does that last, the GLSL never sees it
            #define T2U_FLIP_X(p) ((p) * float3(-1.0, 1.0, 1.0))
            #define T2U_FLIP_MATRIX float4x4(-1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1)
            #define T2U_MATRIX_M (mul(T2U_FLIP_MATRIX, mul(UNITY_MATRIX_M, T2U_FLIP_MATRIX)))
            #define T2U_MATRIX_V (mul(UNITY_MATRIX_V, T2U_FLIP_MATRIX))
            #define T2U_CAMERA_TO_WORLD (mul(T2U_FLIP_MATRIX, UNITY_MATRIX_I_V))
            #define T2U_MATRIX_MV (mul(UNITY_MATRIX_MV, T2U_FLIP_MATRIX))
            #define T2U_MATRIX_IT_MV (mul(UNITY_MATRIX_IT_MV, T2U_FLIP_MATRIX))
            #define T2U_CLIP_Y(p) ((p) * float4(1.0, _ProjectionParams.x, 1.0, 1.0))
            #define T2U_MATRIX_P (mul(float4x4(1,0,0,0, 0,_ProjectionParams.x,0,0, 0,0,1,0, 0,0,0,1), UNITY_MATRIX_P))
            #define T2U_WorldSpaceCameraPos T2U_FLIP_X(_WorldSpaceCameraPos)
            #define T2U_TransformObjectToHClip(p) T2U_CLIP_Y(TransformObjectToHClip(T2U_FLIP_X(p)))
            #define T2U_TransformWorldToHClip(p) T2U_CLIP_Y(TransformWorldToHClip(T2U_FLIP_X(p)))
            #define t2u_dFdy(v) (ddy(v) * -_ProjectionParams.x)
`;

function toThreeSpace(hlsl, bakesInstanceMatrix, mat3Uniforms) {
  let out = hlsl;
  for (const [name, type] of mat3Uniforms) out = out.replace(new RegExp(`\\b${name}\\b`, 'g'), `((${type})${name})`);
  if (bakesInstanceMatrix) {
    // _t2u_im holds the whole transform, so the mesh's own matrix must count for nothing
    out = out
      .replace(/\bUNITY_MATRIX_(?:IT_)?MV\b/g, 'UNITY_MATRIX_V')
      .replace(/\bUNITY_MATRIX_M\b/g, 'float4x4(1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1)')
      .replace(/\bTransformObjectToHClip\b/g, 'TransformWorldToHClip');
  }
  return out
    .replace(/\bUNITY_MATRIX_(M|V|P|MV|IT_MV)\b/g, 'T2U_MATRIX_$1')
    .replace(/\b_WorldSpaceCameraPos\b/g, 'T2U_WorldSpaceCameraPos')
    .replace(/\bTransform(Object|World)ToHClip\b/g, 'T2U_Transform$1ToHClip');
}

/**
 * Compiles one extracted Three.js shader entry into a Unity URP `.shader` file.
 */
// A comment that says "uniform" reads like a declaration further on
const withoutLoudComments = (glsl) => glsl.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (c) => (/\b(?:uniform|varying|attribute)\b/.test(c) ? ' ' : c));

/** HLSL keeps a texture and its sampler apart, so a function that is handed a texture gets one copy per texture. */
function bindSamplerParams(glsl) {
  for (let round = 0; round < 64; round++) {
    const clean = glsl.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (c) => c.replace(/[^\n]/g, ' '));
    const uniforms = new Set([...clean.matchAll(/\buniform\s+(?:(?:lowp|mediump|highp)\s+)?sampler2D\s+([^;]+);/g)].flatMap((m) => m[1].split(',').map((n) => n.trim())));
    let changed = false;
    for (const head of clean.matchAll(/\b(?:float|vec[234]|mat[234]|int|bool|void)\s+(\w+)\s*\(([^(){};]*\bsampler2D\s+\w+[^(){};]*)\)\s*\{/g)) {
      const name = head[1];
      const params = head[2].split(',');
      const at = params.findIndex((p) => /\bsampler2D\s+\w+/.test(p));
      const param = params[at].match(/\bsampler2D\s+(\w+)/)[1];
      let end = head.index + head[0].length;
      for (let depth = 1; end < clean.length && depth > 0; end++) depth += clean[end] === '{' ? 1 : clean[end] === '}' ? -1 : 0;
      if (clean.match(new RegExp(`\\b${name}\\s*\\(`, 'g')).length === 1) {
        glsl = glsl.slice(0, head.index) + glsl.slice(end); // never called
        changed = true;
        break;
      }
      const calls = [];
      let passedOn = false;
      for (const call of clean.matchAll(new RegExp(`\\b${name}\\s*\\(`, 'g'))) {
        if (call.index >= head.index && call.index < end) continue;
        const args = [];
        let depth = 1, i = call.index + call[0].length, from = i;
        for (; i < clean.length && depth > 0; i++) {
          if (clean[i] === '(') depth++;
          else if (clean[i] === ')') depth--;
          if ((clean[i] === ',' && depth === 1) || depth === 0) {
            args.push([from, i]);
            from = i + 1;
          }
        }
        if (args.length !== params.length) continue; // an overload
        const given = clean.slice(...args[at]).trim();
        if (uniforms.has(given)) calls.push({ start: call.index, end: i, given, args });
        else passedOn = true;
      }
      // Its caller holds a parameter too: that one first
      if (!calls.length || passedOn) continue;
      const copyName = (given) => `${name}_${given}`.replace(/__+/g, '_');
      const text = glsl;
      const rewrite = (c) => `${copyName(c.given)}(${c.args.filter((_, k) => k !== at).map((r) => text.slice(...r)).join(',')})`;
      const copies = [...new Set(calls.map((c) => c.given))].map((given) => {
        const kept = params.filter((_, k) => k !== at).join(',');
        const body = text.slice(head.index + head[0].length, end).replace(new RegExp(`\\b${param}\\b`, 'g'), given);
        return `${head[0].slice(0, head[0].indexOf(name))}${copyName(given)}(${kept}) {${body}`;
      });
      for (const c of calls.sort((a, b) => b.start - a.start)) glsl = glsl.slice(0, c.start) + rewrite(c) + glsl.slice(c.end);
      // Calls come after the function they name
      glsl = glsl.slice(0, head.index) + copies.join('\n') + glsl.slice(end);
      changed = true;
      break;
    }
    if (!changed) break;
  }
  return glsl;
}

export function compileThreeShaderToURP(shaderMeta, vertGlsl, fragGlsl, overrideName = null) {
  const givenVert = typeof vertGlsl === 'string' ? vertGlsl : '';
  const givenFrag = typeof fragGlsl === 'string' ? fragGlsl : '';
  if (givenVert.length > MAX_SHADER_SOURCE_BYTES || givenFrag.length > MAX_SHADER_SOURCE_BYTES) {
    throw new Error(`Shader source exceeds safety limit (${MAX_SHADER_SOURCE_BYTES} bytes)`);
  }
  const rawVertGlsl = bindSamplerParams(withoutLoudComments(givenVert));
  const rawFragGlsl = bindSamplerParams(withoutLoudComments(givenFrag));
  const takesFog = shaderMeta.fog === true && /#\s*include\s+<fog_fragment>/.test(rawFragGlsl);
  const instancedAttrSet = new Set(shaderMeta.instancedAttributeNames || []);
  const programDefines = { ...shaderMeta.defines };
  programDefines.USE_INSTANCING ??= shaderMeta.hasInstancedMatrix ? 1 : false;
  if (instancedAttrSet.has('instanceColor')) programDefines.USE_INSTANCING_COLOR ??= 1;
  const activeVert = fixMissingAttributes(resolveBranches(rawVertGlsl, programDefines), shaderMeta.constantAttributes);
  const ownNames = ['position', 'normal', 'uv', 'color', ...parseCustomAttributes(activeVert, programDefines).map((a) => a.name)];
  const preparedVert = prepareGlsl(renameLocalAttributes(activeVert, ownNames), 'vertex');
  const preparedFrag = prepareGlsl(resolveBranches(rawFragGlsl, programDefines), 'fragment');
  const safeVertGlsl = preparedVert.code;
  const safeFragGlsl = preparedFrag.code;
  const safeName = sanitizeShaderName(overrideName || shaderMeta.name || shaderMeta.id);
  const varyings = parseVaryings(safeVertGlsl, shaderMeta.defines);
  // Interpolating equal values leaves tiny errors that a random function of them turns into noise
  for (const v of varyings) {
    const writes = [...safeVertGlsl.matchAll(new RegExp(`\\b${v.name}(?:\\.\\w+)?\\s*[-+*/]?=(?!=)\\s*([^;]*);`, 'g'))];
    const from = writes.length === 1 && /^\w+(?=(?:\.\w+)?$)/.exec(writes[0][1].trim());
    if (from && shaderMeta.steadyAttributes?.includes(from[0])) v.flat = true;
  }
  const allCustomAttrs = parseCustomAttributes(safeVertGlsl, shaderMeta.defines);
  const customAttributes = allCustomAttrs.filter((a) => !instancedAttrSet.has(a.name));
  const instancedAttributes = allCustomAttrs.filter((a) => instancedAttrSet.has(a.name));
  const vertDeclared = parseDeclaredUniforms(safeVertGlsl, shaderMeta.defines);
  const fragDeclared = parseDeclaredUniforms(safeFragGlsl, shaderMeta.defines);
  const allDeclared = new Map([...vertDeclared, ...fragDeclared]);

  const manifestUniforms = shaderMeta.uniforms || {};
  const propertiesLines = [];
  const cbufferLines = [];
  const globalArrayLines = [];
  const textureDeclLines = [];
  const textureNames = [];
  const uintTextureNames = [];
  const arrayTextureNames = [];
  const volumeTextureNames = [];
  const cubeTextureNames = [];
  const shadowTextureNames = [];
  const matrixUniforms = [];
  const uniformRenameMap = new Map();
  const propertyMappings = Object.create(null);

  const mat3Uniforms = [];
  const diagnostics = [];
  const uniformNames = new Set([...allDeclared.keys(), ...Object.keys(manifestUniforms)]);

  for (const uName of uniformNames) {
    if (!isSafeIdent(uName)) continue;
    if (isTimeUniform(uName)) {
      uniformRenameMap.set(uName, '_Time.y');
      propertyMappings[uName] = { unityProperty: '_Time.y', autoTime: true };
      continue;
    }

    const decl = allDeclared.get(uName);
    const meta = manifestUniforms[uName] || {};
    const baseMetaType = typeof meta.type === 'string' ? meta.type.replace(/\[\]$/, '') : meta.type;
    const glslType = decl?.glslType || (baseMetaType === 'color' ? 'vec3' : baseMetaType) || 'float';
    if (isCameraPosUniform(uName, glslType)) {
      uniformRenameMap.set(uName, '_WorldSpaceCameraPos');
      propertyMappings[uName] = { unityProperty: '_WorldSpaceCameraPos', type: 'vec3', autoCameraPos: true };
      continue;
    }
    const rawArraySize = decl?.arraySize || meta.arraySize || null;
    const arraySize = rawArraySize && Number.isFinite(Number(rawArraySize))
      ? Math.max(1, Math.min(MAX_ARRAY, Math.floor(Number(rawArraySize))))
      : null;
    if (rawArraySize > MAX_ARRAY) diagnostics.push({ severity: 'WARNING', code: 'ARRAY_TRUNCATED', detail: `${uName} has ${rawArraySize} elements, Unity takes ${MAX_ARRAY}` });
    const unityProp = toUnityPropertyName(uName);
    uniformRenameMap.set(uName, unityProp);

    if (arraySize) {
      const hlslArrType = glslTypeToHlsl(glslType);
      // Unity's SetVectorArray takes float4[], SetMatrixArray takes float4x4[], SetFloatArray takes float[]
      const storageType = (glslType === 'vec2' || glslType === 'vec3' || glslType === 'vec4') ? 'float4' : hlslArrType;
      globalArrayLines.push(`            ${storageType} ${unityProp}[${arraySize}];`);
      if (glslType === 'mat4' || glslType === 'mat3' || glslType === 'mat2') {
        matrixUniforms.push(unityProp);
      }
      propertyMappings[uName] = {
        unityProperty: unityProp,
        type: `${glslType}[]`,
        arraySize,
        value: meta.value || null,
      };
      continue;
    }

    if (glslType === 'samplerCube') {
      textureNames.push(uName);
      cubeTextureNames.push(uName);
      propertiesLines.push(`        ${unityProp} ("${uName}", Cube) = "" {}`);
      textureDeclLines.push(`            TEXTURECUBE(${unityProp});`);
      textureDeclLines.push(`            SAMPLER(sampler${unityProp});`);
      propertyMappings[uName] = { unityProperty: unityProp, type: 'samplerCube', textureId: meta.value || null };
      continue;
    }

    if (glslType === 'sampler3D' || meta.type === 'sampler3D') {
      textureNames.push(uName);
      volumeTextureNames.push(uName);
      propertiesLines.push(`        ${unityProp} ("${uName}", 3D) = "" {}`);
      textureDeclLines.push(`            TEXTURE3D(${unityProp});`);
      textureDeclLines.push(`            SAMPLER(sampler${unityProp});`);
      propertyMappings[uName] = { unityProperty: unityProp, type: 'sampler3D', textureId: meta.value || null };
      continue;
    }

    if (glslType === 'sampler2DArray') {
      textureNames.push(uName);
      arrayTextureNames.push(uName);
      propertiesLines.push(`        ${unityProp} ("${uName}", 2DArray) = "" {}`);
      textureDeclLines.push(`            TEXTURE2D_ARRAY(${unityProp});`);
      textureDeclLines.push(`            SAMPLER(sampler${unityProp});`);
      propertyMappings[uName] = { unityProperty: unityProp, type: 'sampler2DArray', textureId: meta.value || null };
      continue;
    }

    if (glslType === 'sampler2D' || glslType === 'usampler2D' || glslType === 'isampler2D' || glslType === 'sampler2DShadow' || meta.type === 'sampler2D') {
      textureNames.push(uName);
      propertiesLines.push(`        ${unityProp} ("${uName}", 2D) = "white" {}`);
      if (glslType === 'usampler2D' || glslType === 'isampler2D') {
        uintTextureNames.push(uName);
      }
      if (glslType === 'sampler2DShadow') {
        shadowTextureNames.push(uName);
      }
      textureDeclLines.push(`            TEXTURE2D(${unityProp});`);
      textureDeclLines.push(`            SAMPLER(sampler${unityProp});`);
      propertyMappings[uName] = { unityProperty: unityProp, type: 'sampler2D', textureId: meta.value || null };
      continue;
    }

    if (meta.type === 'color') {
      const c = Array.isArray(meta.value) ? meta.value : [1, 1, 1, 1];
      propertiesLines.push(
        `        ${unityProp} ("${uName}", Color) = (${formatFloat(c[0])}, ${formatFloat(c[1])}, ${formatFloat(c[2])}, ${formatFloat(c[3] ?? 1)})`
      );
      cbufferLines.push(`                float4 ${unityProp};`);
      uniformRenameMap.set(uName, `${unityProp}.rgb`);
      propertyMappings[uName] = { unityProperty: unityProp, type: 'color', value: c };
      continue;
    }

    if (glslType === 'int' || glslType === 'bool' || glslType === 'uint') {
      const v = typeof meta.value === 'number' ? meta.value : meta.value ? 1 : 0;
      const rounded = glslType === 'uint' ? Math.max(0, Math.round(v)) : Math.round(v);
      const hlslScalar = glslType === 'uint' ? 'uint' : 'int';
      propertiesLines.push(`        ${unityProp} ("${uName}", Integer) = ${rounded}`);
      cbufferLines.push(`                ${hlslScalar} ${unityProp};`);
      propertyMappings[uName] = { unityProperty: unityProp, type: glslType === 'uint' ? 'int' : 'int', value: rounded };
      continue;
    }

    if (glslType === 'float' || (!decl && meta.type === 'float')) {
      const v = typeof meta.value === 'number' ? meta.value : 0;
      propertiesLines.push(`        ${unityProp} ("${uName}", Float) = ${formatFloat(v)}`);
      cbufferLines.push(`                float ${unityProp};`);
      propertyMappings[uName] = { unityProperty: unityProp, type: 'float', value: v };
      continue;
    }

    if (glslType === 'ivec2' || glslType === 'ivec3' || glslType === 'ivec4' || glslType === 'uvec2' || glslType === 'uvec3' || glslType === 'uvec4') {
      const arr = Array.isArray(meta.value) ? meta.value : [0, 0, 0, 1];
      const v4 = [Math.round(arr[0] ?? 0), Math.round(arr[1] ?? 0), Math.round(arr[2] ?? 0), Math.round(arr[3] ?? 1)];
      const isUnsigned = glslType.startsWith('u');
      const hlslVec4 = isUnsigned ? 'uint4' : 'int4';
      propertiesLines.push(
        `        ${unityProp} ("${uName}", Vector) = (${v4[0]}, ${v4[1]}, ${v4[2]}, ${v4[3]})`
      );
      cbufferLines.push(`                ${hlslVec4} ${unityProp};`);
      if (glslType.endsWith('2')) uniformRenameMap.set(uName, `${unityProp}.xy`);
      else if (glslType.endsWith('3')) uniformRenameMap.set(uName, `${unityProp}.xyz`);
      propertyMappings[uName] = { unityProperty: unityProp, type: glslType.replace(/^[iu]/, ''), value: v4 };
      continue;
    }

    if (glslType === 'vec2' || glslType === 'vec3' || glslType === 'vec4') {
      const arr = Array.isArray(meta.value) ? meta.value : [0, 0, 0, 1];
      const v4 = [arr[0] ?? 0, arr[1] ?? 0, arr[2] ?? 0, arr[3] ?? 1];
      propertiesLines.push(
        `        ${unityProp} ("${uName}", Vector) = (${formatFloat(v4[0])}, ${formatFloat(v4[1])}, ${formatFloat(v4[2])}, ${formatFloat(v4[3])})`
      );
      cbufferLines.push(`                float4 ${unityProp};`);
      if (glslType === 'vec2') uniformRenameMap.set(uName, `${unityProp}.xy`);
      else if (glslType === 'vec3') uniformRenameMap.set(uName, `${unityProp}.xyz`);
      propertyMappings[uName] = { unityProperty: unityProp, type: glslType, value: v4 };
      continue;
    }

    if (glslType === 'mat4' || glslType === 'mat3' || glslType === 'mat2') {
      // Material.SetMatrix only fills float4x4
      const hlslM = 'float4x4';
      if (glslType !== 'mat4') mat3Uniforms.push([unityProp, glslTypeToHlsl(glslType)]);
      globalArrayLines.push(`            ${hlslM} ${unityProp};`);
      matrixUniforms.push(unityProp);
      propertyMappings[uName] = { unityProperty: unityProp, type: glslType, value: meta.value || null };
    }
  }

  const vertSections = splitGlslSections(safeVertGlsl);
  const fragSections = splitGlslSections(safeFragGlsl);

  // Detect WebGL2 GLSL3 custom fragment output variable (e.g. `out vec4 fragColor;` or `layout(location = 0) out vec4 pc_fragColor;`)
  const fragOutMatch = safeFragGlsl.match(/\b(?:layout\s*\([^)]*\)\s*)?out\s+(?:(?:lowp|mediump|highp)\s+)?vec4\s+([A-Za-z_]\w*)\s*;/);
  const fragOutputName = fragOutMatch && fragOutMatch[1] !== 'gl_FragColor' && isSafeIdent(fragOutMatch[1]) ? fragOutMatch[1] : null;

  // Ensure Three.js implicit `instanceColor` attribute is loaded when present in instancedAttributeNames
  const hasInstancedColor = instancedAttrSet.has('instanceColor');
  if (hasInstancedColor && !instancedAttributes.some((a) => a.name === 'instanceColor')) {
    instancedAttributes.push({ name: 'instanceColor', glslType: 'vec3' });
  }

  // Collect matrix-returning helper functions AND global matrix variables across both stages (e.g. `mat2 rot2(float a)`, `mat2 octave_m = ...`)
  const matrixFuncs = [];
  for (const m of `${safeVertGlsl}\n${safeFragGlsl}`.matchAll(/\bmat[234]\s+([A-Za-z_]\w*)\s*\(/g)) {
    if (!matrixFuncs.includes(m[1])) matrixFuncs.push(m[1]);
  }
  for (const m of `${safeVertGlsl}\n${safeFragGlsl}`.matchAll(/\b(?:const\s+)?mat[234]\s+([A-Za-z_]\w*)(?!\s*\()/g)) {
    if (!matrixUniforms.includes(m[1])) matrixUniforms.push(m[1]);
  }

  const hasInstancedMatrix = Boolean(shaderMeta.hasInstancedMatrix);
  // Small InstancedMeshes become GameObjects whose matrix already is modelMatrix * instanceMatrix
  const bakesInstanceMatrix = !hasInstancedMatrix
    && /\binstanceMatrix\b/.test(stripComments(safeVertGlsl).replace(/#\s*ifdef\s+USE_INSTANCING\b[\s\S]*?#\s*endif/g, ''));
  const commonOpts = { bakesInstanceMatrix, varyings, customAttributes, uniformRenameMap, textureNames, uintTextureNames, arrayTextureNames, volumeTextureNames, cubeTextureNames, shadowTextureNames, matrixUniforms, matrixFuncs, hasInstancedMatrix, fragOutputName };
  const translatedVertHelpers = vertSections.helpers
    ? translateGlslToHlsl(vertSections.helpers, { ...commonOpts, stage: 'vertex', isHelper: true })
    : '';
  const translatedFragHelpers = fragSections.helpers
    ? translateGlslToHlsl(fragSections.helpers, { ...commonOpts, stage: 'fragment', isHelper: true })
    : '';

  const { vertHelpersText, fragOnlyHelpersText, fragRenames } = mergeHelperBlocks(translatedVertHelpers, translatedFragHelpers);

  const translatedVertBody = translateGlslToHlsl(vertSections.mainBody, { ...commonOpts, stage: 'vertex', isHelper: false });
  const translatedFragBody = renameWords(translateGlslToHlsl(fragSections.mainBody, { ...commonOpts, stage: 'fragment', isHelper: false }), fragRenames);

  // Also rewrite `arr[i]` access on vec3[]/vec2[] arrays stored as float4[] -> `arr[i].xyz` / `.xy` (bracket-balanced!)
  const fixArraySwizzles = (src) => {
    let r = src;
    for (const [, info] of Object.entries(propertyMappings)) {
      const sw = info.type === 'vec3[]' ? '.xyz' : info.type === 'vec2[]' ? '.xy' : null;
      if (!sw) continue;
      const re = new RegExp(`\\b${escapeRegExp(info.unityProperty)}\\s*\\[`, 'g');
      let outStr = '';
      let pos = 0;
      while (pos < r.length) {
        re.lastIndex = pos;
        const m = re.exec(r);
        if (!m) { outStr += r.slice(pos); break; }
        let j = m.index + m[0].length;
        let d = 1;
        while (j < r.length && d > 0) {
          if (r[j] === '[') d++;
          else if (r[j] === ']') d--;
          j++;
        }
        if (d === 0 && !/^\.[xyzwrgba]/.test(r.slice(j))) {
          outStr += r.slice(pos, j) + sw;
          pos = j;
        } else {
          outStr += r.slice(pos, j);
          pos = j;
        }
      }
      r = outStr;
    }
    return r;
  };

  const isPureShader = shaderMeta.type === 'ShaderMaterial' || shaderMeta.type === 'RawShaderMaterial';
  const hasExplicitColorSpace = /colorspace_fragment|linearToOutputTexel|fog_fragment|tonemapping_fragment/.test(safeFragGlsl);
  const hasLinearColorUniform = Object.values(propertyMappings).some((p) => p.type === 'color');
  // The extractor knows whether three.js wrote this material straight to the screen; without it, guess
  const needsSrgbToLinear = typeof shaderMeta.displayReferred === 'boolean'
    ? shaderMeta.displayReferred && !/colorspace_fragment|encodings_fragment|linearToOutputTexel/.test(safeFragGlsl)
    : isPureShader && !hasExplicitColorSpace && !hasLinearColorUniform;
  const untonemapExposure = shaderMeta.blending === 'Multiply' ? 0 : Number(shaderMeta.untonemapExposure) || 0;

  // three.js alpha-blends these materials in display space, URP in linear light
  const remapsAlpha = (needsSrgbToLinear || untonemapExposure > 0 || shaderMeta.displayBlend === true) && Boolean(shaderMeta.transparent)
    && !shaderMeta.premultipliedAlpha && (shaderMeta.blending || 'Normal') === 'Normal';

  let finalVertHelpers = fixArraySwizzles(vertHelpersText);
  let finalFragOnlyHelpers = fixArraySwizzles(fragOnlyHelpersText);
  let finalVertBody = fixArraySwizzles(translatedVertBody);
  let finalFragBody = fixArraySwizzles(translatedFragBody);

  // If fragment shader used `#define main nearElevation ... #undef main` or multi-write `gl_FragColor.a = ...`,
  // bridge `gl_FragColor` via a static float4 `_t2u_fragColor` and return at the end of `frag()`
  const usesFragColorBridge = Boolean(fragSections.hasMainAlias) || /\bgl_FragColor\b/.test(finalFragOnlyHelpers) || /\bgl_FragColor\b/.test(finalFragBody);
  if (usesFragColorBridge) {
    finalFragOnlyHelpers = finalFragOnlyHelpers.replace(/\bgl_FragColor\b/g, '_t2u_fragColor');
    finalFragBody = finalFragBody
      .replace(/\bgl_FragColor\b/g, '_t2u_fragColor')
      .replace(/\breturn\s*;/g, 'return _t2u_fragColor;');
    if (!/return\s+[^;]+;\s*$/.test(finalFragBody.trim())) {
      finalFragBody += '\nreturn _t2u_fragColor;';
    }
  } else if (!/return\s+[^;]+;\s*$/.test(finalFragBody.trim())) {
    // Ensure fragment function always has a return path (GLSL allows `if (...) { gl_FragColor = ...; return; }` without trailing return)
    finalFragBody += '\nreturn half4(0.0, 0.0, 0.0, 0.0);';
  }

  // Three.js ShaderMaterial/RawShaderMaterial without `#include <colorspace_fragment>` writes sRGB values
  // directly to the framebuffer. In Unity URP Linear Color Space, the sRGB RT applies Linear->sRGB gamma on top,
  // lifting shadows & washing out colors unless we decode sRGB -> Linear at fragment output.
  const usesOutput = needsSrgbToLinear || untonemapExposure > 0 || remapsAlpha;
  if (usesOutput) {
    finalFragBody = finalFragBody.replace(/\breturn\s+([^;]+);/g, 'return t2u_out($1);');
  }
  if (takesFog) {
    finalFragBody = finalFragBody.replace(/\breturn\s+([^;]+);/g, '{ float4 _t2u_c = $1; return float4(t2u_sceneFog(_t2u_c.rgb), _t2u_c.a); }');
  }

  const usesFragDepth = /\bgl_FragDepth\b/.test(finalFragBody);
  if (usesFragDepth) {
    finalFragBody = 't2uFragDepth = 0.0;\n' + finalFragBody.replace(/\bgl_FragDepth\b/g, 't2uFragDepth');
  }
  const usesFragHelperPointCoord = /\bgl_PointCoord\b/.test(finalFragOnlyHelpers);
  const usesPointCoord = usesFragHelperPointCoord || /\bgl_PointCoord\b/.test(finalFragBody);
  if (usesPointCoord) {
    finalFragBody = finalFragBody.replace(/\bgl_PointCoord\b/g, 'input._t2u_pointCoord');
    finalFragOnlyHelpers = finalFragOnlyHelpers.replace(/\bgl_PointCoord\b/g, '_t2u_pointCoord');
  }

  const needsShadowSampleHelper = /\bt2u_shadowSample\s*\(/.test(finalVertBody + finalFragBody + finalVertHelpers + finalFragOnlyHelpers);
  const needsUnpackHelper = /\bt2u_unpack(?:Half|Snorm)2x16\s*\(/.test(finalVertBody + finalFragBody + finalVertHelpers + finalFragOnlyHelpers);
  const needsModHelper = /\bt2u_mod\s*\(/.test(finalVertBody + finalFragBody + finalVertHelpers + finalFragOnlyHelpers);
  const needsTexSizeHelper = /\bt2u_textureSize\s*\(/.test(finalVertBody + finalFragBody + finalVertHelpers + finalFragOnlyHelpers);
  const needsMatDiagHelper = /\bt2u_mat[234]\s*\(/.test(finalVertBody + finalFragBody + finalVertHelpers + finalFragOnlyHelpers);
  const needsTypedHelpers = /\bt2u_(?:col|setcol|mat[34]from[23])\s*\(/.test(finalVertBody + finalFragBody + finalVertHelpers + finalFragOnlyHelpers);
  const usesExplicitUrpShadow = /\bt2u_urpShadow\b/.test(finalFragBody);
  const needsInverseTransformDir = /\binverseTransformDirection\s*\(/.test(finalVertHelpers + finalFragOnlyHelpers + finalVertBody + finalFragBody)
    && !/\bfloat3\s+inverseTransformDirection\s*\(/.test(finalVertHelpers + finalFragOnlyHelpers);
  const usesUrpPbr = /\bt2u_urpPbr\s*\(/.test(finalFragBody);
  const usesLitParts = /\bt2u_litDirectDiffuse\b/.test(finalFragBody);
  const usesCoat = /\bt2u_coatLight\b/.test(finalFragBody);
  const usesSheen = /\bt2u_sheenTint\b/.test(finalFragBody);
  const usesSceneFog = /\bt2u_sceneFog\s*\(/.test(finalFragBody);
  if (usesSceneFog) finalFragBody = finalFragBody.replace(/\bt2u_sceneFog\s*\(/g, 't2u_sceneFog(input._t2u_worldPos, ');
  const readsMainLight = /\bt2u_(?:mainLightDir|mainLightColor|ambient)\b/.test(finalFragBody);
  finalFragBody = finalFragBody
    .replace(/\bt2u_mainLightDir\b/g, 'T2U_FLIP_X(_t2u_ml.direction)')
    .replace(/\bt2u_mainLightColor\b/g, '(_t2u_ml.color * (_t2u_ml.distanceAttenuation * _t2u_ml.shadowAttenuation))')
    .replace(/\bt2u_ambient\s*\(/g, 't2u_ambientAt(');
  if (usesUrpPbr) {
    finalFragBody = finalFragBody.replace(/\bt2u_urpPbr\s*\(/g, 't2u_urpPbrEval(input._t2u_worldPos, input.positionCS, _t2u_ml, ');
  }
  const declaresOutgoingLight = /\bfloat3\s+outgoingLight\b/.test(finalFragBody);
  const usesOutgoingLight = !declaresOutgoingLight && /\boutgoingLight\b/.test(finalFragBody);
  const usesUrpShadows = usesOutgoingLight || usesExplicitUrpShadow || needsShadowSampleHelper || usesUrpPbr || usesSceneFog || readsMainLight;
  const hasTransformedVar = /\btransformed\b/.test(finalVertBody);
  const usesFragHelperFrontFacing = /\bgl_FrontFacing\b/.test(finalFragOnlyHelpers);
  if (usesFragHelperFrontFacing) {
    finalFragOnlyHelpers = finalFragOnlyHelpers.replace(/\bgl_FrontFacing\b/g, '_t2u_frontFacing');
  }
  const usesFrontFacing = usesFragHelperFrontFacing || /\bt2uFrontFacing\b/.test(finalFragBody);
  const needsInstanceID = instancedAttributes.length > 0 || hasInstancedMatrix || /\bt2uInstanceID\b/.test(finalVertBody);
  const localPosExpr = hasTransformedVar ? 'transformed' : 'input.positionOS.xyz';
  const worldPosExpr = hasInstancedMatrix
    ? `mul(_t2u_im, float4(${localPosExpr}, 1.0)).xyz`
    : localPosExpr;

  const isAdditive = shaderMeta.blending === 'Additive';
  const isMultiply = shaderMeta.blending === 'Multiply';
  const factors = Array.isArray(shaderMeta.blendFactors) && shaderMeta.blendFactors.length === 3 && shaderMeta.blendFactors.every((w) => BLEND_WORDS.test(w)) ? shaderMeta.blendFactors : null;
  const isTransparent = Boolean(shaderMeta.transparent || isAdditive || isMultiply || factors);
  const zWrite = shaderMeta.depthWrite === false || isTransparent ? 'Off' : 'On';
  const blendLine = factors
    ? `            Blend ${factors[0]} ${factors[1]}\n${factors[2] === 'Add' ? '' : `            BlendOp ${factors[2]}\n`}`
    : isAdditive
    ? (shaderMeta.premultipliedAlpha ? '            Blend One One\n' : '            Blend SrcAlpha One, One One\n')
    : (isMultiply
      ? '            Blend DstColor Zero\n'
      : (isTransparent ? '            Blend SrcAlpha OneMinusSrcAlpha\n' : ''));
  const cullMode = shaderMeta.side === 'Back' ? 'Front' : shaderMeta.side === 'Double' ? 'Off' : 'Back';
  const alphaToMask = shaderMeta.alphaToCoverage ? '            AlphaToMask On\n' : '';
  const offsetLine = shaderMeta.polygonOffset
    ? `            Offset ${formatFloat(shaderMeta.polygonOffsetFactor ?? -1)}, ${formatFloat(shaderMeta.polygonOffsetUnits ?? -1)}\n`
    : '';
  const renderType = isTransparent ? 'Transparent' : 'Opaque';
  const isBackgroundSky = !isTransparent && shaderMeta.side === 'Back' && shaderMeta.depthWrite === false;
  // ZD #55: Detect raw WebGL NDC clip-space shaders (e.g. fullscreen background quads writing
  // `gl_Position = vec4(pos.xy, 1.0, 1.0)` without projectionMatrix). In DX12 Reverse-Z, z=+1.0
  // is the NEAR plane instead of the FAR plane and blocks the entire 3D scene!
  const vertBodyNoComments = stripComments(finalVertBody);
  const isRawNdcClipSpace = !isBackgroundSky
    && /\boutput\.positionCS\s*=/.test(vertBodyNoComments)
    && !/\boutput\.positionCS\s*=\s*mul\s*\(/.test(vertBodyNoComments)
    && !/\b(?:UNITY_MATRIX_P|UNITY_MATRIX_VP|UNITY_MATRIX_MVP|TransformObjectToHClip|TransformWorldToHClip)\b/.test(vertBodyNoComments + '\n' + stripComments(finalVertHelpers));
  const effectiveZWrite = isRawNdcClipSpace ? 'Off' : zWrite;
  const effectiveCull = isRawNdcClipSpace ? 'Off' : cullMode;
  // ZD #31: Honor Three.js material.depthTest === false (ZTest Always) and mesh.renderOrder (Queue offset)
  const zTestLine = (isBackgroundSky || isRawNdcClipSpace || shaderMeta.depthTest === false) ? '            ZTest Always\n' : '';
  if (isBackgroundSky && !shaderMeta.fixedSky) {
    finalVertBody = finalVertBody.replace(/\binput\.positionOS\.xyz\b/g, 'normalize(input.positionOS.xyz)');
  }
  // T2UDisplayFog adds the page's fog to every solid pixel but these. Drawn last so nothing covers the mark
  const blur = (usesUrpPbr || readsMainLight) && !shaderMeta.usedByInstancedMesh && shaderMeta.receivesShadow !== false ? shaderMeta.shadowBlur : null;
  const ownEnv = usesUrpPbr ? shaderMeta.ownEnv : null;
  const hlslOf = (at) => `float3(${[0, 1, 2].map((c) => formatFloat(ownEnv.ambient?.[at + c] ?? 0)).join(', ')})`;
  if (ownEnv) {
    propertiesLines.push('        _T2UOwnEnv ("envMap", Cube) = "" {}');
    textureDeclLines.push('            TEXTURECUBE(_T2UOwnEnv);', '            SAMPLER(sampler_T2UOwnEnv);');
  }
  const marksNoFog = shaderMeta.sceneFog === true && !usesSceneFog && !isTransparent && effectiveZWrite === 'On' && !shaderMeta.stencil;
  const baseQueue = marksNoFog ? 'AlphaTest+20' : isTransparent ? 'Transparent' : (isRawNdcClipSpace ? 'Background+10' : (isBackgroundSky ? 'Background' : 'Geometry'));
  const ro = Math.max(-50, Math.min(50, Math.round(Number(shaderMeta.renderOrder) || 0)));
  const renderQueue = (ro === 0 || isRawNdcClipSpace) ? baseQueue : marksNoFog ? `AlphaTest+${20 + Math.max(-19, Math.min(29, ro))}` : (ro > 0 ? `${baseQueue}+${ro}` : `${baseQueue}${ro}`);
  // ZD #44: Emit native Unity ShaderLab Stencil block (strict allowlist validation)
  const st = shaderMeta.stencil;
  const clampByte = (v, fb) => (Number.isFinite(Number(v)) ? Math.max(0, Math.min(255, Math.round(Number(v)))) : fb);
  const stencilBlock = st
    ? `            Stencil\n            {\n                Ref ${clampByte(st.ref, 0)}\n                ReadMask ${clampByte(st.readMask, 255)}\n                WriteMask ${clampByte(st.writeMask, 255)}\n                Comp ${STENCIL_COMP_ALLOW.has(st.comp) ? st.comp : 'Always'}\n                Pass ${STENCIL_OP_ALLOW.has(st.pass) ? st.pass : 'Keep'}\n                Fail ${STENCIL_OP_ALLOW.has(st.fail) ? st.fail : 'Keep'}\n                ZFail ${STENCIL_OP_ALLOW.has(st.zFail) ? st.zFail : 'Keep'}\n            }\n`
    : marksNoFog ? '            Stencil { Ref 1 WriteMask 1 Comp Always Pass Replace }\n' : '';
  // ZD #45: Local clipping planes in Unity world space
  const clipPlanes = Array.isArray(shaderMeta.clippingPlanes) ? shaderMeta.clippingPlanes.filter((p) => Array.isArray(p) && p.length === 4) : [];
  const usesClipPlanes = clipPlanes.length > 0;
  const planeSides = clipPlanes.map((p) => `dot(input._t2u_clipWorldPos, float3(${formatFloat(p[0])}, ${formatFloat(p[1])}, ${formatFloat(p[2])})) + ${formatFloat(p[3])}`);
  const clipFragStatements = usesClipPlanes
    ? (shaderMeta.clipIntersection
      ? [planeSides.reduce((all, side) => `max(${all}, ${side})`)]
      : planeSides).map((side) => `                clip(${side});`).join('\n') + '\n'
    : '';

  // The translated GLSL keeps running in Three.js space, where world and object X point the other way
  [finalVertBody, finalFragBody, finalVertHelpers, finalFragOnlyHelpers] = [finalVertBody, finalFragBody, finalVertHelpers, finalFragOnlyHelpers].map((code) => toThreeSpace(code, bakesInstanceMatrix, mat3Uniforms));
  const endClip = 'output.positionCS.y *= _ProjectionParams.x;';
  finalVertBody = finalVertBody.replace(/\breturn output;/g, `{ ${endClip} return output; }`);
  const worldPosUnity = hasInstancedMatrix ? `T2U_FLIP_X(${worldPosExpr})` : `TransformObjectToWorld(T2U_FLIP_X(${worldPosExpr}))`;

  const customAttrFields = customAttributes
    .map((a, idx) => `                ${glslTypeToHlsl(a.glslType)} ${escapeHlslIdent(a.name)} : TEXCOORD${idx + 1};`)
    .join('\n');

  const instancedBufferDecls = [
    ...(hasInstancedMatrix ? ['            StructuredBuffer<float4x4> _t2u_inst_matrix;'] : []),
    ...instancedAttributes.map((a) => `            StructuredBuffer<float4> _t2u_inst_${a.name};`),
  ].join('\n');

  const instancedLocalLoads = [
    ...(hasInstancedMatrix ? ['                float4x4 _t2u_im = mul(T2U_FLIP_MATRIX, mul(_t2u_inst_matrix[input.t2uInstanceID], T2U_FLIP_MATRIX));'] : []),
    ...instancedAttributes.map((a) => {
      const hlslT = glslTypeToHlsl(a.glslType);
      const swizzle = a.glslType === 'float' || a.glslType === 'int' ? '.x'
        : a.glslType === 'vec2' ? '.xy'
        : a.glslType === 'vec3' ? '.xyz'
        : '';
      return `                ${hlslT} ${a.name} = _t2u_inst_${a.name}[input.t2uInstanceID]${swizzle};`;
    }),
  ].join('\n');

  const varyingFieldsList = varyings.map((v, idx) => {
    const qual = v.flat ? 'nointerpolation ' : v.noperspective ? 'noperspective ' : '';
    return `                ${qual}${glslTypeToHlsl(v.glslType)} ${escapeHlslIdent(v.name)} : TEXCOORD${idx};`;
  });
  let extraVaryingTexcoord = varyings.length;
  if (usesUrpShadows) {
    varyingFieldsList.push(`                float3 _t2u_worldPos : TEXCOORD${extraVaryingTexcoord++};`);
  }
  if (usesClipPlanes) {
    varyingFieldsList.push(`                float3 _t2u_clipWorldPos : TEXCOORD${extraVaryingTexcoord++};`);
  }
  if (usesPointCoord) {
    varyingFieldsList.push(`                float2 _t2u_pointCoord : TEXCOORD${extraVaryingTexcoord++};`);
  }
  const varyingFields = varyingFieldsList.join('\n');

  const indent = (text, spaces) =>
    text
      .split('\n')
      .map((line) => (line.trim() ? ' '.repeat(spaces) + line.trim() : ''))
      .join('\n');

  const canCastInstancedMatrixShadow = !isTransparent && !isBackgroundSky && !isRawNdcClipSpace && shaderMeta.side !== 'Back' && hasInstancedMatrix;
  const canCastStandardShadow = !isTransparent && !isBackgroundSky && !isRawNdcClipSpace && shaderMeta.side !== 'Back' && instancedAttributes.length === 0 && !hasInstancedMatrix;
  const shadowCasterPass = (canCastStandardShadow || canCastInstancedMatrixShadow) ? `
        Pass
        {
            Name "ShadowCaster"
            Tags { "LightMode" = "ShadowCaster" }
            ZWrite On
            ZTest LEqual
            ColorMask 0
            Cull ${cullMode}

            HLSLPROGRAM
            #pragma target 4.5
            #pragma vertex ShadowPassVertex
            #pragma fragment ShadowPassFragment
${shaderMeta.usedByInstancedMesh ? '            #pragma multi_compile_instancing\n' : ''}            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Shadows.hlsl"

            float3 _LightDirection;
${canCastInstancedMatrixShadow ? '            StructuredBuffer<float4x4> _t2u_inst_matrix;\n' : ''}            struct ShadowAttributes
            {
                float4 positionOS : POSITION;
                float3 normalOS   : NORMAL;
${canCastInstancedMatrixShadow ? '                uint t2uInstanceID : SV_InstanceID;\n' : ''}                UNITY_VERTEX_INPUT_INSTANCE_ID
            };
            struct ShadowVaryings
            {
                float4 positionCS : SV_POSITION;
            };
            ShadowVaryings ShadowPassVertex(ShadowAttributes input)
            {
                ShadowVaryings output;
                UNITY_SETUP_INSTANCE_ID(input);
${canCastInstancedMatrixShadow ? `                float4x4 _t2u_im = _t2u_inst_matrix[input.t2uInstanceID];
                float3 posWS = mul(_t2u_im, float4(input.positionOS.xyz, 1.0)).xyz;
                float3 normWS = normalize(mul((float3x3)_t2u_im, input.normalOS));` : `                float3 posWS = TransformObjectToWorld(input.positionOS.xyz);
                float3 normWS = TransformObjectToWorldNormal(input.normalOS);`}
                output.positionCS = TransformWorldToHClip(ApplyShadowBias(posWS, normWS, _LightDirection));
${SHADOW_PANCAKING_HLSL}                return output;
            }
            half4 ShadowPassFragment(ShadowVaryings input) : SV_TARGET { return 0; }
            ENDHLSL
        }` : '';

  const mergedDefines = { ...(shaderMeta.defines || {}) };
  if (hasInstancedMatrix && !('USE_INSTANCING' in mergedDefines)) {
    mergedDefines.USE_INSTANCING = 1;
  }
  if (hasInstancedColor && !('USE_INSTANCING_COLOR' in mergedDefines)) {
    mergedDefines.USE_INSTANCING_COLOR = 1;
  }
  const userDefinesLines = Object.entries(mergedDefines)
    .filter(([k, v]) => isSafeIdent(k) && v !== false && v !== undefined && v !== null)
    .map(([k, v]) => {
      if (v === true || v === '') return `            #define ${k} 1`;
      const s = String(v).trim();
      if (!SAFE_DEFINE_VAL_RE.test(s) || BLOCKED_SHADERLAB_IDENTS_RE.test(s)) return null;
      return `            #define ${k} ${s}`;
    })
    .filter(Boolean)
    .join('\n');

  // Detect varyings referenced as globals inside fragment helper functions (valid in GLSL, needs `static` bridge in HLSL)
  const fragHelperGlobalVaryings = [];
  if (finalFragOnlyHelpers) {
    for (const v of varyings) {
      const esc = escapeHlslIdent(v.name);
      const escRe = escapeRegExp(esc);
      const usedRe = new RegExp(`(?<!\\.)\\b${escRe}\\b`);
      const paramRe = new RegExp(`\\b(?:float[234]?|int[234]?|uint[234]?)\\s+${escRe}\\b`);
      if (usedRe.test(finalFragOnlyHelpers) && !paramRe.test(finalFragOnlyHelpers)) {
        fragHelperGlobalVaryings.push({ ...v, esc });
      }
    }
  }

  // Same for attributes read by a vertex helper
  const vertHelperGlobals = finalVertHelpers
    ? [...customAttributes.map((a) => ({ glslType: a.glslType, esc: escapeHlslIdent(a.name), from: `input.${escapeHlslIdent(a.name)}` })),
      ...instancedAttributes.map((a) => ({ glslType: a.glslType, esc: a.name, from: null }))]
      .filter(({ esc }) => new RegExp(`(?<!\\.)\\b${escapeRegExp(esc)}\\b`).test(finalVertHelpers)
        && !new RegExp(`\\b(?:float[234]?|int[234]?|uint[234]?)\\s+${escapeRegExp(esc)}\\b`).test(finalVertHelpers))
    : [];
  const vertHelperStatics = vertHelperGlobals.map((g) => `            static ${glslTypeToHlsl(g.glslType)} ${g.esc};\n`).join('');
  const vertHelperLoads = vertHelperGlobals.filter((g) => g.from).map((g) => `                ${g.esc} = ${g.from};\n`).join('');
  // An instanced one is loaded into the static itself: a local of the same name would hide it from the helper
  const instancedLoads = instancedLocalLoads.split('\n').map((line) => {
    const g = vertHelperGlobals.find((h) => !h.from && line.includes(` ${h.esc} = _t2u_inst_`));
    return g ? line.replace(/^(\s*)\w+ /, '$1') : line;
  }).join('\n');

  // The fragment shader runs for its discards only; the compiler drops the rest
  const displacedShadow = shaderMeta.displacedShadow && !isTransparent && !isBackgroundSky && !isRawNdcClipSpace;
  const displacedShadowPass = (program) => {
    const callsFrag = !usesFragDepth && /\b(?:discard|clip)\b/.test(finalFragBody + finalFragOnlyHelpers);
    return `
        Pass
        {
            Name "ShadowCaster"
            Tags { "LightMode" = "ShadowCaster" }
            ZWrite On
            ZTest LEqual
            ColorMask 0
            Cull ${cullMode}

${program
    .replace('#pragma vertex vert', '#pragma vertex ShadowPassVertex')
    .replace('#pragma fragment frag', '#pragma fragment ShadowPassFragment')
    .replace(/ *#include "Packages\/com\.unity\.render-pipelines\.universal\/ShaderLibrary\/Core\.hlsl"\n/, (line) => `${line}${line.replace('Core.hlsl', 'Shadows.hlsl')}`)
    .replace(/ *ENDHLSL\s*$/, '')}
            float3 _LightDirection;
            Varyings ShadowPassVertex(Attributes input)
            {
                Varyings output = vert(input);
                // The clip position already is the light's; ApplyShadowBias only ever adds an offset
                float3 offsetWS = ApplyShadowBias(float3(0.0, 0.0, 0.0), _LightDirection, _LightDirection);
                output.positionCS += mul(UNITY_MATRIX_VP, float4(offsetWS, 0.0));
${SHADOW_PANCAKING_HLSL}                return output;
            }
            half4 ShadowPassFragment(Varyings input${usesFrontFacing ? ', bool t2uFrontFacing : SV_IsFrontFace' : ''}) : SV_Target
            {
${callsFrag ? `                frag(input${usesFrontFacing ? ', t2uFrontFacing' : ''});\n` : ''}                return 0;
            }
            ENDHLSL
        }`;
  };

  const source = `// Generated deterministically by T2U v2.0.0 (Three.js to Unity — 0 AI tokens)
// Copyright (c) 2026 Liam DB (DevLiamDb) — Non-Monetized License: https://github.com/DevLiamDb/T2U
// Source Three.js shader: ${sanitizeCommentText(shaderMeta.name)} (${sanitizeCommentText(shaderMeta.type)})
Shader "Three2Unity/${safeName}"
{
    Properties
    {
${propertiesLines.join('\n')}
    }

    SubShader
    {
        Tags
        {
            "RenderPipeline" = "UniversalPipeline"
            "RenderType" = "${renderType}"
            "Queue" = "${renderQueue}"
        }

        Pass
        {
            Name "UniversalForward"
            Tags { "LightMode" = "UniversalForward" }

            Cull ${effectiveCull}
            ZWrite ${effectiveZWrite}
${zTestLine}${offsetLine}${alphaToMask}${blendLine}${stencilBlock}
            HLSLPROGRAM
            #pragma target 4.5
            #pragma vertex vert
            #pragma fragment frag
${shaderMeta.usedByInstancedMesh ? '            #pragma multi_compile_instancing\n' : ''}${usesUrpShadows ? '            #pragma multi_compile _ _MAIN_LIGHT_SHADOWS _MAIN_LIGHT_SHADOWS_CASCADE\n            #define _SHADOWS_SOFT 1 // each light says for itself whether it is soft\n' : ''}${usesUrpPbr ? '            #pragma multi_compile _ _ADDITIONAL_LIGHTS\n            #pragma multi_compile_fragment _ _ADDITIONAL_LIGHT_SHADOWS\n            #pragma multi_compile_fragment _ _LIGHT_COOKIES\n            #pragma multi_compile _ _FORWARD_PLUS\n            #pragma multi_compile _ _CLUSTER_LIGHT_LOOP\n' : ''}${usesSceneFog ? SCENE_FOG_KEYWORDS : ''}
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"
${usesUrpShadows ? '            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Lighting.hlsl"\n' : ''}${THREE_SPACE_HLSL}${bakesInstanceMatrix ? '            #define _t2u_im T2U_MATRIX_M // the instance and its parents in one\n' : ''}${userDefinesLines ? '\n' + userDefinesLines + '\n' : ''}

            struct Attributes
            {
                float4 positionOS : POSITION;
                float3 normalOS   : NORMAL;
                float2 uv         : TEXCOORD0;
                float4 color      : COLOR;
${customAttrFields ? customAttrFields + '\n' : ''}${needsInstanceID ? '                uint t2uInstanceID : SV_InstanceID;\n' : ''}${/\bt2uVertexID\b/.test(finalVertBody) ? '                uint t2uVertexID : SV_VertexID;\n' : ''}                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
${varyingFields}
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

${textureDeclLines.join('\n')}
${instancedBufferDecls ? instancedBufferDecls + '\n' : ''}${globalArrayLines.join('\n')}
            CBUFFER_START(UnityPerMaterial)
${cbufferLines.join('\n')}
            CBUFFER_END
${needsShadowSampleHelper ? `
            static float _t2u_urpShadow;
${shaderMeta.ownShadowMaps ? `            float t2u_shadowSample(Texture2D t, float3 p)
            {
                uint w, h;
                t.GetDimensions(w, h);
                float2 at = p.xy * float2(w, h) - 0.5;
                int2 a = clamp(int2(floor(at)), 0, int2(w, h) - 1), b = min(a + 1, int2(w, h) - 1);
                float4 depth = float4(t.Load(int3(a, 0)).r, t.Load(int3(b.x, a.y, 0)).r, t.Load(int3(a.x, b.y, 0)).r, t.Load(int3(b, 0)).r);
                float4 lit = step(p.z, depth);
                at = frac(at);
                return lerp(lerp(lit.x, lit.y, at.x), lerp(lit.z, lit.w, at.x), at.y);
            }` : '            float t2u_shadowSample(Texture2D t, float3 p) { return _t2u_urpShadow; }'}
            float4 t2u_shadowSample(Texture2D t, float2 uv) { return float4(_t2u_urpShadow, _t2u_urpShadow, _t2u_urpShadow, 1.0); }
` : ''}${needsUnpackHelper ? `
            float2 t2u_unpackHalf2x16(uint v) { return float2(f16tof32(v & 0xFFFFu), f16tof32(v >> 16)); }
            float2 t2u_unpackSnorm2x16(uint v) { int x = (int)(v << 16) >> 16; int y = (int)v >> 16; return clamp(float2(x, y) / 32767.0, -1.0, 1.0); }
` : ''}${needsMatDiagHelper ? `
            float2x2 t2u_mat2(float s) { return float2x2(s,0, 0,s); }
            float3x3 t2u_mat3(float s) { return float3x3(s,0,0, 0,s,0, 0,0,s); }
            float4x4 t2u_mat4(float s) { return float4x4(s,0,0,0, 0,s,0,0, 0,0,s,0, 0,0,0,s); }
` : ''}${needsTypedHelpers ? TYPED_PASS_HLSL : ''}${needsTexSizeHelper ? `
            int2 t2u_textureSize(Texture2D t) { uint w, h; t.GetDimensions(w, h); return int2(w, h); }
            int3 t2u_textureSize(Texture3D t) { uint w, h, d; t.GetDimensions(w, h, d); return int3(w, h, d); }
` : ''}${needsModHelper ? `
            float t2u_mod(float x, float y) { return x - y * floor(x / y); }
            float2 t2u_mod(float2 x, float2 y) { return x - y * floor(x / y); }
            float2 t2u_mod(float2 x, float y) { return x - y * floor(x / y); }
            float3 t2u_mod(float3 x, float3 y) { return x - y * floor(x / y); }
            float3 t2u_mod(float3 x, float y) { return x - y * floor(x / y); }
            float4 t2u_mod(float4 x, float4 y) { return x - y * floor(x / y); }
            float4 t2u_mod(float4 x, float y) { return x - y * floor(x / y); }
` : ''}${needsInverseTransformDir ? `
            float3 inverseTransformDirection(float3 dir, float4x4 m) { return normalize(mul(float4(dir, 0.0), m).xyz); }
` : ''}${blur ? `
            #if defined(_MAIN_LIGHT_SHADOWS) || defined(_MAIN_LIGHT_SHADOWS_CASCADE)
            // The page's own shadow edge: x is the distance to what casts the shadow, y how far its filter reaches
            static const float2 t2u_blur[${blur.length / 2}] = { ${Array.from({ length: blur.length / 2 }, (_, i) => `float2(${formatFloat(blur[i * 2])}, ${formatFloat(blur[i * 2 + 1])})`).join(', ')} };
            float t2u_blurAt(float gap) {
                float reach = t2u_blur[0].y;
                for (int i = 1; i < ${blur.length / 2}; i++) reach = lerp(reach, t2u_blur[i].y, saturate((gap - t2u_blur[i - 1].x) / (t2u_blur[i].x - t2u_blur[i - 1].x)));
                return reach;
            }
            #endif
            float t2u_pageShadow(float3 worldPos) {
                #if defined(_MAIN_LIGHT_SHADOWS) || defined(_MAIN_LIGHT_SHADOWS_CASCADE)
                float3 facing = cross(ddy(worldPos), ddx(worldPos));
                #ifdef _MAIN_LIGHT_SHADOWS_CASCADE
                int cascade = (int)ComputeCascadeIndex(worldPos);
                float2 tile = float2(0.5, _MainLightShadowmapSize.w * 1.5 < _MainLightShadowmapSize.z ? 1.0 : 0.5);
                #else
                int cascade = 0;
                float2 tile = 1.0;
                #endif
                float4x4 m = _MainLightWorldToShadow[cascade];
                float3 perMetre = float3(length(m[0].xyz), length(m[1].xyz), length(m[2].xyz));
                if (perMetre.x < 1e-6) return 1.0;
                float3 right = m[0].xyz / perMetre.x, up = m[1].xyz / perMetre.y, away = m[2].xyz / perMetre.z;
                float3 at = mul(m, float4(worldPos, 1.0)).xyz;
                // Samples slide along the surface, or a sloping one would shade itself
                float slope = dot(facing, away);
                slope = (slope < 0.0 ? -1.0 : 1.0) * max(abs(slope), 0.1 * length(facing) + 1e-12);
                float3 stepX = float3(perMetre.x, 0.0, -perMetre.z * dot(facing, right) / slope);
                float3 stepY = float3(0.0, perMetre.y, -perMetre.z * dot(facing, up) / slope);
                float2 low = floor(at.xy / tile) * tile + _MainLightShadowmapSize.xy, high = low + tile - 2.0 * _MainLightShadowmapSize.xy;
                float widest = 0.0;
                for (int w = 0; w < ${blur.length / 2}; w++) widest = max(widest, t2u_blur[w].y);
                float found = 0.0, gap = 0.0;
                for (int i = -2; i <= 2; i++) for (int j = -2; j <= 2; j++) {
                    float3 p = at + (stepX * i + stepY * j) * (widest * 0.5);
                    float there = LOAD_TEXTURE2D(_MainLightShadowmapTexture, int2(clamp(p.xy, low, high) * _MainLightShadowmapSize.zw)).r;
                    #if UNITY_REVERSED_Z
                    float over = there - p.z;
                    #else
                    float over = p.z - there;
                    #endif
                    if (over > 0.0) { found += 1.0; gap += over; }
                }
                float lit = 1.0;
                if (found > 0.0) {
                    float reach = max(t2u_blurAt(gap / found / perMetre.z), 2.0 * _MainLightShadowmapSize.x / perMetre.x) / 3.5;
                    // Turned a little, so that no two samples meet a straight edge at once
                    float3 a = (stepX * 0.98995 + stepY * 0.14142) * reach, b = (stepY * 0.98995 - stepX * 0.14142) * reach;
                    lit = 0.0;
                    for (int k = -3; k <= 3; k++) for (int l = -3; l <= 3; l++) {
                        float3 p = at + a * k + b * l;
                        lit += SAMPLE_TEXTURE2D_SHADOW(_MainLightShadowmapTexture, sampler_LinearClampCompare, float3(clamp(p.xy, low, high), p.z));
                    }
                    lit /= 49.0;
                }
                return lerp(lerp(1.0, lit, _MainLightShadowParams.x), 1.0, GetMainLightShadowFade(worldPos));
                #else
                return 1.0;
                #endif
            }
` : ''}${ownEnv ? `
            // This material has an envMap of its own in Three.js
            float3 t2u_ownAmbient(float up) {
                return lerp(${hlslOf(3)}, up > 0.0 ? ${hlslOf(0)} : ${hlslOf(6)}, abs(up));
            }
            float3 t2u_ownReflection(float3 dir, float rough) {
                return SAMPLE_TEXTURECUBE_LOD(_T2UOwnEnv, sampler_T2UOwnEnv, dir, rough * (1.7 - 0.7 * rough) * 6.0).rgb * ${formatFloat(ownEnv.intensity)};
            }
` : ''}${usesUrpPbr || readsMainLight ? `
            float3 t2u_ambientAt(float3 nW) { return max(SampleSH(normalize(T2U_FLIP_X(nW)))${ownEnv ? ` + t2u_ownAmbient(normalize(nW).y)` : ''}, 0.0); }
` : ''}${usesUrpPbr ? `
            float3 t2u_pbrLightContrib(float3 albedo, float3 nW, float3 vW, float rough, float metal, float3 lightDir, float3 lightCol) {
                // BRDF_GGX of Three.js. URP lights leave out the 1/PI, so it is left out of the distribution too
                float ndotl = saturate(dot(nW, lightDir));
                float ndotv = saturate(dot(nW, vW));
                float3 hDir = normalize(lightDir + vW);
                float ndoth = saturate(dot(nW, hDir));
                float a2 = pow(rough, 4.0);
                float d = ndoth * ndoth * (a2 - 1.0) + 1.0;
                float vis = 0.5 / max(ndotl * sqrt(a2 + (1.0 - a2) * ndotv * ndotv) + ndotv * sqrt(a2 + (1.0 - a2) * ndotl * ndotl), 1e-6);
                float3 F0 = lerp(float3(0.04, 0.04, 0.04), albedo, metal);
                float3 fresnel = F0 + (1.0 - F0) * pow(1.0 - saturate(dot(vW, hDir)), 5.0);
                return (albedo * (1.0 - metal) + fresnel * (vis * a2 / (d * d))) * lightCol * ndotl;
            }
${usesLitParts ? '            static float3 t2u_litAmbient, t2u_litDirectDiffuse, t2u_litDirectSpecular, t2u_litIndirectDiffuse, t2u_litIndirectSpecular;\n' : ''}${usesCoat ? `            static float t2u_coat, t2u_coatRough, t2u_coatFresnel;
            static float3 t2u_coatNormal, t2u_coatLight;
            float3 t2u_coatN() { return normalize(T2U_FLIP_X(t2u_coatNormal)); }
` : ''}${usesSheen ? `            static float3 t2u_sheenTint, t2u_sheenLight;
            static float t2u_sheenRough;
            void t2u_addSheen(float3 N, float3 V, float3 L, float3 lightCol) {
                float ndotl = saturate(dot(N, L)), ndotv = saturate(dot(N, V)), ndoth = saturate(dot(N, normalize(L + V)));
                float invAlpha = 1.0 / (t2u_sheenRough * t2u_sheenRough);
                float d = (2.0 + invAlpha) * pow(max(1.0 - ndoth * ndoth, 0.0078125), invAlpha * 0.5) * 0.5;
                t2u_sheenLight += t2u_sheenTint * lightCol * (ndotl * d * saturate(1.0 / max(4.0 * (ndotl + ndotv - ndotl * ndotv), 1e-6)));
            }
            float t2u_sheenOfSky(float ndotv) {
                float r = t2u_sheenRough, r2 = r * r;
                float a = r < 0.25 ? -339.2 * r2 + 161.4 * r - 25.9 : -8.48 * r2 + 14.3 * r - 9.95;
                float b = r < 0.25 ? 44.0 * r2 - 23.7 * r + 3.26 : 1.97 * r2 - 3.27 * r + 0.72;
                return min(exp(a * ndotv + b) + (r < 0.25 ? 0.0 : 0.1 * (r - 0.25)), 3.14159);
            }
` : ''}            float3 t2u_urpPbrEval(float3 worldPos, float4 positionCS, Light mainLight, float3 albedo, float3 nW, float rough, float metal, float3 emissive, float ao) {
                float3 N = normalize(T2U_FLIP_X(nW));
                float3 V = normalize(GetWorldSpaceViewDir(worldPos));
                float3 col = albedo * (1.0 - metal) * t2u_ambientAt(nW) * ao;
                // ZD #51: Sample URP HDRI/Skybox GlossyEnvironmentReflection (IBL) for mirror-smooth water & metals
                float ndotv = saturate(dot(N, V));
                float3 F0 = lerp(float3(0.04, 0.04, 0.04), albedo, metal);
                // three.js's own approximation of how much of the sky a surface sends back
                float4 dfg = rough * float4(-1.0, -0.0275, -0.572, 0.022) + float4(1.0, 0.0425, 1.04, -0.04);
                float2 fab = float2(-1.04, 1.04) * (min(dfg.x * dfg.x, exp2(-9.28 * ndotv)) * dfg.x + dfg.y) + dfg.zw;
                float3 fresnel = max(F0 * fab.x + fab.y, 0.0);
                float3 bounced = F0 + (1.0 - F0) * 0.047619;
                fresnel += fresnel * bounced / (1.0 - (1.0 - fab.x - fab.y) * bounced) * (1.0 - fab.x - fab.y);
                float3 envRefl = ${ownEnv ? 't2u_ownReflection(reflect(-V, N), rough)' : 'GlossyEnvironmentReflection(reflect(-V, N), rough, 1.0)'};
                col += envRefl * fresnel * ao;${usesLitParts ? `
                t2u_litIndirectSpecular = envRefl * fresnel * ao;
                t2u_litIndirectDiffuse = col - t2u_litIndirectSpecular;
                t2u_litAmbient = t2u_ambientAt(nW) * ao;
                t2u_litDirectDiffuse = 0.0;
                float3 indirect = col;` : ''}${usesCoat ? `
                float coatEdge = pow(1.0 - saturate(dot(t2u_coatN(), V)), 5.0);
                t2u_coatFresnel = 0.04 + 0.96 * coatEdge;
                t2u_coatLight = ${ownEnv ? 't2u_ownReflection(reflect(-V, t2u_coatN()), t2u_coatRough)' : 'GlossyEnvironmentReflection(reflect(-V, t2u_coatN()), t2u_coatRough, 1.0)'} * (0.04 + (max(1.0 - t2u_coatRough, 0.04) - 0.04) * coatEdge);` : ''}${usesSheen ? `
                t2u_sheenLight = t2u_ambientAt(nW) * t2u_sheenTint * (t2u_sheenOfSky(ndotv) * ao);` : ''}
                float3 bend = max(abs(ddx(N)), abs(ddy(N)));
                rough = min(max(rough, 0.0525) + min(max(bend.x, max(bend.y, bend.z)), 0.3), 1.0);
                col += t2u_pbrLightContrib(albedo, N, V, rough, metal, mainLight.direction, mainLight.color * mainLight.distanceAttenuation * mainLight.shadowAttenuation);${usesLitParts ? `
                t2u_litDirectDiffuse += albedo * (1.0 - metal) * mainLight.color * mainLight.distanceAttenuation * mainLight.shadowAttenuation * saturate(dot(N, mainLight.direction));` : ''}${usesCoat ? `
                t2u_coatLight += t2u_pbrLightContrib(0.0, t2u_coatN(), V, t2u_coatRough, 0.0, mainLight.direction, mainLight.color * mainLight.distanceAttenuation * mainLight.shadowAttenuation);` : ''}${usesSheen ? `
                t2u_addSheen(N, V, mainLight.direction, mainLight.color * mainLight.distanceAttenuation * mainLight.shadowAttenuation);` : ''}
                #if defined(_ADDITIONAL_LIGHTS)
                InputData inputData = (InputData)0;
                inputData.positionWS = worldPos;
                inputData.normalizedScreenSpaceUV = GetNormalizedScreenSpaceUV(positionCS);
                // Unity 6000.0 calls it USE_FORWARD_PLUS
                #if (defined(USE_CLUSTER_LIGHT_LOOP) && USE_CLUSTER_LIGHT_LOOP) || (defined(USE_FORWARD_PLUS) && USE_FORWARD_PLUS)
                for (uint dli = 0u; dli < min(URP_FP_DIRECTIONAL_LIGHTS_COUNT, MAX_VISIBLE_LIGHTS); ++dli) {
                    Light dl = GetAdditionalLight(dli, worldPos, half4(1.0, 1.0, 1.0, 1.0));
                    col += t2u_pbrLightContrib(albedo, N, V, rough, metal, dl.direction, dl.color * dl.distanceAttenuation * dl.shadowAttenuation);${usesLitParts ? `
                    t2u_litDirectDiffuse += albedo * (1.0 - metal) * dl.color * dl.distanceAttenuation * dl.shadowAttenuation * saturate(dot(N, dl.direction));` : ''}${usesCoat ? `
                    t2u_coatLight += t2u_pbrLightContrib(0.0, t2u_coatN(), V, t2u_coatRough, 0.0, dl.direction, dl.color * dl.distanceAttenuation * dl.shadowAttenuation);` : ''}${usesSheen ? `
                    t2u_addSheen(N, V, dl.direction, dl.color * dl.distanceAttenuation * dl.shadowAttenuation);` : ''}
                }
                #endif
                uint pixelLightCount = GetAdditionalLightsCount();
                LIGHT_LOOP_BEGIN(pixelLightCount)
                    Light al = GetAdditionalLight(lightIndex, worldPos, half4(1.0, 1.0, 1.0, 1.0));
                    col += t2u_pbrLightContrib(albedo, N, V, rough, metal, al.direction, al.color * al.distanceAttenuation * al.shadowAttenuation);${usesLitParts ? `
                    t2u_litDirectDiffuse += albedo * (1.0 - metal) * al.color * al.distanceAttenuation * al.shadowAttenuation * saturate(dot(N, al.direction));` : ''}${usesCoat ? `
                    t2u_coatLight += t2u_pbrLightContrib(0.0, t2u_coatN(), V, t2u_coatRough, 0.0, al.direction, al.color * al.distanceAttenuation * al.shadowAttenuation);` : ''}${usesSheen ? `
                    t2u_addSheen(N, V, al.direction, al.color * al.distanceAttenuation * al.shadowAttenuation);` : ''}
                LIGHT_LOOP_END
                #endif${usesLitParts ? '\n                t2u_litDirectSpecular = col - indirect - t2u_litDirectDiffuse;' : ''}
                return col + emissive;
            }
            float3 t2u_urpPbrEval(float3 worldPos, float4 positionCS, Light mainLight, float3 albedo, float3 nW, float rough, float metal, float3 emissive) {
                return t2u_urpPbrEval(worldPos, positionCS, mainLight, albedo, nW, rough, metal, emissive, 1.0);
            }
` : ''}${untonemapExposure > 0 ? `
            // three.js leaves this material out of ACES tone mapping; URP tone maps the whole screen, so cancel it here
            float3 t2u_untonemap(float3 c, float exposure) {
                float3 v = mul(float3x3(0.643038, 0.311187, 0.045775, 0.059269, 0.931436, 0.009295, 0.005962, 0.063929, 0.930118), saturate(c));
                float3 a = 1.0 - 0.983729 * v;
                float3 b = 0.0245786 - 0.432951 * v;
                float3 k = -0.000090537 - 0.238081 * v;
                float3 x = (sqrt(max(b * b - 4.0 * a * k, 0.0)) - b) / (2.0 * a);
                return clamp(mul(float3x3(1.764741, -0.675778, -0.088963, -0.147028, 1.160252, -0.013224, -0.036337, -0.162436, 1.198773), x), 0.0, 3.5) / exposure; // brighter values only wash out saturated colours
            }
` : ''}${usesOutput ? `
            half4 t2u_out(float4 c) {${needsSrgbToLinear ? `
                #ifndef UNITY_COLORSPACE_GAMMA
                c.rgb = pow(max(c.rgb, 0.0), 2.2);
                #endif` : ''}${remapsAlpha ? `
                // Dark colours must cover more and bright ones less to land on the same mix; exact at alpha 0 and 1
                float cover = saturate(c.a);
                c.a = lerp(1.0 - pow(1.0 - cover, 2.2), pow(cover, 2.2), saturate(dot(c.rgb, float3(0.2126, 0.7152, 0.0722))));` : ''}${untonemapExposure > 0 ? `
                c.rgb = t2u_untonemap(c.rgb, ${untonemapExposure.toFixed(5)});${shaderMeta.blending === 'Additive' ? ` // black must add nothing\n                c.rgb = max(c.rgb - t2u_untonemap(float3(0.0, 0.0, 0.0), ${untonemapExposure.toFixed(5)}), 0.0);` : ''}` : ''}
                return (half4)c;
            }
` : ''}${finalVertHelpers ? '\n' + vertHelperStatics + indent(finalVertHelpers, 12) + '\n' : ''}
            Varyings vert(Attributes input)
            {
                Varyings output = (Varyings)0;
                UNITY_SETUP_INSTANCE_ID(input);
                UNITY_TRANSFER_INSTANCE_ID(input, output);
                float2 _t2u_uv = float2(input.uv.x, 1.0 - input.uv.y);
                input.positionOS.x = -input.positionOS.x;
                input.normalOS.x = -input.normalOS.x;
${instancedLoads ? instancedLoads + '\n' : ''}${vertHelperLoads}${indent(finalVertBody, 16)}
                ${endClip}
${usesUrpShadows ? `                output._t2u_worldPos = ${worldPosUnity};\n` : ''}${usesClipPlanes ? `                output._t2u_clipWorldPos = ${worldPosUnity};\n` : ''}${usesPointCoord ? '                output._t2u_pointCoord = float2(input.uv.x, 1.0 - input.uv.y);\n' : ''}${isBackgroundSky && shaderMeta.fixedSky ? `                output.positionCS.z = UNITY_RAW_FAR_CLIP_VALUE * output.positionCS.w; // never cut by the far plane\n` : isBackgroundSky ? `                output.positionCS = TransformWorldToHClip(_WorldSpaceCameraPos + normalize(T2U_FLIP_X(input.positionOS.xyz)) * 500.0);\n` : ''}${isRawNdcClipSpace ? `                #if defined(UNITY_REVERSED_Z)\n                output.positionCS.z = (output.positionCS.w - output.positionCS.z) * 0.5;\n                #elif !defined(SHADER_API_GLCORE) && !defined(SHADER_API_GLES3) && !defined(SHADER_API_WEBGL)\n                output.positionCS.z = (output.positionCS.z + output.positionCS.w) * 0.5;\n                #endif\n` : ''}                return output;
            }
${usesFragColorBridge ? '            static float4 _t2u_fragColor;\n' : ''}${usesFragHelperFrontFacing ? '            static bool _t2u_frontFacing;\n' : ''}${usesFragHelperPointCoord ? '            static float2 _t2u_pointCoord;\n' : ''}${fragHelperGlobalVaryings.length > 0 ? '\n' + fragHelperGlobalVaryings.map((v) => `            static ${glslTypeToHlsl(v.glslType)} ${v.esc};`).join('\n') + '\n' : ''}${finalFragOnlyHelpers ? '\n' + indent(finalFragOnlyHelpers, 12) + '\n' : ''}
${usesSceneFog ? `            float3 t2u_sceneFog(float3 worldPos, float3 c) {
                float depth = max(-TransformWorldToView(worldPos).z - _ProjectionParams.y, 0.0);
                return MixFog(c, ComputeFogFactorZ0ToFar(depth));
            }
` : ''}            half4 frag(Varyings input${usesFrontFacing ? ', bool t2uFrontFacing : SV_IsFrontFace' : ''}${usesFragDepth ? ', out float t2uFragDepth : SV_Depth' : ''}) : SV_Target
            {
                UNITY_SETUP_INSTANCE_ID(input);
${clipFragStatements}${usesFragColorBridge ? '                _t2u_fragColor = float4(0.0, 0.0, 0.0, 1.0);\n' : ''}${usesFragHelperFrontFacing ? '                _t2u_frontFacing = t2uFrontFacing;\n' : ''}${usesFragHelperPointCoord ? '                _t2u_pointCoord = input._t2u_pointCoord;\n' : ''}${fragHelperGlobalVaryings.length > 0 ? fragHelperGlobalVaryings.map((v) => `                ${v.esc} = input.${v.esc};`).join('\n') + '\n' : ''}${usesUrpShadows ? '                float4 _t2u_sc = TransformWorldToShadowCoord(input._t2u_worldPos);\n                Light _t2u_ml = GetMainLight(_t2u_sc);\n' : ''}${blur ? '                _t2u_ml.shadowAttenuation = t2u_pageShadow(input._t2u_worldPos);\n' : ''}${usesUrpShadows && shaderMeta.receivesShadow === false ? '                _t2u_ml.shadowAttenuation = 1.0;\n' : ''}${usesExplicitUrpShadow ? '                float t2u_urpShadow = _t2u_ml.shadowAttenuation;\n' : ''}${needsShadowSampleHelper ? '                _t2u_urpShadow = _t2u_ml.shadowAttenuation;\n' : ''}${usesOutgoingLight ? '                float3 outgoingLight = float3(_t2u_ml.shadowAttenuation, _t2u_ml.shadowAttenuation, _t2u_ml.shadowAttenuation);\n' : ''}${indent(finalFragBody, 16)}
            }
            ENDHLSL
        }${displacedShadow ? '//T2U_SHADOW//' : shadowCasterPass}
    }
}
`;
  const program = source.slice(source.indexOf('            HLSLPROGRAM'), source.indexOf('ENDHLSL') + 'ENDHLSL'.length);
  const hlslSource = steadyHashes(source.replace('//T2U_SHADOW//', () => displacedShadowPass(program)));

  return {
    unityShaderName: `Three2Unity/${safeName}`,
    unityShaderFile: `unity-shaders/${safeName}.shader`,
    hlslSource,
    propertyMappings,
    diagnostics: [...preparedVert.diagnostics, ...preparedFrag.diagnostics, ...diagnostics],
    customAttributeChannels: customAttributes.map((a, idx) => ({ name: a.name, glslType: a.glslType, texcoord: idx + 1 })),
  };
}
