import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { compileThreeShaderToURP } from '../src/shaders/compile-urp.js';
import {
  URP_HLSL_STUB_HEADER, compileShaderWithDxc, compileShaderWithFxc, extractHlslPasses,
  findLocalDxc, findLocalFxc, validateHlslStructure,
} from '../src/qa/watchdog.mjs';

const FXC = findLocalFxc();
const DXC = findLocalDxc();
const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
const compile = (frag, meta = {}) => compileThreeShaderToURP({ id: 'p', name: 'Probe', type: 'ShaderMaterial', uniforms: {}, ...meta }, VERT, `varying vec2 vUv;\n${frag}`);

const VALID_GLSL = {
  'common chunk helpers': '#include <common>\nvoid main(){ gl_FragColor = vec4(vec3(rand(vUv) * saturate(PI)), 1.0); }',
  'packing chunk helpers': '#include <packing>\nuniform sampler2D d; void main(){ gl_FragColor = vec4(vec3(unpackRGBAToDepth(texture2D(d, vUv))), 1.0); }',
  'matrix inside a struct': 'struct S { mat3 m; vec3 p; }; void main(){ S s; s.m = mat3(1.0); s.p = vec3(1.0); gl_FragColor = vec4(s.m * s.p, 1.0); }',
  'struct constructor': 'struct Ray { vec3 o; vec3 d; }; void main(){ Ray q = Ray(vec3(0.0), vec3(1.0)); gl_FragColor = vec4(q.o + q.d, 1.0); }',
  'vector equality': 'void main(){ if (vUv == vec2(0.0)) discard; gl_FragColor = vec4(1.0); }',
  'uniform block': 'layout(std140) uniform B { vec4 tint; } b; void main(){ gl_FragColor = b.tint; }',
  'multiple render targets': 'layout(location = 0) out vec4 a; layout(location = 1) out vec4 b; void main(){ a = vec4(1.0); b = vec4(0.0); }',
  'dynamic matrix column write': 'uniform int k; void main(){ mat3 m = mat3(1.0); for (int i = 0; i < 3; i++) m[i] *= vUv.x; gl_FragColor = vec4(m[k], 1.0); }',
};

for (const [label, frag] of Object.entries(VALID_GLSL)) {
  test(`valid GLSL compiles: ${label}`, (t) => {
    const { hlslSource } = compile(frag);
    assert.deepEqual(validateHlslStructure(hlslSource, label), []);
    if (!FXC && !DXC) return t.skip('no FXC/DXC on this machine');
    if (FXC) assert.deepEqual(compileShaderWithFxc(hlslSource, label, FXC).issues, []);
    if (DXC) assert.deepEqual(compileShaderWithDxc(hlslSource, label, DXC).issues, []);
  });
}

// FXC folds constant shaders down to one literal, which gives the value Unity would draw
function foldedColor(body, decls = '') {
  const { hlslSource } = compile(`${decls}\nvoid main(){ mat3 m = mat3(1.,2.,3.,4.,5.,6.,7.,8.,9.); ${body} }`);
  const pass = extractHlslPasses(hlslSource)[0];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2u-fold-'));
  try {
    const file = path.join(dir, 'p.hlsl');
    const code = pass.code.replace(/^\s*#\s*(?:include|pragma)\b[^\n]*$/gm, '');
    fs.writeFileSync(file, `${URP_HLSL_STUB_HEADER}\n${code}`);
    const asm = execFileSync(FXC, ['/nologo', '/T', 'ps_5_0', '/E', pass.fragEntry, '/O3', file], { stdio: 'pipe' }).toString();
    const lit = /mov o0\.xyzw, l\(([^)]*)\)/.exec(asm);
    assert.ok(lit, `not folded to a constant:\n${asm}`);
    // rgb went through the shader's display-to-linear conversion (pow 2.2), alpha did not
    return lit[1].split(',').map((v, i) => Math.round((i < 3 ? Number(v) ** (1 / 2.2) : Number(v)) * 1000) / 1000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const MATRIX_CASES = [
  ['column read', 'gl_FragColor = vec4(m[0], 1.0);', [1, 2, 3, 1]],
  ['element read', 'gl_FragColor = vec4(m[0][1], m[1].x, m[2][0], 1.0);', [2, 4, 7, 1]],
  ['column write', 'm[1] = vec3(0.0); gl_FragColor = vec4(m * vec3(1.0), 1.0);', [8, 10, 12, 1]],
  ['element write', 'm[2][0] = 0.0; gl_FragColor = vec4(m * vec3(1.0), 1.0);', [5, 15, 18, 1]],
  ['compound column write', 'm[0] *= 2.0; gl_FragColor = vec4(m[0], 1.0);', [2, 4, 6, 1]],
  ['matrix * vector', 'gl_FragColor = vec4(m * vec3(1.0, 0.0, 0.0), 1.0);', [1, 2, 3, 1]],
  ['vector * matrix', 'gl_FragColor = vec4(vec3(1.0, 0.0, 0.0) * m, 1.0);', [1, 4, 7, 1]],
  ['mat3 of mat4', 'mat4 f = mat4(1.,2.,3.,4.,5.,6.,7.,8.,9.,10.,11.,12.,13.,14.,15.,16.); gl_FragColor = vec4(mat3(f)[1], 1.0);', [5, 6, 7, 1]],
  ['mat4 of mat3', 'gl_FragColor = mat4(m)[1];', [4, 5, 6, 0]],
];
const F4 = 'mat4 f = mat4(1.,2.,3.,0.,4.,5.,6.,0.,7.,8.,9.,0.,0.,0.,0.,1.);';
const G = 'mat3 g(){ return mat3(1.,2.,3.,4.,5.,6.,7.,8.,9.); }';
const ST = 'struct St { mat3 m; };';
const X = 'vec3(1.0, 0.0, 0.0)';
// HLSL accepts matrix * matrix as a per-element product, so no compiler catches a missed mul()
MATRIX_CASES.push(
  ['mat3(mat4) * vector', `${F4} gl_FragColor = vec4(mat3(f) * ${X}, 1.0);`, [1, 2, 3, 1]],
  ['mat3(mat4) * matrix', `${F4} mat3 a = mat3(f) * m; gl_FragColor = vec4(a[0], 1.0);`, [30, 36, 42, 1]],
  ['matrix * matrix', 'mat3 a = m * m; gl_FragColor = vec4(a[0], 1.0);', [30, 36, 42, 1]],
  ['matrix *= matrix', 'm *= m; gl_FragColor = vec4(m[0], 1.0);', [30, 36, 42, 1]],
  ['call * vector', `gl_FragColor = vec4(g() * ${X}, 1.0);`, [1, 2, 3, 1], G],
  ['call * call', 'mat3 a = g() * g(); gl_FragColor = vec4(a[0], 1.0);', [30, 36, 42, 1], G],
  ['vector * call', `gl_FragColor = vec4(${X} * g(), 1.0);`, [1, 4, 7, 1], G],
  ['scalar * struct matrix * vector', `St s; s.m = m; gl_FragColor = vec4(2.0 * s.m * ${X}, 1.0);`, [2, 4, 6, 1], ST],
  ['scalar * matrix * vector', `gl_FragColor = vec4(2.0 * m * ${X}, 1.0);`, [2, 4, 6, 1]],
  ['matrix * scalar * vector', `gl_FragColor = vec4(m * 2.0 * ${X}, 1.0);`, [2, 4, 6, 1]],
  ['(matrix + matrix) * vector', `gl_FragColor = vec4((m + m) * ${X}, 1.0);`, [2, 4, 6, 1]],
  ['matrix * (vector + vector)', `gl_FragColor = vec4(m * (${X} + ${X}), 1.0);`, [2, 4, 6, 1]],
  ['transpose(matrix) * vector', `gl_FragColor = vec4(transpose(m) * ${X}, 1.0);`, [1, 4, 7, 1]],
  ['array element * vector', `mat3 k[2]; k[0] = m; k[1] = m; gl_FragColor = vec4(k[1] * ${X}, 1.0);`, [1, 2, 3, 1]],
  ['vector *= matrix', `vec3 v = ${X}; v *= m; gl_FragColor = vec4(v, 1.0);`, [1, 4, 7, 1]],
);
for (const [label, body, expected, decls] of MATRIX_CASES) {
  test(`matrix values match GLSL: ${label}`, { skip: !FXC && 'no FXC on this machine' }, () => {
    assert.deepEqual(foldedColor(body, decls), expected);
  });
}

test('names that URP already defines are prefixed', () => {
  const { hlslSource } = compile('struct Light { vec3 c; };\nfloat Pow4(float x){ return x*x*x*x; }\nvoid main(){ Light l; l.c = vec3(Pow4(vUv.x)); gl_FragColor = vec4(l.c, 1.0); }');
  assert.match(hlslSource, /\bt2u_Pow4\s*\(/);
  assert.match(hlslSource, /struct t2u_Light\b/);
  assert.doesNotMatch(hlslSource, /\bfloat Pow4\b/);
});

test('constructs that lose something are reported', () => {
  const codes = (frag) => compile(frag).diagnostics.map((d) => d.code);
  assert.deepEqual(codes('void main(){ gl_FragColor = vec4(1.0); }'), []);
  assert.deepEqual(codes('#include <common>\nvoid main(){ gl_FragColor = vec4(PI); }'), []);
  assert.deepEqual(codes('void main(){ gl_FragColor = vec4(1.0);\n#include <lights_fragment_begin>\n}'), ['CHUNK_IGNORED']);
  assert.deepEqual(codes(VALID_GLSL['uniform block']), ['UBO_FLATTENED']);
  assert.deepEqual(codes(VALID_GLSL['multiple render targets']), ['MRT_TARGET_DROPPED']);
});

test('additive blending honours alpha unless the material is premultiplied', () => {
  const frag = 'void main(){ gl_FragColor = vec4(1.0, 1.0, 1.0, 0.5); }';
  const meta = { transparent: true, blending: 'Additive' };
  assert.match(compile(frag, meta).hlslSource, /Blend SrcAlpha One,/);
  assert.match(compile(frag, { ...meta, premultipliedAlpha: true }).hlslSource, /Blend One One\n/);
});
