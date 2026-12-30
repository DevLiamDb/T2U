/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;

namespace Three2Unity
{
    /// <summary>
    /// Draws the scene a second time from behind the mirror, for each camera that sees it, as the page's Reflector or
    /// Water does. Lower the size, or disable the component for a still picture, to save that second drawing.
    /// </summary>
    [ExecuteAlways]
    [RequireComponent(typeof(Renderer))]
    public class T2UMirror : MonoBehaviour
    {
        [Tooltip("In the object's own space")] public Vector3 normal = Vector3.forward;
        public Vector3 point;
        public string pictureProperty;
        public string placeProperty;
        public bool fromWorld;
        public int width = 512;
        public int height = 512;

        private static bool _drawing;
        private static readonly Plane[] Frustum = new Plane[6];

        /// <summary>Raised before a camera draws, once its mirrors are done: they share its renderer and would use up passes queued earlier.</summary>
        internal static event Action<ScriptableRenderContext, Camera> Drawn;
        private static readonly List<T2UMirror> Enabled = new List<T2UMirror>();

        static T2UMirror()
        {
            RenderPipelineManager.beginCameraRendering += (context, eye) =>
            {
                for (int i = Enabled.Count - 1; i >= 0; i--) Enabled[i].OnCamera(context, eye);
                Drawn?.Invoke(context, eye);
            };
        }

        private Renderer _renderer;
        private Camera _camera;
        private RenderTexture _picture;
        private MaterialPropertyBlock _block;

        private void OnEnable()
        {
            _renderer = GetComponent<Renderer>();
            Enabled.Add(this);
        }

        private void OnDisable()
        {
            Enabled.Remove(this);
            if (_renderer != null) _renderer.SetPropertyBlock(null);
            if (_camera != null) CoreUtils.Destroy(_camera.gameObject);
            if (_picture != null) _picture.Release();
            CoreUtils.Destroy(_picture);
        }

        private void OnCamera(ScriptableRenderContext context, Camera eye)
        {
            if (_drawing || eye.orthographic || eye.cameraType == CameraType.Preview || eye.cameraType == CameraType.Reflection) return;
            if (!_renderer.enabled || (eye.cullingMask & (1 << gameObject.layer)) == 0) return;
            GeometryUtility.CalculateFrustumPlanes(eye, Frustum);
            if (!GeometryUtility.TestPlanesAABB(Frustum, _renderer.bounds)) return;

            Vector3 up = transform.TransformDirection(normal).normalized, on = transform.TransformPoint(point);
            Transform from = eye.transform;
            float above = Vector3.Dot(from.position - on, up);
            if (above <= 0f) return;

            Prepare(eye);
            _camera.transform.SetPositionAndRotation(from.position - 2f * above * up,
                Quaternion.LookRotation(Vector3.Reflect(from.forward, up), Vector3.Reflect(from.up, up)));
            Matrix4x4 view = _camera.worldToCameraMatrix, lens = eye.nonJitteredProjectionMatrix;
            Vector3 n = view.MultiplyVector(up);
            _camera.projectionMatrix = lens;
            _camera.cullingMatrix = lens * view;
            _camera.projectionMatrix = _camera.CalculateObliqueMatrix(new Vector4(n.x, n.y, n.z, -Vector3.Dot(view.MultiplyPoint(on), n)));

            _drawing = true;
            _renderer.forceRenderingOff = true;
            try
            {
                // Its replacement, SubmitRenderRequest, refuses to run while another camera is being drawn
#pragma warning disable 618
                UniversalRenderPipeline.RenderSingleCamera(context, _camera);
#pragma warning restore 618
            }
            finally
            {
                _renderer.forceRenderingOff = false;
                _drawing = false;
            }

            // The page's shader measures from its own space, where X runs the other way
            var half = Matrix4x4.TRS(Vector3.one * 0.5f, Quaternion.identity, Vector3.one * 0.5f);
            var place = half * lens * view;
            if (!fromWorld) place *= transform.localToWorldMatrix;
            _block ??= new MaterialPropertyBlock();
            _block.SetTexture(pictureProperty, _picture);
            _block.SetMatrix(placeProperty, place * Matrix4x4.Scale(new Vector3(-1f, 1f, 1f)));
            _renderer.SetPropertyBlock(_block);
        }

        private void Prepare(Camera eye)
        {
            if (_picture == null || _picture.width != width || _picture.height != height)
            {
                if (_picture != null) _picture.Release();
                CoreUtils.Destroy(_picture);
                _picture = new RenderTexture(width, height, 24, RenderTextureFormat.ARGBHalf) { name = "T2U_Mirror", hideFlags = HideFlags.HideAndDontSave };
            }
            if (_camera == null)
            {
                var go = new GameObject("T2U_MirrorCamera", typeof(Camera)) { hideFlags = HideFlags.HideAndDontSave };
                _camera = go.GetComponent<Camera>();
                _camera.enabled = false;
            }
            _camera.CopyFrom(eye);
            _camera.targetTexture = _picture;
            _camera.rect = new Rect(0f, 0f, 1f, 1f);
            _camera.allowHDR = true;
            _camera.useOcclusionCulling = false;
            _camera.ResetProjectionMatrix();
            _camera.ResetWorldToCameraMatrix();
            var data = _camera.GetUniversalAdditionalCameraData();
            data.renderPostProcessing = false;
            data.antialiasing = AntialiasingMode.None;
            data.requiresColorOption = CameraOverrideOption.Off;
        }
    }
}
