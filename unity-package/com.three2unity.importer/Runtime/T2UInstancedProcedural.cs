/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.Rendering;

namespace Three2Unity
{
    [Serializable]
    public class T2UInstancedAttrAsset
    {
        public string attributeName;
        public TextAsset binaryData; // Packed Float32 RGBA (16 bytes per instance)
    }

    /// <summary>
    /// Renders Three.js `InstancedBufferGeometry` meshes (e.g. 40,000+ GPU grass blades,
    /// flowers, painted foliage dabs) natively in Unity URP via `Graphics.RenderMeshPrimitives`
    /// + `StructuredBuffer<float4>` (`SV_InstanceID`) in a single GPU draw call!
    /// Hooks both `Update()` and `RenderPipelineManager.beginCameraRendering` so it renders
    /// in Play Mode, Edit Mode, Scene View, AND synchronous `Camera.Render()` captures.
    /// </summary>
    [ExecuteAlways]
    public class T2UInstancedProcedural : MonoBehaviour
    {
        public Mesh baseMesh;
        public Material material;
        public int instanceCount;
        public Bounds worldBounds = new Bounds(Vector3.zero, new Vector3(2000f, 500f, 2000f));
        public TextAsset matrixBinaryData; // Optional: Packed Unity Matrix4x4 (64 bytes per instance) -> _t2u_inst_matrix
        public bool castShadows = true;
        public List<T2UInstancedAttrAsset> attributes = new List<T2UInstancedAttrAsset>();

        private readonly List<GraphicsBuffer> _buffers = new List<GraphicsBuffer>();
        private MaterialPropertyBlock _mpb;
        private bool _initialized;
        private int _lastUpdateFrame = -1;
        private int _maxSafeInstances;
        private const int MaxSafeGpuInstances = 2000000;

        private void OnEnable()
        {
            BuildBuffers();
            RenderPipelineManager.beginCameraRendering += OnBeginCameraRendering;
        }

        private void OnDisable()
        {
            RenderPipelineManager.beginCameraRendering -= OnBeginCameraRendering;
            ReleaseBuffers();
        }

        private void OnDestroy()
        {
            RenderPipelineManager.beginCameraRendering -= OnBeginCameraRendering;
            ReleaseBuffers();
        }

        public void BuildBuffers()
        {
            ReleaseBuffers();
            if (baseMesh == null || material == null || instanceCount <= 0)
                return;
            bool hasAttrs = attributes != null && attributes.Count > 0;
            if (!hasAttrs && matrixBinaryData == null)
                return;

            _mpb = new MaterialPropertyBlock();
            _maxSafeInstances = int.MaxValue;

            if (matrixBinaryData != null)
            {
                byte[] mBytes = matrixBinaryData.bytes;
                int mCount = Mathf.Min(mBytes != null ? mBytes.Length / 64 : 0, MaxSafeGpuInstances); // 16 floats * 4 bytes = 64 bytes per Matrix4x4
                if (mCount > 0)
                {
                    float[] rawFloats = new float[mCount * 16];
                    Buffer.BlockCopy(mBytes, 0, rawFloats, 0, mCount * 64);
                    var matrices = new Matrix4x4[mCount];
                    for (int i = 0; i < mCount; i++)
                    {
                        Matrix4x4 threeM = new Matrix4x4();
                        for (int col = 0; col < 4; col++)
                            for (int row = 0; row < 4; row++)
                                threeM[row, col] = rawFloats[i * 16 + col * 4 + row];
                        matrices[i] = T2UCoords.ToUnityMatrix(threeM);
                    }
                    var matBuf = new GraphicsBuffer(GraphicsBuffer.Target.Structured, mCount, 64);
                    matBuf.SetData(matrices);
                    _buffers.Add(matBuf);
                    _mpb.SetBuffer("_t2u_inst_matrix", matBuf);
                    _maxSafeInstances = Mathf.Min(_maxSafeInstances, mCount);
                }
            }

            if (hasAttrs)
            {
                foreach (var attr in attributes)
                {
                    if (attr == null || attr.binaryData == null || string.IsNullOrEmpty(attr.attributeName)) continue;
                    byte[] bytes = attr.binaryData.bytes;
                    int count = Mathf.Min(bytes != null ? bytes.Length / 16 : 0, MaxSafeGpuInstances); // 4 floats * 4 bytes = 16 bytes per instance
                    if (count <= 0) continue;

                    var buf = new GraphicsBuffer(GraphicsBuffer.Target.Structured, count, 16);
                    buf.SetData(bytes, 0, 0, count * 16);
                    _buffers.Add(buf);
                    _mpb.SetBuffer($"_t2u_inst_{attr.attributeName}", buf);
                    _maxSafeInstances = Mathf.Min(_maxSafeInstances, count);
                }
            }
            if (_maxSafeInstances == int.MaxValue) _maxSafeInstances = 0;
            _initialized = _buffers.Count > 0 && _maxSafeInstances > 0;
        }

        private void ReleaseBuffers()
        {
            foreach (var b in _buffers)
            {
                b?.Release();
            }
            _buffers.Clear();
            _initialized = false;
        }

        private void OnBeginCameraRendering(ScriptableRenderContext ctx, Camera cam)
        {
            if (cam == null || cam.cameraType == CameraType.Preview) return;
            // Avoid double submission when Update() already submitted for this frame
            if (_lastUpdateFrame == Time.frameCount && Application.isPlaying) return;
            SubmitDraw(cam);
        }

        private void Update()
        {
            if (!Application.isPlaying) return;
            _lastUpdateFrame = Time.frameCount;
            SubmitDraw(null);
        }

        public void SubmitDraw(Camera targetCamera)
        {
            if (!isActiveAndEnabled) return;
            if (!_initialized)
            {
                BuildBuffers();
                if (!_initialized) return;
            }
            int safeDrawCount = Mathf.Min(instanceCount, _maxSafeInstances, MaxSafeGpuInstances);
            if (baseMesh == null || material == null || safeDrawCount <= 0) return;

            var rp = new RenderParams(material)
            {
                worldBounds = worldBounds,
                matProps = _mpb,
                camera = targetCamera,
                shadowCastingMode = castShadows ? ShadowCastingMode.On : ShadowCastingMode.Off,
                receiveShadows = true,
                layer = gameObject.layer
            };

            for (int sub = 0; sub < baseMesh.subMeshCount; sub++) Graphics.RenderMeshPrimitives(rp, baseMesh, sub, safeDrawCount);
        }
    }
}
