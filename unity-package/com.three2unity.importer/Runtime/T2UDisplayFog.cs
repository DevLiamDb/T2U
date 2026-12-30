/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
using UnityEngine;
using UnityEngine.Experimental.Rendering;
using UnityEngine.Rendering;
using UnityEngine.Rendering.RenderGraphModule;
using UnityEngine.Rendering.RenderGraphModule.Util;
using UnityEngine.Rendering.Universal;
using UnityEngine.Rendering.Universal.Internal;

namespace Three2Unity
{
    /// <summary>
    /// Three.js mixes fog into the finished screen colour, URP into linear light before tone mapping, which turns dark
    /// objects blue under a pale fog. This switches URP's fog off while solid objects are drawn and adds the page's own
    /// afterwards. See-through materials keep URP's fog. Disable the component to use URP's fog everywhere.
    /// </summary>
    [ExecuteAlways]
    public class T2UDisplayFog : MonoBehaviour
    {
        public Shader shader;
        [Tooltip("As shown on screen (sRGB)")] public Vector4 screenColor;
        public float near;
        public float far = 100f;
        [Tooltip("Exponential squared density; 0 for linear fog")] public float density;
        [Tooltip("0 when the page has no ACES tone mapping")] public float acesExposure;

        private Material _material;
        private SwitchFogPass _off;
        private ScreenFogPass _fog;

        private void OnEnable()
        {
            _off = new SwitchFogPass { renderPassEvent = RenderPassEvent.BeforeRenderingOpaques };
            _fog = new ScreenFogPass { renderPassEvent = RenderPassEvent.AfterRenderingOpaques, requiresIntermediateTexture = true };
            var resources = GraphicsSettings.GetRenderPipelineSettings<UniversalRendererResources>();
            if (resources != null) _fog.copyDepth = new CopyDepthPass(RenderPassEvent.AfterRenderingOpaques, resources.copyDepthPS);
            RenderPipelineManager.beginCameraRendering += OnCamera;
        }

        private void OnDisable()
        {
            RenderPipelineManager.beginCameraRendering -= OnCamera;
            _fog?.copyDepth?.Dispose();
            CoreUtils.Destroy(_material);
        }

        private void OnCamera(ScriptableRenderContext context, Camera cam)
        {
            if (shader == null || _fog.copyDepth == null || !RenderSettings.fog || cam.cameraType == CameraType.Preview || cam.orthographic) return;
            // The scene view has a fog button of its own
            if (cam.cameraType == CameraType.SceneView && !CoreUtils.IsSceneViewFogEnabled(cam)) return;
            var data = cam.GetUniversalAdditionalCameraData();
            if (data == null || data.renderType != CameraRenderType.Base || data.scriptableRenderer == null) return;
            if (_material == null) _material = CoreUtils.CreateEngineMaterial(shader);
            _material.SetVector("_T2UFogColor", screenColor);
            _material.SetVector("_T2UFogShape", new Vector4(near, far, density, acesExposure));
            _fog.material = _material;
            data.scriptableRenderer.EnqueuePass(_off);
            data.scriptableRenderer.EnqueuePass(_fog);
        }

        private static readonly int FogParams = Shader.PropertyToID("unity_FogParams");

        // Same packing as Unity's own unity_FogParams
        private static Vector4 UnityFog()
        {
            float d = RenderSettings.fogDensity, range = RenderSettings.fogEndDistance - RenderSettings.fogStartDistance;
            if (Mathf.Abs(range) < 1e-4f) range = 1e-4f;
            return new Vector4(d / Mathf.Sqrt(Mathf.Log(2f)), d / Mathf.Log(2f), -1f / range, RenderSettings.fogEndDistance / range);
        }

        private class SwitchFogPass : ScriptableRenderPass
        {
            private class Data { }

            public override void RecordRenderGraph(RenderGraph graph, ContextContainer frame)
            {
                using var builder = graph.AddUnsafePass<Data>("T2U Fog Off", out _);
                builder.AllowPassCulling(false);
                builder.AllowGlobalStateModification(true);
                builder.SetRenderFunc(static (Data _, UnsafeGraphContext ctx) => ctx.cmd.SetGlobalVector(FogParams, new Vector4(0f, 0f, 0f, 1f)));
            }
        }

        private class ScreenFogPass : ScriptableRenderPass
        {
            private class Data
            {
                public Material material;
                public TextureHandle source;
                public TextureHandle depth;
                public Vector4 fog;
            }

            public Material material;
            public CopyDepthPass copyDepth;

            private static readonly int FogDepth = Shader.PropertyToID("_T2UFogDepth");

            public override void RecordRenderGraph(RenderGraph graph, ContextContainer frame)
            {
                var resources = frame.Get<UniversalResourceData>();
                var desc = graph.GetTextureDesc(resources.activeColorTexture);
                desc.name = "_T2UBeforeFog";
                desc.clearBuffer = false;
                desc.msaaSamples = MSAASamples.None;
                var copy = graph.CreateTexture(desc);
                graph.AddBlitPass(resources.activeColorTexture, copy, Vector2.one, Vector2.zero, passName: "T2U Fog Copy");

                // Not _CameraDepthTexture: with ambient occlusion it is drawn beforehand, without the converted shaders
                desc.name = "_T2UFogDepth";
                desc.format = GraphicsFormat.R32_SFloat;
                var depth = graph.CreateTexture(desc);
                copyDepth.Render(graph, frame, depth, resources.activeDepthTexture, passName: "T2U Fog Depth");

                using var builder = graph.AddRasterRenderPass<Data>("T2U Fog", out var data);
                data.material = material;
                data.source = copy;
                data.depth = depth;
                data.fog = UnityFog();
                builder.UseTexture(copy);
                builder.UseTexture(depth);
                builder.SetRenderAttachment(resources.activeColorTexture, 0);
                builder.SetRenderAttachmentDepth(resources.activeDepthTexture, AccessFlags.Read);
                builder.AllowPassCulling(false);
                builder.AllowGlobalStateModification(true);
                builder.SetRenderFunc(static (Data d, RasterGraphContext ctx) =>
                {
                    d.material.SetTexture(FogDepth, d.depth);
                    Blitter.BlitTexture(ctx.cmd, d.source, new Vector4(1f, 1f, 0f, 0f), d.material, 0);
                    ctx.cmd.SetGlobalVector(FogParams, d.fog);
                });
            }
        }
    }
}
