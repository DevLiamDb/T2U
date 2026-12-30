/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
using System;
using System.Collections.Generic;
using System.IO;
using System.Text.RegularExpressions;
using UnityEditor;
using UnityEditor.Animations;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;
using UnityEngine.SceneManagement;

namespace Three2Unity.Editor
{
    public class T2UImportOptions
    {
        public bool importColliders = true;
        public bool rebuildInstancedPrefabs = true;
        public bool assignCustomShaders = true;
        public bool setupLightingAndPostProcessing = true;
        public bool createMapRegistry = true;
        public bool replaceOtherMap; // same folder name, but the export of another page
    }

    /// <summary>
    /// Deterministic (0-AI) Unity Editor importer for `.t2u` bundles (V2).
    /// Reconstructs meshes, custom vertex attributes (TEXCOORD1..7), lossless RGBAFloat
    /// DataTextures, InstancedMesh prefabs (GPU instancing), hitboxes/colliders,
    /// URP custom shaders (ShaderMaterial + onBeforeCompile), uniform arrays,
    /// lighting, fog, and ACES post-processing.
    /// </summary>
    public static class T2UMapImporter
    {
        private const long MaxManifestBytes = 128L * 1024 * 1024;
        private const int MaxTex2DDim = 8192;
        private const int MaxTex3DDim = 512;
        private const int MaxCpuInstances = 50000;
        private const int MaxGpuInstances = 2000000;
        private const int MaxColliderInstances = 15000;
        private const int MaxColliderVertices = 1000000;

        private static readonly HashSet<string> AllowedCopyExtensions = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            ".glb", ".png", ".jpg", ".jpeg", ".webp", ".shader", ".json", ".md", ".bin", ".bytes", ".t2utex"
        };

        private static readonly HashSet<string> EditableExtensions = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            ".glb", ".png", ".jpg", ".jpeg", ".webp", ".shader"
        };

        private static readonly HashSet<string> WindowsReservedNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "CON", "PRN", "AUX", "NUL",
            "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
            "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"
        };

        private static bool IsReparsePoint(string path)
        {
            try
            {
                return (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0;
            }
            catch
            {
                return true;
            }
        }

        private static bool HasReparsePointSegment(string rootDir, string fullCandidate)
        {
            string rootClean = Path.GetFullPath(rootDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            string cur = Path.GetFullPath(fullCandidate).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            var cmp = Application.platform == RuntimePlatform.WindowsEditor ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
            while (!string.IsNullOrEmpty(cur) && cur.Length >= rootClean.Length)
            {
                if ((File.Exists(cur) || Directory.Exists(cur)) && IsReparsePoint(cur)) return true;
                if (string.Equals(cur, rootClean, cmp)) break;
                string parent = Path.GetDirectoryName(cur);
                if (string.IsNullOrEmpty(parent) || string.Equals(parent, cur, cmp)) break;
                cur = parent;
            }
            return false;
        }

        internal static string ResolveContainedPath(string rootDir, string relPath)
        {
            if (string.IsNullOrWhiteSpace(rootDir) || string.IsNullOrWhiteSpace(relPath)) return null;
            if (relPath.IndexOf('\0') >= 0 || relPath.IndexOf(':') >= 0) return null;
            if (Path.IsPathRooted(relPath)) return null;

            string normalized = relPath.Replace('\\', '/');
            if (normalized.StartsWith("/", StringComparison.Ordinal)) return null;
            foreach (string seg in normalized.Split('/'))
            {
                if (string.IsNullOrEmpty(seg) || seg == "." || seg == "..") return null;
                string stem = Path.GetFileNameWithoutExtension(seg);
                if (WindowsReservedNames.Contains(seg) || WindowsReservedNames.Contains(stem)) return null;
            }

            string fullRoot = Path.GetFullPath(rootDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
            string fullCandidate = Path.GetFullPath(Path.Combine(fullRoot, normalized));
            var cmp = Application.platform == RuntimePlatform.WindowsEditor ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
            if (!fullCandidate.StartsWith(fullRoot, cmp)) return null;
            if (HasReparsePointSegment(rootDir, fullCandidate)) return null;
            return fullCandidate;
        }

        private static string SafeAssetRelPath(string unityDestRel, string relPath)
        {
            if (string.IsNullOrWhiteSpace(relPath)) return null;
            if (relPath.IndexOf('\0') >= 0 || relPath.IndexOf(':') >= 0) return null;
            if (Path.IsPathRooted(relPath)) return null;
            string normalized = relPath.Replace('\\', '/');
            if (normalized.StartsWith("/", StringComparison.Ordinal)) return null;
            foreach (string seg in normalized.Split('/'))
            {
                if (string.IsNullOrEmpty(seg) || seg == "." || seg == "..") return null;
                string stem = Path.GetFileNameWithoutExtension(seg);
                if (WindowsReservedNames.Contains(seg) || WindowsReservedNames.Contains(stem)) return null;
            }
            return $"{unityDestRel}/{normalized}";
        }

        /// <summary>Label put on materials whose converted shader does not compile, so audits can find them later.</summary>
        public const string FallbackLabel = "T2U_ShaderFallback";

        /// <summary>One line per material of the last import that does not use its converted shader.</summary>
        public static readonly List<string> LastShaderFailures = new List<string>();

        /// <summary>What was changed in Unity since the import before, and that the last import left as it was.</summary>
        public static readonly List<string> LastKeptEdits = new List<string>();

        public static GameObject ImportBundle(string bundlePath, T2UImportOptions options = null)
        {
            if (!File.Exists(bundlePath)) return ImportFolder(bundlePath, options);

            // Unity empties Temp/ when it closes, should this import be interrupted
            string opened = Path.Combine("Temp", "T2U_" + Guid.NewGuid().ToString("N").Substring(0, 8));
            try
            {
                string folder = Path.Combine(opened, Path.GetFileNameWithoutExtension(bundlePath) + ".t2u");
                T2UBundleFile.Open(bundlePath, folder);
                return ImportFolder(folder, options);
            }
            finally
            {
                if (Directory.Exists(opened)) Directory.Delete(opened, true);
            }
        }

        private static GameObject ImportFolder(string bundleFolderPath, T2UImportOptions options)
        {
            options ??= new T2UImportOptions();
            LastShaderFailures.Clear();
            LastKeptEdits.Clear();

            string manifestPath = ResolveContainedPath(bundleFolderPath, "manifest.json");
            if (string.IsNullOrEmpty(manifestPath) || !File.Exists(manifestPath))
            {
                throw new FileNotFoundException($"manifest.json not found in {bundleFolderPath}");
            }
            if (new FileInfo(manifestPath).Length > MaxManifestBytes)
            {
                throw new InvalidDataException($"manifest.json exceeds safety limit ({MaxManifestBytes} bytes).");
            }

            string json = File.ReadAllText(manifestPath);
            T2UManifest manifest = JsonUtility.FromJson<T2UManifest>(json);
            if (manifest == null)
            {
                throw new InvalidDataException("manifest.json could not be parsed.");
            }

            string rawMapName = Path.GetFileNameWithoutExtension(bundleFolderPath.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar));
            string mapName = SanitizeAssetName(string.IsNullOrWhiteSpace(rawMapName) ? "ImportedThreeMap" : rawMapName);

            if (!options.replaceOtherMap)
            {
                string wanted = mapName;
                for (int n = 2; HoldsAnotherMap(mapName, manifest); n++) mapName = $"{wanted}_{n}";
                if (mapName != wanted) Debug.LogWarning($"[Three2Unity] '{wanted}' already holds the map of another page: this one goes to '{mapName}'.");
            }
            string unityDestRel = $"Assets/Three2UnityImports/{mapName}";
            string unityDestAbs = Path.GetFullPath(unityDestRel);
            var edits = new T2UEdits(unityDestRel, manifest.source?.id);
            CopyBundleIntoAssets(bundleFolderPath, unityDestAbs, json, edits);
            T2UDrone.TakeReferences(bundleFolderPath, mapName);

            AssetDatabase.Refresh(ImportAssetOptions.ForceSynchronousImport);

            // From here on a failed import must not pass for changes made by hand
            edits.Save();

            string basePath = $"{unityDestRel}/{BasePrefab}", mapPath = $"{unityDestRel}/{mapName}.prefab";
            var mapPrefab = AssetDatabase.LoadAssetAtPath<GameObject>(mapPath);
            var placed = mapPrefab == null ? new List<GameObject>()
                : new List<GameObject>(PrefabUtility.FindAllInstancesOfPrefab(mapPrefab)).FindAll(g => g.scene.isLoaded && !EditorSceneManager.IsPreviewScene(g.scene));

            // Ensure a Main Camera exists even when importing into an EmptyScene (so skybox, fog, post-processing & camera alignment always apply)
            if (Camera.main == null)
            {
                var existingCam = UnityEngine.Object.FindFirstObjectByType<Camera>();
                if (existingCam != null)
                {
                    existingCam.tag = "MainCamera";
                }
                else
                {
                    var camGo = new GameObject("Main Camera");
                    camGo.tag = "MainCamera";
                    var cam = camGo.AddComponent<Camera>();
                    cam.allowHDR = true;
                    camGo.AddComponent<AudioListener>();
                    var uacd = camGo.AddComponent<UnityEngine.Rendering.Universal.UniversalAdditionalCameraData>();
                    uacd.renderPostProcessing = true;
                }
            }

            var cameraBefore = Camera.main;
            if (cameraBefore != null) Undo.RegisterCompleteObjectUndo(new UnityEngine.Object[] { cameraBefore, cameraBefore.transform }, "Import T2U Map");
            var sceneBefore = placed.Count > 0 ? T2UEdits.ReadScene() : null;

            GameObject mapRoot = new GameObject(mapName);
            try
            {
                BuildMap(mapRoot, manifest, options, bundleFolderPath, unityDestRel, edits, placed.Count == 0);
                NameSiblings(mapRoot.transform);
                if (edits.IsEdited(BasePrefab))
                {
                    string aside = AssetDatabase.GenerateUniqueAssetPath($"{unityDestRel}/T2U_Base_changed.prefab");
                    AssetDatabase.CopyAsset(basePath, aside);
                    Debug.LogWarning($"[Three2Unity] {BasePrefab} is written again at each import. Your version of it is now {aside}. Change the map in the scene, or {mapName}.prefab, instead.");
                }
                PrefabUtility.SaveAsPrefabAsset(mapRoot, basePath);
                edits.Written(BasePrefab);
                edits.KeepScene(sceneBefore);
            }
            finally
            {
                UnityEngine.Object.DestroyImmediate(mapRoot);
                edits.Save();
            }

            if (placed.Count == 0)
            {
                foreach (var old in SceneManager.GetActiveScene().GetRootGameObjects())
                    if (old.name == mapName && old.GetComponent<T2UMapRegistry>() != null)
                        Debug.LogWarning($"[Three2Unity] '{mapName}' is already in this scene, but no longer tied to its prefab: this import cannot update it. A second one is added, delete the one you do not want.", old);

                var instance = (GameObject)PrefabUtility.InstantiatePrefab(mapPrefab != null ? mapPrefab : AssetDatabase.LoadAssetAtPath<GameObject>(basePath));
                instance.name = mapName;
                if (mapPrefab == null) PrefabUtility.SaveAsPrefabAssetAndConnect(instance, mapPath, InteractionMode.AutomatedAction);
                Undo.RegisterCreatedObjectUndo(instance, "Import T2U Map");
                placed.Add(instance);
            }
            foreach (var instance in placed)
            {
                // Buffers and passes are prepared when a component wakes up
                if (instance.activeSelf)
                {
                    instance.SetActive(false);
                    instance.SetActive(true);
                }
                EditorSceneManager.MarkSceneDirty(instance.scene);
            }

            LastKeptEdits.AddRange(edits.Kept);
            if (edits.Kept.Count > 0) Debug.Log($"[Three2Unity] Your changes were kept:\n- {string.Join("\n- ", edits.Kept)}");
            foreach (string w in manifest.warnings ?? new List<string>()) Debug.LogWarning($"[Three2Unity] Export: {w}");
            Selection.activeGameObject = placed[0];
            Debug.Log($"[T2U] Imported '{mapName}' with T2U v2.0.0 (DevLiamDb) — Non-Monetized License: https://github.com/DevLiamDb/T2U");
            return placed[0];
        }

        private const string BasePrefab = "T2U_Base.prefab";

        // Prefabs tell the objects of one parent apart by their names
        private static void NameSiblings(Transform parent)
        {
            var used = new HashSet<string>(StringComparer.Ordinal);
            foreach (Transform child in parent)
            {
                string name = child.name;
                for (int n = 2; !used.Add(child.name); n++) child.name = $"{name}_{n}";
                if (!PrefabUtility.IsAnyPrefabInstanceRoot(child.gameObject)) NameSiblings(child);
            }
        }

        private static void BuildMap(GameObject mapRoot, T2UManifest manifest, T2UImportOptions options, string bundleFolderPath, string unityDestRel, T2UEdits edits, bool isNew)
        {
            // 1. Build lossless RGBAFloat Texture2D assets for `.t2utex` DataTextures
            var loadedTexturesById = BuildAllTextures(manifest.textures, bundleFolderPath, unityDestRel, edits);

            // 2. Instantiate root + scene.glb
            string sceneGlbRel = string.IsNullOrEmpty(manifest.files?.sceneGlb) ? "scene.glb" : manifest.files.sceneGlb;
            string sceneGlbAsset = SafeAssetRelPath(unityDestRel, sceneGlbRel) ?? $"{unityDestRel}/scene.glb";
            GameObject scenePrefab = AssetDatabase.LoadAssetAtPath<GameObject>(sceneGlbAsset);
            if (scenePrefab == null)
            {
                AssetDatabase.ImportAsset(sceneGlbAsset, ImportAssetOptions.ForceUpdate | ImportAssetOptions.ForceSynchronousImport);
                scenePrefab = AssetDatabase.LoadAssetAtPath<GameObject>(sceneGlbAsset);
            }
            if (scenePrefab != null)
            {
                GameObject sceneInstance = (GameObject)PrefabUtility.InstantiatePrefab(scenePrefab);
                sceneInstance.name = "SceneGeometry";
                sceneInstance.transform.SetParent(mapRoot.transform, false);
            }
            else
            {
                Debug.LogWarning($"[Three2Unity] Could not load {sceneGlbAsset}. Ensure glTFast (com.unity.cloud.gltfast) is installed.");
            }

            // 3. Build Materials for compiled custom URP shaders (including onBeforeCompile!) and collect array uniform bindings
            var customMaterialsByName = new Dictionary<string, Material>(StringComparer.OrdinalIgnoreCase);
            var shadersByMatName = new Dictionary<string, T2UShader>(StringComparer.OrdinalIgnoreCase);
            var arrayBindings = new List<T2UArrayUniformBinding>();

            var shaderMaterialsByName = new Dictionary<string, Material>(StringComparer.OrdinalIgnoreCase);

            ExtractMaterials(manifest, unityDestRel, customMaterialsByName, edits, options.assignCustomShaders);

            if (options.assignCustomShaders && manifest.shaders != null)
            {
                string matFolder = $"{unityDestRel}/Materials";
                EnsureAssetFolder(matFolder);

                foreach (var sh in manifest.shaders)
                {
                    if (sh == null || string.IsNullOrEmpty(sh.materialName)) continue;
                    shadersByMatName[sh.materialName] = sh;

                    string safeShaderAsset = SafeAssetRelPath(unityDestRel, sh.unityShaderFile);
                    Shader compiled = !string.IsNullOrEmpty(safeShaderAsset)
                        ? AssetDatabase.LoadAssetAtPath<Shader>(safeShaderAsset)
                        : null;
                    if (compiled == null)
                    {
                        compiled = Shader.Find(sh.unityShaderName);
                    }

                    bool shaderBroken = compiled == null || ShaderUtil.ShaderHasError(compiled);
                    Shader targetShader = shaderBroken
                        ? (Shader.Find("Universal Render Pipeline/Lit") ?? Shader.Find("Standard"))
                        : compiled;

                    if (shaderBroken)
                    {
                        string reason = compiled == null ? "shader file missing" : FirstShaderError(compiled);
                        Debug.LogError($"[Three2Unity] Shader '{sh.unityShaderName}' does not compile: {reason}. Material '{sh.materialName}' uses URP/Lit instead and will NOT look like the Three.js original.", compiled);
                        LastShaderFailures.Add($"{sh.materialName}: {reason}");
                    }

                    var mat = new Material(targetShader) { name = sh.materialName, enableInstancing = true };
                    int firstBinding = arrayBindings.Count;

                    if (shaderBroken)
                    {
                        // The page's own base picture when it has one, else the likeliest of the shader's
                        if (sh.baseColor != null && sh.baseColor.Length >= 3) mat.SetColor("_BaseColor", T2UCoords.ToUnityColor(sh.baseColor[0], sh.baseColor[1], sh.baseColor[2]));
                        if (!string.IsNullOrEmpty(sh.baseMapId) && loadedTexturesById.TryGetValue(sh.baseMapId, out var baseTex))
                        {
                            mat.SetTexture("_BaseMap", baseTex);
                        }
                        else if (sh.propertyMappingsList != null)
                        {
                            foreach (var prop in sh.propertyMappingsList)
                            {
                                if (prop.type == "sampler2D" && !string.IsNullOrEmpty(prop.textureId) && prop.unityProperty.IndexOf("normal", StringComparison.OrdinalIgnoreCase) < 0 &&
                                    loadedTexturesById.TryGetValue(prop.textureId, out var fbTex))
                                {
                                    if (prop.unityProperty == "_card" || prop.unityProperty == "_map" || prop.unityProperty == "_BaseMap" || mat.GetTexture("_BaseMap") == null)
                                    {
                                        mat.SetTexture("_BaseMap", fbTex);
                                        if (prop.unityProperty == "_card" || prop.unityProperty == "_map") break;
                                    }
                                }
                            }
                        }
                    }
                    else
                    {
                        ApplyShaderProperties(mat, sh, loadedTexturesById, arrayBindings, manifest.shaderSpace != "three");
                        var ownEnv = string.IsNullOrEmpty(sh.ownEnv?.textureId) ? null : manifest.textures?.Find(t => t.id == sh.ownEnv.textureId);
                        if (ownEnv != null) mat.SetTexture("_T2UOwnEnv", ImportEnvironmentCube(SafeAssetRelPath(unityDestRel, ownEnv.file), ownEnv.sourceType, sh.ownEnv.turn, edits, out _));
                    }

                    mat = edits.Write(sh.materialName, mat);
                    // Arrays are not saved with a material: they are set again from these
                    for (int i = firstBinding; i < arrayBindings.Count; i++) arrayBindings[i].material = mat;

                    var labels = new List<string>(AssetDatabase.GetLabels(mat));
                    labels.Remove(FallbackLabel);
                    if (shaderBroken) labels.Add(FallbackLabel);
                    AssetDatabase.SetLabels(mat, labels.ToArray());
                    EditorUtility.SetDirty(mat);
                    customMaterialsByName[sh.materialName] = mat;
                    shaderMaterialsByName[sh.materialName] = mat;
                }

                AssetDatabase.SaveAssets();
            }
            SwapCustomMaterialsInHierarchy(mapRoot, customMaterialsByName);

            // 4. Attach T2UShaderGlobals so array uniforms stay bound in Edit & Play mode
            if (arrayBindings.Count > 0)
            {
                var globals = mapRoot.AddComponent<T2UShaderGlobals>();
                globals.bindings = arrayBindings;
                globals.ApplyAll();
            }

            // 5. Inject custom vertex attributes (.attrs.bin) into Unity Mesh UV channels (TEXCOORD1..7)
            var prefabMeshes = new Dictionary<string, Mesh>();
            if (manifest.meshAttributes != null && manifest.meshAttributes.Count > 0)
            {
                InjectCustomMeshAttributes(mapRoot, manifest.meshAttributes, shadersByMatName, shaderMaterialsByName, prefabMeshes, bundleFolderPath, unityDestRel);
            }

            // 5b. Setup GPU Procedural InstancedBufferGeometry renderers (grass, flowers, painted foliage dabs)
            if (manifest.instancedProcedural != null && manifest.instancedProcedural.Count > 0)
            {
                SetupInstancedProceduralRenderers(mapRoot, manifest.instancedProcedural, shaderMaterialsByName, prefabMeshes, bundleFolderPath, unityDestRel);
            }

            // 6. Rebuild InstancedMeshes as reusable Prefabs + GPU Instanced instances
            if (options.rebuildInstancedPrefabs && manifest.instancedMeshes != null && manifest.instancedMeshes.Count > 0)
            {
                string prefabsFolder = $"{unityDestRel}/GeneratedPrefabs";
                EnsureAssetFolder(prefabsFolder);

                GameObject instancesRoot = new GameObject("InstancedGroups");
                instancesRoot.transform.SetParent(mapRoot.transform, false);

                var before = AssetDatabase.LoadAssetAtPath<GameObject>($"{unityDestRel}/{BasePrefab}");
                var placesBefore = before != null ? before.transform.Find("InstancedGroups") : null;
                foreach (var im in manifest.instancedMeshes)
                {
                    RebuildInstancedGroup(im, unityDestRel, prefabsFolder, instancesRoot.transform, customMaterialsByName, prefabMeshes, options.importColliders, edits,
                        placesBefore != null ? placesBefore.Find(im.name) : null);
                }
            }

            // 7. Attach Colliders / Hitboxes to static/dynamic meshes
            if (options.importColliders && manifest.colliders != null)
            {
                AttachColliders(mapRoot, manifest, bundleFolderPath, unityDestRel);
            }

            // 8. Reconstruct Lights, Fog, Skybox, and URP ACES Post-Processing Volume
            if (options.setupLightingAndPostProcessing)
            {
                SetupLightsAndEnvironment(mapRoot.transform, manifest, unityDestRel, edits, isNew);
            }

            // 9. Populate T2UMapRegistry for C# / AI gameplay scripts
            if (options.createMapRegistry)
            {
                SetupMapRegistry(mapRoot, manifest);
            }

            SetupEffects(mapRoot, manifest);
            SetupAnimator(mapRoot, sceneGlbAsset, unityDestRel, edits);

            // 10. Auto-Finish pass (disable bogus shadows on sky domes & displaced terrain, align camera far clip)
            RunAutoFinishPass(mapRoot, manifest, shaderMaterialsByName);
            if (options.setupLightingAndPostProcessing) WarnIfShadowsTooShort(mapRoot.transform, manifest);
        }

        private static Dictionary<string, Texture> BuildAllTextures(List<T2UTexture> textures, string bundleFolderPath, string unityDestRel, T2UEdits edits)
        {
            var result = new Dictionary<string, Texture>(StringComparer.OrdinalIgnoreCase);
            if (textures == null) return result;

            string floatTexFolder = $"{unityDestRel}/FloatTextures";
            bool ensuredFloatFolder = false;

            foreach (var t in textures)
            {
                if (string.IsNullOrEmpty(t.file)) continue;

                static TextureWrapMode ParseWrap(string m) =>
                    m == "Repeat" ? TextureWrapMode.Repeat
                    : m == "Mirror" ? TextureWrapMode.Mirror
                    : TextureWrapMode.Clamp;

                var wrapU = ParseWrap(!string.IsNullOrEmpty(t.wrapModeU) ? t.wrapModeU : t.wrapMode);
                var wrapV = ParseWrap(!string.IsNullOrEmpty(t.wrapModeV) ? t.wrapModeV : t.wrapMode);

                if (t.format == "RGBA32Volume")
                {
                    // ZD #43: Build native Unity Texture3D asset from raw RGBA32 volumetric slices
                    string rawPath = ResolveContainedPath(bundleFolderPath, t.file);
                    int depth = t.depth > 1 ? t.depth : 1;
                    if (string.IsNullOrEmpty(rawPath) || !File.Exists(rawPath) ||
                        t.width <= 0 || t.height <= 0 || depth <= 0 ||
                        t.width > MaxTex3DDim || t.height > MaxTex3DDim || depth > MaxTex3DDim) continue;

                    long expectedBytes = (long)t.width * t.height * depth * 4L;
                    if (new FileInfo(rawPath).Length != expectedBytes)
                    {
                        Debug.LogWarning($"[Three2Unity] Skipping malformed Texture3D '{t.name}': byte length mismatch.");
                        continue;
                    }

                    if (!ensuredFloatFolder)
                    {
                        EnsureAssetFolder(floatTexFolder);
                        ensuredFloatFolder = true;
                    }

                    byte[] bytes = File.ReadAllBytes(rawPath);
                    var tex3d = new Texture3D(t.width, t.height, depth, TextureFormat.RGBA32, false);
                    tex3d.name = t.name;
                    tex3d.filterMode = t.filterMode == "Point" ? FilterMode.Point : FilterMode.Bilinear;
                    tex3d.wrapModeU = wrapU;
                    tex3d.wrapModeV = wrapV;
                    tex3d.wrapModeW = wrapU;
                    tex3d.SetPixelData(bytes, 0);
                    tex3d.Apply(false, false);

                    string assetPath = $"{floatTexFolder}/{SanitizeAssetName(t.id)}.asset";
                    result[t.id] = T2UEdits.Store(tex3d, assetPath);
                    continue;
                }

                if (t.format == "RGBA32Array")
                {
                    string rawPath = ResolveContainedPath(bundleFolderPath, t.file);
                    int depth = t.depth > 1 ? t.depth : 1;
                    if (string.IsNullOrEmpty(rawPath) || !File.Exists(rawPath) ||
                        t.width <= 0 || t.height <= 0 || depth <= 0 ||
                        t.width > MaxTex2DDim || t.height > MaxTex2DDim || depth > MaxTex3DDim) continue;

                    long sliceBytesLong = (long)t.width * t.height * 4L;
                    long totalBytesLong = sliceBytesLong * depth;
                    if (sliceBytesLong <= 0 || sliceBytesLong > int.MaxValue || totalBytesLong > 512L * 1024 * 1024) continue;
                    if (new FileInfo(rawPath).Length > totalBytesLong + 4096) continue;

                    if (!ensuredFloatFolder)
                    {
                        EnsureAssetFolder(floatTexFolder);
                        ensuredFloatFolder = true;
                    }

                    byte[] bytes = File.ReadAllBytes(rawPath);
                    int sliceBytes = (int)sliceBytesLong;
                    var texArr = new Texture2DArray(t.width, t.height, depth, TextureFormat.RGBA32, t.generateMipmaps, t.linear);
                    texArr.name = t.name;
                    texArr.filterMode = t.filterMode == "Point" ? FilterMode.Point : FilterMode.Trilinear;
                    texArr.wrapModeU = wrapU;
                    texArr.wrapModeV = wrapV;
                    for (int slice = 0; slice < depth; slice++)
                    {
                        long offsetLong = (long)slice * sliceBytes;
                        if (offsetLong + sliceBytes > bytes.Length) break;
                        var sliceData = new byte[sliceBytes];
                        Buffer.BlockCopy(bytes, (int)offsetLong, sliceData, 0, sliceBytes);
                        texArr.SetPixelData(sliceData, 0, slice);
                    }
                    texArr.Apply(t.generateMipmaps, false);

                    string assetPath = $"{floatTexFolder}/{SanitizeAssetName(t.id)}.asset";
                    result[t.id] = T2UEdits.Store(texArr, assetPath);
                    continue;
                }

                if (t.format == "CubemapEquirect")
                {
                    // ZD #23: Import custom shader samplerCube equirectangular PNG as native Unity Cubemap
                    string cubeAssetPath = SafeAssetRelPath(unityDestRel, t.file);
                    if (string.IsNullOrEmpty(cubeAssetPath)) continue;
                    var cubeImp = AssetImporter.GetAtPath(cubeAssetPath) as TextureImporter;
                    if (cubeImp != null && !edits.KeepSettings(t.file))
                    {
                        bool needsReimport = false;
                        if (cubeImp.textureShape != TextureImporterShape.TextureCube)
                        {
                            cubeImp.textureShape = TextureImporterShape.TextureCube;
                            cubeImp.generateCubemap = TextureImporterGenerateCubemap.Cylindrical;
                            needsReimport = true;
                        }
                        if (cubeImp.sRGBTexture == t.linear)
                        {
                            cubeImp.sRGBTexture = !t.linear;
                            needsReimport = true;
                        }
                        if (needsReimport) cubeImp.SaveAndReimport();
                    }
                    var cube = AssetDatabase.LoadAssetAtPath<Cubemap>(cubeAssetPath);
                    if (cube != null) result[t.id] = cube;
                    continue;
                }

                if (t.format == "RGBAFloat" || t.format == "RGBA32" || t.format == "RGBA32UInt" || t.format == "RFloat")
                {
                    string rawPath = ResolveContainedPath(bundleFolderPath, t.file);
                    if (string.IsNullOrEmpty(rawPath) || !File.Exists(rawPath) ||
                        t.width <= 0 || t.height <= 0 || t.width > MaxTex2DDim || t.height > MaxTex2DDim) continue;

                    bool is128Bit = t.format == "RGBAFloat" || t.format == "RGBA32UInt";
                    long expectedBytes = (long)t.width * t.height * (is128Bit ? 16L : 4L);
                    if (new FileInfo(rawPath).Length != expectedBytes)
                    {
                        Debug.LogWarning($"[Three2Unity] Skipping malformed raw texture '{t.name}': byte length mismatch.");
                        continue;
                    }

                    if (!ensuredFloatFolder)
                    {
                        EnsureAssetFolder(floatTexFolder);
                        ensuredFloatFolder = true;
                    }

                    byte[] bytes = File.ReadAllBytes(rawPath);
                    // RGBA32UInt bit-reinterprets raw Uint32 RGBA bytes through RGBAFloat (read via HLSL `asuint(LOAD_TEXTURE2D_LOD(...))`)
                    var texFormat = is128Bit ? TextureFormat.RGBAFloat : t.format == "RFloat" ? TextureFormat.RFloat : TextureFormat.RGBA32;
                    bool mips = t.format == "RGBA32" && t.generateMipmaps;
                    var tex = new Texture2D(t.width, t.height, texFormat, mips, t.linear || is128Bit);
                    tex.name = t.name;
                    tex.filterMode = (t.filterMode == "Point" || t.format == "RGBA32UInt") ? FilterMode.Point : FilterMode.Bilinear;
                    tex.wrapModeU = wrapU;
                    tex.wrapModeV = wrapV;
                    tex.SetPixelData(bytes, 0);
                    tex.Apply(mips, false);

                    string assetPath = $"{floatTexFolder}/{SanitizeAssetName(t.id)}.asset";
                    result[t.id] = T2UEdits.Store(tex, assetPath);
                }
                else
                {
                    string texAssetPath = SafeAssetRelPath(unityDestRel, t.file);
                    if (string.IsNullOrEmpty(texAssetPath)) continue;
                    // Configure PNG importer settings (sRGB vs Linear, FilterMode, Mipmaps, independent WrapModeU/V)
                    var importer = AssetImporter.GetAtPath(texAssetPath) as TextureImporter;
                    if (importer != null && !edits.KeepSettings(t.file))
                    {
                        bool needsReimport = false;
                        if (importer.sRGBTexture == t.linear)
                        {
                            importer.sRGBTexture = !t.linear;
                            needsReimport = true;
                        }
                        var targetFilter = t.filterMode == "Point" ? FilterMode.Point : FilterMode.Trilinear;
                        if (importer.filterMode != targetFilter)
                        {
                            importer.filterMode = targetFilter;
                            needsReimport = true;
                        }
                        if (importer.mipmapEnabled != t.generateMipmaps)
                        {
                            importer.mipmapEnabled = t.generateMipmaps;
                            needsReimport = true;
                        }
                        if (t.filterMode != "Point" && importer.anisoLevel < 8)
                        {
                            importer.anisoLevel = 8;
                            needsReimport = true;
                        }
                        var targetComp = (t.linear || t.filterMode == "Point")
                            ? TextureImporterCompression.Uncompressed
                            : TextureImporterCompression.CompressedHQ;
                        if (importer.textureCompression != targetComp)
                        {
                            importer.textureCompression = targetComp;
                            needsReimport = true;
                        }
                        if (importer.wrapModeU != wrapU || importer.wrapModeV != wrapV)
                        {
                            importer.wrapModeU = wrapU;
                            importer.wrapModeV = wrapV;
                            needsReimport = true;
                        }
                        if (needsReimport) importer.SaveAndReimport();
                    }

                    var tex = AssetDatabase.LoadAssetAtPath<Texture2D>(texAssetPath);
                    if (tex != null) result[t.id] = tex;
                }
            }

            // Persist a shared 1x1 transparent-black fallback asset for unbound runtime RenderTarget uniforms (e.g. _mirror)
            if (!ensuredFloatFolder)
            {
                EnsureAssetFolder(floatTexFolder);
                ensuredFloatFolder = true;
            }
            string clearPath = $"{floatTexFolder}/T2U_ClearFallback.asset";
            var clearFallback = AssetDatabase.LoadAssetAtPath<Texture2D>(clearPath);
            if (clearFallback == null)
            {
                clearFallback = new Texture2D(1, 1, TextureFormat.RGBA32, false);
                clearFallback.name = "T2U_ClearFallback";
                clearFallback.SetPixel(0, 0, new Color(0f, 0f, 0f, 0f));
                clearFallback.Apply(false, false);
                AssetDatabase.CreateAsset(clearFallback, clearPath);
            }
            result["__t2u_clear__"] = clearFallback;

            if (ensuredFloatFolder) AssetDatabase.SaveAssets();
            return result;
        }

        private static void InjectCustomMeshAttributes(
            GameObject mapRoot,
            List<T2UMeshAttributes> meshAttrs,
            Dictionary<string, T2UShader> shadersByMatName,
            Dictionary<string, Material> shaderMaterials,
            Dictionary<string, Mesh> prefabMeshes,
            string bundleFolderPath,
            string unityDestRel)
        {
            var filtersByName = new Dictionary<string, List<MeshFilter>>(StringComparer.OrdinalIgnoreCase);
            foreach (var mf in mapRoot.GetComponentsInChildren<MeshFilter>(true))
            {
                if (!filtersByName.TryGetValue(mf.name, out var list))
                {
                    list = new List<MeshFilter>();
                    filtersByName[mf.name] = list;
                }
                list.Add(mf);
            }
            var assignedFilters = new HashSet<MeshFilter>();

            string meshFolder = $"{unityDestRel}/AugmentedMeshes";
            bool ensuredMeshFolder = false;
            int augmentedCount = 0;
            var usedPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            foreach (var entry in meshAttrs)
            {
                if (entry == null || string.IsNullOrEmpty(entry.file)) continue;
                bool isPrefab = !string.IsNullOrEmpty(entry.prefabMeshFile);
                List<MeshFilter> candidates = null;
                if (!isPrefab && (!filtersByName.TryGetValue(entry.meshName, out candidates) || candidates.Count == 0)) continue;
                if (!shadersByMatName.TryGetValue(entry.materialName, out var shaderMeta)) continue;
                if (shaderMeta.customAttributeChannels == null || shaderMeta.customAttributeChannels.Count == 0) continue;

                string binPath = ResolveContainedPath(bundleFolderPath, entry.file);
                if (string.IsNullOrEmpty(binPath) || !File.Exists(binPath)) continue;

                // Match exact MeshFilter among duplicate-named meshes by (materialName + vertexCount), then vertexCount
                MeshFilter mf = null;
                if (isPrefab)
                {
                    string glbPath = SafeAssetRelPath(unityDestRel, entry.prefabMeshFile);
                    var model = string.IsNullOrEmpty(glbPath) ? null : AssetDatabase.LoadAssetAtPath<GameObject>(glbPath);
                    candidates = model != null ? new List<MeshFilter>(model.GetComponentsInChildren<MeshFilter>(true)) : new List<MeshFilter>();
                }
                foreach (var c in candidates)
                {
                    if (assignedFilters.Contains(c) || c.sharedMesh == null || c.sharedMesh.vertexCount != entry.vertexCount) continue;
                    var mr = c.GetComponent<MeshRenderer>();
                    if (mr != null && mr.sharedMaterial != null &&
                        (string.Equals(mr.sharedMaterial.name, entry.materialName, StringComparison.OrdinalIgnoreCase) ||
                         (shaderMaterials.TryGetValue(entry.materialName, out var written) && mr.sharedMaterial == written)))
                    {
                        mf = c;
                        break;
                    }
                }
                if (mf == null)
                {
                    foreach (var c in candidates)
                    {
                        if (!assignedFilters.Contains(c) && c.sharedMesh != null && c.sharedMesh.vertexCount == entry.vertexCount)
                        {
                            mf = c;
                            break;
                        }
                    }
                }
                if (mf == null) continue;

                Mesh origMesh = mf.sharedMesh;
                assignedFilters.Add(mf);

                if (entry.channels == null || entry.vertexCount <= 0 || entry.vertexCount > 2000000) continue;
                var binInfo = new FileInfo(binPath);
                if (binInfo.Length > 256L * 1024 * 1024) continue;
                byte[] rawBytes = File.ReadAllBytes(binPath);
                float[] allFloats = new float[rawBytes.Length / 4];
                if (allFloats.Length > 0)
                    Buffer.BlockCopy(rawBytes, 0, allFloats, 0, allFloats.Length * 4);

                Mesh cloned = UnityEngine.Object.Instantiate(origMesh);

                foreach (var shaderChan in shaderMeta.customAttributeChannels)
                {
                    if (shaderChan.texcoord < 1 || shaderChan.texcoord > 7) continue;
                    var srcDesc = entry.channels.Find(c => c != null && c.name == shaderChan.name);
                    if (srcDesc == null) continue;

                    int baseOffset = srcDesc.channelIndex * entry.vertexCount * 4;
                    var uvs = new List<Vector4>(entry.vertexCount);
                    for (int v = 0; v < entry.vertexCount; v++)
                    {
                        int idx = baseOffset + v * 4;
                        if (idx + 3 < allFloats.Length)
                            uvs.Add(new Vector4(allFloats[idx], allFloats[idx + 1], allFloats[idx + 2], allFloats[idx + 3]));
                        else
                            uvs.Add(Vector4.zero);
                    }
                    cloned.SetUVs(shaderChan.texcoord, uvs);
                }

                if (!ensuredMeshFolder)
                {
                    EnsureAssetFolder(meshFolder);
                    ensuredMeshFolder = true;
                }
                string meshAssetPath = $"{meshFolder}/{SanitizeAssetName(entry.meshName)}_mesh.asset";
                for (int n = 2; !usedPaths.Add(meshAssetPath); n++) meshAssetPath = $"{meshFolder}/{SanitizeAssetName(entry.meshName)}_{n}_mesh.asset";
                cloned = T2UEdits.Store(cloned, meshAssetPath);
                if (isPrefab) prefabMeshes[entry.prefabMeshFile] = cloned;
                else mf.sharedMesh = cloned;
                augmentedCount++;
            }

            if (augmentedCount > 0)
            {
                AssetDatabase.SaveAssets();
                Debug.Log($"[Three2Unity] Injected custom vertex attributes into {augmentedCount} Unity meshes.");
            }
        }

        private static bool HoldsAnotherMap(string mapName, T2UManifest manifest)
        {
            string old = Path.GetFullPath($"Assets/Three2UnityImports/{mapName}/manifest.json");
            if (string.IsNullOrEmpty(manifest.source?.id) || !File.Exists(old)) return false;
            try
            {
                string id = JsonUtility.FromJson<T2UManifest>(File.ReadAllText(old))?.source?.id;
                return !string.IsNullOrEmpty(id) && id != manifest.source.id;
            }
            catch (ArgumentException)
            {
                return false;
            }
        }

        private static readonly Regex IncludeRe = new Regex(@"(?:#|%:|\?\?=)\s*include[^\n]*", RegexOptions.Compiled);
        private static readonly Regex UnityIncludeRe = new Regex(@"^#\s*include\s+""Packages/com\.unity\.render-pipelines\.[A-Za-z0-9_./-]+""\s*$", RegexOptions.Compiled);

        [Serializable] private class GltfPart { public string uri; }
        [Serializable] private class GltfParts { public List<GltfPart> buffers; public List<GltfPart> images; }

        /// <summary>Shaders and models can name other files, on this computer or on the network. Null when they do not.</summary>
        private static string AsksForOtherFiles(string file)
        {
            string ext = Path.GetExtension(file).ToLowerInvariant();
            if (ext == ".shader")
            {
                string text = Regex.Replace(File.ReadAllText(file), @"\\\r?\n", "");
                // Quotes that hold comment marks would hide a line from the check below, not from the compiler
                if (Regex.IsMatch(text, "\"[^\"\\n]*(?://|/\\*|\\*/)[^\"\\n]*\"")) return "comment marks inside quotes";
                text = Regex.Replace(text, @"/\*[\s\S]*?(?:\*/|$)|//[^\r\n]*", " ");
                foreach (Match m in IncludeRe.Matches(text))
                    if (!UnityIncludeRe.IsMatch(m.Value) || m.Value.Contains("..")) return m.Value.Trim();
            }
            else if (ext == ".glb")
            {
                using var reader = new BinaryReader(File.OpenRead(file));
                if (reader.BaseStream.Length < 20) return "not a model";
                reader.BaseStream.Position = 12;
                uint length = reader.ReadUInt32();
                reader.ReadUInt32();
                if (length > reader.BaseStream.Length - 20) return "not a model";
                var parts = JsonUtility.FromJson<GltfParts>(System.Text.Encoding.UTF8.GetString(reader.ReadBytes((int)length)));
                foreach (var list in new[] { parts?.buffers, parts?.images })
                    foreach (var p in list ?? new List<GltfPart>())
                        if (!string.IsNullOrEmpty(p?.uri) && !p.uri.StartsWith("data:", StringComparison.OrdinalIgnoreCase)) return p.uri;
            }
            return null;
        }

        private static HashSet<string> FilesNamedIn(string manifestJson)
        {
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "manifest.json", "ai-handoff.md", "preview-threejs.png", "scene.glb" };
            foreach (Match m in Regex.Matches(manifestJson, "\"([^\"\\\\]{1,260}\\.[A-Za-z0-9]{2,6})\"")) names.Add(m.Groups[1].Value);
            return names;
        }

        private static void CopyBundleIntoAssets(string srcDir, string dstDir, string manifestJson, T2UEdits edits)
        {
            Directory.CreateDirectory(dstDir);
            var wanted = FilesNamedIn(manifestJson);
            // Pictures and models of the last import that this one no longer has
            string oldManifest = Path.Combine(dstDir, "manifest.json");
            if (File.Exists(oldManifest) && !IsReparsePoint(oldManifest))
            {
                foreach (string rel in FilesNamedIn(File.ReadAllText(oldManifest)))
                {
                    if (wanted.Contains(rel) || edits.IsEdited(rel) || !AllowedCopyExtensions.Contains(Path.GetExtension(rel))) continue;
                    string stale = ResolveContainedPath(dstDir, rel);
                    if (string.IsNullOrEmpty(stale) || !File.Exists(stale) || HasReparsePointSegment(dstDir, stale)) continue;
                    File.Delete(stale);
                    if (File.Exists(stale + ".meta")) File.Delete(stale + ".meta");
                }
            }
            string dstShaders = Path.Combine(dstDir, "unity-shaders");
            if (Directory.Exists(dstShaders) && !IsReparsePoint(dstShaders))
            {
                foreach (string oldSh in Directory.GetFiles(dstShaders, "*.shader"))
                    if (!IsReparsePoint(oldSh) && !edits.IsEdited($"unity-shaders/{Path.GetFileName(oldSh)}")) File.Delete(oldSh);
            }
            string fullSrcRoot = Path.GetFullPath(srcDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
            string fullDstRoot = Path.GetFullPath(dstDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
            var cmp = Application.platform == RuntimePlatform.WindowsEditor ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;

            foreach (string file in Directory.GetFiles(srcDir, "*", SearchOption.AllDirectories))
            {
                if (HasReparsePointSegment(srcDir, file)) continue;
                string rel = Path.GetRelativePath(srcDir, file);
                if (rel.StartsWith("shaders" + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) ||
                    rel.StartsWith("shaders/", StringComparison.OrdinalIgnoreCase) ||
                    rel.StartsWith("meshes" + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) ||
                    rel.StartsWith("meshes/", StringComparison.OrdinalIgnoreCase) ||
                    rel.StartsWith("instanced-procedural" + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) ||
                    rel.StartsWith("instanced-procedural/", StringComparison.OrdinalIgnoreCase) ||
                    rel.StartsWith("tour" + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) ||
                    rel.StartsWith("tour/", StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }

                // Strict allowlist: NEVER copy executable scripts/plugins (.cs, .dll, .asmdef, .meta, etc.) into Assets/
                string ext = Path.GetExtension(file);
                if (!AllowedCopyExtensions.Contains(ext))
                {
                    Debug.LogWarning($"[Three2Unity Security] Skipped disallowed file in bundle: '{rel}'");
                    continue;
                }

                if (!wanted.Contains(rel.Replace('\\', '/')))
                {
                    Debug.LogWarning($"[Three2Unity Security] Skipped '{rel}': the manifest does not mention it");
                    continue;
                }
                string asked = AsksForOtherFiles(file);
                if (asked != null)
                {
                    Debug.LogError($"[Three2Unity Security] Skipped '{rel}': it asks for something outside the bundle ({asked})");
                    continue;
                }

                string resolvedSrc = Path.GetFullPath(file);
                if (!resolvedSrc.StartsWith(fullSrcRoot, cmp)) continue;

                string target = ResolveContainedPath(dstDir, rel);
                if (string.IsNullOrEmpty(target) || !target.StartsWith(fullDstRoot, cmp)) continue;

                string targetParent = Path.GetDirectoryName(target);
                if (!string.IsNullOrEmpty(targetParent))
                    Directory.CreateDirectory(targetParent);

                if (EditableExtensions.Contains(ext) && edits.KeepFile(rel.Replace('\\', '/'))) continue;

                // Skip identical already-copied large files for faster re-imports
                if (File.Exists(target))
                {
                    var fiSrc = new FileInfo(file);
                    var fiDst = new FileInfo(target);
                    if (fiSrc.Length == fiDst.Length && fiSrc.LastWriteTimeUtc == fiDst.LastWriteTimeUtc)
                        continue;
                }
                File.Copy(file, target, true);
            }
        }

        private static void ApplyShaderProperties(
            Material mat,
            T2UShader sh,
            Dictionary<string, Texture> texturesById,
            List<T2UArrayUniformBinding> arrayBindings,
            bool legacySpace)
        {
            if (sh.propertyMappingsList == null) return;
            foreach (var prop in sh.propertyMappingsList)
            {
                if (prop.autoTime || string.IsNullOrEmpty(prop.unityProperty)) continue;

                // Array uniforms -> bound via T2UShaderGlobals
                if (prop.type == "float[]" && prop.floatArray != null && prop.floatArray.Length > 0)
                {
                    mat.SetFloatArray(prop.unityProperty, prop.floatArray);
                    arrayBindings.Add(new T2UArrayUniformBinding
                    {
                        material = mat,
                        propertyName = prop.unityProperty,
                        type = prop.type,
                        floatValues = prop.floatArray
                    });
                    continue;
                }
                if ((prop.type == "vec2[]" || prop.type == "vec3[]" || prop.type == "vec4[]") &&
                    prop.vectorArrayFlat != null && prop.vectorArrayFlat.Length >= 4)
                {
                    bool flipX = legacySpace && ShouldFlipUniformX(prop.unityProperty, prop.type);
                    int n = prop.vectorArrayFlat.Length / 4;
                    var arr = new Vector4[n];
                    for (int i = 0; i < n; i++)
                    {
                        float x = prop.vectorArrayFlat[i * 4];
                        arr[i] = new Vector4(
                            flipX ? -x : x,
                            prop.vectorArrayFlat[i * 4 + 1],
                            prop.vectorArrayFlat[i * 4 + 2],
                            prop.vectorArrayFlat[i * 4 + 3]
                        );
                    }
                    mat.SetVectorArray(prop.unityProperty, arr);
                    arrayBindings.Add(new T2UArrayUniformBinding
                    {
                        material = mat,
                        propertyName = prop.unityProperty,
                        type = prop.type,
                        vectorValues = arr
                    });
                    continue;
                }
                if (prop.type == "mat4[]" && prop.matrixArrayFlat != null && prop.matrixArrayFlat.Length >= 16)
                {
                    int n = prop.matrixArrayFlat.Length / 16;
                    var arr = new Matrix4x4[n];
                    for (int i = 0; i < n; i++) arr[i] = ReadColumnMajorMatrix(prop.matrixArrayFlat, i * 16);
                    mat.SetMatrixArray(prop.unityProperty, arr);
                    arrayBindings.Add(new T2UArrayUniformBinding
                    {
                        material = mat,
                        propertyName = prop.unityProperty,
                        type = prop.type,
                        matrixValues = arr
                    });
                    continue;
                }
                if ((prop.type == "mat4" || prop.type == "mat3" || prop.type == "mat2") && prop.matrixArrayFlat != null && prop.matrixArrayFlat.Length >= 16)
                {
                    var m = ReadColumnMajorMatrix(prop.matrixArrayFlat, 0);
                    mat.SetMatrix(prop.unityProperty, m);
                    arrayBindings.Add(new T2UArrayUniformBinding
                    {
                        material = mat,
                        propertyName = prop.unityProperty,
                        type = prop.type,
                        matrixValues = new[] { m }
                    });
                    continue;
                }

                if (!mat.HasProperty(prop.unityProperty)) continue;

                switch (prop.type)
                {
                    case "float":
                        mat.SetFloat(prop.unityProperty, prop.floatValue);
                        break;
                    case "int":
                        mat.SetInteger(prop.unityProperty, prop.intValue);
                        break;
                    case "color":
                        if (prop.colorValue != null && prop.colorValue.Length >= 3)
                        {
                            float a = prop.colorValue.Length >= 4 ? prop.colorValue[3] : 1f;
                            mat.SetColor(prop.unityProperty, T2UCoords.ToUnityColor(prop.colorValue[0], prop.colorValue[1], prop.colorValue[2], a));
                        }
                        break;
                    case "vec2":
                    case "vec3":
                    case "vec4":
                        if (prop.vectorValue != null && prop.vectorValue.Length >= 4)
                        {
                            bool flipX = legacySpace && ShouldFlipUniformX(prop.unityProperty, prop.type);
                            float vx = flipX ? -prop.vectorValue[0] : prop.vectorValue[0];
                            mat.SetVector(prop.unityProperty, new Vector4(vx, prop.vectorValue[1], prop.vectorValue[2], prop.vectorValue[3]));
                        }
                        break;
                    case "sampler2DArray":
                    case "sampler3D":
                    case "samplerCube":
                        if (!string.IsNullOrEmpty(prop.textureId) && texturesById.TryGetValue(prop.textureId, out var texArr))
                        {
                            mat.SetTexture(prop.unityProperty, texArr);
                        }
                        break;
                    case "sampler2D":
                        if (!string.IsNullOrEmpty(prop.textureId) && texturesById.TryGetValue(prop.textureId, out var tex))
                        {
                            mat.SetTexture(prop.unityProperty, tex);
                        }
                        else if (!Regex.IsMatch(prop.unityProperty, @"(solar|shadow|depth|ao|occ)", RegexOptions.IgnoreCase))
                        {
                            // Unbound runtime RenderTarget (e.g. water reflection mirror): bind transparent black
                            // instead of Unity's default opaque white (1,1,1,1) which washes out additive reflections.
                            if (texturesById.TryGetValue("__t2u_clear__", out var clearTex))
                            {
                                mat.SetTexture(prop.unityProperty, clearTex);
                            }
                        }
                        break;
                }
            }
        }

        // ACESFilmicToneMapping in three.js divides the exposure by 0.6; URP's ACES does not
        private const float ThreeAcesExposureBias = 0.6f;

        // Same fit as ACESFilmicToneMapping, input already exposed
        private static Vector3 ThreeAces(Vector3 c)
        {
            Vector3 v = new Vector3(
                0.59719f * c.x + 0.35458f * c.y + 0.04823f * c.z,
                0.07600f * c.x + 0.90834f * c.y + 0.01566f * c.z,
                0.02840f * c.x + 0.13383f * c.y + 0.83777f * c.z);
            for (int i = 0; i < 3; i++)
                v[i] = (v[i] * (v[i] + 0.0245786f) - 0.000090537f) / (v[i] * (0.983729f * v[i] + 0.432951f) + 0.238081f);
            return new Vector3(
                1.60475f * v.x - 0.53108f * v.y - 0.07367f * v.z,
                -0.10208f * v.x + 1.10813f * v.y - 0.00605f * v.z,
                -0.00327f * v.x - 0.07276f * v.y + 1.07602f * v.z);
        }

        /// <summary>
        /// Turns the page's own colour grading into a URP lookup table. URP only takes a strip as tall as the pipeline's
        /// grading size, and clamps its input at 1: the scene is exposed down by the table's scale first.
        /// </summary>
        private static Texture2D CreateDisplayLut(T2UDisplayLut source, string unityDestRel)
        {
            if (source == null || source.values == null || source.size < 2 || source.scale <= 0f) return null;
            int n = source.size;
            if (source.values.Length != n * n * n * 3) return null;
            int size = GraphicsSettings.currentRenderPipeline is UniversalRenderPipelineAsset urp ? urp.colorGradingLutSize : 32;

            Vector3 At(int r, int g, int b)
            {
                int i = ((Mathf.Min(b, n - 1) * n + Mathf.Min(g, n - 1)) * n + Mathf.Min(r, n - 1)) * 3;
                return new Vector3(source.values[i], source.values[i + 1], source.values[i + 2]) / 255f;
            }

            var pixels = new Color[size * size * size];
            float step = (n - 1f) / (size - 1f);
            for (int b = 0; b < size; b++)
            for (int g = 0; g < size; g++)
            for (int r = 0; r < size; r++)
            {
                float x = r * step, y = g * step, z = b * step;
                int x0 = (int)x, y0 = (int)y, z0 = (int)z;
                float fx = x - x0, fy = y - y0;
                Vector3 near = Vector3.Lerp(
                    Vector3.Lerp(At(x0, y0, z0), At(x0 + 1, y0, z0), fx), Vector3.Lerp(At(x0, y0 + 1, z0), At(x0 + 1, y0 + 1, z0), fx), fy);
                Vector3 far = Vector3.Lerp(
                    Vector3.Lerp(At(x0, y0, z0 + 1), At(x0 + 1, y0, z0 + 1), fx), Vector3.Lerp(At(x0, y0 + 1, z0 + 1), At(x0 + 1, y0 + 1, z0 + 1), fx), fy);
                Vector3 c = Vector3.Lerp(near, far, z - z0);
                pixels[g * size * size + b * size + r] = new Color(c.x, c.y, c.z);
            }

            var lut = new Texture2D(size * size, size, TextureFormat.RGBAHalf, false, true)
            {
                name = "T2U_DisplayLut", wrapMode = TextureWrapMode.Clamp, filterMode = FilterMode.Bilinear
            };
            lut.SetPixels(pixels);
            lut.Apply();
            string path = $"{unityDestRel}/T2U_DisplayLut.asset";
            return T2UEdits.Store(lut, path);
        }

        // Haze by distance and darkened edges the page computes on screen, which no URP effect can be set to
        private static void SetupScreenPass(GameObject envRoot, T2URenderer source, string unityDestRel)
        {
            var haze = source.haze;
            var edges = source.vignette;
            bool hasHaze = haze != null && haze.steps > 1 && haze.near > 0f && haze.far > haze.near
                && haze.multiply?.Length == haze.steps * 3 && haze.add?.Length == haze.steps * 3;
            bool hasEdges = edges != null && edges.size > 1 && edges.light?.Length == edges.size * edges.size;
            if (!hasHaze && !hasEdges) return;

            var pass = envRoot.AddComponent<T2UScreenPass>();
            pass.shader = Shader.Find("Hidden/Three2Unity/ScreenPass");
            if (hasHaze)
            {
                pass.near = haze.near;
                pass.far = haze.far;
                pass.radial = haze.radial;
                pass.haze = SaveTable("T2U_Haze", haze.steps, 2, unityDestRel, i =>
                {
                    var from = i < haze.steps ? haze.multiply : haze.add;
                    int at = i % haze.steps * 3;
                    return new Color(from[at], from[at + 1], from[at + 2]);
                });
            }
            if (hasEdges)
            {
                pass.edges = SaveTable("T2U_Edges", edges.size, edges.size, unityDestRel, i => Color.white * edges.light[i]);
                pass.edgesOnScreen = edges.onScreen;
            }
        }

        private static Texture2D SaveTable(string name, int width, int height, string unityDestRel, Func<int, Color> at)
        {
            var table = new Texture2D(width, height, TextureFormat.RGBAHalf, false, true) { name = name, wrapMode = TextureWrapMode.Clamp, filterMode = FilterMode.Bilinear };
            var pixels = new Color[width * height];
            for (int i = 0; i < pixels.Length; i++) pixels[i] = at(i);
            table.SetPixels(pixels);
            table.Apply();
            string path = $"{unityDestRel}/{name}.asset";
            return T2UEdits.Store(table, path);
        }

        private static Vector3 ToDisplay(Vector3 linear)
        {
            Color c = new Color(Mathf.Clamp01(linear.x), Mathf.Clamp01(linear.y), Mathf.Clamp01(linear.z)).gamma;
            return new Vector3(c.r, c.g, c.b);
        }

        /// <summary>
        /// three.js blends fog into the finished display colour, URP into linear light before tone mapping. Measures how
        /// far a remapped fog amount lands from three.js over mid-tone surfaces.
        /// </summary>
        private static float DisplayFogError(Vector3 fogLinear, float acesExposure, Func<float, float> remap)
        {
            Vector3 fogDisplay = ToDisplay(fogLinear);
            Vector3 fogHdr = Untonemap(fogLinear, acesExposure);
            float error = 0f;
            foreach (float albedo in new[] { 0.01f, 0.05f, 0.2f, 0.5f })
            {
                Vector3 surface = Vector3.one * albedo;
                Vector3 surfaceHdr = Untonemap(surface, acesExposure);
                for (int i = 1; i <= 9; i++)
                {
                    float f = i * 0.1f;
                    Vector3 hdr = Vector3.Lerp(surfaceHdr, fogHdr, remap(f));
                    Vector3 got = ToDisplay(acesExposure > 0f ? ThreeAces(hdr * acesExposure) : hdr);
                    error += (got - Vector3.Lerp(ToDisplay(surface), fogDisplay, f)).sqrMagnitude;
                }
            }
            return error;
        }

        /// <summary>Thickness multiplier that brings URP's exponential fog closest to three.js.</summary>
        private static float MatchDisplayFog(Vector3 fogLinear, float acesExposure)
        {
            float best = 1f, bestError = float.MaxValue;
            for (float k = 0.1f; k <= 2f; k += 0.05f)
            {
                float error = DisplayFogError(fogLinear, acesExposure, f => 1f - Mathf.Pow(1f - f, k));
                if (error < bestError) { bestError = error; best = k; }
            }
            return best;
        }

        /// <summary>Start and end of URP's linear fog, as fractions of the three.js near to far range.</summary>
        private static Vector2 MatchDisplayLinearFog(Vector3 fogLinear, float acesExposure)
        {
            Vector2 best = new Vector2(0f, 1f);
            float bestError = float.MaxValue;
            for (float start = -0.2f; start <= 0.5f; start += 0.05f)
            {
                for (float end = 0.7f; end <= 3f; end += 0.1f)
                {
                    float error = DisplayFogError(fogLinear, acesExposure, f => Mathf.Clamp01((f - start) / (end - start)));
                    if (error < bestError) { bestError = error; best = new Vector2(start, end); }
                }
            }
            return best;
        }

        private static Vector3 Untonemap(Vector3 c, float exposure)
        {
            if (exposure <= 0f) return c;
            Vector3 v = new Vector3(
                Vector3.Dot(new Vector3(0.643038f, 0.311187f, 0.045775f), c),
                Vector3.Dot(new Vector3(0.059269f, 0.931436f, 0.009295f), c),
                Vector3.Dot(new Vector3(0.005962f, 0.063929f, 0.930118f), c));
            for (int i = 0; i < 3; i++)
            {
                float a = 1f - 0.983729f * v[i];
                float b = 0.0245786f - 0.432951f * v[i];
                float k = -0.000090537f - 0.238081f * v[i];
                v[i] = (Mathf.Sqrt(Mathf.Max(b * b - 4f * a * k, 0f)) - b) / (2f * a);
            }
            const float brightest = 3.5f; // same cap as the shaders
            return Vector3.Min(Vector3.one * brightest, Vector3.Max(Vector3.zero, new Vector3(
                Vector3.Dot(new Vector3(1.764741f, -0.675778f, -0.088963f), v),
                Vector3.Dot(new Vector3(-0.147028f, 1.160252f, -0.013224f), v),
                Vector3.Dot(new Vector3(-0.036337f, -0.162436f, 1.198773f), v)))) / exposure;
        }

        /// <summary>
        /// Imports an equirectangular image as a cubemap oriented like three.js, and measures the diffuse light
        /// it gives to surfaces facing up, sideways and down (linear).
        /// </summary>
        private static Cubemap ImportEnvironmentCube(string assetPath, string sourceType, float[] turn, T2UEdits edits, out Vector3[] irradiance)
        {
            irradiance = new Vector3[3];
            if (string.IsNullOrEmpty(assetPath) || !File.Exists(assetPath)) return null;

            var src = new Texture2D(2, 2, TextureFormat.RGBA32, false);
            try
            {
                if (!src.LoadImage(File.ReadAllBytes(assetPath))) return null;
                int w = src.width, h = src.height;
                bool hdr = sourceType == "HdrEquirect";
                Color[] px = src.GetPixels();
                for (int i = 0; i < px.Length; i++)
                    px[i] = hdr ? new Color(ExpandHdr(px[i].r), ExpandHdr(px[i].g), ExpandHdr(px[i].b)) : px[i].linear;

                // Cube textures are already written in Unity's layout; equirect images start 90 degrees further round
                int shift = sourceType == "CubeTextureEquirect" ? 0 : w / 4;
                var rolled = new Color[px.Length];
                for (int y = 0; y < h; y++)
                    for (int x = 0; x < w; x++)
                        rolled[y * w + x] = px[y * w + (x + shift) % w];
                bool turned = turn != null && turn.Length == 9;
                if (turned) px = rolled = TurnPanorama(rolled, w, h, turn);
                UnityEngine.Object.DestroyImmediate(src);
                src = new Texture2D(w, h, TextureFormat.RGBAFloat, false, true);
                src.SetPixels(rolled);

                for (int y = 0; y < h; y++)
                {
                    float theta = (y + 0.5f) / h * Mathf.PI; // 0 = bottom row
                    float up = -Mathf.Cos(theta), ring = Mathf.Sin(theta);
                    Vector3 sum = Vector3.zero;
                    for (int x = 0; x < w; x++)
                    {
                        Color c = px[y * w + x];
                        sum += new Vector3(c.r, c.g, c.b);
                    }
                    // Integral of L * cos / PI over the sphere, averaged over the horizon for the sideways term
                    Vector3 row = sum / w * (2f * ring * Mathf.PI / h);
                    irradiance[0] += row * Mathf.Max(up, 0f);
                    irradiance[1] += row * (ring / Mathf.PI);
                    irradiance[2] += row * Mathf.Max(-up, 0f);
                }

                string cubePath = Path.ChangeExtension(assetPath, null) + (turned ? "_turned.exr" : "_sky.exr");
                File.WriteAllBytes(cubePath, src.EncodeToEXR(Texture2D.EXRFlags.CompressZIP));
                AssetDatabase.ImportAsset(cubePath, ImportAssetOptions.ForceSynchronousImport);
                if (AssetImporter.GetAtPath(cubePath) is TextureImporter imp && !edits.KeepSettings(edits.Inside(cubePath)))
                {
                    imp.textureShape = TextureImporterShape.TextureCube;
                    imp.generateCubemap = TextureImporterGenerateCubemap.Cylindrical;
                    imp.sRGBTexture = false;
                    imp.filterMode = FilterMode.Trilinear;
                    // Blurs the smaller sizes the way rough materials reflect
                    var settings = new TextureImporterSettings();
                    imp.ReadTextureSettings(settings);
                    settings.cubemapConvolution = TextureImporterCubemapConvolution.Specular;
                    imp.SetTextureSettings(settings);
                    imp.SaveAndReimport();
                }
                return AssetDatabase.LoadAssetAtPath<Cubemap>(cubePath);
            }
            finally
            {
                UnityEngine.Object.DestroyImmediate(src);
            }
        }

        /// <summary>
        /// Unity blends its three ambient colours: a surface facing up gets 54% sky and 46% equator, a wall 77% equator
        /// and 11.5% of each other. Finds the colours that give the wanted light; floors win when no exact answer exists.
        /// </summary>
        private static void UndoTrilightMixing(ref Vector3 up, ref Vector3 side, ref Vector3 down)
        {
            const float own = 0.543f, fromEquator = 0.457f, wall = 0.771f, wallFromEnds = 0.1145f;
            const float ratio = wallFromEnds / own;
            for (int c = 0; c < 3; c++)
            {
                float equator = (side[c] - ratio * (up[c] + down[c])) / (wall - 2f * fromEquator * ratio);
                equator = Mathf.Clamp(equator, 0f, Mathf.Min(up[c], down[c]) / fromEquator);
                float sky = (up[c] - fromEquator * equator) / own, ground = (down[c] - fromEquator * equator) / own;
                up[c] = sky;
                side[c] = equator;
                down[c] = ground;
            }
        }

        // Columns go round from -Z through -X in Unity's axes, rows from bottom to top
        private static Color[] TurnPanorama(Color[] px, int w, int h, float[] turn)
        {
            var result = new Color[px.Length];
            for (int y = 0; y < h; y++)
            {
                float up = -Mathf.Cos((y + 0.5f) / h * Mathf.PI), ring = Mathf.Sin((y + 0.5f) / h * Mathf.PI);
                for (int x = 0; x < w; x++)
                {
                    float around = ((x + 0.5f) / w - 0.5f) * 2f * Mathf.PI;
                    Vector3 d = new Vector3(-Mathf.Sin(around) * ring, up, Mathf.Cos(around) * ring); // Three.js axes
                    Vector3 t = new Vector3(
                        turn[0] * d.x + turn[1] * d.y + turn[2] * d.z,
                        turn[3] * d.x + turn[4] * d.y + turn[5] * d.z,
                        turn[6] * d.x + turn[7] * d.y + turn[8] * d.z);
                    float u = (Mathf.Atan2(-t.x, t.z) / (2f * Mathf.PI) + 0.5f) * w - 0.5f + w;
                    float v = Mathf.Clamp(Mathf.Acos(Mathf.Clamp(-t.y, -1f, 1f)) / Mathf.PI * h - 0.5f, 0f, h - 1f);
                    int x0 = (int)u, y0 = (int)v, y1 = Mathf.Min(y0 + 1, h - 1);
                    result[y * w + x] = Color.Lerp(
                        Color.Lerp(px[y0 * w + x0 % w], px[y0 * w + (x0 + 1) % w], u - x0),
                        Color.Lerp(px[y1 * w + x0 % w], px[y1 * w + (x0 + 1) % w], u - x0), v - y0);
                }
            }
            return result;
        }

        /// <summary>
        /// URP lights always fade with the square of the distance and need an end. Three.js lets the page choose both, so
        /// any other fade is matched where the light is most useful, and endless lights stop once they no longer show.
        /// </summary>
        private static void SetReach(Light light, T2ULight source, bool legacyUnits)
        {
            const float faintest = 0.002f;
            float strongest = light.intensity * Mathf.Max(light.color.maxColorComponent, 0.01f);
            bool inverseSquare = !legacyUnits && (Mathf.Approximately(source.decay, 2f) || source.type == "RectAreaLight");
            if (source.distance > 0f) light.range = source.distance;
            else light.range = inverseSquare ? Mathf.Clamp(Mathf.Sqrt(strongest / faintest), 3f, 300f) : 60f;
            if (inverseSquare) return;

            float at = source.distance > 0f ? source.distance * 0.45f : 6f;
            float cut = Mathf.Pow(at / light.range, 4f);
            float window = (1f - cut) * (1f - cut);
            float wanted = legacyUnits
                ? (source.distance > 0f && source.decay > 0f ? Mathf.Pow(1f - at / source.distance, source.decay) : 1f)
                : Mathf.Pow(at, -source.decay) * (source.distance > 0f ? window : 1f);
            light.intensity *= wanted * at * at / window;
        }

        private static Texture LoadCookie(string textureId, T2UManifest manifest, string unityDestRel)
        {
            string file = string.IsNullOrEmpty(textureId) ? null : manifest.textures?.Find(t => t.id == textureId)?.file;
            string path = string.IsNullOrEmpty(file) ? null : SafeAssetRelPath(unityDestRel, file);
            if (string.IsNullOrEmpty(path)) return null;
            if (AssetImporter.GetAtPath(path) is TextureImporter imp && imp.wrapMode != TextureWrapMode.Clamp)
            {
                imp.wrapMode = TextureWrapMode.Clamp;
                imp.SaveAndReimport();
            }
            return AssetDatabase.LoadAssetAtPath<Texture2D>(path);
        }

        /// <summary>
        /// glTFast leaves an Animator without a controller, so nothing would move. Every clip gets its own layer and loops;
        /// clips that move something an earlier one already moves (walk, run, jump) are kept as states to switch to.
        /// </summary>
        private static void SetupAnimator(GameObject mapRoot, string sceneAsset, string unityDestRel, T2UEdits edits)
        {
            var animator = mapRoot.GetComponentInChildren<Animator>(true);
            if (animator == null || animator.runtimeAnimatorController != null) return;
            var clips = new List<AnimationClip>();
            foreach (var asset in AssetDatabase.LoadAllAssetsAtPath(sceneAsset))
                if (asset is AnimationClip clip && !clip.legacy) clips.Add(clip);
            if (clips.Count == 0) return;

            animator.applyRootMotion = false;
            string path = $"{unityDestRel}/T2U_Animations.controller";
            if (edits.KeepFile("T2U_Animations.controller"))
            {
                animator.runtimeAnimatorController = AssetDatabase.LoadAssetAtPath<AnimatorController>(path);
                return;
            }
            AssetDatabase.DeleteAsset(path);
            var controller = AnimatorController.CreateAnimatorControllerAtPath(path);
            var ownerOf = new Dictionary<string, AnimatorStateMachine>();
            bool first = true;
            foreach (var clip in clips)
            {
                AnimatorStateMachine machine = null;
                var moved = new List<string>();
                foreach (var b in AnimationUtility.GetCurveBindings(clip))
                {
                    string key = b.path + "|" + b.propertyName.Split('.')[0];
                    moved.Add(key);
                    if (machine == null) ownerOf.TryGetValue(key, out machine);
                }
                if (machine == null)
                {
                    if (!first)
                    {
                        machine = new AnimatorStateMachine { name = clip.name, hideFlags = HideFlags.HideInHierarchy };
                        AssetDatabase.AddObjectToAsset(machine, controller);
                        controller.AddLayer(new AnimatorControllerLayer
                        {
                            name = controller.MakeUniqueLayerName(clip.name), defaultWeight = 1f, stateMachine = machine
                        });
                    }
                    else machine = controller.layers[0].stateMachine;
                    first = false;
                }
                foreach (string key in moved) ownerOf[key] = machine;
                var state = machine.AddState(clip.name);
                state.motion = clip;
                state.writeDefaultValues = false;
            }
            EditorUtility.SetDirty(controller);
            AssetDatabase.SaveAssets();
            animator.runtimeAnimatorController = controller;
        }

        // The extractor stores v / (1 + v) with gamma 2.2
        private static float ExpandHdr(float stored)
        {
            float t = Mathf.Min(Mathf.Pow(stored, 2.2f), 0.996f);
            return t / (1f - t);
        }

        private static string FirstShaderError(Shader shader)
        {
            foreach (var msg in ShaderUtil.GetShaderMessages(shader))
            {
                if (msg.severity == UnityEditor.Rendering.ShaderCompilerMessageSeverity.Error)
                    return $"{msg.message} (line {msg.line})";
            }
            return "unknown compile error";
        }

        // Shadow distance lives in the project's URP asset, shared by every scene, so it is reported and not changed
        private static void WarnIfShadowsTooShort(Transform map, T2UManifest manifest)
        {
            var urp = GraphicsSettings.currentRenderPipeline as UniversalRenderPipelineAsset;
            var cam = Camera.main;
            if (urp == null || cam == null || manifest.lights == null || !manifest.lights.Exists(l => l.castShadow)) return;

            var distances = new List<float>();
            foreach (var r in map.GetComponentsInChildren<Renderer>())
            {
                if (r.shadowCastingMode == ShadowCastingMode.Off || r.bounds.Contains(cam.transform.position)) continue;
                distances.Add(Vector3.Distance(cam.transform.position, r.bounds.center));
            }
            if (distances.Count == 0) return;
            distances.Sort();
            float wanted = Mathf.Ceil(distances[distances.Count * 3 / 4] / 10f) * 10f;
            if (urp.shadowDistance < wanted)
                Debug.LogWarning($"[Three2Unity] Shadows stop {urp.shadowDistance:0} m from the camera, but a good part of this scene is further away. For shadows like Three.js, set Shadows > Max Distance to about {wanted:0} in '{urp.name}'.", urp);
        }

        // glTFast's materials live inside the .glb, where nobody can change them: each gets a file of its own, with what
        // glTF cannot say. glTFast drops KHR_materials_emissive_strength, so emissiveIntensity is one of those
        private static void ExtractMaterials(T2UManifest manifest, string unityDestRel, Dictionary<string, Material> byName, T2UEdits edits, bool shadersReplace)
        {
            bool hasShadows = CastsShadows(manifest) && manifest.lights != null && manifest.lights.Exists(l => l.castShadow);
            bool Glows(T2UMaterial m) => m.emissive != null && m.emissive.Length >= 3
                && Mathf.Abs(m.emissiveIntensity - 1f) > 0.001f && m.emissive[0] + m.emissive[1] + m.emissive[2] > 0f;

            EnsureAssetFolder($"{unityDestRel}/Materials");
            var paths = new SortedSet<string>(StringComparer.Ordinal);
            foreach (string guid in AssetDatabase.FindAssets("t:Material", new[] { unityDestRel })) paths.Add(AssetDatabase.GUIDToAssetPath(guid));
            var found = new Dictionary<string, Material>(StringComparer.OrdinalIgnoreCase);
            foreach (string path in paths)
            {
                if (!path.EndsWith(".glb", StringComparison.OrdinalIgnoreCase)) continue;
                foreach (var asset in AssetDatabase.LoadAllAssetsAtPath(path))
                    if (asset is Material m && !found.ContainsKey(m.name)) found[m.name] = m;
            }
            if (shadersReplace)
                foreach (var sh in manifest.shaders ?? new List<T2UShader>())
                    if (!string.IsNullOrEmpty(sh?.materialName)) found.Remove(sh.materialName);

            var list = new List<(string, string, Material)>();
            foreach (var meta in manifest.materials ?? new List<T2UMaterial>())
            {
                if (string.IsNullOrEmpty(meta.name) || !found.TryGetValue(meta.name, out var src)) continue;
                found.Remove(meta.name);
                var copy = new Material(src) { name = src.name, enableInstancing = true };
                if (Glows(meta) && src.HasProperty("emissiveFactor"))
                    copy.SetColor("emissiveFactor", new Color(meta.emissive[0], meta.emissive[1], meta.emissive[2]) * meta.emissiveIntensity);
                if (hasShadows && !meta.receiveShadow && src.HasProperty("_ReceiveShadows"))
                {
                    copy.SetFloat("_ReceiveShadows", 0f);
                    copy.EnableKeyword("_RECEIVE_SHADOWS_OFF");
                }
                list.Add((src.name, string.IsNullOrEmpty(meta.family) ? src.name : meta.family, copy));
            }
            foreach (var pair in found) list.Add((pair.Key, pair.Key, new Material(pair.Value) { name = pair.Key, enableInstancing = true }));

            foreach (var pair in edits.WriteJoined(list)) byName[pair.Key] = pair.Value;
        }

        private static bool CastsShadows(T2UManifest manifest) => manifest.renderer == null || manifest.renderer.shadowsEnabled;

        private static void SwapCustomMaterialsInHierarchy(GameObject root, Dictionary<string, Material> customMaterials)
        {
            foreach (var renderer in root.GetComponentsInChildren<Renderer>(true))
            {
                var mats = renderer.sharedMaterials;
                bool changed = false;
                for (int i = 0; i < mats.Length; i++)
                {
                    if (mats[i] != null && customMaterials.TryGetValue(mats[i].name, out var replacement))
                    {
                        mats[i] = replacement;
                        changed = true;
                    }
                }
                if (changed) renderer.sharedMaterials = mats;
            }
        }

        private static void RebuildInstancedGroup(
            T2UInstancedMesh im,
            string unityDestRel,
            string prefabsFolder,
            Transform parent,
            Dictionary<string, Material> customMaterials,
            Dictionary<string, Mesh> prefabMeshes,
            bool addColliders,
            T2UEdits edits,
            Transform placesBefore)
        {
            string glbPath = SafeAssetRelPath(unityDestRel, im.prefabMeshFile);
            if (string.IsNullOrEmpty(glbPath))
            {
                Debug.LogWarning($"[Three2Unity] Instances of '{im.name}' left out: no model file.");
                return;
            }
            GameObject sourceModel = AssetDatabase.LoadAssetAtPath<GameObject>(glbPath);
            if (sourceModel == null)
            {
                Debug.LogWarning($"[Three2Unity] Missing InstancedMesh prefab source: {glbPath}");
                return;
            }

            GameObject tempObj = UnityEngine.Object.Instantiate(sourceModel);
            tempObj.name = im.name;
            if (prefabMeshes.TryGetValue(im.prefabMeshFile, out var augmented))
            {
                foreach (var mf in tempObj.GetComponentsInChildren<MeshFilter>(true))
                    if (mf.sharedMesh != null && mf.sharedMesh.vertexCount == augmented.vertexCount) mf.sharedMesh = augmented;
            }
            foreach (var r in tempObj.GetComponentsInChildren<Renderer>(true))
            {
                if (im.shadows == "off") r.shadowCastingMode = ShadowCastingMode.Off;
                foreach (var m in r.sharedMaterials)
                {
                    if (m != null) m.enableInstancing = true;
                }
            }
            SwapCustomMaterialsInHierarchy(tempObj, customMaterials);
            var ours = new HashSet<Material>(customMaterials.Values);

            // Fallback: if glTFast imported the prefab with a null or placeholder material,
            // directly assign the custom shader material named by `im.materialName`.
            if (!string.IsNullOrEmpty(im.materialName) && customMaterials.TryGetValue(im.materialName, out var directMat))
            {
                foreach (var r in tempObj.GetComponentsInChildren<Renderer>(true))
                {
                    var mats = r.sharedMaterials;
                    bool changed = false;
                    for (int k = 0; k < mats.Length; k++)
                    {
                        if (mats[k] == null || mats[k].shader == null || !ours.Contains(mats[k]))
                        {
                            mats[k] = directMat;
                            changed = true;
                        }
                    }
                    if (changed) r.sharedMaterials = mats;
                }
            }

            if (addColliders && im.collider != null && !string.IsNullOrEmpty(im.collider.mode) && im.collider.mode != "none")
            {
                AddColliderToObject(tempObj, im.collider);
            }

            string prefabStem = !string.IsNullOrEmpty(im.prefabMeshFile)
                ? Path.GetFileNameWithoutExtension(im.prefabMeshFile)
                : im.name;
            string prefabPath = $"{prefabsFolder}/{SanitizeAssetName(prefabStem)}.prefab";
            GameObject savedPrefab = edits.KeepFile($"GeneratedPrefabs/{Path.GetFileName(prefabPath)}")
                ? AssetDatabase.LoadAssetAtPath<GameObject>(prefabPath)
                : PrefabUtility.SaveAsPrefabAsset(tempObj, prefabPath);
            UnityEngine.Object.DestroyImmediate(tempObj);

            GameObject groupGo = new GameObject(im.name);
            groupGo.transform.SetParent(parent, false);

            if (im.matricesFlat == null) return;
            int instanceCount = Mathf.Min(im.matricesFlat.Length / 16, MaxCpuInstances);
            if (im.matricesFlat.Length / 16 > MaxCpuInstances) Debug.LogWarning($"[Three2Unity] '{im.name}': {MaxCpuInstances} of its {im.matricesFlat.Length / 16} instances are placed.");
            var copies = new List<Transform>();
            for (int i = 0; i < instanceCount; i++)
            {
                Matrix4x4 threeM = ReadColumnMajorMatrix(im.matricesFlat, i * 16);
                ConvertThreeMatrixToUnityTRS(threeM, out Vector3 pos, out Quaternion rot, out Vector3 scale);

                GameObject inst = (GameObject)PrefabUtility.InstantiatePrefab(savedPrefab, groupGo.transform);
                inst.transform.SetPositionAndRotation(pos, rot);
                inst.transform.localScale = scale;
                copies.Add(inst.transform);
            }
            NameCopies(im.name, copies, placesBefore);
        }

        // A copy still where it was keeps its name, so what was changed on it stays on it when the page adds others
        private static void NameCopies(string name, List<Transform> copies, Transform placesBefore)
        {
            static string Place(Transform t) => $"{t.localPosition:F3} {t.localRotation:F3} {t.localScale:F3}";
            var before = new Dictionary<string, Queue<string>>();
            var used = new HashSet<string>(StringComparer.Ordinal);
            var left = new List<string>();
            if (placesBefore != null)
            {
                foreach (Transform old in placesBefore)
                {
                    if (!before.TryGetValue(Place(old), out var there)) before[Place(old)] = there = new Queue<string>();
                    there.Enqueue(old.name);
                    used.Add(old.name);
                }
            }
            var others = new List<Transform>();
            foreach (var copy in copies)
            {
                if (before.TryGetValue(Place(copy), out var there) && there.Count > 0) copy.name = there.Dequeue();
                else others.Add(copy);
            }
            foreach (var there in before.Values) left.AddRange(there);
            bool sameOnes = left.Count == others.Count;
            left.Sort(StringComparer.Ordinal);
            int next = 0;
            for (int i = 0; i < others.Count; i++)
            {
                if (sameOnes)
                {
                    others[i].name = left[i];
                    continue;
                }
                while (!used.Add($"{name}_{next:000}")) next++;
                others[i].name = $"{name}_{next:000}";
            }
        }

        private static void AttachColliders(GameObject root, T2UManifest manifest, string bundleFolderPath, string unityDestRel)
        {
            // Each copy of a repeated object has its own collider, from its prefab: the group must not get one too
            var groups = new HashSet<string>(StringComparer.Ordinal);
            if (manifest.instancedMeshes != null)
                foreach (var im in manifest.instancedMeshes) groups.Add(im.name);

            var byName = new Dictionary<string, Transform>(StringComparer.Ordinal);
            foreach (var t in root.GetComponentsInChildren<Transform>(true))
            {
                if (!byName.TryGetValue(t.name, out var found) || (found.GetComponent<MeshFilter>() == null && t.GetComponent<MeshFilter>() != null)) byName[t.name] = t;
            }
            int missing = 0;

            foreach (var col in manifest.colliders)
            {
                if (col == null || string.IsNullOrEmpty(col.name) || col.mode == "none" || groups.Contains(col.name)) continue;
                if (!byName.TryGetValue(col.name, out var target))
                {
                    if (col.position?.Length == 3 && col.quaternion?.Length == 4 && col.scale?.Length == 3)
                    {
                        var zone = new GameObject(col.name);
                        zone.transform.SetParent(root.transform, false);
                        zone.transform.SetPositionAndRotation(ThreePosToUnity(col.position), T2UCoords.ToUnityRotation(col.quaternion));
                        zone.transform.localScale = new Vector3(col.scale[0], col.scale[1], col.scale[2]);
                        AddColliderToObject(zone, col);
                        continue;
                    }
                    missing++;
                    continue;
                }
                if (target.GetComponent<Collider>() != null) continue;

                AddColliderToObject(target.gameObject, col);
                if (!string.IsNullOrEmpty(col.positionsFile) && target.GetComponent<MeshCollider>() is MeshCollider mc && mc != null)
                {
                    Mesh raised = BakeDisplacedCollider(mc.sharedMesh, col, bundleFolderPath, unityDestRel);
                    if (raised != null) mc.sharedMesh = raised;
                }
            }
            if (missing > 0) Debug.LogWarning($"[Three2Unity] {missing} collider(s) left out: their objects are not in the imported scene.");
        }

        private static Mesh BakeDisplacedCollider(Mesh flat, T2UCollider col, string bundleFolderPath, string unityDestRel)
        {
            string binPath = ResolveContainedPath(bundleFolderPath, col.positionsFile);
            if (flat == null || !flat.isReadable || string.IsNullOrEmpty(binPath) || !File.Exists(binPath)) return null;
            if (new FileInfo(binPath).Length != flat.vertexCount * 12L)
            {
                Debug.LogWarning($"[Three2Unity] {col.name}: its collider ignores the relief added by the shader (vertex counts differ).");
                return null;
            }
            var floats = new float[flat.vertexCount * 3];
            Buffer.BlockCopy(File.ReadAllBytes(binPath), 0, floats, 0, floats.Length * 4);
            var vertices = new Vector3[flat.vertexCount];
            for (int i = 0; i < vertices.Length; i++) vertices[i] = new Vector3(-floats[i * 3], floats[i * 3 + 1], floats[i * 3 + 2]);

            var mesh = new Mesh { name = $"{col.name}_Collider", indexFormat = flat.indexFormat, vertices = vertices };
            mesh.triangles = flat.triangles;
            string folder = $"{unityDestRel}/Colliders";
            EnsureAssetFolder(folder);
            string path = $"{folder}/{SanitizeAssetName(col.name)}_Collider.asset";
            return T2UEdits.Store(mesh, path);
        }

        private static void AddColliderToObject(GameObject go, T2UCollider col)
        {
            Collider created = null;
            switch (col.mode)
            {
                case "box":
                    var box = go.AddComponent<BoxCollider>();
                    if (col.center != null && col.center.Length == 3)
                        box.center = new Vector3(-col.center[0], col.center[1], col.center[2]);
                    if (col.size != null && col.size.Length == 3)
                        box.size = new Vector3(Mathf.Abs(col.size[0]), Mathf.Abs(col.size[1]), Mathf.Abs(col.size[2]));
                    created = box;
                    break;
                case "sphere":
                    var sphere = go.AddComponent<SphereCollider>();
                    if (col.size != null && col.size.Length == 3)
                        sphere.radius = Mathf.Max(col.size[0], col.size[1], col.size[2]) * 0.5f;
                    created = sphere;
                    break;
                case "capsule":
                    var cap = go.AddComponent<CapsuleCollider>();
                    if (col.size != null && col.size.Length == 3)
                    {
                        cap.radius = Mathf.Max(col.size[0], col.size[2]) * 0.5f;
                        cap.height = Mathf.Abs(col.size[1]);
                    }
                    created = cap;
                    break;
                case "convex":
                case "mesh":
                default:
                    // ZD #29: Unity PhysX MeshCollider rejects negative-scale transforms (and SkinnedMeshRenderers)
                    if (go.GetComponent<SkinnedMeshRenderer>() != null) break;
                    var ls = go.transform.lossyScale;
                    if (ls.x < 0f || ls.y < 0f || ls.z < 0f)
                    {
                        created = go.AddComponent<BoxCollider>();
                        break;
                    }
                    var mcCol = go.AddComponent<MeshCollider>();
                    if (col.mode == "convex") mcCol.convex = true;
                    created = mcCol;
                    break;
            }

            if (created != null && col.isTrigger)
            {
                created.isTrigger = true;
                if (go.GetComponent<T2UTriggerZone>() == null)
                {
                    var tz = go.AddComponent<T2UTriggerZone>();
                    tz.zoneId = col.name;
                }
            }
        }

        private static void SetupLightsAndEnvironment(Transform parent, T2UManifest manifest, string unityDestRel, T2UEdits edits, bool isNew)
        {
            GameObject envRoot = new GameObject("LightingAndEnvironment");
            envRoot.transform.SetParent(parent, false);

            // Disable duplicate KHR_lights_punctual lights imported by glTFast when manifest.lights drives lighting
            if (manifest.lights != null && manifest.lights.Count > 0)
            {
                foreach (var gltfLight in parent.GetComponentsInChildren<Light>(true))
                {
                    if (!gltfLight.transform.IsChildOf(envRoot.transform))
                        gltfLight.enabled = false;
                }
            }

            // Unity's default Directional Light has no counterpart in the Three.js scene, even when that one has no sun
            if (isNew)
            {
                var defaultSun = GameObject.Find("Directional Light");
                if (defaultSun != null && !defaultSun.transform.IsChildOf(parent) && defaultSun.GetComponentInParent<T2UMapRegistry>() == null)
                {
                    Undo.RecordObject(defaultSun, "Import T2U Map");
                    defaultSun.SetActive(false);
                }
            }

            // Clear Unity's default Procedural Skybox if Three.js brings its own BackSide Sky Dome
            if (manifest.shaders != null && manifest.shaders.Exists(s => s.side == "Back"))
            {
                RenderSettings.skybox = null;
            }

            // three.js divides diffuse light by PI (BRDF_Lambert) unless the scene uses legacy units; URP never does
            bool legacyUnits = manifest.renderer != null && manifest.renderer.legacyLights;
            float lightScale = legacyUnits ? 1f : 1f / Mathf.PI;
            bool isAces = manifest.renderer != null && manifest.renderer.toneMapping == "ACESFilmic";
            float untonemapExposure = isAces && manifest.renderer.untonemapBackground
                ? manifest.renderer.toneMappingExposure / ThreeAcesExposureBias : 0f;
            Vector3 ambientSky = Vector3.zero, ambientEquator = Vector3.zero, ambientGround = Vector3.zero;

            if (manifest.lights != null && manifest.lights.Count > 0)
            {
                foreach (var l in manifest.lights)
                {
                    if (l.type == "AmbientLight")
                    {
                        if (l.color != null && l.color.Length >= 3)
                        {
                            Vector3 a = new Vector3(l.color[0], l.color[1], l.color[2]) * (l.intensity * lightScale);
                            ambientSky += a;
                            ambientEquator += a;
                            ambientGround += a;
                        }
                        continue;
                    }
                    if (l.type == "HemisphereLight")
                    {
                        Vector3 sky = l.color != null && l.color.Length >= 3
                            ? new Vector3(l.color[0], l.color[1], l.color[2]) * (l.intensity * lightScale) : Vector3.zero;
                        Vector3 ground = l.groundColor != null && l.groundColor.Length >= 3
                            ? new Vector3(l.groundColor[0], l.groundColor[1], l.groundColor[2]) * (l.intensity * lightScale) : Vector3.zero;
                        ambientSky += sky;
                        ambientEquator += (sky + ground) * 0.5f;
                        ambientGround += ground;
                        continue;
                    }

                    Vector3 pos = l.position != null && l.position.Length == 3
                        ? ThreePosToUnity(l.position)
                        : Vector3.zero;
                    Color lightCol = (l.color != null && l.color.Length >= 3)
                        ? T2UCoords.ToUnityColor(l.color[0], l.color[1], l.color[2])
                        : Color.white;

                    GameObject lightGo = new GameObject(string.IsNullOrEmpty(l.name) ? l.type : l.name);
                    lightGo.transform.SetParent(envRoot.transform, false);
                    Light unityLight = lightGo.AddComponent<Light>();

                    unityLight.color = lightCol;
                    unityLight.intensity = l.intensity * lightScale;
                    unityLight.shadows = l.castShadow && CastsShadows(manifest) ? LightShadows.Soft : LightShadows.None;
                    lightGo.transform.position = pos;

                    if (l.type == "DirectionalLight")
                    {
                        unityLight.type = LightType.Directional;
                        Vector3 target = l.targetPosition != null && l.targetPosition.Length == 3
                            ? ThreePosToUnity(l.targetPosition)
                            : Vector3.zero;
                        if ((target - pos).sqrMagnitude > 1e-6f) lightGo.transform.LookAt(target);
                    }
                    else if (l.type == "PointLight")
                    {
                        unityLight.type = LightType.Point;
                        SetReach(unityLight, l, legacyUnits);
                    }
                    else if (l.type == "SpotLight")
                    {
                        unityLight.type = LightType.Spot;
                        SetReach(unityLight, l, legacyUnits);
                        unityLight.spotAngle = Mathf.Clamp(l.angle * Mathf.Rad2Deg * 2f, 1f, 179f);
                        unityLight.innerSpotAngle = unityLight.spotAngle * (1f - Mathf.Clamp01(l.penumbra));
                        unityLight.cookie = LoadCookie(l.cookieTextureId, manifest, unityDestRel);
                        Vector3 target = l.targetPosition != null && l.targetPosition.Length == 3
                            ? ThreePosToUnity(l.targetPosition)
                            : Vector3.zero;
                        if ((target - pos).sqrMagnitude > 1e-6f) lightGo.transform.LookAt(target);
                    }
                    else if (l.type == "RectAreaLight")
                    {
                        // Realtime URP fallback for Three.js RectAreaLight: wide soft SpotLight facing local -Z.
                        // The panel's brightness is per square metre
                        unityLight.type = LightType.Spot;
                        float area = l.width > 0f && l.height > 0f ? l.width * l.height : 1f;
                        unityLight.intensity = l.intensity * area / Mathf.PI;
                        SetReach(unityLight, l, false);
                        unityLight.spotAngle = 170f;
                        unityLight.innerSpotAngle = 30f;
                        if (l.quaternion != null && l.quaternion.Length == 4)
                        {
                            var q = T2UCoords.ToUnityRotation(l.quaternion);
                            lightGo.transform.rotation = q * Quaternion.Euler(0f, 180f, 0f);
                            // A point is brighter than a panel close by: step back behind it
                            lightGo.transform.position -= lightGo.transform.forward * (0.35f * Mathf.Sqrt(area / Mathf.PI));
                        }
                    }
                }
            }
            else if (manifest.shaders != null)
            {
                // If the Three.js scene lights purely via a shader `_sun` / `_uSun` direction uniform
                // (with 0 THREE.Light objects), auto-create a matching URP DirectionalLight so URP cast shadows align!
                Vector3? sunDir = null;
                foreach (var sh in manifest.shaders)
                {
                    if (sh.propertyMappingsList == null) continue;
                    foreach (var p in sh.propertyMappingsList)
                    {
                        if ((p.unityProperty == "_sun" || p.unityProperty == "_uSun" || p.unityProperty == "_sunDir") &&
                            p.vectorValue != null && p.vectorValue.Length >= 3)
                        {
                            var v = new Vector3(-p.vectorValue[0], p.vectorValue[1], p.vectorValue[2]);
                            if (v.sqrMagnitude > 0.01f) { sunDir = v.normalized; break; }
                        }
                    }
                    if (sunDir.HasValue) break;
                }
                if (sunDir.HasValue)
                {
                    GameObject sunGo = new GameObject("T2U_SunLight");
                    sunGo.transform.SetParent(envRoot.transform, false);
                    var dirLight = sunGo.AddComponent<Light>();
                    dirLight.type = LightType.Directional;
                    dirLight.color = new Color(1.0f, 0.85f, 0.72f);
                    dirLight.intensity = 1.0f;
                    dirLight.shadows = LightShadows.Soft;
                    dirLight.shadowStrength = 0.75f;
                    // Light forward points FROM sun TOWARD scene (-sunDir)
                    sunGo.transform.rotation = Quaternion.LookRotation(-sunDir.Value, Vector3.up);
                }
            }

            // Three.js adds no light of its own; Unity's default sky reflections would tint dark scenes grey-blue
            bool hasEnvMap = !string.IsNullOrEmpty(manifest.environment?.envMapTextureId);
            bool envLost = manifest.environment != null && manifest.environment.envUnreadable;
            if (!hasEnvMap && !envLost)
            {
                RenderSettings.defaultReflectionMode = DefaultReflectionMode.Custom;
                RenderSettings.customReflectionTexture = null;
                RenderSettings.reflectionIntensity = 0f;
            }

            if (manifest.environment?.fog != null && !string.IsNullOrEmpty(manifest.environment.fog.type))
            {
                var f = manifest.environment.fog;
                RenderSettings.fog = true;
                Vector3 fogLinear = f.color != null && f.color.Length >= 3 ? new Vector3(f.color[0], f.color[1], f.color[2]) : Vector3.zero;
                float fogScale = 1f;
                Vector2 fogRange = new Vector2(0f, 1f);
                string tone = manifest.renderer?.toneMapping;
                if (manifest.renderer != null && manifest.renderer.displayFog && (isAces || tone == "None"))
                {
                    float acesExposure = isAces ? manifest.renderer.toneMappingExposure / ThreeAcesExposureBias : 0f;
                    if (f.type == "FogExp2") fogScale = MatchDisplayFog(fogLinear, acesExposure);
                    else fogRange = MatchDisplayLinearFog(fogLinear, acesExposure);
                    var screenFog = envRoot.AddComponent<T2UDisplayFog>();
                    screenFog.shader = Shader.Find("Hidden/Three2Unity/DisplayFog");
                    screenFog.screenColor = ToDisplay(fogLinear);
                    screenFog.near = f.near;
                    screenFog.far = f.far;
                    screenFog.density = f.type == "FogExp2" ? f.density : 0f;
                    screenFog.acesExposure = acesExposure;
                    fogLinear = Untonemap(fogLinear, acesExposure);
                }
                RenderSettings.fogColor = T2UCoords.ToUnityColor(fogLinear.x, fogLinear.y, fogLinear.z);

                if (f.type == "FogExp2")
                {
                    RenderSettings.fogMode = FogMode.ExponentialSquared;
                    RenderSettings.fogDensity = f.density * Mathf.Sqrt(fogScale);
                }
                else
                {
                    RenderSettings.fogMode = FogMode.Linear;
                    RenderSettings.fogStartDistance = Mathf.LerpUnclamped(f.near, f.far, fogRange.x);
                    RenderSettings.fogEndDistance = Mathf.LerpUnclamped(f.near, f.far, fogRange.y);
                }
            }

            // ZD #28: Apply exported Three.js Skybox (Equirectangular / CubeTexture) or Solid Background Color
            var bg = manifest.environment?.background;
            if (bg != null && (bg.type == "Texture" || bg.type == "CubeTexture") && !string.IsNullOrEmpty(bg.textureId) && manifest.textures != null)
            {
                var bgMeta = manifest.textures.Find(t => t.id == bg.textureId);
                if (bgMeta != null && !string.IsNullOrEmpty(bgMeta.file))
                {
                    string bgAssetPath = SafeAssetRelPath(unityDestRel, bgMeta.file);
                    if (string.IsNullOrEmpty(bgAssetPath)) bgAssetPath = "";
                    var skyCube = ImportEnvironmentCube(bgAssetPath, bgMeta.sourceType, null, edits, out _);
                    var skyShader = Shader.Find("Three2Unity/Skybox");
                    if (skyCube != null && skyShader != null)
                    {
                        string skyMatFolder = $"{unityDestRel}/Materials";
                        EnsureAssetFolder(skyMatFolder);
                        var skyMat = new Material(skyShader) { name = "T2U_Skybox" };
                        skyMat.SetTexture("_Tex", skyCube);
                        skyMat.SetFloat("_Intensity", bg.intensity);
                        skyMat.SetFloat("_Blur", Mathf.Clamp01(bg.blurriness));
                        bool turned = bg.turn != null && bg.turn.Length == 9;
                        for (int row = 0; row < 3; row++)
                            skyMat.SetVector($"_Turn{row}", turned
                                ? new Vector4(bg.turn[row * 3], bg.turn[row * 3 + 1], bg.turn[row * 3 + 2])
                                : new Vector4(row == 0 ? 1f : 0f, row == 1 ? 1f : 0f, row == 2 ? 1f : 0f));
                        skyMat.SetFloat("_UntonemapExposure", untonemapExposure);
                        skyMat = edits.Write("T2U_Skybox", skyMat);
                        RenderSettings.skybox = skyMat;
                        if (Camera.main != null) Camera.main.clearFlags = CameraClearFlags.Skybox;
                        Debug.Log($"[Three2Unity] Bound Skybox/Cubemap '{skyCube.name}' to RenderSettings.skybox.");
                    }
                }
            }
            else if (bg != null && bg.type == "Color" && bg.color != null && bg.color.Length >= 3)
            {
                RenderSettings.skybox = null;
                if (Camera.main != null)
                {
                    Camera.main.clearFlags = CameraClearFlags.SolidColor;
                    Vector3 c = Untonemap(new Vector3(bg.color[0], bg.color[1], bg.color[2]), untonemapExposure);
                    Camera.main.backgroundColor = T2UCoords.ToUnityColor(c.x, c.y, c.z);
                }
            }

            // ZD #30: Ensure imported glTFast AnimationClips loop and auto-play cleanly in Play Mode
            foreach (var anim in parent.GetComponentsInChildren<Animation>(true))
            {
                anim.playAutomatically = true;
                anim.wrapMode = WrapMode.Loop;
                AnimationClip firstClip = anim.clip;
                foreach (AnimationState st in anim)
                {
                    st.wrapMode = WrapMode.Loop;
                    if (firstClip == null) firstClip = st.clip;
                }
                if (anim.clip == null && firstClip != null) anim.clip = firstClip;
            }

            bool envBound = false;
            // Bind exported HDRI / Equirectangular / CubeTexture environment map to Unity PBR reflection probe
            if (!string.IsNullOrEmpty(manifest.environment?.envMapTextureId) && manifest.textures != null)
            {
                var envMeta = manifest.textures.Find(t => t.id == manifest.environment.envMapTextureId);
                if (envMeta != null && !string.IsNullOrEmpty(envMeta.file))
                {
                    string envAssetPath = SafeAssetRelPath(unityDestRel, envMeta.file);
                    if (string.IsNullOrEmpty(envAssetPath)) envAssetPath = "";
                    var envCube = ImportEnvironmentCube(envAssetPath, envMeta.sourceType, manifest.environment.envTurn, edits, out var irradiance);
                    if (envCube != null)
                    {
                        envBound = true;
                        var measured = manifest.environment.envIrradiance;
                        if (measured != null && measured.Length == 9)
                            for (int i = 0; i < 3; i++) irradiance[i] = new Vector3(measured[i * 3], measured[i * 3 + 1], measured[i * 3 + 2]);
                        RenderSettings.defaultReflectionMode = DefaultReflectionMode.Custom;
                        RenderSettings.customReflectionTexture = envCube;
                        RenderSettings.reflectionIntensity = Mathf.Clamp(manifest.environment.envIntensity, 0f, 4f);
                        if (!manifest.environment.envReflectionsOnly)
                        {
                            ambientSky += irradiance[0] * manifest.environment.envIntensity;
                            ambientEquator += irradiance[1] * manifest.environment.envIntensity;
                            ambientGround += irradiance[2] * manifest.environment.envIntensity;
                        }
                        Debug.Log($"[Three2Unity] Bound HDRI/Cubemap reflection environment '{envCube.name}' (intensity={RenderSettings.reflectionIntensity:F2}).");
                    }
                }
            }

            if (hasEnvMap && !envBound) envLost = true;
            if (envLost)
            {
                // Black would be worse than Unity's own sky light
                Debug.LogWarning("[Three2Unity] The Three.js environment map could not be read, so Unity's default sky lights this scene. Expect different reflections and ambient light.");
                RenderSettings.defaultReflectionMode = DefaultReflectionMode.Skybox;
                RenderSettings.reflectionIntensity = 1f;
                Vector3 skyLight = new Vector3(0.21f, 0.23f, 0.26f);
                ambientSky += skyLight;
                ambientEquator += skyLight * 0.6f;
                ambientGround += skyLight * 0.3f;
            }
            RenderSettings.ambientMode = AmbientMode.Trilight;
            UndoTrilightMixing(ref ambientSky, ref ambientEquator, ref ambientGround);
            RenderSettings.ambientSkyColor = T2UCoords.ToUnityColor(ambientSky.x, ambientSky.y, ambientSky.z);
            RenderSettings.ambientEquatorColor = T2UCoords.ToUnityColor(ambientEquator.x, ambientEquator.y, ambientEquator.z);
            RenderSettings.ambientGroundColor = T2UCoords.ToUnityColor(ambientGround.x, ambientGround.y, ambientGround.z);

            if (manifest.renderer != null)
            {
                GameObject volGo = new GameObject("URP_ToneMappingVolume");
                volGo.transform.SetParent(envRoot.transform, false);
                Volume vol = volGo.AddComponent<Volume>();
                vol.isGlobal = true;
                vol.priority = 10f;

                string profilePath = $"{unityDestRel}/URP_PostProcessProfile.asset";
                bool ownProfile = edits.KeepFile("URP_PostProcessProfile.asset");
                VolumeProfile profile = ScriptableObject.CreateInstance<VolumeProfile>();

                // Every effect is set, even when unused: otherwise the project's default profile (URP template:
                // Neutral tone mapping, bloom, vignette) shows through
                string toneName = manifest.renderer.toneMapping;
                profile.Add<Tonemapping>(true).mode.Override(
                    toneName == "ACESFilmic" || toneName == "AgX" ? TonemappingMode.ACES
                    : string.IsNullOrEmpty(toneName) || toneName == "None" || toneName == "Linear" ? TonemappingMode.None
                    : TonemappingMode.Neutral);
                var vignette = profile.Add<Vignette>(true);
                var edges = manifest.renderer.vignette;
                vignette.intensity.Override(edges?.intensity ?? 0f);
                if (edges != null && edges.intensity > 0f)
                {
                    vignette.smoothness.Override(Mathf.Max(0.01f, edges.smoothness));
                    vignette.rounded.Override(edges.rounded);
                }
                if (manifest.renderer.outputColorSpace == "srgb-linear")
                {
                    // The Three.js page skipped the sRGB encoding Unity always does. The w offset sets the exponent to 2.2
                    profile.Add<LiftGammaGain>(true).gamma.Override(new Vector4(1f, 1f, 1f, 1f / 2.2f - 1f));
                }

                float exposure = manifest.renderer.toneMapping == "None" ? 1f : manifest.renderer.toneMappingExposure;
                if (isAces) exposure /= ThreeAcesExposureBias;
                var lut = CreateDisplayLut(manifest.renderer.displayLut, unityDestRel);
                if (lut != null)
                {
                    var lookup = profile.Add<ColorLookup>(true);
                    lookup.texture.Override(lut);
                    lookup.contribution.Override(1f);
                    exposure = 1f / manifest.renderer.displayLut.scale;
                }
                if (Mathf.Abs(exposure - 1.0f) > 0.01f)
                {
                    var ca = profile.Add<ColorAdjustments>(true);
                    ca.postExposure.Override(Mathf.Log(Mathf.Max(0.01f, exposure), 2f));
                }

                // Only when the Three.js scene ran a bloom pass: forcing it veils bright scenes
                var bloom = profile.Add<Bloom>(true);
                bloom.intensity.Override(0f);
                if (manifest.renderer.bloomEnabled)
                {
                    bloom.threshold.Override(Mathf.Max(0f, manifest.renderer.bloomThreshold));
                    bloom.intensity.Override(Mathf.Clamp(manifest.renderer.bloomStrength * 0.45f, 0f, 4f));
                    bloom.scatter.Override(Mathf.Lerp(0.5f, 0.85f, Mathf.Clamp01(manifest.renderer.bloomRadius)));
                }

                SetupScreenPass(envRoot, manifest.renderer, unityDestRel);

                var oldProfile = AssetDatabase.LoadAssetAtPath<VolumeProfile>(profilePath);
                if (oldProfile == null) AssetDatabase.CreateAsset(profile, profilePath);
                else if (ownProfile)
                {
                    foreach (var comp in profile.components) UnityEngine.Object.DestroyImmediate(comp);
                    UnityEngine.Object.DestroyImmediate(profile);
                    profile = oldProfile;
                }
                else
                {
                    foreach (var part in AssetDatabase.LoadAllAssetsAtPath(profilePath))
                        if (part != oldProfile) UnityEngine.Object.DestroyImmediate(part, true);
                    oldProfile.components.Clear();
                    oldProfile.components.AddRange(profile.components);
                    UnityEngine.Object.DestroyImmediate(profile);
                    profile = oldProfile;
                }
                if (!ownProfile) foreach (var comp in profile.components)
                {
                    comp.hideFlags = HideFlags.HideInHierarchy;
                    AssetDatabase.AddObjectToAsset(comp, profile);
                }
                EditorUtility.SetDirty(profile);
                AssetDatabase.SaveAssets();
                vol.sharedProfile = profile;

                if (Camera.main != null)
                {
                    Camera.main.allowHDR = true;
                    var uacd = Camera.main.GetComponent<UnityEngine.Rendering.Universal.UniversalAdditionalCameraData>();
                    if (uacd == null)
                        uacd = Camera.main.gameObject.AddComponent<UnityEngine.Rendering.Universal.UniversalAdditionalCameraData>();
                    uacd.renderPostProcessing = true;
                }
            }
        }

        private static void SetupInstancedProceduralRenderers(
            GameObject mapRoot,
            List<T2UInstancedProceduralEntry> entries,
            Dictionary<string, Material> customMaterials,
            Dictionary<string, Mesh> prefabMeshes,
            string bundleFolderPath,
            string unityDestRel)
        {
            var filtersByName = new Dictionary<string, MeshFilter>(StringComparer.OrdinalIgnoreCase);
            foreach (var mf in mapRoot.GetComponentsInChildren<MeshFilter>(true))
            {
                if (!filtersByName.ContainsKey(mf.name)) filtersByName[mf.name] = mf;
            }

            string dataFolder = $"{unityDestRel}/InstancedBuffers";
            EnsureAssetFolder(dataFolder);
            string dataFolderAbs = Path.GetFullPath(dataFolder);
            Directory.CreateDirectory(dataFolderAbs);

            int setupCount = 0;
            bool copiedAny = false;

            // First copy .bin -> .bytes (including optional matrixFile for InstancedMesh buildings!)
            foreach (var entry in entries)
            {
                if (entry == null) continue;
                if (!string.IsNullOrEmpty(entry.matrixFile))
                {
                    string src = ResolveContainedPath(bundleFolderPath, entry.matrixFile);
                    if (!string.IsNullOrEmpty(src) && File.Exists(src))
                    {
                        string dstAbs = Path.Combine(dataFolderAbs, SanitizeAssetName(Path.GetFileNameWithoutExtension(entry.matrixFile)) + ".bytes");
                        File.Copy(src, dstAbs, true);
                        copiedAny = true;
                    }
                }
                if (entry.attributes == null) continue;
                foreach (var a in entry.attributes)
                {
                    if (string.IsNullOrEmpty(a.file)) continue;
                    string src = ResolveContainedPath(bundleFolderPath, a.file);
                    if (string.IsNullOrEmpty(src) || !File.Exists(src)) continue;
                    string dstFile = SanitizeAssetName(Path.ChangeExtension(a.file, null).Replace('/', '_').Replace('\\', '_')) + ".bytes";
                    string dstAbs = Path.Combine(dataFolderAbs, dstFile);
                    File.Copy(src, dstAbs, true);
                    copiedAny = true;
                }
            }

            if (copiedAny) AssetDatabase.Refresh(ImportAssetOptions.ForceSynchronousImport);

            GameObject instancedContainer = null;
            foreach (var entry in entries)
            {
                if (entry == null || entry.instanceCount <= 0) continue;

                Mesh baseMesh = null;
                GameObject targetGo = null;
                MeshRenderer existingMr = null;

                if (!string.IsNullOrEmpty(entry.prefabMeshFile))
                {
                    // Standalone InstancedMesh (e.g. medieval buildings with custom per-brick attributes!)
                    string safePrefabPath = SafeAssetRelPath(unityDestRel, entry.prefabMeshFile);
                    GameObject prefabModel = !string.IsNullOrEmpty(safePrefabPath)
                        ? AssetDatabase.LoadAssetAtPath<GameObject>(safePrefabPath)
                        : null;
                    if (prefabModel != null)
                    {
                        var prefabMf = prefabModel.GetComponentInChildren<MeshFilter>(true);
                        if (prefabMf != null) baseMesh = prefabMeshes.TryGetValue(entry.prefabMeshFile, out var augmented) ? augmented : prefabMf.sharedMesh;
                    }
                    if (baseMesh == null)
                    {
                        Debug.LogWarning($"[Three2Unity] Instances of '{entry.meshName}' left out: no mesh in {entry.prefabMeshFile}.");
                        continue;
                    }

                    if (instancedContainer == null)
                    {
                        instancedContainer = new GameObject("InstancedProceduralGroups");
                        instancedContainer.transform.SetParent(mapRoot.transform, false);
                    }
                    targetGo = new GameObject(entry.meshName);
                    targetGo.transform.SetParent(instancedContainer.transform, false);
                }
                else
                {
                    if (!filtersByName.TryGetValue(entry.meshName, out var mf) || mf.sharedMesh == null)
                    {
                        Debug.LogWarning($"[Three2Unity] Instances of '{entry.meshName}' left out: not in the imported scene.");
                        continue;
                    }
                    baseMesh = mf.sharedMesh;
                    targetGo = mf.gameObject;
                    existingMr = mf.GetComponent<MeshRenderer>();
                }

                Material mat = null;
                if (!string.IsNullOrEmpty(entry.materialName) && customMaterials.TryGetValue(entry.materialName, out var customMat))
                    mat = customMat;
                else if (existingMr != null)
                    mat = existingMr.sharedMaterial;

                if (mat == null)
                {
                    Debug.LogWarning($"[Three2Unity] Instances of '{entry.meshName}' left out: material '{entry.materialName}' has no shader of its own.");
                    continue;
                }

                if (existingMr != null) existingMr.enabled = false;

                var proc = targetGo.GetComponent<T2UInstancedProcedural>();
                if (proc == null) proc = targetGo.AddComponent<T2UInstancedProcedural>();
                proc.baseMesh = baseMesh;
                proc.material = mat;
                proc.instanceCount = Mathf.Min(entry.instanceCount, MaxGpuInstances);
                proc.attributes = new List<T2UInstancedAttrAsset>();

                if (!string.IsNullOrEmpty(entry.matrixFile))
                {
                    string matAssetPath = $"{dataFolder}/{SanitizeAssetName(Path.GetFileNameWithoutExtension(entry.matrixFile))}.bytes";
                    proc.matrixBinaryData = AssetDatabase.LoadAssetAtPath<TextAsset>(matAssetPath);
                }

                if (entry.attributes != null)
                {
                    foreach (var a in entry.attributes)
                    {
                        if (a == null || string.IsNullOrEmpty(a.file) || string.IsNullOrEmpty(a.name)) continue;
                        string assetPath = $"{dataFolder}/{SanitizeAssetName(Path.ChangeExtension(a.file, null).Replace('/', '_').Replace('\\', '_'))}.bytes";
                        var ta = AssetDatabase.LoadAssetAtPath<TextAsset>(assetPath);
                        if (ta != null)
                        {
                            proc.attributes.Add(new T2UInstancedAttrAsset
                            {
                                attributeName = a.name,
                                binaryData = ta
                            });
                        }
                    }
                }

                proc.castShadows = string.IsNullOrEmpty(entry.shadows) ? proc.matrixBinaryData != null : entry.shadows == "on";
                proc.BuildBuffers();

                // Bake a single lightweight combined MeshCollider for instanced architectural meshes
                // (e.g. bricks, walls, roofs, beams of destructible buildings) so players collide with them!
                bool solid = entry.collider != null && !string.IsNullOrEmpty(entry.collider.mode) && entry.collider.mode != "none";
                if (proc.matrixBinaryData != null && solid)
                {
                    if (entry.instanceCount > MaxColliderInstances)
                    {
                        Debug.LogWarning($"[Three2Unity] '{entry.meshName}' has {entry.instanceCount} copies: too many for colliders, none is made");
                    }
                    else
                    {
                        // Past this size each copy gets the box around it, or the physics would take minutes to prepare
                        bool exact = baseMesh.isReadable && (long)baseMesh.vertexCount * entry.instanceCount <= MaxColliderVertices;
                        Mesh shape = exact ? baseMesh : BoxAround(baseMesh.bounds);
                        BakeInstancedMeshCollider(targetGo, shape, proc.matrixBinaryData, unityDestRel, entry.meshName);
                        if (!exact) UnityEngine.Object.DestroyImmediate(shape);
                    }
                }

                setupCount++;
            }

            if (setupCount > 0)
            {
                Debug.Log($"[Three2Unity] Configured {setupCount} GPU InstancedBufferGeometry procedural renderers!");
            }
        }

        // The page's JavaScript moved these every frame. Here they would hang in the air, so they start hidden.
        private static void SetupEffects(GameObject mapRoot, T2UManifest manifest)
        {
            var effects = mapRoot.AddComponent<T2UEffects>();
            if (manifest.effects == null || manifest.effects.Count == 0) return;
            var names = new HashSet<string>(StringComparer.Ordinal);
            foreach (var e in manifest.effects) if (!string.IsNullOrEmpty(e?.name)) names.Add(e.name);
            foreach (var tr in mapRoot.GetComponentsInChildren<Transform>(true))
            {
                if (names.Remove(tr.name)) effects.targets.Add(tr.gameObject);
            }
            effects.Apply();
            foreach (string missing in names) Debug.LogWarning($"[Three2Unity] Effect '{missing}' not found in the imported scene");
            Debug.Log($"[Three2Unity] {effects.targets.Count} effect(s) hidden (flames, smoke, sparks). Turn them back on in Tools > Three2Unity > Import .t2u Map.");
        }

        private static Mesh BoxAround(Bounds b)
        {
            Vector3 a = b.min, z = b.max;
            return new Mesh
            {
                vertices = new[]
                {
                    new Vector3(a.x, a.y, a.z), new Vector3(z.x, a.y, a.z), new Vector3(z.x, z.y, a.z), new Vector3(a.x, z.y, a.z),
                    new Vector3(a.x, a.y, z.z), new Vector3(z.x, a.y, z.z), new Vector3(z.x, z.y, z.z), new Vector3(a.x, z.y, z.z)
                },
                triangles = new[] { 0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5 }
            };
        }

        private static void BakeInstancedMeshCollider(
            GameObject targetGo,
            Mesh baseMesh,
            TextAsset matrixBinaryData,
            string unityDestRel,
            string meshName)
        {
            byte[] mBytes = matrixBinaryData.bytes;
            int mCount = Mathf.Min(mBytes.Length / 64, MaxColliderInstances);
            if (mCount <= 0) return;

            float[] rawFloats = new float[mCount * 16];
            Buffer.BlockCopy(mBytes, 0, rawFloats, 0, mCount * 64);

            var combines = new List<CombineInstance>(mCount);

            for (int i = 0; i < mCount; i++)
            {
                Matrix4x4 threeM = new Matrix4x4();
                for (int col = 0; col < 4; col++)
                    for (int row = 0; row < 4; row++)
                        threeM[row, col] = rawFloats[i * 16 + col * 4 + row];

                Matrix4x4 unityM = T2UCoords.ToUnityMatrix(threeM);
                if (unityM.GetColumn(0).sqrMagnitude < 1e-6f) continue;
                if (unityM.m13 < -500f) continue; // Ignore hidden pooled instances parked underground

                combines.Add(new CombineInstance
                {
                    mesh = baseMesh,
                    transform = unityM
                });
            }

            if (combines.Count == 0) return;

            var combined = new Mesh
            {
                name = $"{meshName}_Collider",
                indexFormat = IndexFormat.UInt32
            };
            combined.CombineMeshes(combines.ToArray(), true, true);
            combined.RecalculateBounds();

            string colFolder = $"{unityDestRel}/Colliders";
            EnsureAssetFolder(colFolder);
            string assetPath = $"{colFolder}/{SanitizeAssetName(meshName)}_Collider.asset";
            combined = T2UEdits.Store(combined, assetPath);

            var mc = targetGo.GetComponent<MeshCollider>();
            if (mc == null) mc = targetGo.AddComponent<MeshCollider>();
            mc.sharedMesh = combined;
        }

        private static void RunAutoFinishPass(GameObject mapRoot, T2UManifest manifest, Dictionary<string, Material> shaderMaterials)
        {
            // Align Main Camera position, orientation, FOV, and farClipPlane with the captured Three.js camera
            if (Camera.main != null && manifest.cameras != null && manifest.cameras.Count > 0)
            {
                var srcCam = manifest.cameras[0];
                if (srcCam.position != null && srcCam.position.Length == 3)
                    Camera.main.transform.position = T2UCoords.ToUnityPosition(srcCam.position);
                if (srcCam.quaternion != null && srcCam.quaternion.Length == 4)
                    Camera.main.transform.rotation = T2UCoords.ToUnityCameraRotation(srcCam.quaternion);
                if (srcCam.type == "OrthographicCamera")
                {
                    Camera.main.orthographic = true;
                    if (srcCam.orthoSize > 0.01f) Camera.main.orthographicSize = srcCam.orthoSize;
                }
                else
                {
                    Camera.main.orthographic = false;
                    if (srcCam.fov > 1f) Camera.main.fieldOfView = srcCam.fov;
                }
                if (srcCam.near > 0.001f)
                    Camera.main.nearClipPlane = srcCam.near;
                if (srcCam.far > srcCam.near)
                    Camera.main.farClipPlane = srcCam.far;
            }

            // ZD #37: Reconstruct native Unity LODGroups from exported THREE.LOD entries (prevents Z-fighting!)
            if (manifest.lods != null && manifest.lods.Count > 0)
            {
                var byName = new Dictionary<string, Transform>(StringComparer.Ordinal);
                foreach (var tr in mapRoot.GetComponentsInChildren<Transform>(true))
                {
                    if (!byName.ContainsKey(tr.name)) byName[tr.name] = tr;
                }
                foreach (var lodEntry in manifest.lods)
                {
                    if (lodEntry == null || string.IsNullOrEmpty(lodEntry.name) || lodEntry.levels == null || lodEntry.levels.Count == 0)
                        continue;
                    if (!byName.TryGetValue(lodEntry.name, out var lodTf)) continue;

                    var lodGroup = lodTf.GetComponent<LODGroup>();
                    if (lodGroup == null) lodGroup = lodTf.gameObject.AddComponent<LODGroup>();

                    var levels = lodEntry.levels.FindAll(l => !string.IsNullOrEmpty(l.childName) && byName.ContainsKey(l.childName));
                    if (levels.Count == 0) continue;
                    var unityLods = new LOD[levels.Count];
                    for (int i = 0; i < unityLods.Length; i++)
                        unityLods[i] = new LOD(1f - (i + 1f) / (unityLods.Length + 1f), byName[levels[i].childName].GetComponentsInChildren<Renderer>(true));
                    lodGroup.SetLODs(unityLods);
                    lodGroup.RecalculateBounds();

                    // three.js switches at a distance, Unity at a share of the screen's height
                    Vector3 s = lodTf.lossyScale;
                    float size = lodGroup.size * Mathf.Max(Mathf.Abs(s.x), Mathf.Abs(s.y), Mathf.Abs(s.z));
                    float fov = manifest.cameras != null && manifest.cameras.Count > 0 && manifest.cameras[0].fov > 1f ? manifest.cameras[0].fov : 60f;
                    float previous = 1f;
                    for (int i = 0; i < unityLods.Length; i++)
                    {
                        bool last = i == unityLods.Length - 1;
                        float height = last ? 0f : size * QualitySettings.lodBias / (2f * Mathf.Max(0.001f, levels[i + 1].distance) * Mathf.Tan(fov * 0.5f * Mathf.Deg2Rad));
                        // Each level must stay below the one before
                        previous = unityLods[i].screenRelativeTransitionHeight = last ? 0f : Mathf.Min(height, previous * 0.999f);
                    }
                    lodGroup.SetLODs(unityLods);
                }
            }

            if (manifest.noShadowCast != null && manifest.noShadowCast.Count > 0)
            {
                var silent = new HashSet<string>(manifest.noShadowCast, StringComparer.OrdinalIgnoreCase);
                foreach (var r in mapRoot.GetComponentsInChildren<Renderer>(true))
                {
                    if (silent.Contains(r.name)) r.shadowCastingMode = ShadowCastingMode.Off;
                }
            }

            if (manifest.shadowOnly != null && manifest.shadowOnly.Count > 0)
            {
                var unseen = new HashSet<string>(manifest.shadowOnly, StringComparer.OrdinalIgnoreCase);
                foreach (var r in mapRoot.GetComponentsInChildren<Renderer>(true))
                {
                    if (unseen.Contains(r.name)) r.shadowCastingMode = ShadowCastingMode.ShadowsOnly;
                }
            }

            foreach (var entry in manifest.mirrors ?? new List<T2UMirrorEntry>())
            {
                var props = manifest.shaders?.Find(s => s.materialName == entry.material)?.propertyMappingsList;
                string picture = props?.Find(p => p.uniformName == entry.picture)?.unityProperty;
                string place = props?.Find(p => p.uniformName == entry.place)?.unityProperty;
                if (picture == null || place == null || entry.plane == null || entry.plane.Length < 4) continue;
                foreach (var r in mapRoot.GetComponentsInChildren<Renderer>(true))
                {
                    if (r.sharedMaterial == null || !shaderMaterials.TryGetValue(entry.material, out var glass) || r.sharedMaterial != glass) continue;
                    var mirror = r.gameObject.AddComponent<T2UMirror>();
                    var normal = new Vector3(-entry.plane[0], entry.plane[1], entry.plane[2]);
                    var world = mapRoot.transform;
                    mirror.normal = r.transform.InverseTransformDirection(world.TransformDirection(normal));
                    mirror.point = r.transform.InverseTransformPoint(world.TransformPoint(normal * -entry.plane[3]));
                    mirror.pictureProperty = picture;
                    mirror.placeProperty = place;
                    mirror.fromWorld = entry.space == "world";
                    mirror.width = entry.width;
                    mirror.height = entry.height;
                }
            }

            foreach (var r in mapRoot.GetComponentsInChildren<Renderer>(true))
            {
                // Expand bounds on sky domes / fullscreen horizon quads so Unity never frustum-culls them
                // when the camera moves away from world origin (Three.js sets `frustumCulled = false`).
                if (r.sharedMaterial != null && r.sharedMaterial.shader != null &&
                    r.sharedMaterial.shader.name.StartsWith("Three2Unity/", StringComparison.Ordinal) &&
                    (r.sharedMaterial.renderQueue <= 1500 || (r.bounds.size.magnitude <= 30f && r.sharedMaterial.renderQueue >= 3000)))
                {
                    var mfSky = r.GetComponent<MeshFilter>();
                    if (mfSky != null && mfSky.sharedMesh != null)
                    {
                        mfSky.sharedMesh.bounds = new Bounds(Vector3.zero, Vector3.one * 200000f);
                        r.allowOcclusionWhenDynamic = false;
                        r.shadowCastingMode = ShadowCastingMode.Off;
                    }
                }
                if (r.sharedMaterial != null && r.sharedMaterial.HasProperty("_tHeight"))
                {
                    // Flat terrain displaced in vertex shader shouldn't cast undisplaced y=0 self-shadows
                    // and needs expanded vertical bounds so Unity never frustum-culls displaced hills.
                    r.shadowCastingMode = ShadowCastingMode.Off;
                    var mf = r.GetComponent<MeshFilter>();
                    if (mf != null && mf.sharedMesh != null)
                    {
                        var b = mf.sharedMesh.bounds;
                        if (b.size.y < 1f)
                        {
                            b.Expand(new Vector3(0f, 80f, 0f));
                            mf.sharedMesh.bounds = b;
                        }
                    }
                }
            }
        }

        private static void SetupMapRegistry(GameObject mapRoot, T2UManifest manifest)
        {
            var registry = mapRoot.AddComponent<T2UMapRegistry>();
            registry.sourceEntry = manifest.source?.entry ?? "";

            if (manifest.gameplayHooks == null) return;
            var byName = new Dictionary<string, GameObject>(StringComparer.OrdinalIgnoreCase);
            foreach (var t in mapRoot.GetComponentsInChildren<Transform>(true))
            {
                if (!byName.ContainsKey(t.name)) byName[t.name] = t.gameObject;
            }

            foreach (var hook in manifest.gameplayHooks)
            {
                if (!byName.TryGetValue(hook.name, out var target))
                {
                    target = new GameObject(hook.name);
                    target.transform.SetParent(mapRoot.transform, false);
                    if (hook.position != null && hook.position.Length == 3)
                        target.transform.position = ThreePosToUnity(hook.position);
                }

                registry.hooks.Add(new T2UHookEntry
                {
                    name = hook.name,
                    role = hook.role,
                    path = hook.path,
                    target = target
                });
            }
        }

        private static readonly Regex SpatialUniformExcludeRe = new Regex(
            @"(col|color|tint|rgb|hsv|fog|sky|petal|albedo|emissive|specular|ambient|diffuse|scale|size|dim|shape|param|map|uv|res|rect|bound|box|tex|time|speed|freq|noise|seed)",
            RegexOptions.IgnoreCase | RegexOptions.Compiled);

        private static readonly Regex SpatialUniformMatchRe = new Regex(
            @"^_?(?:u_?)?(sun|sundir|sunray|sunpos|sunposition|lightdir|lightpos|lightposition|dirlight|lamp|lamps|lamppos|winddir|cam|camera|campos|camerapos|origin|center|target|base|emitter|source|anchor|focus|playerpos|hero|cursor|hitpos)(?:_?\d+)?$",
            RegexOptions.IgnoreCase | RegexOptions.Compiled);

        /// <summary>
        /// Determines whether a Three.js vec3/vec4 shader uniform represents a 3D world-space
        /// position or direction that must mirror X (`x -> -x`) to stay aligned with glTFast meshes
        /// and Unity DirectionalLight shadows (e.g. `_uSun`, `_uLamp`, `_uBase`).
        /// Only for bundles whose shaders run in Unity space.
        /// </summary>
        private static bool ShouldFlipUniformX(string unityPropName, string type)
        {
            if (string.IsNullOrEmpty(unityPropName)) return false;
            if (type != "vec3" && type != "vec4" && type != "vec3[]" && type != "vec4[]") return false;
            if (SpatialUniformExcludeRe.IsMatch(unityPropName)) return false;
            return SpatialUniformMatchRe.IsMatch(unityPropName);
        }

        private static Vector3 ThreePosToUnity(float[] p)
        {
            return T2UCoords.ToUnityPosition(p);
        }

        private static Matrix4x4 ReadColumnMajorMatrix(float[] flat, int offset)
        {
            Matrix4x4 m = new Matrix4x4();
            for (int col = 0; col < 4; col++)
            {
                for (int row = 0; row < 4; row++)
                {
                    m[row, col] = flat[offset + col * 4 + row];
                }
            }
            return m;
        }

        private static void ConvertThreeMatrixToUnityTRS(Matrix4x4 threeM, out Vector3 pos, out Quaternion rot, out Vector3 scale)
        {
            Matrix4x4 unityM = T2UCoords.ToUnityMatrix(threeM);

            pos = unityM.GetColumn(3);
            if (!float.IsFinite(pos.x) || !float.IsFinite(pos.y) || !float.IsFinite(pos.z))
                pos = Vector3.zero;

            Vector3 col0 = unityM.GetColumn(0);
            Vector3 col1 = unityM.GetColumn(1);
            Vector3 col2 = unityM.GetColumn(2);
            scale = new Vector3(col0.magnitude, col1.magnitude, col2.magnitude);

            // ZD #50: Guard zero/degenerate scale pooled InstancedMesh matrices (prevents NaN Quaternion warnings)
            if (scale.x < 1e-6f || scale.y < 1e-6f || scale.z < 1e-6f ||
                !float.IsFinite(scale.x) || !float.IsFinite(scale.y) || !float.IsFinite(scale.z))
            {
                scale = new Vector3(
                    float.IsFinite(scale.x) ? scale.x : 0f,
                    float.IsFinite(scale.y) ? scale.y : 0f,
                    float.IsFinite(scale.z) ? scale.z : 0f
                );
                rot = Quaternion.identity;
                return;
            }

            col0 /= scale.x;
            col1 /= scale.y;
            col2 /= scale.z;

            // Handle reflected (det < 0) or coplanar/sheared (|det| ~ 0) bases cleanly without NaN/zero quaternions
            float det = Vector3.Dot(Vector3.Cross(col0, col1), col2);
            if (!float.IsFinite(det) || Mathf.Abs(det) < 1e-6f)
            {
                rot = Quaternion.identity;
                return;
            }
            if (det < 0f)
            {
                scale.x = -scale.x;
                col0 = -col0;
            }

            Vector3 fwd = Vector3.Cross(col0, col1);
            if (fwd.sqrMagnitude < 1e-8f)
            {
                rot = Quaternion.identity;
                return;
            }
            fwd.Normalize();
            Vector3 up = Vector3.Cross(fwd, col0).normalized;
            rot = Quaternion.LookRotation(fwd, up);
            float qLenSq = rot.x * rot.x + rot.y * rot.y + rot.z * rot.z + rot.w * rot.w;
            if (!float.IsFinite(qLenSq) || qLenSq < 1e-6f)
                rot = Quaternion.identity;
        }

        private static void EnsureAssetFolder(string assetPath)
        {
            string[] parts = assetPath.Split('/');
            string current = parts[0];
            for (int i = 1; i < parts.Length; i++)
            {
                string next = $"{current}/{parts[i]}";
                if (!AssetDatabase.IsValidFolder(next))
                {
                    AssetDatabase.CreateFolder(current, parts[i]);
                }
                current = next;
            }
        }

        internal static string SanitizeAssetName(string name)
        {
            if (string.IsNullOrWhiteSpace(name)) return "Asset";
            foreach (char c in Path.GetInvalidFileNameChars())
                name = name.Replace(c, '_');
            name = name.Replace(':', '_').Replace('/', '_').Replace('\\', '_').Trim().TrimEnd('.');
            if (string.IsNullOrWhiteSpace(name) || name == "." || name == "..")
                return "Asset";
            string stem = Path.GetFileNameWithoutExtension(name);
            if (WindowsReservedNames.Contains(name) || WindowsReservedNames.Contains(stem))
                name = "_" + name;
            return name;
        }
    }
}
