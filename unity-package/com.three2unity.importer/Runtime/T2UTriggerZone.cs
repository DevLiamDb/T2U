/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
using UnityEngine;
using UnityEngine.Events;

namespace Three2Unity
{
    /// <summary>
    /// Automatically attached to Three.js trigger meshes (userData.collider = "trigger"
    /// or names ending in "_Trigger"). Subscribe via Inspector or C# gameplay code.
    /// </summary>
    [RequireComponent(typeof(Collider))]
    public class T2UTriggerZone : MonoBehaviour
    {
        public string zoneId;
        public string requiredTag = "Player";

        public UnityEvent<Collider> onEnter;
        public UnityEvent<Collider> onExit;

        private bool Matches(Collider other)
        {
            if (other == null) return false;
            if (string.IsNullOrEmpty(requiredTag)) return true;
            try
            {
                return other.CompareTag(requiredTag);
            }
            catch (UnityException)
            {
                return false;
            }
        }

        private void OnTriggerEnter(Collider other)
        {
            if (Matches(other)) onEnter?.Invoke(other);
        }

        private void OnTriggerExit(Collider other)
        {
            if (Matches(other)) onExit?.Invoke(other);
        }
    }
}
