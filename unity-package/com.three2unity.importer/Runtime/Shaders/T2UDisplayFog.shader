// T2U (Three.js to Unity 6 URP) - Copyright (c) 2026 Liam DB (DevLiamDb)
// License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
Shader "Hidden/Three2Unity/DisplayFog"
{
    SubShader
    {
        Tags { "RenderPipeline" = "UniversalPipeline" }
        Pass
        {
            ZTest Always
            ZWrite Off
            Cull Off
            // Materials without fog in Three.js mark their pixels
            Stencil { Ref 1 ReadMask 1 WriteMask 0 Comp NotEqual }

            HLSLPROGRAM
            #pragma vertex Vert
            #pragma fragment frag
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"
            #include "Packages/com.unity.render-pipelines.core/Runtime/Utilities/Blit.hlsl"

            TEXTURE2D_X_FLOAT(_T2UFogDepth);
            float4 _T2UFogColor; // as shown on screen, sRGB
            float4 _T2UFogShape; // near, far, density (0 = linear fog), ACES exposure (0 = no tone mapping)

            float3 ToScreen(float3 c)
            {
                if (_T2UFogShape.w > 0.0)
                {
                    float3 v = mul(float3x3(0.59719, 0.35458, 0.04823, 0.07600, 0.90834, 0.01566, 0.02840, 0.13383, 0.83777), c * _T2UFogShape.w);
                    v = (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081);
                    c = mul(float3x3(1.60475, -0.53108, -0.07367, -0.10208, 1.10813, -0.00605, -0.00327, -0.07276, 1.07602), v);
                }
                return LinearToSRGB(saturate(c));
            }

            float3 FromScreen(float3 c)
            {
                c = SRGBToLinear(c);
                if (_T2UFogShape.w <= 0.0) return c;
                float3 v = mul(float3x3(0.643038, 0.311187, 0.045775, 0.059269, 0.931436, 0.009295, 0.005962, 0.063929, 0.930118), c);
                float3 a = 1.0 - 0.983729 * v;
                float3 b = 0.0245786 - 0.432951 * v;
                float3 k = -0.000090537 - 0.238081 * v;
                float3 x = (sqrt(max(b * b - 4.0 * a * k, 0.0)) - b) / (2.0 * a);
                return clamp(mul(float3x3(1.764741, -0.675778, -0.088963, -0.147028, 1.160252, -0.013224, -0.036337, -0.162436, 1.198773), x), 0.0, 3.5) / _T2UFogShape.w;
            }

            float4 frag(Varyings input) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(input);
                float2 uv = input.texcoord;
                float4 c = SAMPLE_TEXTURE2D_X(_BlitTexture, sampler_PointClamp, uv);
                float raw = SAMPLE_TEXTURE2D_X_LOD(_T2UFogDepth, sampler_PointClamp, uv, 0).r;
                if (raw == UNITY_RAW_FAR_CLIP_VALUE) return c;

                #if !UNITY_REVERSED_Z
                float clipZ = lerp(UNITY_NEAR_CLIP_VALUE, 1.0, raw);
                #else
                float clipZ = raw;
                #endif
                float depth = -TransformWorldToView(ComputeWorldSpacePosition(uv, clipZ, UNITY_MATRIX_I_VP)).z;
                float t = _T2UFogShape.z * depth;
                float fog = _T2UFogShape.z > 0.0 ? 1.0 - exp(-t * t) : smoothstep(_T2UFogShape.x, _T2UFogShape.y, depth);

                float3 screen = ToScreen(c.rgb);
                float3 beyondWhite = max(c.rgb - FromScreen(screen), 0.0); // what bloom needs
                c.rgb = FromScreen(lerp(screen, _T2UFogColor.rgb, fog)) + beyondWhite * (1.0 - fog);
                return c;
            }
            ENDHLSL
        }
    }
}
