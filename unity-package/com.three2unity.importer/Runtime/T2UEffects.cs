/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
using System.Collections.Generic;
using UnityEngine;

namespace Three2Unity
{
    /// <summary>
    /// Flames, smoke, sparks and spells that JavaScript animated on the page. They are kept, but hidden.
    /// Drop any other object in the list to hide it too.
    /// </summary>
    [ExecuteAlways]
    public class T2UEffects : MonoBehaviour
    {
        public bool show;
        public List<GameObject> targets = new List<GameObject>();

        private bool _applied;
        private int _count = -1;

        private void OnEnable() => Apply();

        private void Update()
        {
            if (_applied != show || _count != targets.Count) Apply();
        }

        public void Apply()
        {
            _applied = show;
            _count = targets.Count;
            foreach (var go in targets)
            {
                if (go == null) continue;
                // Its MeshRenderer stays off for good: that mesh is only the model of one instance
                if (go.TryGetComponent(out T2UInstancedProcedural instanced)) instanced.enabled = show;
                else if (go.TryGetComponent(out Renderer own)) own.enabled = show;
                else foreach (var r in go.GetComponentsInChildren<Renderer>(true)) r.enabled = show;
            }
        }
    }
}
