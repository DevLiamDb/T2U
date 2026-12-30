/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
/**
 * T2U Watchdog v2 ("Chien de Garde Omniscient") — 100% Deterministic, Zero-AI.
 *
 * Five automated verification layers:
 *  Layer 1 — Structural HLSL Validator (balanced delimiters, 2-arg mul(), .mul(),
 *            hasInstancedMatrix Forward+Shadow parity, DX12 Integer CBUFFER, nointerpolation, residual GLSL).
 *  Layer 2 — Dual Real DirectX Compilers: Microsoft `fxc.exe` (DX11 vs_5_0/ps_5_0)
 *            AND `dxc.exe` (DX12 SM 6.0 vs_6_0/ps_6_0) against a Unity 6 URP HLSL stub header.
 *  Layer 3 — Auto C# Schema Parser + Codebase Meta-Auditor (parses T2UManifestModels.cs
 *            automatically, verifies C# field accesses & JS<->C# schema parity + anti-patterns).
 *  Layer 4 — 300+ Shader Adversarial & Real Three.js ShaderLib + Seeded Mutation Fuzzer.
 *  Layer 5 — Deep Binary Bundle Scanner (GLB JSON/accessors, .t2utex headers/pixels,
 *            .attrs.bin & instanced matrix float32 NaN/Inf/det checks, manifest cross-refs & schema).
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as THREE from 'three';
import { compileThreeShaderToURP } from '../shaders/compile-urp.js';

function findWindowsKitTool(exeName) {
  if (process.platform !== 'win32') return null;
  const kitsRoot = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin';
  if (!fs.existsSync(kitsRoot)) return null;
  try {
    const versions = fs
      .readdirSync(kitsRoot)
      .filter((d) => /^10\./.test(d))
      .sort()
      .reverse();
    for (const v of versions) {
      const cand = path.join(kitsRoot, v, 'x64', exeName);
      if (fs.existsSync(cand)) return cand;
    }
  } catch {
    return null;
  }
  return null;
}

export function findLocalFxc() {
  return findWindowsKitTool('fxc.exe');
}

export function findLocalDxc() {
  return findWindowsKitTool('dxc.exe');
}

/** Drops `#ifdef NAME` code no variant compiles: NAME is neither defined, nor a keyword, nor one of Unity's own. */
function withoutDeadBranches(code) {
  const known = new Set([...code.matchAll(/^\s*#\s*(?:define|pragma)\s+(.*)$/gm)].flatMap((m) => m[1].match(/\w+/g) ?? []));
  const never = (name) => !known.has(name) && !/^(?:_|UNITY_|SHADER_)/.test(name);
  const stack = [];
  return code.split('\n').filter((line) => {
    const test = line.match(/^\s*#\s*(ifdef|ifndef|if|elif|else|endif)\b\s*(\w*)/);
    if (!test) return stack.every((live) => live !== false);
    const [, word, name] = test;
    if (word === 'endif') stack.pop();
    else if (word === 'elif') stack[stack.length - 1] = null;
    else if (word === 'else') stack[stack.length - 1] = stack.at(-1) === null ? null : !stack.at(-1);
    else stack.push(word === 'if' || !never(name) ? null : word === 'ifndef');
    return false;
  }).join('\n');
}

/**
 * Strips C/HLSL comments and string literals (preserving newlines).
 */
export function stripCommentsAndStrings(src) {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      continue;
    }
    if (ch === '"') {
      out += '""';
      i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\' && i + 1 < src.length) i += 2;
        else i++;
      }
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function splitTopLevelArgs(inner) {
  const args = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    if (c === ',' && depth === 0) {
      args.push(cur.trim());
      cur = '';
    } else {
      cur += c;
    }
  }
  if (cur.trim().length > 0 || args.length > 0) args.push(cur.trim());
  return args;
}

export function extractHlslPasses(shaderSrc) {
  const passes = [];
  const re = /HLSLPROGRAM([\s\S]*?)ENDHLSL/g;
  let m;
  let idx = 0;
  while ((m = re.exec(shaderSrc)) !== null) {
    const before = shaderSrc.slice(Math.max(0, m.index - 400), m.index);
    const nameMatch = before.match(/Name\s+"([^"]+)"/);
    const passName = nameMatch ? nameMatch[1] : idx === 0 ? 'UniversalForward' : `Pass_${idx}`;
    const body = m[1];
    const vertMatch = body.match(/#pragma\s+vertex\s+(\w+)/);
    const fragMatch = body.match(/#pragma\s+fragment\s+(\w+)/);
    passes.push({
      passName,
      vertEntry: vertMatch ? vertMatch[1] : 'vert',
      fragEntry: fragMatch ? fragMatch[1] : 'frag',
      code: body,
    });
    idx++;
  }
  return passes;
}

/* ============================================================================
 * LAYER 1 — Structural HLSL Validator
 * ============================================================================ */
export function validateHlslStructure(shaderSrc, label = 'shader') {
  const issues = [];
  if (typeof shaderSrc !== 'string' || !shaderSrc.includes('Shader "Three2Unity/')) {
    issues.push({ severity: 'CRITICAL', code: 'INVALID_SHADER_HEADER', target: label, detail: 'Missing Shader "Three2Unity/..." header' });
    return issues;
  }

  const clean = stripCommentsAndStrings(shaderSrc);

  // 1. Delimiter balance
  let paren = 0, brace = 0, bracket = 0;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (c === '(') paren++;
    else if (c === ')') paren--;
    else if (c === '{') brace++;
    else if (c === '}') brace--;
    else if (c === '[') bracket++;
    else if (c === ']') bracket--;
    if (paren < 0 || brace < 0 || bracket < 0) {
      issues.push({ severity: 'CRITICAL', code: 'UNBALANCED_DELIMITERS', target: label, detail: `Unmatched closing delimiter '${c}'` });
      break;
    }
  }
  if (paren !== 0 || brace !== 0 || bracket !== 0) {
    issues.push({ severity: 'CRITICAL', code: 'UNBALANCED_DELIMITERS', target: label, detail: `Unbalanced delimiters (paren=${paren}, brace=${brace}, bracket=${bracket})` });
  }

  const passes = extractHlslPasses(shaderSrc);
  if (passes.length === 0) {
    issues.push({ severity: 'CRITICAL', code: 'NO_HLSL_PASS', target: label, detail: 'No HLSLPROGRAM block found' });
    return issues;
  }

  // 2. DX12 SRP Batcher Int vs Integer check
  const propsBlock = shaderSrc.match(/Properties\s*\{([\s\S]*?)\n\s*\}/);
  if (propsBlock) {
    const legacyIntProps = [...propsBlock[1].matchAll(/(_\w+)\s*\([^)]*,\s*Int\s*\)/g)].map((x) => x[1]);
    for (const pName of legacyIntProps) {
      if (new RegExp(`\\bint\\s+${pName}\\b`).test(clean)) {
        issues.push({
          severity: 'HIGH',
          code: 'DX12_INT_CBUFFER_MISMATCH',
          target: label,
          detail: `Property ${pName} uses legacy ShaderLab 'Int' (float) with 'int' in CBUFFER — use 'Integer' instead`,
        });
      }
    }
  }

  // 3. Per-pass HLSL structural checks
  for (const pass of passes) {
    const pc = stripCommentsAndStrings(pass.code);

    // 3a. Every mul(...) must have strictly 2 non-empty arguments & never `.mul(`
    const mulRe = /\bmul\s*\(/g;
    let mm;
    while ((mm = mulRe.exec(pc)) !== null) {
      const prevChar = mm.index > 0 ? pc[mm.index - 1] : '';
      if (prevChar === '.') {
        issues.push({
          severity: 'CRITICAL',
          code: 'MEMBER_MUL_CORRUPTION',
          target: `${label}:${pass.passName}`,
          detail: `Corrupted member call '.mul(...)' near "${pc.slice(Math.max(0, mm.index - 16), mm.index + 32).replace(/\s+/g, ' ')}"`,
        });
      }
      let j = mm.index + mm[0].length;
      let d = 1;
      const start = j;
      while (j < pc.length && d > 0) {
        if (pc[j] === '(') d++;
        else if (pc[j] === ')') d--;
        j++;
      }
      if (d !== 0) {
        issues.push({ severity: 'CRITICAL', code: 'UNCLOSED_MUL', target: `${label}:${pass.passName}`, detail: 'Unclosed mul(...) call' });
        continue;
      }
      const inner = pc.slice(start, j - 1);
      const args = splitTopLevelArgs(inner);
      if (args.length !== 2 || !args[0] || !args[1]) {
        issues.push({
          severity: 'CRITICAL',
          code: 'INVALID_MUL_ARITY',
          target: `${label}:${pass.passName}`,
          detail: `mul() has ${args.length} argument(s) instead of 2: mul(${inner.slice(0, 90)})`,
        });
      }
    }

    // 3b. Residual GLSL tokens
    const forbidden = [
      { re: /\bgl_FragColor\b/, msg: 'gl_FragColor' },
      { re: /\bgl_Position\b/, msg: 'gl_Position' },
      { re: /\bgl_PointCoord\b/, msg: 'gl_PointCoord' },
      { re: /\bgl_VertexID\b/, msg: 'gl_VertexID' },
      { re: /\bgl_PointSize\b/, msg: 'gl_PointSize' },
      { re: /\btexture2D\s*\(/, msg: 'texture2D()' },
      { re: /\btextureCube\s*\(/, msg: 'textureCube()' },
      { re: /\bdFdx\s*\(/, msg: 'dFdx()' },
      { re: /\bdFdy\s*\(/, msg: 'dFdy()' },
      { re: /\buniform\s+sampler/, msg: 'uniform sampler*' },
      { re: /\b(?:vec[234]|ivec[234]|uvec[234]|bvec[234]|mat[234])\s*\(/, msg: 'GLSL vec/mat constructor' },
      { re: /(?<!\w)input\.(?:normalOS|positionOS|uv)\s*=/, msg: 'Assignment to read-only input.*' },
    ];
    const live = withoutDeadBranches(pc);
    for (const f of forbidden) {
      if (f.re.test(live)) {
        issues.push({ severity: 'CRITICAL', code: 'RESIDUAL_GLSL', target: `${label}:${pass.passName}`, detail: `Untranslated GLSL construct: ${f.msg}` });
      }
    }

    // 3c. Integer varyings must declare nointerpolation
    const varyMatch = pc.match(/struct\s+Varyings\s*\{([\s\S]*?)\}/);
    if (varyMatch) {
      for (const line of varyMatch[1].split('\n')) {
        const trimmed = line.trim();
        if (/^(?:int|uint|int[234]|uint[234])\s+\w+\s*:\s*TEXCOORD/.test(trimmed)) {
          issues.push({
            severity: 'HIGH',
            code: 'INT_VARYING_NO_FLAT',
            target: `${label}:${pass.passName}`,
            detail: `Integer varying missing 'nointerpolation': ${trimmed}`,
          });
        }
      }
    }

    // 3d. Instanced matrix parity in vertex shader
    if (/\bStructuredBuffer<float4x4>\s+_t2u_inst_matrix\b/.test(pc)) {
      const bodyOf = (name) => {
        const start = pc.match(new RegExp(`\\b${name}\\s*\\([^)]*\\)\\s*\\{`));
        if (!start) return pc;
        const from = start.index + start[0].length;
        let to = from;
        for (let depth = 1; to < pc.length && depth > 0; to++) depth += pc[to] === '{' ? 1 : pc[to] === '}' ? -1 : 0;
        return pc.slice(from, to - 1);
      };
      let vertBody = bodyOf(pass.vertEntry);
      if (/=\s*vert\s*\(\s*input\s*\)/.test(vertBody)) vertBody = bodyOf('vert');
      const usesImForProj =
        /TransformWorldToHClip\s*\([^;]*_t2u_im|mul\s*\(\s*(?:UNITY|T2U)_MATRIX_V\s*,\s*mul\s*\(\s*_t2u_im|float4\s+_t2u_wp\s*=\s*mul\s*\(\s*_t2u_im|mul\s*\(\s*UNITY_MATRIX_VP\s*,\s*mul\s*\(\s*_t2u_im|float3\s+posWS\s*=\s*mul\s*\(\s*_t2u_im/.test(vertBody) ||
        /\b([A-Za-z_]\w*)\s*=\s*mul\s*\([^;]*_t2u_im[^;]*\)\s*;[\s\S]*?(?:TransformWorldToHClip|UNITY_MATRIX_VP|(?:UNITY|T2U)_MATRIX_V)\s*\([^;]*\b\1\b/.test(vertBody);
      // Or through variables of the page's own: m = mul(m, _t2u_im); world = mul(m, p); wp = world.xyz
      const carriers = new Set(['_t2u_im']);
      const carries = (text) => (text.match(/[A-Za-z_]\w*/g) ?? []).some((w) => carriers.has(w));
      const assignments = [...vertBody.matchAll(/(?:^|[;{}])\s*(?:float[234]?(?:x[234])?\s+)?([A-Za-z_][\w.]*)\s*[-+*]?=(?!=)([^;]*)/g)];
      for (const [, name, value] of assignments) if (carries(value)) carriers.add(name.split('.')[0]);
      const projects = assignments.some(([, name, value]) => name === 'output.positionCS' && carries(value));
      if (!usesImForProj && !projects) {
        issues.push({
          severity: 'CRITICAL',
          code: 'INSTANCED_MATRIX_BYPASSED',
          target: `${label}:${pass.passName}`,
          detail: `_t2u_inst_matrix is bound, but ${pass.vertEntry}() does not transform clip-space position by _t2u_im`,
        });
      }
    }
  }

  return issues;
}

/* ============================================================================
 * LAYER 2 — Dual Real DirectX Compilers (FXC DX11 SM5.0 + DXC DX12 SM6.0)
 * ============================================================================ */
export const URP_HLSL_STUB_HEADER = `
#define UNITY_SETUP_INSTANCE_ID(x)
#define UNITY_TRANSFER_INSTANCE_ID(a, b)
#define UNITY_VERTEX_INPUT_INSTANCE_ID
#define UNITY_VERTEX_OUTPUT_STEREO
#define CBUFFER_START(name) cbuffer name {
#define CBUFFER_END }
#define TEXTURE2D(name) Texture2D name
#define TEXTURE2D_ARRAY(name) Texture2DArray name
#define TEXTURE3D(name) Texture3D name
#define TEXTURECUBE(name) TextureCube name
#define SAMPLER(name) SamplerState name
#define SAMPLE_TEXTURE2D(t, s, uv) (t).Sample((s), (uv))
#define SAMPLE_TEXTURE2D_LOD(t, s, uv, lod) (t).SampleLevel((s), (uv), (lod))
#define SAMPLE_TEXTURE2D_BIAS(t, s, uv, b) (t).SampleBias((s), (uv), (b))
#define SAMPLE_TEXTURE2D_GRAD(t, s, uv, dx, dy) (t).SampleGrad((s), (uv), (dx), (dy))
#define SAMPLE_TEXTURE2D_ARRAY(t, s, uv, idx) (t).Sample((s), float3((uv), (idx)))
#define SAMPLE_TEXTURE2D_ARRAY_LOD(t, s, uv, idx, lod) (t).SampleLevel((s), float3((uv), (idx)), (lod))
#define SAMPLE_TEXTURE3D(t, s, uvw) (t).Sample((s), (uvw))
#define SAMPLE_TEXTURE3D_LOD(t, s, uvw, lod) (t).SampleLevel((s), (uvw), (lod))
#define SAMPLE_TEXTURECUBE(t, s, dir) (t).Sample((s), (dir))
#define SAMPLE_TEXTURECUBE_LOD(t, s, dir, lod) (t).SampleLevel((s), (dir), (lod))
#define LOAD_TEXTURE2D_LOD(t, coord, lod) (t).Load(int3((coord), (lod)))
#define LOAD_TEXTURE2D_ARRAY_LOD(t, coord, slice, lod) (t).Load(int4((coord), (slice), (lod)))
#define LOAD_TEXTURE3D_LOD(t, coord, lod) (t).Load(int4((coord), (lod)))
#define PI 3.14159265359
#define TWO_PI 6.28318530718
#define HALF_PI 1.57079632679
#define FLT_EPSILON 1.192092896e-07
#define real float
#define real2 float2
#define real3 float3
#define real4 float4
#define half float
#define half2 float2
#define half3 float3
#define half4 float4
#define LIGHT_LOOP_BEGIN(count) for (uint lightIndex = 0u; lightIndex < (count); ++lightIndex) {
#define LIGHT_LOOP_END }

cbuffer UnityPerFrameStub {
    float4x4 UNITY_MATRIX_M;
    float4x4 UNITY_MATRIX_I_M;
    float4x4 UNITY_MATRIX_V;
    float4x4 UNITY_MATRIX_I_V;
    float4x4 UNITY_MATRIX_P;
    float4x4 UNITY_MATRIX_VP;
    float4x4 UNITY_MATRIX_MV;
    float4x4 UNITY_MATRIX_IT_MV;
    float4 _Time;
    float4 _SinTime;
    float4 _CosTime;
    float4 _ScreenParams;
    float4 _ProjectionParams;
    float3 _WorldSpaceCameraPos;
    float4 unity_FogColor;
    float4 unity_FogParams;
    float4 unity_AmbientSky;
    float4 unity_AmbientEquator;
    float4 unity_AmbientGround;
};

struct Light {
    float3 direction;
    float3 color;
    float distanceAttenuation;
    float shadowAttenuation;
};
struct InputData {
    float3 positionWS;
    float2 normalizedScreenSpaceUV;
};

float4 TransformObjectToHClip(float3 p) { return mul(UNITY_MATRIX_VP, mul(UNITY_MATRIX_M, float4(p, 1.0))); }
float4 TransformWorldToHClip(float3 p) { return mul(UNITY_MATRIX_VP, float4(p, 1.0)); }
float3 TransformObjectToWorld(float3 p) { return mul(UNITY_MATRIX_M, float4(p, 1.0)).xyz; }
float3 TransformObjectToWorldNormal(float3 n) { return normalize(mul((float3x3)UNITY_MATRIX_M, n)); }
float3 TransformWorldToView(float3 p) { return mul(UNITY_MATRIX_V, float4(p, 1.0)).xyz; }
float ComputeFogFactorZ0ToFar(float z) { return saturate(z * 0.001); }
float3 MixFog(float3 c, float f) { return lerp(c, float3(1,1,1), f); }
float3 GetWorldSpaceViewDir(float3 p) { return _WorldSpaceCameraPos - p; }
float4 TransformWorldToShadowCoord(float3 p) { return float4(p, 1.0); }
#define UNITY_NEAR_CLIP_VALUE (0.0)
#define UNITY_RAW_FAR_CLIP_VALUE (0.0)
float3 ApplyShadowBias(float3 p, float3 n, float3 ld) { return p + n * 0.01 + ld * 0.01; }
Light GetMainLight() { Light l; l.direction = float3(0,1,0); l.color = float3(1,1,1); l.distanceAttenuation = 1; l.shadowAttenuation = 1; return l; }
Light GetMainLight(float4 sc) { return GetMainLight(); }
uint GetAdditionalLightsCount() { return 0u; }
Light GetAdditionalLight(uint idx, float3 posWS) { return GetMainLight(); }
float3 SampleSH(float3 n) { return unity_AmbientSky.rgb; }
float3 GlossyEnvironmentReflection(float3 r, float3 p, float rough, float occ) { return unity_AmbientSky.rgb; }
float3 GlossyEnvironmentReflection(float3 r, float rough, float occ) { return unity_AmbientSky.rgb; }
float2 GetNormalizedScreenSpaceUV(float4 posCS) { return posCS.xy / max(_ScreenParams.xy, 1.0); }
`;

function compileShaderPassesWithTool(shaderSrc, label, toolPath, kind) {
  if (!toolPath) return { ran: false, issues: [] };
  const passes = extractHlslPasses(shaderSrc);
  const issues = [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `t2u-${kind}-`));
  try {
    for (let i = 0; i < passes.length; i++) {
      const pass = passes[i];
      // Normalize backslash-newline continuations so split `#include \` directives cannot bypass validation
      // Comments go too: "/**/#include" is a directive for the compiler. It is given this text, not the original
      const normalizedCode = pass.code
        .replace(/\\\r?\n/g, '')
        .replace(/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\r\n]*/g, (c) => c.replace(/[^\n]+/g, ' '));
      const SAFE_UNITY_INCLUDE_RE = /^#\s*include\s+"Packages\/com\.unity\.render-pipelines\.[A-Za-z0-9_./-]+"\s*$/;
      const includeLines = [...normalizedCode.matchAll(/(?:#|%:|\?\?=)\s*include[^\n]*/g)].map((m) => m[0]);
      const unsafeIncludes = includeLines.filter((line) => !SAFE_UNITY_INCLUDE_RE.test(line) || line.includes('..'));
      if (unsafeIncludes.length > 0) {
        issues.push({
          severity: 'CRITICAL',
          code: 'UNSAFE_HLSL_INCLUDE',
          target: `${label} [pass ${i}]`,
          detail: `Blocked untrusted #include directive before ${kind.toUpperCase()}: ${unsafeIncludes[0].trim().slice(0, 120)}`,
        });
        continue;
      }
      const cleaned = normalizedCode
        .replace(/^\s*#\s*include\s+"Packages\/com\.unity\.render-pipelines\.[A-Za-z0-9_./-]+"\s*$/gm, '// [stubbed unity include]')
        .replace(/^\s*#\s*pragma\b[^\n]*$/gm, '// [pragma]');
      const hlslPath = path.join(tmpDir, `pass_${i}.hlsl`);
      fs.writeFileSync(hlslPath, URP_HLSL_STUB_HEADER + '\n' + cleaned, 'utf8');

      const profiles = kind === 'dxc'
        ? [[pass.vertEntry, 'vs_6_0'], [pass.fragEntry, 'ps_6_0']]
        : [[pass.vertEntry, 'vs_5_0'], [pass.fragEntry, 'ps_5_0']];

      for (const [entry, profile] of profiles) {
        const args = kind === 'dxc'
          ? ['-nologo', '-T', profile, '-E', entry, '-Od', hlslPath]
          : ['/nologo', '/T', profile, '/E', entry, '/O0', hlslPath];
        try {
          execFileSync(toolPath, args, { stdio: 'pipe', timeout: 15000 });
        } catch (err) {
          if (err.code === 'ETIMEDOUT') {
            issues.push({ severity: 'MEDIUM', code: `${kind.toUpperCase()}_TIMEOUT`, target: `${label}:${pass.passName}:${entry}`, detail: 'compiler took over 15 s, shader not checked' });
            continue;
          }
          const stderr = String(err.stderr || err.stdout || err.message || '');
          const errorLines = stderr
            .split(/\r?\n/)
            .filter((l) => /error\s*(?:X\d+)?:?/i.test(l) || /syntax error/i.test(l))
            .slice(0, 4);
          issues.push({
            severity: 'CRITICAL',
            code: kind === 'dxc' ? 'DXC_COMPILE_ERROR' : 'FXC_COMPILE_ERROR',
            target: `${label}:${pass.passName}:${entry}`,
            detail: errorLines.length ? errorLines.join(' | ') : stderr.slice(0, 260),
          });
        }
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  return { ran: true, issues };
}

export function compileShaderWithFxc(shaderSrc, label = 'shader', fxcPath = findLocalFxc()) {
  return compileShaderPassesWithTool(shaderSrc, label, fxcPath, 'fxc');
}

export function compileShaderWithDxc(shaderSrc, label = 'shader', dxcPath = findLocalDxc()) {
  return compileShaderPassesWithTool(shaderSrc, label, dxcPath, 'dxc');
}

/* ============================================================================
 * LAYER 3 — Auto C# Schema Parser + Codebase Meta-Auditor
 * ============================================================================ */

/**
 * Automatically parses every `[Serializable] public class T2U*` and its public fields
 * from `T2UManifestModels.cs` — zero hardcoded field lists!
 */
export function parseCSharpManifestSchema(repoRoot) {
  const modelsPath = path.join(repoRoot, 'unity-package/com.three2unity.importer/Editor/T2UManifestModels.cs');
  const src = stripCommentsAndStrings(fs.readFileSync(modelsPath, 'utf8'));
  const schema = {};
  const classRe = /public\s+class\s+(T2U\w+)\s*\{([\s\S]*?)\}/g;
  let m;
  while ((m = classRe.exec(src)) !== null) {
    const clsName = m[1];
    const body = m[2];
    const fields = new Map();
    const fieldRe = /public\s+([A-Za-z0-9_<>\[\]]+)\s+([A-Za-z_]\w*)\s*(?:=[^;]+)?;/g;
    let fm;
    while ((fm = fieldRe.exec(body)) !== null) {
      fields.set(fm[2], fm[1]);
    }
    schema[clsName] = fields;
  }
  return schema;
}

const KNOWN_JS_ONLY_MANIFEST_FIELDS = {
  T2UManifest: new Set(['coordinateSystem', 'stats', 'animations', 'names']),
  T2URenderer: new Set(['backgroundColor']),
  T2UTexture: new Set(['encoding', 'colorSpace']),
  // glTFast already brings these in from scene.glb
  T2UMaterial: new Set(['id', 'type', 'color', 'roughness', 'metalness', 'opacity', 'transparent', 'side', 'maps', 'shaderId']),
  T2UShader: new Set(['displayBlend', 'shadowBlur', 'fog', 'sceneFog', 'vertexFile', 'fragmentFile', 'uniforms', 'defines', 'propertyMappings', 'onBeforeCompile', 'blending', 'depthTest', 'renderOrder', 'alphaToCoverage', 'polygonOffset', 'polygonOffsetFactor', 'polygonOffsetUnits', 'premultipliedAlpha', 'displayReferred', 'untonemapExposure', 'stencil', 'clippingPlanes', 'clipIntersection', 'blendFactors', 'receivesShadow', 'hasInstancedMatrix', 'instancedAttributeNames', 'usedByInstancedMesh', 'displacedShadow', 'fixedSky', 'constantAttributes', 'steadyAttributes', 'ownShadowMaps']),
  T2UOwnEnv: new Set(['intensity', 'ambient']),
  T2UInstancedMesh: new Set(['matrices']),
  T2UGameplayHook: new Set(['userData']),
  T2UShaderProperty: new Set(['value', 'autoCameraPos']),
};

// For people and tools that read the manifest, or already written into the .shader files
const UNREAD_ON_PURPOSE = new Set([
  'T2UManifest.formatVersion', 'T2UManifest.generator', 'T2UManifest.repository', 'T2UManifest.license', 'T2UEffect.reason',
  'T2USource.exportedAt', 'T2USource.threeVersion', 'T2UFiles.handoff', 'T2UTexture.flipY', 'T2UTexture.repeat', 'T2UTexture.offset',
  'T2UCustomAttrChannel.glslType', 'T2UShaderProperty.uniformName', 'T2UShaderProperty.arraySize', 'T2UShader.depthWrite',
  'T2UShader.conversionStatus', 'T2UShader.conversionNotes', 'T2UShader.transparent', 'T2UMeshAttrDescriptor.itemSize',
  'T2UInstancedProcAttr.itemSize', 'T2UInstancedProceduralEntry.frustumCulled', 'T2UInstancedMesh.count', 'T2UCollider.geometryType',
]);

/**
 * Verifies a real `manifest.json` object recursively against the auto-parsed C# schema.
 */
export function auditManifestAgainstCSharpSchema(manifest, schema, label = 'manifest.json') {
  const issues = [];
  const reportedUnknown = new Set();
  const checkObject = (obj, clsName, loc) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    const fields = schema[clsName];
    if (!fields) return;
    const allowedJsOnly = KNOWN_JS_ONLY_MANIFEST_FIELDS[clsName] || new Set();
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined) continue;
      if (!fields.has(k) && !allowedJsOnly.has(k)) {
        const dedupKey = `${clsName}.${k}`;
        if (!reportedUnknown.has(dedupKey)) {
          reportedUnknown.add(dedupKey);
          issues.push({
            severity: 'MEDIUM',
            code: 'SILENTLY_DROPPED_FIELD',
            target: `${label}:${loc}.${k}`,
            detail: `Field '${k}' emitted in JS manifest does not exist in C# ${clsName} (Unity JsonUtility silently drops it!)`,
          });
        }
        continue;
      }
      const csType = fields.get(k);
      if (!csType || v === null) continue;
      const listMatch = csType.match(/^List<(T2U\w+)>$/);
      if (listMatch && Array.isArray(v)) {
        for (let idx = 0; idx < v.length; idx++) {
          checkObject(v[idx], listMatch[1], `${loc}.${k}[${idx}]`);
        }
      } else if (schema[csType]) {
        checkObject(v, csType, `${loc}.${k}`);
      }
    }
  };
  checkObject(manifest, 'T2UManifest', 'manifest');
  return issues;
}

/**
 * Meta-auditor across all JS + C# source files (contracts + C# field access verifier + anti-patterns).
 */
export function auditCodebaseContracts(repoRoot) {
  const issues = [];
  const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

  const extractJs = read('src/extractor/extract.js');
  const probeJs = read('src/extractor/browser-probe.js');
  const compileJs = read('src/shaders/compile-urp.js');
  const importerCs = read('unity-package/com.three2unity.importer/Editor/T2UMapImporter.cs');
  const coordsCs = read('unity-package/com.three2unity.importer/Runtime/T2UCoords.cs');
  const schema = parseCSharpManifestSchema(repoRoot);

  // 1. Auto-verify C# schema parsed properly
  const expectedModels = ['T2UManifest', 'T2UTexture', 'T2UShader', 'T2UInstancedMesh', 'T2UInstancedProceduralEntry', 'T2UGameplayHook', 'T2ULight', 'T2UCamera'];
  for (const mName of expectedModels) {
    if (!schema[mName] || schema[mName].size === 0) {
      issues.push({ severity: 'CRITICAL', code: 'SCHEMA_PARSE_ERROR', target: 'T2UManifestModels.cs', detail: `Missing or empty model class ${mName}` });
    }
  }

  // A field that no C# line reads is a setting the user loses without a word
  const readers = ['T2UMapImporter.cs', 'T2UDrone.cs', 'T2UImporterWindow.cs']
    .map((f) => path.join(repoRoot, 'unity-package/com.three2unity.importer/Editor', f))
    .filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  for (const [cls, fields] of Object.entries(schema)) {
    for (const name of fields.keys()) {
      if (UNREAD_ON_PURPOSE.has(`${cls}.${name}`) || new RegExp(`\\.${name}\\b`).test(readers)) continue;
      issues.push({ severity: 'MEDIUM', code: 'FIELD_NEVER_READ', target: `T2UManifestModels.cs:${cls}.${name}`, detail: 'Exported and declared, but the importer never uses it' });
    }
  }

  // 2. Verify C# member accesses on typed manifest variables in T2UMapImporter.cs against real C# schema!
  // Catches typos like `im.prefabFile` (instead of `im.prefabMeshFile`) instantly without Unity!
  const importerClean = stripCommentsAndStrings(importerCs);
  const typedVarChecks = [
    ['im', 'T2UInstancedMesh'],
    ['sh', 'T2UShader'],
    ['prop', 'T2UShaderProperty'],
    ['srcCam', 'T2UCamera'],
    ['manifest', 'T2UManifest'],
  ];
  const systemMembers = new Set(['ToString', 'Equals', 'GetHashCode', 'GetType']);
  for (const [varName, clsName] of typedVarChecks) {
    const fields = schema[clsName];
    if (!fields) continue;
    const re = new RegExp(`(?<![A-Za-z0-9_.])\\b${varName}\\.([A-Za-z_]\\w*)`, 'g');
    let m;
    while ((m = re.exec(importerClean)) !== null) {
      const mem = m[1];
      if (systemMembers.has(mem)) continue;
      if (!fields.has(mem)) {
        issues.push({
          severity: 'CRITICAL',
          code: 'CSHARP_INVALID_SCHEMA_MEMBER',
          target: 'T2UMapImporter.cs',
          detail: `Access '${varName}.${mem}' does not exist on C# class '${clsName}'!`,
        });
      }
    }
  }

  // 3. Extension allowlist contract
  const allowedMatch = importerCs.match(/AllowedCopyExtensions\s*=[\s\S]*?\{([\s\S]*?)\}/);
  const allowedExts = new Set(
    allowedMatch ? [...allowedMatch[1].matchAll(/"(\.[a-z0-9]+)"/gi)].map((m) => m[1].toLowerCase()) : []
  );
  const requiredCopiedExts = ['.glb', '.png', '.jpg', '.jpeg', '.webp', '.shader', '.json', '.md', '.bin', '.bytes', '.t2utex'];
  for (const ext of requiredCopiedExts) {
    if (!allowedExts.has(ext)) {
      issues.push({
        severity: 'CRITICAL',
        code: 'CONTRACT_MISSING_EXT',
        target: 'T2UMapImporter.cs',
        detail: `Extension '${ext}' emitted by extract.js is missing from AllowedCopyExtensions`,
      });
    }
  }

  // 4. Material re-import must NOT destroy temporary Material after ApplyShaderProperties(..., arrayBindings)
  const applyIdx = importerCs.indexOf('ApplyShaderProperties(mat, sh, loadedTexturesById, arrayBindings)');
  const destroyMatIdx = importerCs.indexOf('UnityEngine.Object.DestroyImmediate(mat);');
  if (applyIdx !== -1 && destroyMatIdx !== -1 && destroyMatIdx > applyIdx && destroyMatIdx - applyIdx < 1200) {
    issues.push({
      severity: 'CRITICAL',
      code: 'CONTRACT_DESTROYED_ARRAY_BINDING_MAT',
      target: 'T2UMapImporter.cs',
      detail: 'Temporary Material is passed to ApplyShaderProperties(..., arrayBindings) and then destroyed on re-import!',
    });
  }

  // 5. Unity JsonUtility traps
  if (/if\s*\(\s*manifest\.lights\s*!=\s*null\s*\)/.test(importerClean)) {
    issues.push({ severity: 'HIGH', code: 'CONTRACT_JSONUTILITY_EMPTY_LIGHTS', target: 'T2UMapImporter.cs', detail: 'Must check manifest.lights.Count > 0' });
  }
  if (/im\.collider\s*!=\s*null\s*&&\s*im\.collider\.mode\s*!=\s*"none"/.test(importerCs)) {
    issues.push({ severity: 'HIGH', code: 'CONTRACT_JSONUTILITY_NULL_COLLIDER', target: 'T2UMapImporter.cs', detail: 'Must check !string.IsNullOrEmpty(im.collider.mode)' });
  }
  if (/entry\.instanceCount\s*<=\s*1\b/.test(importerClean)) {
    issues.push({ severity: 'MEDIUM', code: 'CONTRACT_SINGLE_INSTANCE_DROP', target: 'T2UMapImporter.cs', detail: 'Must check entry.instanceCount <= 0' });
  }

  // 6. Unguarded LookAt() anti-pattern in T2UMapImporter.cs
  for (const line of importerCs.split(/\r?\n/)) {
    if (/\.LookAt\s*\(/.test(line) && !/sqrMagnitude/.test(line)) {
      issues.push({ severity: 'MEDIUM', code: 'ANTIPATTERN_UNGUARDED_LOOKAT', target: 'T2UMapImporter.cs', detail: `Unguarded LookAt() can warn on zero vector: ${line.trim()}` });
    }
  }

  // 7. Non-fatal page.screenshot with timeout in extract.js
  if (!/try\s*\{[\s\S]{0,240}page\.screenshot\s*\([\s\S]{0,240}timeout\s*:/.test(extractJs)) {
    issues.push({ severity: 'CRITICAL', code: 'CONTRACT_FATAL_SCREENSHOT', target: 'src/extractor/extract.js', detail: 'page.screenshot() must be non-fatal with explicit timeout' });
  }

  // 8. Non-shader InstancedMesh > 250 must not vanish in browser-probe.js
  if (!/hasCustomShaderMat/.test(probeJs) && /obj\.count\s*>\s*250/.test(probeJs)) {
    issues.push({ severity: 'HIGH', code: 'CONTRACT_STD_INSTANCED_VANISH', target: 'src/extractor/browser-probe.js', detail: 'Standard PBR InstancedMesh > 250 must not route to instancedProcedural' });
  }

  // 9. T2UCoords NaN/zero-quaternion sanitization
  if (!/IsFinite/.test(coordsCs) || !/sqrMagnitude/.test(coordsCs)) {
    issues.push({ severity: 'HIGH', code: 'CONTRACT_UNSAFE_QUATERNION', target: 'Runtime/T2UCoords.cs', detail: 'T2UCoords must sanitize non-finite coordinates and zero quaternions' });
  }

  // 10. DX12 ShaderLab Integer vs legacy Int
  if (/\$\{unityProp\}\s*\("\$\{uName\}",\s*Int\)/.test(compileJs)) {
    issues.push({ severity: 'HIGH', code: 'CONTRACT_LEGACY_SHADERLAB_INT', target: 'src/shaders/compile-urp.js', detail: 'Must emit Integer (not legacy Int) for CBUFFER int uniforms' });
  }

  // 11. Greedy `[^;=\n]+` anti-pattern in compile-urp.js matrix rewriter
  if (/float\[234\]\\s\*\\\(\[\^;=\\n\]\+\\\)/.test(compileJs)) {
    issues.push({ severity: 'HIGH', code: 'ANTIPATTERN_GREEDY_MATRIX_REGEX', target: 'src/shaders/compile-urp.js', detail: 'Greedy [^;=\\n]+ in floatN() matrix regex can swallow outer parens' });
  }

  return issues;
}

/* ============================================================================
 * LAYER 4 — 300+ Shader Adversarial, Real Three.js ShaderLib & Seeded Fuzzer
 * ============================================================================ */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function buildFuzzerCorpus() {
  const cases = [];

  // A. Curated high-value adversarial shaders (every discovered bug class)
  const curated = [
    {
      name: 'Fuzz_NestedVecTimesMatMul',
      tier: 'curated',
      meta: { hasInstancedMatrix: true, type: 'MeshLambertMaterial', onBeforeCompile: true },
      vert: `varying vec3 vUpL;
        void main() {
          vec3 transformed = position;
          vec3 objectNormal = normal;
          vUpL = normalize((vec3(0.0, 1.0, 0.0) * (mat3(modelMatrix) * mat3(instanceMatrix))) / vec3(1.0));
          vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
          vec3 vViewPos = -mvPosition.xyz;
          gl_Position = projectionMatrix * mvPosition;
        }`,
      frag: `varying vec3 vUpL; void main() { gl_FragColor = vec4(vUpL * 0.5 + 0.5, 1.0); }`,
    },
    {
      name: 'Fuzz_InstancedOnBeforeCompileWithViewNormal',
      tier: 'curated',
      meta: { hasInstancedMatrix: true, type: 'MeshStandardMaterial', onBeforeCompile: true },
      vert: `varying vec3 vT2uViewPos; varying vec3 vT2uViewNormal; varying vec3 vT2uWorldNormal;
        void main() {
          vec3 transformed = position;
          vec3 objectNormal = normal;
          vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
          vT2uViewPos = -mvPosition.xyz;
          vT2uViewNormal = normalize(normalMatrix * objectNormal);
          vT2uWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
          gl_Position = projectionMatrix * mvPosition;
        }`,
      frag: `varying vec3 vT2uViewPos; varying vec3 vT2uViewNormal; varying vec3 vT2uWorldNormal;
        void main() { gl_FragColor = vec4(normalize(vT2uWorldNormal) * 0.5 + 0.5, 1.0); }`,
    },
    {
      name: 'Fuzz_InstancedTransformObjectToHClip',
      tier: 'curated',
      meta: { hasInstancedMatrix: true, type: 'ShaderMaterial' },
      vert: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      frag: `varying vec2 vUv; void main() { gl_FragColor = vec4(vUv, 0.5, 1.0); }`,
    },
    {
      name: 'Fuzz_ModelMatrixNestedVec4',
      tier: 'curated',
      meta: { type: 'ShaderMaterial' },
      vert: `varying vec3 vW;
        void main() {
          vec4 wp = modelMatrix * vec4(vec3(position.xy, 1.0), 1.0);
          vW = wp.xyz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(max(position, vec3(-10.0)), 1.0);
        }`,
      frag: `varying vec3 vW; void main() { gl_FragColor = vec4(abs(vW), 1.0); }`,
    },
    {
      name: 'Fuzz_MemberScalarTimesMatrix',
      tier: 'curated',
      meta: { type: 'ShaderMaterial' },
      vert: `varying vec2 vP; void main() { vP = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      frag: `varying vec2 vP;
        mat2 rot2(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
        void main() {
          vec3 v = vec3(0.5, 0.25, 1.0);
          mat2 m = rot2(v.x);
          mat2 m2 = v.x * m;
          vec2 q = m2 * -vP;
          q = q * m * m2;
          gl_FragColor = vec4(q, 0.0, 1.0);
        }`,
    },
    {
      name: 'Fuzz_ShadowingParamLastArg',
      tier: 'curated',
      meta: { type: 'ShaderMaterial', uniforms: { sun: { type: 'vec3', value: [0, 1, 0] } } },
      vert: `varying vec3 vN; void main() { vN = normal; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      frag: `uniform vec3 sun; varying vec3 vN;
        float shade(vec3 n, vec3 sun) { return max(dot(n, sun), 0.0); }
        float shade2(vec3 n) { return max(dot(n, sun), 0.0); }
        void main() { gl_FragColor = vec4(vec3(shade(vN, vec3(0.0, 1.0, 0.0)) + shade2(vN)), 1.0); }`,
    },
    {
      name: 'Fuzz_ReservedUniformsAndLocals',
      tier: 'curated',
      meta: {
        type: 'ShaderMaterial',
        uniforms: {
          point: { type: 'vec3', value: [1, 2, 3] },
          linear: { type: 'float', value: 0.5 },
          sample: { type: 'sampler2D', value: 'tex_0' },
        },
      },
      vert: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      frag: `uniform vec3 point; uniform float linear; uniform sampler2D sample; varying vec2 vUv;
        void main() {
          vec3 line = texture2D(sample, vUv).rgb * linear + point * 0.01;
          gl_FragColor = vec4(line, 1.0);
        }`,
    },
    {
      name: 'Fuzz_Glsl3MultiWriteAndEarlyReturn',
      tier: 'curated',
      meta: { type: 'ShaderMaterial' },
      vert: `#version 300 es
        flat out int vKind;
        out vec2 vUv;
        void main() {
          vKind = gl_VertexID;
          vUv = uv;
          gl_PointSize = 4.0;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      frag: `#version 300 es
        precision highp float;
        flat in int vKind;
        in vec2 vUv;
        out vec4 fragColor;
        void main() {
          fragColor = vec4(vUv, float(vKind) * 0.01, 1.0);
          if (vUv.x < 0.1) { fragColor.r = 1.0; return; }
          fragColor.a = 0.75;
        }`,
    },
    {
      name: 'Fuzz_FragColorPlusFragDepth',
      tier: 'curated',
      meta: { type: 'ShaderMaterial' },
      vert: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      frag: `varying vec2 vUv; void main() { gl_FragColor = vec4(vUv, 0.2, 1.0); gl_FragDepth = 0.5; }`,
    },
    {
      name: 'Fuzz_IntUniformAndBvecAndBias',
      tier: 'curated',
      meta: { type: 'ShaderMaterial', uniforms: { uSteps: { type: 'int', value: 4 }, uTex: { type: 'sampler2D', value: 'tex_0' } } },
      vert: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      frag: `uniform int uSteps; uniform sampler2D uTex; varying vec2 vUv;
        void main() {
          bvec3 flags = bvec3(false);
          vec4 c = texture2D(uTex, vUv, 1.0);
          float s = float(uSteps) * (any(flags) ? 0.5 : 1.0);
          gl_FragColor = vec4(c.rgb * s, 1.0);
        }`,
    },
    {
      name: 'Fuzz_BraceInCommentAndNestedArraySwizzle',
      tier: 'curated',
      meta: { type: 'ShaderMaterial', uniforms: { uPalette: { type: 'vec3[]', value: [1, 0, 0, 0, 1, 0, 0, 0, 1] } } },
      vert: `varying vec2 vUv; void main() {
          // comment with unmatched } brace!
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      frag: `uniform vec3 uPalette[3]; varying vec2 vUv;
        void main() {
          int idx[2]; idx[0] = 0; idx[1] = 1;
          vec3 col = uPalette[idx[0]];
          gl_FragColor = vec4(col, 1.0);
        }`,
    },
    {
      name: 'Fuzz_LocalNonConstArrayAndDiagMat3',
      tier: 'curated',
      meta: { type: 'ShaderMaterial' },
      vert: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      frag: `varying vec2 vUv;
        void main() {
          float w[3] = float[3](vUv.x, vUv.y, 1.0);
          float s = w[0] + w[1];
          mat3 dm = mat3(s);
          vec3 c = dm * vec3(0.2, 0.3, 0.4);
          gl_FragColor = vec4(c, 1.0);
        }`,
    },
    {
      name: 'Fuzz_IntVaryingImplicitFlat',
      tier: 'curated',
      meta: { type: 'ShaderMaterial' },
      vert: `#version 300 es
        out int vIdx;
        void main() { vIdx = 2; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      frag: `#version 300 es
        precision highp float;
        in int vIdx;
        out vec4 outC;
        void main() { outC = vec4(float(vIdx) * 0.25, 0.5, 0.5, 1.0); }`,
    },
  ];
  cases.push(...curated);

  // B. Real Three.js v175 ShaderLib-derived onBeforeCompile & material patterns
  const threeLibKeys = ['basic', 'lambert', 'phong', 'standard', 'physical', 'toon', 'matcap', 'points', 'sprite', 'background', 'equirect'];
  for (const libKey of threeLibKeys) {
    if (!THREE.ShaderLib[libKey]) continue;
    const isPoints = libKey === 'points';
    const isBack = libKey === 'background' || libKey === 'equirect';
    const isPbr = libKey === 'standard' || libKey === 'physical' || libKey === 'lambert' || libKey === 'phong';
    cases.push({
      name: `ThreeLib_${libKey}`,
      tier: 'threelib',
      meta: {
        type: isPbr ? 'MeshStandardMaterial' : 'ShaderMaterial',
        onBeforeCompile: isPbr,
        side: isBack ? 'Back' : 'Front',
        uniforms: {
          uTime: { type: 'float', value: 1.0 },
          uTint: { type: 'color', value: [0.8, 0.9, 1.0] },
          uMap: { type: 'sampler2D', value: 'tex_0' },
        },
      },
      vert: `uniform float uTime; varying vec2 vUv; varying vec3 vWorldPos; varying vec3 vT2uWorldNormal;
        void main() {
          vUv = uv;
          vec3 transformed = position + normal * (0.02 * sin(uTime + position.y));
          vWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vT2uWorldNormal = normalize(mat3(modelMatrix) * normal);
          ${isPoints ? 'gl_PointSize = 6.0;' : ''}
          gl_Position = projectionMatrix * modelViewMatrix * vec4(transformed, 1.0);
        }`,
      frag: `uniform vec3 uTint; uniform sampler2D uMap; varying vec2 vUv; varying vec3 vWorldPos; varying vec3 vT2uWorldNormal;
        void main() {
          vec2 sampleUv = ${isPoints ? 'gl_PointCoord' : 'vUv'};
          vec4 texel = texture2D(uMap, sampleUv);
          ${isPoints ? 'if (length(gl_PointCoord - vec2(0.5)) > 0.5) discard;' : ''}
          float ndl = max(dot(normalize(vT2uWorldNormal), normalize(vec3(0.4, 0.8, 0.3))), 0.15);
          gl_FragColor = vec4(texel.rgb * uTint * ndl, texel.a);
        }`,
    });
  }

  // C. Combinatorial matrix (90 cases across GLSL1/3, instancing, 6 sampler dimensions, 3 idioms, 4 render states)
  const glslVersions = ['glsl1', 'glsl3'];
  const modes = ['standard', 'instanced', 'instanced_obc'];
  const texModes = ['none', 'tex2d', 'tex2darray', 'tex3d', 'texcube', 'texshadow'];
  const stateModes = [
    { label: 'opaque', transparent: false, depthWrite: true, depthTest: true, side: 'Front', blending: 'Normal' },
    { label: 'additive', transparent: true, depthWrite: false, depthTest: true, side: 'Double', blending: 'Additive' },
    { label: 'overlay', transparent: true, depthWrite: false, depthTest: false, side: 'Front', blending: 'Normal', renderOrder: 12 },
    { label: 'clipped_stencil', transparent: false, depthWrite: true, depthTest: true, side: 'Back', blending: 'Normal', clippingPlanes: [[0, -1, 0, 1.5]], stencil: { ref: 3, comp: 'Equal', pass: 'Replace' } },
  ];
  const idioms = [
    { label: 'basic', fragExtra: 'c *= (0.5 + 0.5 * sin(uTime));' },
    { label: 'deriv_cmp', fragExtra: 'vec3 dn = normalize(cross(dFdx(vN), dFdy(vN)) + vec3(0.001)); bvec2 eq = equal(vec2(roundEven(vUv.x)), vec2(1.0)); c = mix(c, abs(dn), any(eq) ? 0.25 : 0.1);' },
    { label: 'mod_atan_fragcoord', fragExtra: 'float ang = atan(vUv.y - 0.5, vUv.x - 0.5); vec2 g = mod(vUv - 2.0, 0.5); float sc = gl_FragCoord.y * 0.001; c += vec3(g, abs(sin(ang)) + sc) * 0.1;' },
  ];

  let idx = 0;
  for (const ver of glslVersions) {
    for (const mode of modes) {
      for (const tex of texModes) {
        for (const idiom of idioms) {
          const st = stateModes[idx % stateModes.length];
          idx++;
          if (ver === 'glsl1' && (tex === 'tex2darray' || tex === 'tex3d')) continue;

          const is3 = ver === 'glsl3';
          const hasIm = mode !== 'standard';
          const isObc = mode === 'instanced_obc';
          const uniforms = { uTime: { type: 'float', value: 1.0 }, uGain: { type: 'float', value: 0.9 } };
          let fragUniformDecl = 'uniform float uTime; uniform float uGain;\n';
          let fragSampleExpr = 'vec3(mod(vUv.x - 1.2, 0.5), vUv.y, 0.5)';

          if (tex === 'tex2d') {
            uniforms.uMap = { type: 'sampler2D', value: 'tex_0' };
            fragUniformDecl += 'uniform sampler2D uMap;\n';
            fragSampleExpr = is3 ? 'texture(uMap, vUv).rgb' : 'texture2D(uMap, vUv).rgb';
          } else if (tex === 'tex2darray') {
            uniforms.uArr = { type: 'sampler2DArray', value: 'tex_arr_0' };
            fragUniformDecl += 'uniform sampler2DArray uArr;\n';
            fragSampleExpr = 'texture(uArr, vec3(vUv, 0.0)).rgb';
          } else if (tex === 'tex3d') {
            uniforms.uVol = { type: 'sampler3D', value: 'tex_vol_0' };
            fragUniformDecl += 'uniform sampler3D uVol;\n';
            fragSampleExpr = 'texture(uVol, vec3(vUv, 0.5)).rgb';
          } else if (tex === 'texcube') {
            uniforms.uEnv = { type: 'samplerCube', value: 'tex_cube_0' };
            fragUniformDecl += 'uniform samplerCube uEnv;\n';
            fragSampleExpr = is3 ? 'texture(uEnv, normalize(vN)).rgb' : 'textureCube(uEnv, normalize(vN)).rgb';
          } else if (tex === 'texshadow') {
            uniforms.uShad = { type: 'sampler2DShadow', value: 'tex_sh_0' };
            fragUniformDecl += 'uniform sampler2DShadow uShad;\n';
            fragSampleExpr = is3 ? 'vec3(texture(uShad, vec3(vUv, 0.5)))' : 'vec3(0.5)';
          }

          const vHdr = is3 ? '#version 300 es\nout vec2 vUv; out vec3 vN;\n' : 'varying vec2 vUv; varying vec3 vN;\n';
          const fHdr = is3
            ? `#version 300 es\nprecision highp float;\nin vec2 vUv; in vec3 vN;\nout vec4 outColor;\n${fragUniformDecl}`
            : `varying vec2 vUv; varying vec3 vN;\n${fragUniformDecl}`;

          const vertBody = isObc
            ? `vec3 transformed = position; vec3 objectNormal = normal;
               vUv = uv; vN = normalize(mat3(modelMatrix) * objectNormal);
               vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
               vec3 vViewPos = -mvPosition.xyz;
               gl_Position = projectionMatrix * mvPosition;`
            : `vUv = uv; vN = normalize(mat3(modelMatrix) * normal);
               gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);`;

          const fragAssign = is3 ? 'outColor' : 'gl_FragColor';
          cases.push({
            name: `Fuzz_${idx}_${ver}_${mode}_${tex}_${idiom.label}_${st.label}`,
            tier: 'combo',
            meta: {
              type: isObc ? 'MeshStandardMaterial' : 'ShaderMaterial',
              onBeforeCompile: isObc,
              hasInstancedMatrix: hasIm,
              uniforms,
              transparent: st.transparent,
              depthWrite: st.depthWrite,
              depthTest: st.depthTest,
              side: st.side,
              blending: st.blending,
              renderOrder: st.renderOrder || 0,
              clippingPlanes: st.clippingPlanes || null,
              stencil: st.stencil || null,
            },
            vert: `${vHdr}void main() {\n${vertBody}\n}`,
            frag: `${fHdr}void main() {\n  vec3 c = (${fragSampleExpr}) * uGain;\n  ${idiom.fragExtra}\n  ${fragAssign} = vec4(c, 1.0);\n}`,
          });
        }
      }
    }
  }

  // D. Deterministic seeded mutation fuzzer (200 unique mutated shaders -> 314 total cases!)
  const rng = mulberry32(0x7202026);
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];
  const vertSnippets = [
    'vec3 p0 = position + vec3(0.0, sin(uTime), 0.0);',
    'vec3 p0 = (modelMatrix * vec4(vec3(position.xy, 0.5), 1.0)).xyz * 0.01 + position;',
    'vec3 p0 = position; /* comment with { and } */',
    'vec3 p0 = max(position, vec3(-50.0));',
  ];
  const fragMutators = [
    'col += vec3(mod(vUv - 3.0, 0.7), 0.1) * 0.1;',
    'mat2 r = mat2(cos(uTime), -sin(uTime), sin(uTime), cos(uTime)); col.rg = r * col.rg;',
    'vec3 line = col * 0.5; col = mix(col, line, 0.25);',
    'if (vUv.x < 0.01) discard;',
    'bvec3 b = equal(vec3(roundEven(vUv.x)), vec3(1.0)); col *= any(b) ? 0.9 : 1.0;',
    'col += abs(dFdx(col)) + abs(dFdy(col));',
    'float a = atan(vUv.y - 0.5, vUv.x - 0.5); col *= 0.5 + 0.5 * cos(a);',
    'col = inversesqrt(max(col * col, vec3(0.01))) * 0.2;',
    'float arr[3] = float[3](vUv.x, vUv.y, 0.5); col *= (arr[0] + arr[1] + arr[2]) * 0.3;',
    'col.rgb = fract(col.rgb + gl_FragCoord.xyx * 0.0001);',
  ];
  for (let m = 1; m <= 200; m++) {
    const is3 = rng() > 0.5;
    const hasIm = rng() > 0.55;
    const useTex = rng() > 0.4;
    const useEarlyRet = rng() > 0.65;
    const vs = pick(vertSnippets);
    const f1Idx = Math.floor(rng() * fragMutators.length);
    const f2Idx = (f1Idx + 1 + Math.floor(rng() * (fragMutators.length - 1))) % fragMutators.length;
    const f1 = fragMutators[f1Idx];
    const f2 = fragMutators[f2Idx];
    const uniforms = { uTime: { type: 'float', value: 1.0 }, ...(useTex ? { uTex: { type: 'sampler2D', value: 'tex_0' } } : {}) };
    const vDecl = is3 ? '#version 300 es\nuniform float uTime;\nout vec2 vUv;\n' : 'uniform float uTime;\nvarying vec2 vUv;\n';
    const fDecl = is3
      ? `#version 300 es\nprecision highp float;\nuniform float uTime;\n${useTex ? 'uniform sampler2D uTex;\n' : ''}in vec2 vUv;\nout vec4 outC;\n`
      : `uniform float uTime;\n${useTex ? 'uniform sampler2D uTex;\n' : ''}varying vec2 vUv;\n`;
    const baseSample = useTex ? (is3 ? 'texture(uTex, vUv).rgb' : 'texture2D(uTex, vUv).rgb') : 'vec3(vUv, 0.5)';
    const outVar = is3 ? 'outC' : 'gl_FragColor';
    cases.push({
      name: `Mut_${String(m).padStart(3, '0')}_${is3 ? 'g3' : 'g1'}_${hasIm ? 'im' : 'st'}`,
      tier: 'mutation',
      meta: { type: 'ShaderMaterial', hasInstancedMatrix: hasIm, uniforms, transparent: rng() > 0.7 },
      vert: `${vDecl}void main() {\n  vUv = uv;\n  ${vs}\n  gl_Position = projectionMatrix * modelViewMatrix * vec4(p0, 1.0);\n}`,
      frag: `${fDecl}void main() {\n  vec3 col = ${baseSample};\n  ${f1}\n  ${f2}\n  ${outVar} = vec4(col, 1.0);\n  ${useEarlyRet ? `if (vUv.y > 0.99) { ${outVar}.a = 0.5; return; }` : ''}\n}`,
    });
  }

  return cases;
}

/**
 * Executes Layer 4 Fuzzer with Structural validation on ALL 314 cases,
 * plus BOTH real DirectX `fxc.exe` (DX11) AND `dxc.exe` (DX12 SM 6.0)!
 */
export function runGlslFuzzer({ useFxc = true, useDxc = true, maxDirectXCases = 140 } = {}) {
  const fxcPath = useFxc ? findLocalFxc() : null;
  const dxcPath = useDxc ? findLocalDxc() : null;
  const corpus = buildFuzzerCorpus();
  const failures = [];
  let fxcCompiled = 0;
  let dxcCompiled = 0;

  for (let i = 0; i < corpus.length; i++) {
    const tc = corpus[i];
    let compiled;
    try {
      compiled = compileThreeShaderToURP(
        { id: tc.name, name: tc.name, ...tc.meta },
        tc.vert,
        tc.frag
      );
    } catch (err) {
      failures.push({ name: tc.name, stage: 'compile', detail: err?.message || String(err) });
      continue;
    }

    const structIssues = validateHlslStructure(compiled.hlslSource, tc.name);
    if (structIssues.length > 0) {
      failures.push({ name: tc.name, stage: 'structure', issues: structIssues });
      continue;
    }

    // Run real FXC + DXC on ALL curated, ALL ThreeLib, ALL combo, plus deterministic sample of mutations up to maxDirectXCases
    const shouldCompileNative = tc.tier !== 'mutation' || Math.max(fxcCompiled, dxcCompiled) < maxDirectXCases;
    if (shouldCompileNative && fxcPath) {
      const fxcRes = compileShaderWithFxc(compiled.hlslSource, tc.name, fxcPath);
      fxcCompiled++;
      if (fxcRes.issues.length > 0) {
        failures.push({ name: tc.name, stage: 'fxc', issues: fxcRes.issues });
        continue;
      }
    }
    if (shouldCompileNative && dxcPath) {
      const dxcRes = compileShaderWithDxc(compiled.hlslSource, tc.name, dxcPath);
      dxcCompiled++;
      if (dxcRes.issues.length > 0) {
        failures.push({ name: tc.name, stage: 'dxc', issues: dxcRes.issues });
      }
    }
  }

  return {
    totalCases: corpus.length,
    fxcEnabled: Boolean(fxcPath),
    dxcEnabled: Boolean(dxcPath),
    fxcPath,
    dxcPath,
    fxcCompiled,
    dxcCompiled,
    passed: corpus.length - failures.length,
    failed: failures.length,
    failures,
  };
}

/* ============================================================================
 * LAYER 5 — Deep Binary Bundle Scanner (GLB + .t2utex + .bin + Schema + FXC/DXC)
 * ============================================================================ */

function scanGlbBinary(filePath, label) {
  const issues = [];
  const buf = fs.readFileSync(filePath);
  if (buf.length < 20) {
    issues.push({ severity: 'CRITICAL', code: 'GLB_TRUNCATED', target: label, detail: `GLB file too small (${buf.length} bytes)` });
    return issues;
  }
  const magic = buf.readUInt32LE(0);
  const version = buf.readUInt32LE(4);
  const totalLen = buf.readUInt32LE(8);
  if (magic !== 0x46546c67 || version !== 2) {
    issues.push({ severity: 'CRITICAL', code: 'GLB_BAD_HEADER', target: label, detail: `Invalid GLB magic/version (0x${magic.toString(16)}, v${version})` });
    return issues;
  }
  if (totalLen > buf.length) {
    issues.push({ severity: 'CRITICAL', code: 'GLB_LENGTH_MISMATCH', target: label, detail: `GLB header length ${totalLen} > file size ${buf.length}` });
    return issues;
  }
  const jsonLen = buf.readUInt32LE(12);
  const jsonType = buf.readUInt32LE(16);
  if (jsonType !== 0x4e4f534a || 20 + jsonLen > buf.length) {
    issues.push({ severity: 'CRITICAL', code: 'GLB_BAD_JSON_CHUNK', target: label, detail: 'Invalid or truncated GLB JSON chunk' });
    return issues;
  }
  let gltf;
  try {
    gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  } catch (err) {
    issues.push({ severity: 'CRITICAL', code: 'GLB_JSON_PARSE', target: label, detail: err.message });
    return issues;
  }
  for (const part of [...(gltf.buffers || []), ...(gltf.images || [])]) {
    if (part?.uri !== undefined && !/^data:/i.test(part.uri)) {
      issues.push({ severity: 'CRITICAL', code: 'GLB_EXTERNAL_FILE', target: label, detail: `Asks for a file outside the bundle: ${String(part.uri).slice(0, 120)}` });
    }
  }
  const bvCount = (gltf.bufferViews || []).length;
  for (let i = 0; i < (gltf.accessors || []).length; i++) {
    const acc = gltf.accessors[i];
    if (acc.bufferView !== undefined && (acc.bufferView < 0 || acc.bufferView >= bvCount)) {
      issues.push({ severity: 'CRITICAL', code: 'GLB_BAD_ACCESSOR', target: `${label}:accessor[${i}]`, detail: `bufferView ${acc.bufferView} out of range (0..${bvCount - 1})` });
    }
    for (const arr of [acc.min, acc.max]) {
      if (Array.isArray(arr) && arr.some((v) => !Number.isFinite(v))) {
        issues.push({ severity: 'CRITICAL', code: 'GLB_NAN_BOUNDS', target: `${label}:accessor[${i}]`, detail: `Non-finite min/max bounds in GLB accessor` });
      }
    }
  }
  for (let i = 0; i < (gltf.nodes || []).length; i++) {
    const n = gltf.nodes[i];
    for (const arr of [n.matrix, n.translation, n.rotation, n.scale]) {
      if (Array.isArray(arr) && arr.some((v) => !Number.isFinite(v))) {
        issues.push({ severity: 'CRITICAL', code: 'GLB_NAN_TRANSFORM', target: `${label}:node[${i}]`, detail: `Non-finite transform on node '${n.name || i}'` });
      }
    }
  }
  return issues;
}

function scanT2uTexBinary(filePath, label, texMeta = null) {
  const issues = [];
  const buf = fs.readFileSync(filePath);
  if (buf.length < 4) {
    issues.push({ severity: 'CRITICAL', code: 'T2UTEX_TRUNCATED', target: label, detail: `File too small (${buf.length} bytes)` });
    return issues;
  }
  const magic = buf.subarray(0, 4).toString('ascii');
  if (magic !== 'T2UT' && magic !== 'T2U1' && magic !== 'T2U2' && magic !== 'T2U3') {
    // Raw headerless float/byte buffers (e.g. 1x1 / 2x1 RGBA32 = 4 / 8 bytes are valid)
    const w = Number(texMeta?.width || 0);
    const h = Number(texMeta?.height || 0);
    const d = Math.max(1, Number(texMeta?.depth || 1));
    const bpp = texMeta?.format === 'RGBAFloat' ? 16 : texMeta?.format === 'RGBAHalf' ? 8 : texMeta?.format === 'R8' ? 1 : 4;
    if (w > 0 && h > 0 && buf.length < w * h * d * bpp) {
      issues.push({ severity: 'CRITICAL', code: 'T2UTEX_TRUNCATED', target: label, detail: `Raw .t2utex shorter than expected (${buf.length} < ${w * h * d * bpp})` });
    } else if (bpp >= 4 && buf.length % 4 !== 0) {
      issues.push({ severity: 'HIGH', code: 'T2UTEX_BAD_ALIGN', target: label, detail: `Unexpected .t2utex byte length (${buf.length})` });
    }
    return issues;
  }
  if (buf.length < 16) {
    issues.push({ severity: 'CRITICAL', code: 'T2UTEX_TRUNCATED', target: label, detail: `Headered .t2utex too small (${buf.length} bytes)` });
    return issues;
  }
  const w = buf.readUInt32LE(4);
  const h = buf.readUInt32LE(8);
  if (w < 1 || h < 1 || w > 8192 || h > 8192) {
    issues.push({ severity: 'CRITICAL', code: 'T2UTEX_BAD_DIMS', target: label, detail: `Invalid dimensions ${w}x${h}` });
  }
  return issues;
}

function scanFloat32Bin(filePath, label, isMatrixFile = false) {
  const issues = [];
  const rawBuf = fs.readFileSync(filePath);
  if (rawBuf.length % 4 !== 0) {
    issues.push({ severity: 'CRITICAL', code: 'BIN_BAD_ALIGN', target: label, detail: `Float32 buffer byte length ${rawBuf.length} is not multiple of 4` });
    return issues;
  }
  const buf = rawBuf.byteOffset % 4 === 0 ? rawBuf : Buffer.from(rawBuf);
  const f32 = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  let nonFinite = 0;
  for (let i = 0; i < f32.length; i++) {
    if (!Number.isFinite(f32[i])) nonFinite++;
  }
  if (nonFinite > 0) {
    issues.push({ severity: 'CRITICAL', code: 'BIN_NAN_FLOAT', target: label, detail: `${nonFinite} NaN/Infinity float(s) in binary stream` });
  }
  if (isMatrixFile) {
    if (f32.length % 16 !== 0) {
      issues.push({ severity: 'CRITICAL', code: 'BIN_MATRIX_MISALIGNED', target: label, detail: `Matrix stream has ${f32.length} floats (not multiple of 16)` });
    } else {
      let zeroScaleCount = 0;
      for (let off = 0; off < f32.length; off += 16) {
        const c0 = f32[off] ** 2 + f32[off + 1] ** 2 + f32[off + 2] ** 2;
        const c1 = f32[off + 4] ** 2 + f32[off + 5] ** 2 + f32[off + 6] ** 2;
        const c2 = f32[off + 8] ** 2 + f32[off + 9] ** 2 + f32[off + 10] ** 2;
        if (c0 < 1e-10 || c1 < 1e-10 || c2 < 1e-10) zeroScaleCount++;
      }
      if (zeroScaleCount > 0) {
        issues.push({ severity: 'HIGH', code: 'BIN_ZERO_SCALE_MATRIX', target: label, detail: `${zeroScaleCount} degenerate zero-scale matrix(es) leaked into binary buffer` });
      }
    }
  }
  return issues;
}

function resolveContainedBundlePath(bundleDir, relPath) {
  if (typeof relPath !== 'string' || !relPath.trim()) return null;
  if (relPath.includes('\0') || relPath.includes(':')) return null;
  if (path.isAbsolute(relPath)) return null;
  const rootReal = fs.realpathSync(path.resolve(bundleDir));
  const candidate = path.resolve(rootReal, relPath);
  const rel = path.relative(rootReal, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  if (!fs.existsSync(candidate)) return { exists: false, path: candidate };
  const realCandidate = fs.realpathSync(candidate);
  const realRel = path.relative(rootReal, realCandidate);
  if (realRel.startsWith('..') || path.isAbsolute(realRel)) return null;
  return { exists: true, path: realCandidate };
}

/**
 * Full Layer 5 deep scan of an exported `.t2u` bundle:
 *  - Manifest schema parity vs C# `T2UManifestModels.cs` + cross-references
 *  - GLB binary integrity (`scene.glb` + `prefabs/*.glb`)
 *  - `.t2utex`, `.attrs.bin`, `instanced-procedural/*.bin` float32 NaN/Inf/matrix checks
 *  - Structural HLSL + optional real FXC DX11 + DXC DX12 compilation
 */
export async function auditBundleDeep(bundleDir, { repoRoot = null, useFxc = false, useDxc = false } = {}) {
  const issues = [];
  const manifestPath = path.join(bundleDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return { audited: false, issues: [{ severity: 'CRITICAL', code: 'MISSING_MANIFEST', target: bundleDir, detail: 'manifest.json not found' }] };
  }

  const rawText = await fsp.readFile(manifestPath, 'utf8');
  const manifest = JSON.parse(rawText);

  const safeResolve = (relPath, label) => {
    const res = resolveContainedBundlePath(bundleDir, relPath);
    if (!res) {
      issues.push({ severity: 'CRITICAL', code: 'UNSAFE_BUNDLE_PATH', target: String(label || relPath), detail: `Manifest path escapes bundle root or is a symlink escape: ${String(relPath).slice(0, 120)}` });
      return null;
    }
    return res;
  };

  // 1. C# schema audit if repoRoot provided
  if (repoRoot) {
    const schema = parseCSharpManifestSchema(repoRoot);
    issues.push(...auditManifestAgainstCSharpSchema(manifest, schema, path.basename(bundleDir)));
  }

  // 2. Scan scene.glb & prefab GLBs
  const sceneGlbRel = manifest.files?.sceneGlb || 'scene.glb';
  const sceneGlbRes = safeResolve(sceneGlbRel, sceneGlbRel);
  if (sceneGlbRes) {
    if (!sceneGlbRes.exists) {
      issues.push({ severity: 'CRITICAL', code: 'MISSING_SCENE_GLB', target: sceneGlbRel, detail: 'scene.glb missing from bundle' });
    } else {
      issues.push(...scanGlbBinary(sceneGlbRes.path, sceneGlbRel));
    }
  }

  const seenGlbs = new Set([sceneGlbRel]);
  for (const im of [...(manifest.instancedMeshes || []), ...(manifest.instancedProcedural || [])]) {
    if (im.prefabMeshFile && !seenGlbs.has(im.prefabMeshFile)) {
      seenGlbs.add(im.prefabMeshFile);
      const p = safeResolve(im.prefabMeshFile, im.prefabMeshFile);
      if (p) {
        if (!p.exists) {
          issues.push({ severity: 'CRITICAL', code: 'MISSING_PREFAB_GLB', target: im.prefabMeshFile, detail: 'Prefab GLB referenced in manifest is missing' });
        } else {
          issues.push(...scanGlbBinary(p.path, im.prefabMeshFile));
        }
      }
    }
    if (im.matrixFile) {
      const mp = safeResolve(im.matrixFile, im.matrixFile);
      if (mp) {
        if (!mp.exists) issues.push({ severity: 'CRITICAL', code: 'MISSING_BIN_FILE', target: im.matrixFile, detail: 'Instance matrix .bin file referenced in manifest is missing' });
        else issues.push(...scanFloat32Bin(mp.path, im.matrixFile, true));
      }
    }
    for (const a of im.attributes || []) {
      if (a.file) {
        const ap = safeResolve(a.file, a.file);
        if (ap) {
          if (!ap.exists) issues.push({ severity: 'CRITICAL', code: 'MISSING_BIN_FILE', target: a.file, detail: 'Instance attribute .bin file referenced in manifest is missing' });
          else issues.push(...scanFloat32Bin(ap.path, a.file, false));
        }
      }
    }
  }

  // 3. Textures cross-ref + .t2utex binary integrity
  const texIds = new Set();
  for (const t of manifest.textures || []) {
    if (t.id) texIds.add(t.id);
    if (!t.file) continue;
    const tp = safeResolve(t.file, t.file);
    if (!tp) continue;
    if (!tp.exists) {
      issues.push({ severity: 'CRITICAL', code: 'MISSING_TEXTURE_FILE', target: t.file, detail: `Texture file missing for ${t.id}` });
    } else if (t.file.endsWith('.t2utex')) {
      issues.push(...scanT2uTexBinary(tp.path, t.file, t));
    }
  }

  // 4. Custom vertex attribute streams
  for (const ma of manifest.meshAttributes || []) {
    if (!ma.file) continue;
    const ap = safeResolve(ma.file, ma.file);
    if (ap) {
      if (!ap.exists) issues.push({ severity: 'CRITICAL', code: 'MISSING_BIN_FILE', target: ma.file, detail: 'Mesh attribute .bin file referenced in manifest is missing' });
      else issues.push(...scanFloat32Bin(ap.path, ma.file, false));
    }
  }

  // 5. Shaders: cross-refs + structural + FXC + DXC
  const fxcPath = useFxc ? findLocalFxc() : null;
  const dxcPath = useDxc ? findLocalDxc() : null;
  const seenShaders = new Set();
  let fxcCount = 0;
  let dxcCount = 0;

  for (const sh of manifest.shaders || []) {
    for (const prop of sh.propertyMappingsList || []) {
      if (prop.textureId && !texIds.has(prop.textureId)) {
        issues.push({ severity: 'HIGH', code: 'BROKEN_TEXTURE_REF', target: sh.materialName || sh.name, detail: `Referenced textureId '${prop.textureId}' not found in manifest.textures` });
      }
    }
    if (!sh.unityShaderFile || seenShaders.has(sh.unityShaderFile)) continue;
    seenShaders.add(sh.unityShaderFile);
    const sp = safeResolve(sh.unityShaderFile, sh.unityShaderFile);
    if (!sp) continue;
    if (!sp.exists) {
      issues.push({ severity: 'CRITICAL', code: 'MISSING_SHADER_FILE', target: sh.unityShaderFile, detail: 'Compiled .shader file missing' });
      continue;
    }
    const src = await fsp.readFile(sp.path, 'utf8');
    issues.push(...validateHlslStructure(src, sh.unityShaderFile));
    if (fxcPath) {
      fxcCount++;
      issues.push(...compileShaderWithFxc(src, sh.unityShaderFile, fxcPath).issues);
    }
    if (dxcPath) {
      dxcCount++;
      issues.push(...compileShaderWithDxc(src, sh.unityShaderFile, dxcPath).issues);
    }
  }

  return {
    audited: true,
    stats: manifest.stats,
    shaderFilesChecked: seenShaders.size,
    fxcChecked: fxcCount,
    dxcChecked: dxcCount,
    issues,
  };
}

export async function auditBundleShadersDeep(bundleDir, { useFxc = false, useDxc = false } = {}) {
  const res = await auditBundleDeep(bundleDir, { useFxc, useDxc });
  return res.issues;
}
