// T2U (Three.js to Unity 6 URP) - Copyright (c) 2026 Liam DB (DevLiamDb)
// License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
Shader "Hidden/Three2Unity/ScreenPass"
{
    SubShader
    {
        Tags { "RenderPipeline" = "UniversalPipeline" }
        Pass
        {
            ZTest Always
            ZWrite Off
            Cull Off

            HLSLPROGRAM
            #pragma vertex Vert
            #pragma fragment frag
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"
            #include "Packages/com.unity.render-pipelines.core/Runtime/Utilities/Blit.hlsl"

            TEXTURE2D_X_FLOAT(_T2UScreenDepth);
            TEXTURE2D(_T2UHaze);
            TEXTURE2D(_T2UEdges);
            float4 _T2UHaze_TexelSize;
            float4 _T2UEdges_TexelSize;
            float4 _T2UShape; // near, far, haze (0 = none, 2 = distance as the crow flies), edges (2 = on what the screen shows)

            // The first and last values sit on the centre of the end texels
            float Inside(float t, float size) { return (saturate(t) * (size - 1.0) + 0.5) / size; }

            float4 frag(Varyings input) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(input);
                float2 uv = input.texcoord;
                float4 c = SAMPLE_TEXTURE2D_X(_BlitTexture, sampler_PointClamp, uv);
                if (_T2UShape.z > 0.0)
                {
                    float raw = SAMPLE_TEXTURE2D_X_LOD(_T2UScreenDepth, sampler_PointClamp, uv, 0).r;
                    float distance = _T2UShape.y; // the sky
                    if (raw != UNITY_RAW_FAR_CLIP_VALUE)
                    {
                        #if !UNITY_REVERSED_Z
                        raw = lerp(UNITY_NEAR_CLIP_VALUE, 1.0, raw);
                        #endif
                        float3 view = TransformWorldToView(ComputeWorldSpacePosition(uv, raw, UNITY_MATRIX_I_VP));
                        distance = _T2UShape.z > 1.5 ? length(view) : -view.z;
                    }
                    float u = Inside(log(max(distance, _T2UShape.x) / _T2UShape.x) / log(_T2UShape.y / _T2UShape.x), _T2UHaze_TexelSize.z);
                    c.rgb = c.rgb * SAMPLE_TEXTURE2D_LOD(_T2UHaze, sampler_LinearClamp, float2(u, 0.25), 0).rgb
                        + SAMPLE_TEXTURE2D_LOD(_T2UHaze, sampler_LinearClamp, float2(u, 0.75), 0).rgb;
                }
                if (_T2UShape.w > 0.0)
                {
                    float2 from = abs(uv - 0.5) * 2.0;
                    float light = SAMPLE_TEXTURE2D_LOD(_T2UEdges, sampler_LinearClamp, float2(Inside(from.x, _T2UEdges_TexelSize.z), Inside(from.y, _T2UEdges_TexelSize.w)), 0).r;
                    c.rgb = _T2UShape.w > 1.5 ? SRGBToLinear(LinearToSRGB(saturate(c.rgb)) * light) : c.rgb * light;
                }
                return c;
            }
            ENDHLSL
        }
    }
}
