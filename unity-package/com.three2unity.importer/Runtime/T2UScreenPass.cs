/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
using UnityEngine;
using UnityEngine.Experimental.Rendering;
using UnityEngine.Rendering;
using UnityEngine.Rendering.RenderGraphModule;
using UnityEngine.Rendering.Universal;
using UnityEngine.Rendering.Universal.Internal;

namespace Three2Unity
{
    /// <summary>
    /// The haze and the darkened edges the page adds to its finished picture, measured on the page. Disable the component to do without.
    /// </summary>
    [ExecuteAlways]
    public class T2UScreenPass : MonoBehaviour
    {
        public Shader shader;
        [Tooltip("Distances run from Near to Far; the first row multiplies the picture, the second is added to it")] public Texture2D haze;
        public float near = 0.1f;
        public float far = 1000f;
        [Tooltip("Measured as the crow flies instead of along the view")] public bool radial;
        [Tooltip("Light left over a quarter of the picture, from its middle")] public Texture2D edges;
        [Tooltip("Darkens what the screen shows, after the grading, instead of the light")] public bool edgesOnScreen;

        private Material _before, _after;
        private Pass _pass, _last;

        private void OnEnable()
        {
            _pass = new Pass { renderPassEvent = RenderPassEvent.BeforeRenderingPostProcessing, requiresIntermediateTexture = true };
            var resources = GraphicsSettings.GetRenderPipelineSettings<UniversalRendererResources>();
            if (resources != null) _pass.copyDepth = new CopyDepthPass(RenderPassEvent.BeforeRenderingPostProcessing, resources.copyDepthPS);
            _last = new Pass { renderPassEvent = RenderPassEvent.AfterRenderingPostProcessing, requiresIntermediateTexture = true };
            T2UMirror.Drawn += OnCamera;
        }

        private void OnDisable()
        {
            T2UMirror.Drawn -= OnCamera;
            _pass?.copyDepth?.Dispose();
            CoreUtils.Destroy(_before);
            CoreUtils.Destroy(_after);
        }

        private void OnCamera(ScriptableRenderContext context, Camera cam)
        {
            if (shader == null || _pass.copyDepth == null || cam.cameraType == CameraType.Preview || cam.cameraType == CameraType.Reflection || cam.orthographic) return;
            if (!CoreUtils.ArePostProcessesEnabled(cam)) return;
            var data = cam.GetUniversalAdditionalCameraData();
            if (data == null || data.renderType != CameraRenderType.Base || data.scriptableRenderer == null) return;
            if (cam.cameraType != CameraType.SceneView && !data.renderPostProcessing) return;
            bool after = edges != null && edgesOnScreen;
            if (haze != null || !after)
            {
                _pass.material = Set(ref _before, haze == null ? 0f : radial ? 2f : 1f, edges == null || after ? 0f : 1f);
                data.scriptableRenderer.EnqueuePass(_pass);
            }
            if (!after) return;
            _last.material = Set(ref _after, 0f, 2f);
            data.scriptableRenderer.EnqueuePass(_last);
        }

        private Material Set(ref Material material, float hazeKind, float edgesKind)
        {
            if (material == null) material = CoreUtils.CreateEngineMaterial(shader);
            material.SetTexture("_T2UHaze", haze);
            material.SetTexture("_T2UEdges", edges);
            material.SetVector("_T2UShape", new Vector4(near, far, hazeKind, edgesKind));
            return material;
        }

        private class Pass : ScriptableRenderPass
        {
            private class Data
            {
                public Material material;
                public TextureHandle source;
                public TextureHandle depth;
            }

            public Material material;
            public CopyDepthPass copyDepth;

            private static readonly int Depth = Shader.PropertyToID("_T2UScreenDepth");

            public override void RecordRenderGraph(RenderGraph graph, ContextContainer frame)
            {
                var resources = frame.Get<UniversalResourceData>();
                var desc = graph.GetTextureDesc(resources.activeColorTexture);
                desc.name = "_T2UScreen";
                desc.clearBuffer = false;
                desc.msaaSamples = MSAASamples.None;
                var result = graph.CreateTexture(desc);
                var depth = TextureHandle.nullHandle;
                if (copyDepth != null)
                {
                    desc.name = "_T2UScreenDepth";
                    desc.format = GraphicsFormat.R32_SFloat;
                    depth = graph.CreateTexture(desc);
                    copyDepth.Render(graph, frame, depth, resources.activeDepthTexture, passName: "T2U Screen Depth");
                }

                using var builder = graph.AddRasterRenderPass<Data>("T2U Screen", out var data);
                data.material = material;
                data.source = resources.activeColorTexture;
                data.depth = depth;
                builder.UseTexture(data.source);
                if (depth.IsValid()) builder.UseTexture(depth);
                builder.SetRenderAttachment(result, 0);
                builder.SetRenderFunc(static (Data d, RasterGraphContext ctx) =>
                {
                    if (d.depth.IsValid()) d.material.SetTexture(Depth, d.depth);
                    Blitter.BlitTexture(ctx.cmd, d.source, new Vector4(1f, 1f, 0f, 0f), d.material, 0);
                });
                resources.cameraColor = result;
            }
        }
    }
}
