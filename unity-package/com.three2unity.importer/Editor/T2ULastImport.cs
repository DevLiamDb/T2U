/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
using System;
using System.Collections.Generic;
using UnityEngine;

namespace Three2Unity.Editor
{
    /// <summary>
    /// What the last import wrote. The next one compares with it to tell your changes from its own. Delete it and the
    /// next import starts over.
    /// </summary>
    public class T2ULastImport : ScriptableObject
    {
        [Serializable]
        public class MaterialEntry
        {
            public List<string> names = new List<string>(); // in the export; several when identical ones were joined
            public Material asset;
            public Material imported; // the same material, before anyone changed it
        }

        [Serializable]
        public class FileEntry
        {
            public string path; // from the map's folder
            public string hash;
            public long size;
            public long time;
        }

        [Serializable]
        public class SceneValue
        {
            public string name;
            public string value;
        }

        public string page;
        public List<MaterialEntry> materials = new List<MaterialEntry>();
        public List<FileEntry> files = new List<FileEntry>();
        public List<SceneValue> scene = new List<SceneValue>();
    }
}
