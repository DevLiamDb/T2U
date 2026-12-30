// T2U (Three.js to Unity 6 URP) - Copyright (c) 2026 Liam DB (DevLiamDb)
// License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
Shader "Three2Unity/Skybox"
{
    Properties
    {
        [NoScaleOffset] _Tex ("Cubemap", Cube) = "black" {}
        _Intensity ("Intensity", Float) = 1
        _Blur ("Blur", Range(0, 1)) = 0
        _Turn0 ("Turn, first row", Vector) = (1, 0, 0, 0)
        _Turn1 ("Turn, second row", Vector) = (0, 1, 0, 0)
        _Turn2 ("Turn, third row", Vector) = (0, 0, 1, 0)
        _UntonemapExposure ("Cancel ACES (exposure, 0 = off)", Float) = 0
    }
    SubShader
    {
        Tags { "Queue" = "Background" "RenderType" = "Background" "PreviewType" = "Skybox" "RenderPipeline" = "UniversalPipeline" }
        Cull Off
        ZWrite Off

        Pass
        {
            HLSLPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            TEXTURECUBE(_Tex);
            SAMPLER(sampler_Tex);
            CBUFFER_START(UnityPerMaterial)
                float _Intensity;
                float _UntonemapExposure;
                float _Blur;
                float4 _Turn0, _Turn1, _Turn2;
            CBUFFER_END

            struct Attributes { float4 positionOS : POSITION; };
            struct Varyings { float4 positionCS : SV_POSITION; float3 dir : TEXCOORD0; };

            // Inverse of the ACES fit in T2U's compile-urp.js: three.js does not tone map an sRGB background
            float3 t2u_untonemap(float3 c, float exposure) {
                float3 v = mul(float3x3(0.643038, 0.311187, 0.045775, 0.059269, 0.931436, 0.009295, 0.005962, 0.063929, 0.930118), saturate(c));
                float3 a = 1.0 - 0.983729 * v;
                float3 b = 0.0245786 - 0.432951 * v;
                float3 k = -0.000090537 - 0.238081 * v;
                float3 x = (sqrt(max(b * b - 4.0 * a * k, 0.0)) - b) / (2.0 * a);
                return clamp(mul(float3x3(1.764741, -0.675778, -0.088963, -0.147028, 1.160252, -0.013224, -0.036337, -0.162436, 1.198773), x), 0.0, 3.5) / exposure; // brighter values only wash out saturated colours
            }

            Varyings vert(Attributes v)
            {
                Varyings o;
                o.positionCS = TransformObjectToHClip(v.positionOS.xyz);
                o.dir = v.positionOS.xyz;
                return o;
            }

            half4 frag(Varyings i) : SV_Target
            {
                float3 d = float3(-i.dir.x, i.dir.yz); // Three.js axes
                d = float3(dot(_Turn0.xyz, d), dot(_Turn1.xyz, d), dot(_Turn2.xyz, d));
                float3 c = SAMPLE_TEXTURECUBE_LOD(_Tex, sampler_Tex, float3(-d.x, d.yz), _Blur * (1.7 - 0.7 * _Blur) * 6.0).rgb * _Intensity;
                if (_UntonemapExposure > 0.0) c = t2u_untonemap(c, _UntonemapExposure);
                return half4(c, 1.0);
            }
            ENDHLSL
        }
    }
}
