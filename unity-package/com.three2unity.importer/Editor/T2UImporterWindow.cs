/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
using System;
using System.IO;
using UnityEditor;
using UnityEngine;

namespace Three2Unity.Editor
{
    public class T2UImporterWindow : EditorWindow
    {
        private string _bundlePath = "";
        private readonly T2UImportOptions _options = new T2UImportOptions();
        private Vector2 _scrollPos;

        [MenuItem("Tools/Three2Unity/Import .t2u Map", false, 0)]
        public static void ShowWindow()
        {
            var win = GetWindow<T2UImporterWindow>("Three2Unity Studio");
            win.minSize = new Vector2(460, 340);
        }

        private static bool IsBundle(string path) => path != null && path.EndsWith(".t2u", StringComparison.OrdinalIgnoreCase);

        private void TakeDroppedBundle()
        {
            var e = Event.current;
            if (e.type != EventType.DragUpdated && e.type != EventType.DragPerform) return;
            string dropped = Array.Find(DragAndDrop.paths, IsBundle);
            if (dropped == null) return;
            DragAndDrop.visualMode = DragAndDropVisualMode.Copy;
            if (e.type == EventType.DragPerform)
            {
                DragAndDrop.AcceptDrag();
                _bundlePath = Path.GetFullPath(dropped);
                GUI.FocusControl(null);
            }
            e.Use();
        }

        private string StartFolder() => string.IsNullOrWhiteSpace(_bundlePath) ? "" : Path.GetDirectoryName(_bundlePath);

        private void Choose(string path)
        {
            if (!string.IsNullOrEmpty(path)) _bundlePath = path;
        }

        private void OnGUI()
        {
            TakeDroppedBundle();
            _scrollPos = EditorGUILayout.BeginScrollView(_scrollPos);

            GUILayout.Label("Three.js → Unity URP Map & Shader Importer", EditorStyles.boldLabel);
            EditorGUILayout.HelpBox(
                "100% deterministic import (0 AI tokens). Choose the `.t2u` file that `three2unity export` wrote, or drop it here.",
                MessageType.Info
            );

            EditorGUILayout.Space(6);
            EditorGUILayout.BeginHorizontal();
            _bundlePath = EditorGUILayout.TextField("Map (.t2u)", _bundlePath);
            if (GUILayout.Button("Browse...", GUILayout.Width(80)))
                Choose(EditorUtility.OpenFilePanel("Choose a .t2u file", StartFolder(), "t2u"));
            if (GUILayout.Button(new GUIContent("Folder...", "For an export made with --folder, or by an older T2U"), GUILayout.Width(70)))
                Choose(EditorUtility.OpenFolderPanel("Choose a .t2u folder", StartFolder(), ""));
            EditorGUILayout.EndHorizontal();

            EditorGUILayout.Space(8);
            GUILayout.Label("Import Options", EditorStyles.boldLabel);
            _options.importColliders = EditorGUILayout.ToggleLeft("Generate Hitboxes / Colliders", _options.importColliders);
            _options.rebuildInstancedPrefabs = EditorGUILayout.ToggleLeft("InstancedMesh → Prefabs + GPU Instancing", _options.rebuildInstancedPrefabs);
            _options.assignCustomShaders = EditorGUILayout.ToggleLeft("Compile & Assign URP Custom Shaders", _options.assignCustomShaders);
            _options.setupLightingAndPostProcessing = EditorGUILayout.ToggleLeft("Match Lights, Fog, Tone Mapping & Bloom (if used)", _options.setupLightingAndPostProcessing);
            _options.createMapRegistry = EditorGUILayout.ToggleLeft("Create T2UMapRegistry (Gameplay Hooks)", _options.createMapRegistry);
            _options.replaceOtherMap = EditorGUILayout.ToggleLeft("Replace a Map of the Same Name Made From Another Page", _options.replaceOtherMap);

            EditorGUILayout.Space(10);
            using (new EditorGUI.DisabledScope(string.IsNullOrWhiteSpace(_bundlePath)))
            {
                if (GUILayout.Button("Import Map into Scene", GUILayout.Height(34)))
                {
                    try
                    {
                        T2UMapImporter.ImportBundle(_bundlePath, _options);
                        var failures = T2UMapImporter.LastShaderFailures;
                        if (failures.Count > 0)
                        {
                            const int shown = 8;
                            string list = string.Join("\n", failures.GetRange(0, Mathf.Min(shown, failures.Count)));
                            if (failures.Count > shown) list += $"\n... and {failures.Count - shown} more (see Console)";
                            EditorUtility.DisplayDialog("Three2Unity: shaders not converted",
                                $"{failures.Count} material(s) do not use their converted shader and will not match Three.js:\n\n{list}", "OK");
                        }
                    }
                    catch (System.Exception ex)
                    {
                        Debug.LogException(ex);
                        EditorUtility.DisplayDialog("Three2Unity Import Error", ex.Message, "OK");
                    }
                }
            }

            EditorGUILayout.Space(14);
            var effects = FindFirstObjectByType<T2UEffects>();
            if (effects != null && effects.targets.Count > 0)
            {
                EditorGUI.BeginChangeCheck();
                bool show = EditorGUILayout.ToggleLeft($"Show Flames, Smoke & Sparks ({effects.targets.Count}, frozen as exported)", effects.show);
                if (EditorGUI.EndChangeCheck())
                {
                    Undo.RecordObject(effects, "Toggle T2U Effects");
                    effects.show = show;
                    effects.Apply();
                    EditorUtility.SetDirty(effects);
                }
                EditorGUILayout.Space(6);
            }

            using (new EditorGUI.DisabledScope(T2UDrone.IsBusy))
            {
                if (GUILayout.Button("Check the Map with the Drone", GUILayout.Height(28)))
                    T2UDrone.Run();
            }

            EditorGUILayout.EndScrollView();
        }
    }
}
