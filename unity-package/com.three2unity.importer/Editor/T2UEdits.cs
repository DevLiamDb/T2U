/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using UnityEditor;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;

namespace Three2Unity.Editor
{
    /// <summary>Keeps what was changed in Unity since the last import of the same map.</summary>
    internal class T2UEdits
    {
        private readonly string _folder;
        private readonly string _statePath;
        private readonly T2ULastImport _last;
        private readonly string _page;
        private readonly HashSet<string> _editedFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private readonly HashSet<string> _written = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private readonly List<T2ULastImport.MaterialEntry> _materials = new List<T2ULastImport.MaterialEntry>();
        private readonly HashSet<T2ULastImport.MaterialEntry> _claimed = new HashSet<T2ULastImport.MaterialEntry>();
        private readonly HashSet<T2ULastImport.MaterialEntry> _told = new HashSet<T2ULastImport.MaterialEntry>();
        // Edited materials as written, to tell later what Unity itself tidied up in them
        private readonly Dictionary<T2ULastImport.MaterialEntry, Material> _asWritten = new Dictionary<T2ULastImport.MaterialEntry, Material>();
        private List<T2ULastImport.SceneValue> _scene;

        /// <summary>One line for each thing kept.</summary>
        public readonly List<string> Kept = new List<string>();

        public T2UEdits(string folder, string page)
        {
            _folder = folder;
            _page = page ?? "";
            _statePath = $"{folder}/T2U_LastImport.asset";
            if (!File.Exists(Path.GetFullPath(_statePath))) return;
            // Changes still in memory are changes too
            AssetDatabase.SaveAssets();
            var found = AssetDatabase.LoadAssetAtPath<T2ULastImport>(_statePath);
            if (found == null || found.page != _page) return;
            _last = found;
            foreach (var f in _last.files)
            {
                var info = new FileInfo(Path.GetFullPath($"{folder}/{f.path}"));
                if (!info.Exists || (info.Length == f.size && info.LastWriteTimeUtc.Ticks == f.time)) continue;
                if (HashOf(info.FullName) != f.hash) _editedFiles.Add(f.path);
            }
        }

        private static string HashOf(string file)
        {
            using var md5 = MD5.Create();
            using var stream = File.OpenRead(file);
            return BitConverter.ToString(md5.ComputeHash(stream));
        }

        // ---- Files

        public bool IsEdited(string file) => _editedFiles.Contains(file);

        /// <summary>True when the file was changed in Unity and must stay. Otherwise the import may write it.</summary>
        public bool KeepFile(string file)
        {
            _written.Add(file);
            if (!IsEdited(file)) return false;
            Kept.Add($"{file} (whole file: delete it to take the new one)");
            return true;
        }

        /// <summary>The same for the import settings of a picture, which Unity keeps in a file next to it.</summary>
        public bool KeepSettings(string picture)
        {
            string file = $"{picture}.meta";
            if (IsEdited(file) && _written.Add(file)) Kept.Add($"{picture} (import settings)");
            _written.Add(file);
            return IsEdited(file);
        }

        public string Inside(string assetPath) => assetPath.Substring(_folder.Length + 1);

        public void Written(string file)
        {
            _written.Add(file);
            _editedFiles.Remove(file);
        }

        /// <summary>Like CreateAsset, but an asset already there keeps its identity, and with it whatever points to it.</summary>
        public static T Store<T>(T made, string path) where T : UnityEngine.Object
        {
            var there = AssetDatabase.LoadAssetAtPath<T>(path);
            if (there == null || there.GetType() != made.GetType())
            {
                AssetDatabase.DeleteAsset(path);
                AssetDatabase.CreateAsset(made, path);
                return made;
            }
            string name = there.name;
            EditorUtility.CopySerialized(made, there);
            there.name = name;
            EditorUtility.SetDirty(there);
            UnityEngine.Object.DestroyImmediate(made);
            return there;
        }

        // ---- Materials

        private T2ULastImport.MaterialEntry EntryOf(string name) =>
            _last?.materials.Find(e => e.names.Exists(n => string.Equals(n, name, StringComparison.OrdinalIgnoreCase)));

        /// <summary>Writes one material, with what was changed on it since the last import.</summary>
        public Material Write(string name, Material fresh)
        {
            var from = EntryOf(name);
            return Write(new List<string> { name }, name, fresh, WithEdits(fresh, from), from);
        }

        private class Candidate
        {
            public string name, family, look;
            public Material fresh, final;
            public T2ULastImport.MaterialEntry from;
        }

        /// <summary>
        /// Writes many materials. Those the page called the same and that look the same become one, so that one change
        /// reaches all of them. Returns the material to use for each name.
        /// </summary>
        public Dictionary<string, Material> WriteJoined(IEnumerable<(string name, string family, Material fresh)> list)
        {
            var groups = new List<List<Candidate>>();
            var byLook = new Dictionary<string, List<Candidate>>();
            foreach (var (name, family, fresh) in list)
            {
                var c = new Candidate { name = name, family = family, fresh = fresh, from = EntryOf(name) };
                c.final = WithEdits(fresh, c.from);
                c.look = $"{family}\n{LookOf(fresh)}\n{LookOf(c.final)}";
                if (!byLook.TryGetValue(c.look, out var group))
                {
                    groups.Add(group = byLook[c.look] = new List<Candidate>());
                }
                group.Add(c);
            }

            // A joined material that comes apart stays with the larger part
            var heirs = new Dictionary<T2ULastImport.MaterialEntry, (List<Candidate> group, int count)>();
            foreach (var group in groups)
                foreach (var c in group)
                {
                    if (c.from == null) continue;
                    int count = group.FindAll(x => x.from == c.from).Count;
                    if (!heirs.TryGetValue(c.from, out var best) || count > best.count) heirs[c.from] = (group, count);
                }

            var result = new Dictionary<string, Material>(StringComparer.OrdinalIgnoreCase);
            foreach (var group in groups)
            {
                var from = group.Find(c => c.from != null && heirs[c.from].group == group)?.from;
                var names = group.ConvertAll(c => c.name);
                var written = Write(names, group.Count > 1 ? group[0].family : group[0].name, group[0].fresh, group[0].final, from);
                foreach (var c in group)
                {
                    result[c.name] = written;
                    if (c == group[0]) continue;
                    UnityEngine.Object.DestroyImmediate(c.fresh);
                    UnityEngine.Object.DestroyImmediate(c.final);
                }
            }
            return result;
        }

        private static string LookOf(Material m)
        {
            string name = m.name;
            m.name = "";
            string look = EditorJsonUtility.ToJson(m);
            m.name = name;
            return look;
        }

        private Material Write(List<string> names, string fileName, Material fresh, Material final, T2ULastImport.MaterialEntry from)
        {
            string folder = $"{_folder}/Materials";
            var asset = from != null && _claimed.Add(from) ? from.asset : null;
            if (asset == null)
            {
                string path = $"{folder}/{T2UMapImporter.SanitizeAssetName(fileName)}.mat";
                // Without a memory of the last import, what lies there comes from an older version of T2U
                bool taken = _materials.Exists(e => AssetDatabase.GetAssetPath(e.asset) == path);
                asset = _last == null && !taken ? AssetDatabase.LoadAssetAtPath<Material>(path) : null;
                if (asset == null)
                {
                    if (File.Exists(Path.GetFullPath(path))) path = AssetDatabase.GenerateUniqueAssetPath(path);
                    AssetDatabase.CreateAsset(new Material(final), path);
                    asset = AssetDatabase.LoadAssetAtPath<Material>(path);
                }
            }
            string name = asset.name;
            EditorUtility.CopySerialized(final, asset);
            asset.name = name;
            EditorUtility.SetDirty(asset);

            bool edited = LookOf(fresh) != LookOf(final);
            var entry = new T2ULastImport.MaterialEntry { names = names, asset = asset, imported = edited ? fresh : null };
            _materials.Add(entry);
            if (edited) _asWritten[entry] = final;
            else
            {
                UnityEngine.Object.DestroyImmediate(fresh);
                UnityEngine.Object.DestroyImmediate(final);
            }
            return asset;
        }

        private static readonly HashSet<string> NotEdits = new HashSet<string>
        {
            "m_ObjectHideFlags", "m_CorrespondingSourceObject", "m_PrefabInstance", "m_PrefabAsset", "m_Name", "m_Shader",
            "m_Parent", "m_ModifiedSerializedProperties", "m_SavedProperties", "m_ValidKeywords", "m_InvalidKeywords",
            "m_BuildTextureStacks", "m_AllowLocking"
        };

        private Material WithEdits(Material fresh, T2ULastImport.MaterialEntry from)
        {
            if (from == null || from.asset == null || from.imported == null) return new Material(fresh);
            Material mine = from.asset, last = from.imported;
            if (mine.shader != last.shader)
            {
                if (_told.Add(from)) Kept.Add($"material {mine.name} (you gave it another shader: nothing on it is updated)");
                return FollowTextures(new Material(mine), last, fresh);
            }

            var merged = Merge(mine, last, fresh, out int changes);
            if (changes > 0 && _told.Add(from)) Kept.Add($"material {mine.name} ({changes} value{(changes > 1 ? "s" : "")})");
            return merged;
        }

        /// <summary>A copy of `fresh` with whatever `mine` has different from `last`.</summary>
        private static Material Merge(Material mine, Material last, Material fresh, out int changes)
        {
            var final = new Material(fresh);
            changes = 0;
            using var a = new SerializedObject(mine);
            using var b = new SerializedObject(last);
            using var c = new SerializedObject(final);
            var p = a.GetIterator();
            for (bool more = p.Next(true); more; more = p.Next(false))
            {
                if (NotEdits.Contains(p.name)) continue;
                var before = b.FindProperty(p.propertyPath);
                if (before == null || SerializedProperty.DataEquals(p, before)) continue;
                c.CopyFromSerializedProperty(p);
                changes++;
            }
            foreach (string kind in new[] { "m_TexEnvs", "m_Ints", "m_Floats", "m_Colors" })
            {
                var before = Values(b, kind);
                var target = Values(c, kind);
                foreach (var v in Values(a, kind))
                {
                    if (!before.TryGetValue(v.Key, out var old) || SerializedProperty.DataEquals(v.Value, old)) continue;
                    if (!target.TryGetValue(v.Key, out var to)) continue;
                    CopyValue(kind, v.Value, to);
                    changes++;
                }
            }
            c.ApplyModifiedPropertiesWithoutUndo();
            var had = new HashSet<string>(last.shaderKeywords);
            var has = new HashSet<string>(mine.shaderKeywords);
            foreach (string k in has) if (!had.Contains(k)) { final.EnableKeyword(k); changes++; }
            foreach (string k in had) if (!has.Contains(k)) { final.DisableKeyword(k); changes++; }
            return final;
        }

        private static Dictionary<string, SerializedProperty> Values(SerializedObject material, string kind)
        {
            var result = new Dictionary<string, SerializedProperty>();
            var list = material.FindProperty($"m_SavedProperties.{kind}");
            for (int i = 0; list != null && i < list.arraySize; i++)
            {
                var pair = list.GetArrayElementAtIndex(i);
                result[pair.FindPropertyRelative("first").stringValue] = pair.FindPropertyRelative("second");
            }
            return result;
        }

        private static void CopyValue(string kind, SerializedProperty from, SerializedProperty to)
        {
            if (kind == "m_Ints") to.intValue = from.intValue;
            else if (kind == "m_Floats") to.floatValue = from.floatValue;
            else if (kind == "m_Colors") to.colorValue = from.colorValue;
            else
            {
                to.FindPropertyRelative("m_Texture").objectReferenceValue = from.FindPropertyRelative("m_Texture").objectReferenceValue;
                to.FindPropertyRelative("m_Scale").vector2Value = from.FindPropertyRelative("m_Scale").vector2Value;
                to.FindPropertyRelative("m_Offset").vector2Value = from.FindPropertyRelative("m_Offset").vector2Value;
            }
        }

        // Pictures inside a .glb can change place in it: those that came from the last import follow the new one
        private static Material FollowTextures(Material mine, Material last, Material fresh)
        {
            foreach (string theirs in last.GetTexturePropertyNames())
            {
                var old = last.GetTexture(theirs);
                if (old == null || !fresh.HasProperty(theirs)) continue;
                foreach (string own in mine.GetTexturePropertyNames())
                    if (mine.GetTexture(own) == old) mine.SetTexture(own, fresh.GetTexture(theirs));
            }
            return mine;
        }

        // ---- Lighting settings and camera of the scene

        private static IEnumerable<(string name, Func<object> get, Action<object> set)> SceneValues()
        {
            var cam = Camera.main;
            yield return ("skybox", () => RenderSettings.skybox, v => RenderSettings.skybox = (Material)v);
            yield return ("fog", () => RenderSettings.fog, v => RenderSettings.fog = (bool)v);
            yield return ("fog colour", () => RenderSettings.fogColor, v => RenderSettings.fogColor = (Color)v);
            yield return ("fog mode", () => RenderSettings.fogMode, v => RenderSettings.fogMode = (FogMode)v);
            yield return ("fog density", () => RenderSettings.fogDensity, v => RenderSettings.fogDensity = (float)v);
            yield return ("fog start", () => RenderSettings.fogStartDistance, v => RenderSettings.fogStartDistance = (float)v);
            yield return ("fog end", () => RenderSettings.fogEndDistance, v => RenderSettings.fogEndDistance = (float)v);
            yield return ("ambient mode", () => RenderSettings.ambientMode, v => RenderSettings.ambientMode = (AmbientMode)v);
            yield return ("ambient sky", () => RenderSettings.ambientSkyColor, v => RenderSettings.ambientSkyColor = (Color)v);
            yield return ("ambient equator", () => RenderSettings.ambientEquatorColor, v => RenderSettings.ambientEquatorColor = (Color)v);
            yield return ("ambient ground", () => RenderSettings.ambientGroundColor, v => RenderSettings.ambientGroundColor = (Color)v);
            yield return ("reflections", () => RenderSettings.defaultReflectionMode, v => RenderSettings.defaultReflectionMode = (DefaultReflectionMode)v);
            yield return ("reflection picture", () => RenderSettings.customReflectionTexture, v => RenderSettings.customReflectionTexture = (Texture)v);
            yield return ("reflection intensity", () => RenderSettings.reflectionIntensity, v => RenderSettings.reflectionIntensity = (float)v);
            if (cam == null) yield break;
            yield return ("camera position", () => cam.transform.position, v => cam.transform.position = (Vector3)v);
            yield return ("camera rotation", () => cam.transform.rotation, v => cam.transform.rotation = (Quaternion)v);
            yield return ("camera lens", () => cam.fieldOfView, v => cam.fieldOfView = (float)v);
            yield return ("camera flat view", () => cam.orthographic, v => cam.orthographic = (bool)v);
            yield return ("camera flat size", () => cam.orthographicSize, v => cam.orthographicSize = (float)v);
            yield return ("camera near", () => cam.nearClipPlane, v => cam.nearClipPlane = (float)v);
            yield return ("camera far", () => cam.farClipPlane, v => cam.farClipPlane = (float)v);
            yield return ("camera background", () => cam.backgroundColor, v => cam.backgroundColor = (Color)v);
            yield return ("camera HDR", () => cam.allowHDR, v => cam.allowHDR = (bool)v);
            if (cam.TryGetComponent<UniversalAdditionalCameraData>(out var urp))
                yield return ("camera post-processing", () => urp.renderPostProcessing, v => urp.renderPostProcessing = (bool)v);
            yield return ("camera clearing", () => cam.clearFlags, v => cam.clearFlags = (CameraClearFlags)v);
        }

        private static string Text(object v)
        {
            if (v is UnityEngine.Object o) return o == null ? "" : GlobalObjectId.GetGlobalObjectIdSlow(o).ToString();
            return v is IFormattable f && !(v is Enum) ? f.ToString("R", CultureInfo.InvariantCulture) : v?.ToString() ?? "";
        }

        public static Dictionary<string, object> ReadScene()
        {
            var values = new Dictionary<string, object>();
            foreach (var (name, get, _) in SceneValues()) values[name] = get();
            return values;
        }

        /// <summary>Puts back what was changed by hand. `before` is the scene as the import found it, null when the map was not in it.</summary>
        public void KeepScene(Dictionary<string, object> before)
        {
            _scene = new List<T2ULastImport.SceneValue>();
            foreach (var (name, get, set) in SceneValues())
            {
                string old = _last?.scene.Find(s => s.name == name)?.value, now = Text(get());
                object mine = null;
                bool known = before != null && old != null && before.TryGetValue(name, out mine);
                // Not touched this time, as when lighting is left out of an import: what was known of it still holds
                _scene.Add(new T2ULastImport.SceneValue { name = name, value = known && Text(mine) == now ? old : now });
                if (!known || Text(mine) == old) continue;
                set(mine);
                Kept.Add(name);
            }
        }

        // ---- Memory for the next import

        public void Save()
        {
            var state = AssetDatabase.LoadAssetAtPath<T2ULastImport>(_statePath);
            if (state == null)
            {
                state = ScriptableObject.CreateInstance<T2ULastImport>();
                AssetDatabase.CreateAsset(state, _statePath);
            }
            AssetDatabase.SaveAssets();
            state.page = _page;

            var files = new List<T2ULastImport.FileEntry>();
            foreach (var f in _last?.files ?? new List<T2ULastImport.FileEntry>())
                if (IsEdited(f.path) || !_written.Contains(f.path)) files.Add(f);
            foreach (string path in _written)
            {
                if (IsEdited(path)) continue;
                var info = new FileInfo(Path.GetFullPath($"{_folder}/{path}"));
                if (!info.Exists) continue;
                var old = _last?.files.Find(f => string.Equals(f.path, path, StringComparison.OrdinalIgnoreCase));
                bool same = old != null && old.size == info.Length && old.time == info.LastWriteTimeUtc.Ticks;
                files.Add(same ? old : new T2ULastImport.FileEntry { path = path, hash = HashOf(info.FullName), size = info.Length, time = info.LastWriteTimeUtc.Ticks });
            }
            state.files = files;

            var materials = new List<T2ULastImport.MaterialEntry>(_materials);
            // Not in this export: if it comes back, so do its changes
            foreach (var e in _last?.materials ?? new List<T2ULastImport.MaterialEntry>())
                if (e.asset != null && !_claimed.Contains(e) && !materials.Exists(m => m.asset == e.asset)) materials.Add(e);
            var used = new HashSet<UnityEngine.Object>();
            foreach (var pair in _asWritten)
            {
                if (pair.Key.asset.shader == pair.Key.imported.shader)
                {
                    var tidied = Merge(pair.Key.asset, pair.Value, pair.Key.imported, out _);
                    UnityEngine.Object.DestroyImmediate(pair.Key.imported);
                    pair.Key.imported = tidied;
                }
                UnityEngine.Object.DestroyImmediate(pair.Value);
            }
            _asWritten.Clear();
            foreach (var e in materials)
            {
                if (e.imported == null) e.imported = new Material(e.asset);
                e.imported.name = e.names[0];
                e.imported.hideFlags = HideFlags.HideInHierarchy;
                if (!AssetDatabase.Contains(e.imported)) AssetDatabase.AddObjectToAsset(e.imported, state);
                used.Add(e.imported);
            }
            foreach (var o in AssetDatabase.LoadAllAssetsAtPath(_statePath))
                if (o is Material && !used.Contains(o)) UnityEngine.Object.DestroyImmediate(o, true);
            state.materials = materials;
            if (_scene != null) state.scene = _scene;
            EditorUtility.SetDirty(state);
            AssetDatabase.SaveAssets();
        }
    }
}
