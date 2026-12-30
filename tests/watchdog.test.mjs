import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditCodebaseContracts, parseCSharpManifestSchema, runGlslFuzzer, validateHlslStructure } from '../src/qa/watchdog.mjs';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dir, '..');

test('Watchdog Layer 1: Structural HLSL validator detects broken mul(), .mul(), bypassed _t2u_im, and legacy Int CBUFFER', () => {
  const brokenShader = `Shader "Three2Unity/BrokenProbe"
  {
      Properties { _uCount ("uCount", Int) = 3 }
      SubShader
      {
          Pass
          {
              Name "UniversalForward"
              HLSLPROGRAM
              #pragma vertex vert
              #pragma fragment frag
              StructuredBuffer<float4x4> _t2u_inst_matrix;
              CBUFFER_START(UnityPerMaterial)
                  int _uCount;
              CBUFFER_END
              Varyings vert(Attributes input) {
                  float3 bad = mul(float3(0,1,0) * (a, b));
                  float2x2 bad2 = v.mul(x, m);
                  output.positionCS = TransformObjectToHClip(input.positionOS.xyz);
                  return output;
              }
              half4 frag(Varyings input) : SV_Target { return 1; }
              ENDHLSL
          }
      }
  }`;
  const issues = validateHlslStructure(brokenShader, 'BrokenProbe');
  const codes = new Set(issues.map((i) => i.code));
  assert.ok(codes.has('DX12_INT_CBUFFER_MISMATCH'), 'should detect Int/int DX12 mismatch');
  assert.ok(codes.has('INVALID_MUL_ARITY'), 'should detect 1-arg mul()');
  assert.ok(codes.has('MEMBER_MUL_CORRUPTION'), 'should detect .mul() member corruption');
  assert.ok(codes.has('INSTANCED_MATRIX_BYPASSED'), 'should detect bypassed _t2u_im in UniversalForward');
});

test('Watchdog Layer 3: Auto-parsed C# schema & cross-stack JS <-> C# codebase contracts hold with zero violations', () => {
  const schema = parseCSharpManifestSchema(REPO_ROOT);
  assert.ok(Object.keys(schema).length >= 15, `Expected >= 15 C# manifest classes, parsed ${Object.keys(schema).length}`);
  const issues = auditCodebaseContracts(REPO_ROOT);
  assert.deepEqual(issues, [], `Watchdog contract violations:\n${JSON.stringify(issues, null, 2)}`);
});

test('Watchdog Layer 2 & 4: 300+ shader adversarial + Three.js ShaderLib + seeded mutation fuzzer passes Structural + DX11 FXC + DX12 DXC', () => {
  const result = runGlslFuzzer({ useFxc: true, useDxc: true, maxDirectXCases: 140 });
  assert.ok(result.totalCases >= 300, `Expected >= 300 fuzzed shader cases, got ${result.totalCases}`);
  assert.equal(
    result.failed,
    0,
    `Fuzzer caught ${result.failed}/${result.totalCases} shader failures:\n${JSON.stringify(result.failures.slice(0, 5), null, 2)}`
  );
});
