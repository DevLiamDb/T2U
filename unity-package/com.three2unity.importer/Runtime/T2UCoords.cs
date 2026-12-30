/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
using UnityEngine;

namespace Three2Unity
{
    /// <summary>
    /// Deterministic Right-Handed (Three.js / glTF) &lt;-&gt; Left-Handed (Unity) conversion helpers.
    /// Follows the official glTFast convention (X-axis mirror: x -&gt; -x) so imported scenes keep
    /// exact visual left/right parity without mirroring or inverted triangle winding.
    /// </summary>
    public static class T2UCoords
    {
        private static readonly Matrix4x4 FlipXMatrix = Matrix4x4.Scale(new Vector3(-1f, 1f, 1f));
        private static readonly Quaternion CameraLookFlip = Quaternion.Euler(0f, 180f, 0f);

        private static float SafeFloat(float v, float fallback = 0f) => float.IsFinite(v) ? v : fallback;

        /// <summary>Converts a Three.js world position (x, y, z) to Unity world space.</summary>
        public static Vector3 ToUnityPosition(float x, float y, float z) => new Vector3(-SafeFloat(x), SafeFloat(y), SafeFloat(z));

        /// <summary>Converts a Three.js world position to Unity world space.</summary>
        public static Vector3 ToUnityPosition(Vector3 threePos) => new Vector3(-SafeFloat(threePos.x), SafeFloat(threePos.y), SafeFloat(threePos.z));

        /// <summary>Converts a Three.js float[3] position to Unity world space.</summary>
        public static Vector3 ToUnityPosition(float[] p)
        {
            if (p == null || p.Length < 3) return Vector3.zero;
            return new Vector3(-SafeFloat(p[0]), SafeFloat(p[1]), SafeFloat(p[2]));
        }

        /// <summary>Converts a Three.js direction vector (e.g. sun direction, wind, normal) to Unity space.</summary>
        public static Vector3 ToUnityDirection(Vector3 threeDir) => new Vector3(-SafeFloat(threeDir.x), SafeFloat(threeDir.y), SafeFloat(threeDir.z));

        private static Quaternion SanitizeQuat(Quaternion q)
        {
            float sqrMagnitude = q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w;
            if (!float.IsFinite(sqrMagnitude) || sqrMagnitude < 1e-6f)
                return Quaternion.identity;
            float inv = 1f / Mathf.Sqrt(sqrMagnitude);
            return new Quaternion(q.x * inv, q.y * inv, q.z * inv, q.w * inv);
        }

        /// <summary>Converts a Three.js object quaternion (x, y, z, w) to Unity space (X-mirror conjugation).</summary>
        public static Quaternion ToUnityRotation(Quaternion threeQuat)
        {
            return SanitizeQuat(new Quaternion(threeQuat.x, -threeQuat.y, -threeQuat.z, threeQuat.w));
        }

        /// <summary>Converts a Three.js float[4] quaternion [x, y, z, w] to Unity space.</summary>
        public static Quaternion ToUnityRotation(float[] q)
        {
            if (q == null || q.Length < 4) return Quaternion.identity;
            return SanitizeQuat(new Quaternion(q[0], -q[1], -q[2], q[3]));
        }

        /// <summary>
        /// Converts a Three.js Camera quaternion to a Unity Camera quaternion.
        /// Three.js cameras look down local -Z while Unity cameras look down local +Z.
        /// </summary>
        public static Quaternion ToUnityCameraRotation(float[] q)
        {
            return ToUnityRotation(q) * CameraLookFlip;
        }

        /// <summary>
        /// Conjugates a Three.js 4x4 transform matrix into Unity space (`S * M * S` with `S = diag(-1, 1, 1)`).
        /// Preserves matrix determinant (+1) so normals and triangle winding remain valid.
        /// </summary>
        public static Matrix4x4 ToUnityMatrix(Matrix4x4 threeMatrix)
        {
            return FlipXMatrix * threeMatrix * FlipXMatrix;
        }

        /// <summary>Inverse conversion: Unity world position back to Three.js world space.</summary>
        public static Vector3 ToThreePosition(Vector3 unityPos) => new Vector3(-unityPos.x, unityPos.y, unityPos.z);

        /// <summary>Inverse conversion: Unity direction vector back to Three.js space.</summary>
        public static Vector3 ToThreeDirection(Vector3 unityDir) => new Vector3(-unityDir.x, unityDir.y, unityDir.z);

        /// <summary>Inverse conversion: Unity object quaternion back to Three.js space.</summary>
        public static Quaternion ToThreeRotation(Quaternion unityQuat)
        {
            return new Quaternion(unityQuat.x, -unityQuat.y, -unityQuat.z, unityQuat.w);
        }

        /// <summary>
        /// Converts a Three.js linear RGB color into a Unity Color suitable for Material.SetColor,
        /// Light.color, and RenderSettings without double-gamma darkening in Linear Color Space projects.
        /// </summary>
        public static Color ToUnityColor(float r, float g, float b, float a = 1f)
        {
            var lin = new Color(r, g, b, a);
            return QualitySettings.activeColorSpace == ColorSpace.Linear ? lin.gamma : lin;
        }
    }
}
