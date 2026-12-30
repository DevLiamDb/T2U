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
    public class T2UArrayUniformBinding
    {
        public Material material;
        public string propertyName;
        public string type; // "float[]", "vec2[]", "vec3[]", "vec4[]", "mat4[]"
        public float[] floatValues;
        public Vector4[] vectorValues;
        public Matrix4x4[] matrixValues;
    }

    /// <summary>
    /// Unity `.mat` assets do not serialize array properties (SetVectorArray/SetMatrixArray/SetFloatArray)
    /// to disk. This [ExecuteAlways] component automatically re-applies extracted Three.js uniform arrays
    /// in Edit Mode, Play Mode, AND before every camera render (so arrays like _uPetal[] never reset to black!).
    /// </summary>
    [ExecuteAlways]
    public class T2UShaderGlobals : MonoBehaviour
    {
        public List<T2UArrayUniformBinding> bindings = new List<T2UArrayUniformBinding>();

        private void OnEnable()
        {
            ApplyAll();
            RenderPipelineManager.beginCameraRendering += OnBeginCameraRendering;
        }

        private void OnDisable()
        {
            RenderPipelineManager.beginCameraRendering -= OnBeginCameraRendering;
        }

        private void OnBeginCameraRendering(ScriptableRenderContext ctx, Camera cam)
        {
            ApplyAll();
        }

        private void Update()
        {
            if (!Application.isPlaying) ApplyAll();
        }

        public void ApplyAll()
        {
            if (bindings == null) return;
            foreach (var b in bindings)
            {
                if (b == null || b.material == null || string.IsNullOrEmpty(b.propertyName)) continue;
                if (b.type == "float[]" && b.floatValues != null && b.floatValues.Length > 0)
                {
                    b.material.SetFloatArray(b.propertyName, b.floatValues);
                }
                else if ((b.type == "vec2[]" || b.type == "vec3[]" || b.type == "vec4[]") && b.vectorValues != null && b.vectorValues.Length > 0)
                {
                    b.material.SetVectorArray(b.propertyName, b.vectorValues);
                }
                else if (b.type == "mat4[]" && b.matrixValues != null && b.matrixValues.Length > 0)
                {
                    b.material.SetMatrixArray(b.propertyName, b.matrixValues);
                }
                else if ((b.type == "mat4" || b.type == "mat3") && b.matrixValues != null && b.matrixValues.Length > 0)
                {
                    b.material.SetMatrix(b.propertyName, b.matrixValues[0]);
                }
            }
        }
    }
}
