/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
using System;
using System.Collections.Generic;
using UnityEngine;

namespace Three2Unity
{
    [Serializable]
    public class T2UHookEntry
    {
        public string name;
        public string role;
        public string path;
        public GameObject target;
    }

    /// <summary>
    /// Attached to the imported map root. Gives gameplay C# scripts (written by hand
    /// or by any AI like Claude/Gemini/ChatGPT) clean, direct access to imported
    /// spawns, triggers, interactables, and named objects.
    /// </summary>
    public class T2UMapRegistry : MonoBehaviour
    {
        public string sourceEntry;
        public List<T2UHookEntry> hooks = new List<T2UHookEntry>();

        private Dictionary<string, GameObject> _lookup;

        private void EnsureLookup()
        {
            if (_lookup != null) return;
            _lookup = new Dictionary<string, GameObject>(StringComparer.OrdinalIgnoreCase);
            if (hooks == null) return;
            foreach (var h in hooks)
            {
                if (h != null && !string.IsNullOrEmpty(h.name) && h.target != null)
                {
                    _lookup[h.name] = h.target;
                }
            }
        }

        public GameObject Get(string hookName)
        {
            if (string.IsNullOrEmpty(hookName)) return null;
            EnsureLookup();
            return _lookup.TryGetValue(hookName, out var go) ? go : null;
        }

        public T2UTriggerZone GetTrigger(string hookName)
        {
            var go = Get(hookName);
            return go != null ? go.GetComponent<T2UTriggerZone>() : null;
        }

        public List<GameObject> GetByRole(string role)
        {
            var results = new List<GameObject>();
            if (hooks == null || string.IsNullOrEmpty(role)) return results;
            foreach (var h in hooks)
            {
                if (h != null && string.Equals(h.role, role, StringComparison.OrdinalIgnoreCase) && h.target != null)
                {
                    results.Add(h.target);
                }
            }
            return results;
        }
    }
}
