/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using UnityEditor;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;

namespace Three2Unity.Editor
{
    /// <summary>
    /// Goes to the points from which the original page was photographed during the export, takes the same
    /// pictures of the imported map, compares them, and lists what differs with its place in the map.
    /// </summary>
    public static class T2UDrone
    {
        private const int Block = 16;
        private const float BlockTolerance = 36f;
        private const int MinRegionBlocks = 5;
        private const string CameraName = "T2U_DroneCamera";

        [Serializable]
        private class XRayIssue
        {
            public string severity;
            public string code;
            public string objectName;
            public string detail;
        }

        [Serializable]
        private class XRayReport
        {
            public string sceneName;
            public string scannedAt;
            public int totalRenderers;
            public int totalMaterials;
            public int totalShaders;
            public int instancedProceduralCount;
            public List<XRayIssue> issues = new List<XRayIssue>();
        }

        [Serializable]
        private class TourView
        {
            public string name;
            public float[] position;
            public float[] quaternion;
            public float fov;
            public float near;
            public float far;
            public int width;
            public int height;
        }

        [Serializable]
        private class Tour
        {
            public List<TourView> views = new List<TourView>();
        }

        [Serializable]
        private class Problem
        {
            public string view;
            public string nearestObject;
            public float[] unityPosition;
            public bool exactPosition;
            public bool nothingThere; // the position is then the drone's own
            public List<string> alsoIn = new List<string>();
            public float colorDifference;
            public float screenPercent;
            public float[] box; // left, top, width, height, in percent of the picture
            public float score;
        }

        [Serializable]
        private class DroneReport
        {
            public string mapName;
            public string scannedAt;
            public int viewsCompared;
            public float averageDifference;
            public List<Problem> problems = new List<Problem>();
            public XRayReport xray;
        }

        [Serializable]
        private class DroneStatus
        {
            public string state;
            public int step;
            public int of;
        }

        public static bool IsBusy { get; private set; }

        private static bool French => Application.systemLanguage == SystemLanguage.French;
        private static string L(string en, string fr) => French ? fr : en;

        internal static string OutputDir(string mapName) =>
            Path.GetFullPath(Path.Combine(Application.dataPath, "..", "T2U_Drone", SanitizeName(mapName)));

        /// <summary>Keeps the page's pictures out of Assets: Unity would import each one as a texture.</summary>
        internal static void TakeReferences(string bundleFolder, string mapName)
        {
            string dir = OutputDir(mapName);
            string dst = Path.Combine(dir, "threejs");
            ClearFolder(dst);
            string src = Path.Combine(bundleFolder, "tour");
            if (!Directory.Exists(src) || IsReparsePoint(src)) return;
            Directory.CreateDirectory(dst);
            foreach (string file in Directory.GetFiles(src))
            {
                string ext = Path.GetExtension(file).ToLowerInvariant();
                if (IsReparsePoint(file) || (ext != ".png" && ext != ".json")) continue;
                File.Copy(file, Path.Combine(dst, Path.GetFileName(file)), true);
            }
        }

        [MenuItem("Tools/Three2Unity/Check the Map with the Drone", false, 20)]
        public static void Run() => Run(true);

        public static void Run(bool openReport)
        {
            if (IsBusy)
            {
                Debug.LogWarning("[Three2Unity Drone] Already flying.");
                return;
            }
            var root = FindActiveMapRoot();
            if (root == null || Camera.main == null)
            {
                EditorUtility.DisplayDialog("Three2Unity", L("Import a map first: the drone needs one, and a Main Camera.", "Importe d'abord une map : le drone en a besoin, avec une Main Camera."), "OK");
                return;
            }

            var flight = new Flight(root, openReport);
            IEnumerator<float> steps = flight.Steps();
            IsBusy = true;
            EditorApplication.CallbackFunction tick = null;
            tick = () =>
            {
                bool more = false;
                string end = "failed";
                try
                {
                    more = steps.MoveNext();
                    if (!more) end = "done";
                    else if (EditorUtility.DisplayCancelableProgressBar("Three2Unity Drone", flight.Caption, steps.Current))
                    {
                        more = false;
                        end = "cancelled";
                    }
                }
                catch (Exception ex)
                {
                    more = false;
                    Debug.LogException(ex);
                }
                if (more) return;
                EditorApplication.update -= tick;
                flight.Close(end);
                IsBusy = false;
                EditorUtility.ClearProgressBar();
            };
            EditorApplication.update += tick;
        }

        private class Flight
        {
            public string Caption = "";

            private readonly GameObject _root;
            private readonly bool _open;
            private readonly string _dir;
            private readonly DroneReport _report = new DroneReport();
            private readonly List<UnityEngine.Object> _temp = new List<UnityEngine.Object>();
            private Camera _cam;
            private Tour _tour;

            public Flight(GameObject root, bool open)
            {
                _root = root;
                _open = open;
                _dir = OutputDir(root.name);
            }

            public IEnumerator<float> Steps()
            {
                Directory.CreateDirectory(_dir);
                ClearFolder(Path.Combine(_dir, "unity"));
                foreach (string old in new[] { "report.html", "report.json" })
                {
                    string path = Path.Combine(_dir, old);
                    if (File.Exists(path) && !IsReparsePoint(path)) File.Delete(path);
                }
                Directory.CreateDirectory(Path.Combine(_dir, "unity"));
                SaveStatus("flying", 0);

                _report.mapName = _root.name;
                _report.scannedAt = DateTime.UtcNow.ToString("o");
                Caption = L("Checking materials", "Vérification des matériaux");
                yield return 0f;
                foreach (var g in FindAllShaderGlobals()) g.ApplyAll();
                _report.xray = RunSceneXRayAudit(_root);

                string tourFile = Path.Combine(_dir, "threejs", "tour.json");
                _tour = File.Exists(tourFile) ? JsonUtility.FromJson<Tour>(File.ReadAllText(tourFile)) : null;
                CreateCamera();

                int views = _tour?.views?.Count ?? 0;
                for (int i = 0; i < views; i++)
                {
                    SaveStatus("flying", i);
                    Caption = L($"Comparing with the page: view {i + 1}/{views}", $"Comparaison avec la page : vue {i + 1}/{views}");
                    yield return i / (float)views;
                    CompareView(_tour.views[i]);
                }
                if (_report.viewsCompared > 0) _report.averageDifference /= _report.viewsCompared;
                _report.problems = MergeRepeated(_report.problems);

                File.WriteAllText(Path.Combine(_dir, "report.json"), JsonUtility.ToJson(_report, true));
                string html = Path.Combine(_dir, "report.html");
                File.WriteAllText(html, BuildReportHtml(_report, _tour), new UTF8Encoding(false));
                Debug.Log($"[Three2Unity Drone] {_report.problems.Count} difference(s) in {_report.viewsCompared} view(s), {_report.xray.issues.Count} material alert(s). Report: {html}");
                if (_open) Application.OpenURL(new Uri(html).AbsoluteUri);
            }

            public void Close(string state)
            {
                foreach (var o in _temp)
                {
                    if (o is RenderTexture rt) rt.Release();
                    if (o != null) UnityEngine.Object.DestroyImmediate(o);
                }
                _temp.Clear();
                SaveStatus(state, _report.viewsCompared);
            }

            private void SaveStatus(string state, int step) =>
                File.WriteAllText(Path.Combine(_dir, "status.json"), JsonUtility.ToJson(new DroneStatus { state = state, step = step, of = _tour?.views?.Count ?? 0 }));

            private T Keep<T>(T o) where T : UnityEngine.Object
            {
                _temp.Add(o);
                return o;
            }

            private void CreateCamera()
            {
                var main = Camera.main;
                var go = Keep(new GameObject(CameraName) { hideFlags = HideFlags.HideAndDontSave });
                _cam = go.AddComponent<Camera>();
                _cam.CopyFrom(main);
                _cam.enabled = false;
                _cam.targetTexture = null;
                _cam.orthographic = false;
                _cam.allowHDR = true;
                _cam.rect = new Rect(0, 0, 1, 1);
                var data = go.AddComponent<UniversalAdditionalCameraData>();
                var mainData = main.GetComponent<UniversalAdditionalCameraData>();
                if (mainData != null) EditorUtility.CopySerialized(mainData, data);
                data.renderPostProcessing = true;
            }

            private void CompareView(TourView v)
            {
                string safe = SanitizeName(v.name);
                string reference = Path.Combine(_dir, "threejs", safe);
                if (v.position?.Length != 3 || v.quaternion?.Length != 4 || !File.Exists(reference)) return;
                int w = Mathf.Clamp(v.width, 64, 4096), h = Mathf.Clamp(v.height, 64, 4096);

                _cam.transform.SetPositionAndRotation(T2UCoords.ToUnityPosition(v.position), T2UCoords.ToUnityCameraRotation(v.quaternion));
                _cam.fieldOfView = v.fov;
                _cam.nearClipPlane = Mathf.Max(0.001f, v.near);
                _cam.farClipPlane = Mathf.Max(_cam.nearClipPlane + 1f, v.far);
                _cam.aspect = w / (float)h;

                var rt = NewHdrTarget(w, h);
                var ours = new Texture2D(w, h, TextureFormat.RGB24, false);
                var theirs = new Texture2D(2, 2, TextureFormat.RGB24, false);
                try
                {
                    _cam.targetTexture = rt;
                    _cam.Render();
                    ReadDisplayPixels(rt, ours);
                    File.WriteAllBytes(Path.Combine(_dir, "unity", safe), ours.EncodeToPNG());
                    if (!theirs.LoadImage(File.ReadAllBytes(reference)) || theirs.width != w || theirs.height != h) return;
                    FindDifferences(safe, theirs.GetPixels32(), ours.GetPixels32(), w, h);
                    _report.viewsCompared++;
                }
                finally
                {
                    _cam.targetTexture = null;
                    _cam.ResetAspect();
                    rt.Release();
                    UnityEngine.Object.DestroyImmediate(rt);
                    UnityEngine.Object.DestroyImmediate(ours);
                    UnityEngine.Object.DestroyImmediate(theirs);
                }
            }

            // One broken thing is seen from many places
            private static List<Problem> MergeRepeated(List<Problem> found)
            {
                var kept = new List<Problem>();
                foreach (var p in found.OrderByDescending(p => p.score))
                {
                    Vector3 at = ToVector(p.unityPosition);
                    var same = kept.Find(k => k.nearestObject == p.nearestObject && k.nothingThere == p.nothingThere &&
                                              (p.nothingThere || Vector3.Distance(ToVector(k.unityPosition), at) < 5f));
                    if (same == null) kept.Add(p);
                    else if (same.view != p.view && !same.alsoIn.Contains(p.view)) same.alsoIn.Add(p.view);
                }
                return kept;
            }

            private static Vector3 ToVector(float[] v) => new Vector3(v[0], v[1], v[2]);

            private void FindDifferences(string view, Color32[] theirs, Color32[] ours, int w, int h)
            {
                int bw = w / Block, bh = h / Block;
                var a = BlockColors(theirs, w, bw, bh);
                var b = BlockColors(ours, w, bw, bh);
                var delta = new float[bw * bh];
                float sum = 0f;
                for (int y = 0; y < bh; y++)
                {
                    for (int x = 0; x < bw; x++)
                    {
                        // Wind and drifting clouds move things a little: the closest neighbour counts
                        float best = float.MaxValue;
                        for (int dy = -1; dy <= 1; dy++)
                        {
                            for (int dx = -1; dx <= 1; dx++)
                            {
                                int nx = x + dx, ny = y + dy;
                                if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue;
                                Vector3 d = a[y * bw + x] - b[ny * bw + nx];
                                best = Mathf.Min(best, Mathf.Max(Mathf.Abs(d.x), Mathf.Max(Mathf.Abs(d.y), Mathf.Abs(d.z))));
                            }
                        }
                        delta[y * bw + x] = best;
                        sum += best;
                    }
                }
                _report.averageDifference += sum / delta.Length;

                var seen = new bool[delta.Length];
                var stack = new Stack<int>();
                for (int start = 0; start < delta.Length; start++)
                {
                    if (seen[start] || delta[start] < BlockTolerance) continue;
                    int count = 0, x0 = bw, x1 = 0, y0 = bh, y1 = 0, worst = start;
                    float total = 0f;
                    seen[start] = true;
                    stack.Push(start);
                    while (stack.Count > 0)
                    {
                        int i = stack.Pop();
                        int x = i % bw, y = i / bw;
                        count++;
                        total += delta[i];
                        if (delta[i] > delta[worst]) worst = i;
                        x0 = Mathf.Min(x0, x); x1 = Mathf.Max(x1, x);
                        y0 = Mathf.Min(y0, y); y1 = Mathf.Max(y1, y);
                        if (x > 0) Visit(i - 1);
                        if (x < bw - 1) Visit(i + 1);
                        if (y > 0) Visit(i - bw);
                        if (y < bh - 1) Visit(i + bw);
                    }
                    if (count < MinRegionBlocks) continue;

                    var ray = _cam.ViewportPointToRay(new Vector3((worst % bw + 0.5f) / bw, (worst / bw + 0.5f) / bh, 0f));
                    string near = WhatIsThere(ray, out Vector3 where, out bool exact, out bool nothing);
                    _report.problems.Add(new Problem
                    {
                        view = view,
                        nearestObject = near,
                        unityPosition = new[] { where.x, where.y, where.z },
                        exactPosition = exact,
                        nothingThere = nothing,
                        colorDifference = Mathf.Round(total / count),
                        screenPercent = Mathf.Round(1000f * count / delta.Length) / 10f,
                        // Texture rows start at the bottom
                        box = new[] { 100f * x0 / bw, 100f * (bh - 1 - y1) / bh, 100f * (x1 - x0 + 1) / bw, 100f * (y1 - y0 + 1) / bh },
                        score = total
                    });
                }

                void Visit(int i)
                {
                    if (seen[i] || delta[i] < BlockTolerance) return;
                    seen[i] = true;
                    stack.Push(i);
                }
            }

            private static Vector3[] BlockColors(Color32[] px, int w, int bw, int bh)
            {
                var res = new Vector3[bw * bh];
                for (int by = 0; by < bh; by++)
                {
                    for (int bx = 0; bx < bw; bx++)
                    {
                        int r = 0, g = 0, b = 0;
                        for (int y = 0; y < Block; y++)
                        {
                            int row = (by * Block + y) * w + bx * Block;
                            for (int x = 0; x < Block; x++)
                            {
                                var c = px[row + x];
                                r += c.r; g += c.g; b += c.b;
                            }
                        }
                        res[by * bw + bx] = new Vector3(r, g, b) / (Block * Block);
                    }
                }
                return res;
            }

            private string WhatIsThere(Ray ray, out Vector3 where, out bool exact, out bool nothing)
            {
                nothing = false;
                Physics.SyncTransforms();
                exact = Physics.Raycast(ray, out var hit, _cam.farClipPlane, ~0, QueryTriggerInteraction.Ignore);
                if (exact)
                {
                    where = hit.point;
                    return hit.collider.name;
                }
                // Without a collider, bounding boxes only give a hint
                float best = float.MaxValue;
                string name = L("sky or far away", "ciel ou lointain");
                foreach (var r in _root.GetComponentsInChildren<Renderer>())
                {
                    if (!r.enabled || r.bounds.size.magnitude > 400f || r.bounds.Contains(ray.origin)) continue;
                    if (!r.bounds.IntersectRay(ray, out float d) || d >= best) continue;
                    best = d;
                    name = r.name;
                }
                nothing = best == float.MaxValue;
                where = ray.GetPoint(nothing ? 0f : best);
                return name;
            }
        }

        // URP renders internally in the format of the target texture: an 8-bit one clips lights before tone mapping
        private static RenderTexture NewHdrTarget(int w, int h) =>
            new RenderTexture(w, h, 24, RenderTextureFormat.ARGBHalf, RenderTextureReadWrite.Linear);

        private static void ReadDisplayPixels(RenderTexture source, Texture2D tex)
        {
            var before = RenderTexture.active;
            var display = RenderTexture.GetTemporary(source.width, source.height, 0, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB);
            Graphics.Blit(source, display);
            RenderTexture.active = display;
            tex.ReadPixels(new Rect(0, 0, source.width, source.height), 0, 0);
            RenderTexture.active = before;
            RenderTexture.ReleaseTemporary(display);
        }

        private static void ClearFolder(string dir)
        {
            if (!Directory.Exists(dir)) return;
            if (IsReparsePoint(dir)) throw new IOException("Refusing to delete a linked folder: " + dir);
            Directory.Delete(dir, true);
        }

        private static string BuildReportHtml(DroneReport report, Tour tour)
        {
            string H(string s) => WebUtility.HtmlEncode(s ?? "");
            string N(float v) => v.ToString("0.#", System.Globalization.CultureInfo.InvariantCulture);
            var sb = new StringBuilder();
            sb.Append("<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\">");
            sb.Append("<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src 'self' file: data: blob:; style-src 'unsafe-inline'\">");
            sb.Append("<title>T2U Drone — ").Append(H(report.mapName)).Append("</title><style>")
              .Append("body{font:15px/1.5 system-ui,sans-serif;margin:0 auto;max-width:1200px;padding:24px;background:#14171c;color:#e6e8eb}h1{margin:0}h2{margin:32px 0 8px}p{margin:6px 0}")
              .Append(".pair{display:grid;grid-template-columns:1fr 1fr;gap:8px}.pic{position:relative}.pic img{width:100%;display:block}.pic i{position:absolute;outline:3px solid #ff4d4d}figure{margin:0 0 28px}figcaption{margin-bottom:6px}.muted{color:#9aa3ad}code{background:#232830;padding:1px 5px}")
              .Append("</style></head><body>");
            sb.Append("<h1>").Append(H(report.mapName)).Append("</h1>");
            if (report.viewsCompared == 0)
                sb.Append("<p>").Append(L("This bundle has no pictures of the page: export it again to compare.", "Ce bundle ne contient pas d'images de la page : ré-exporte-le pour comparer.")).Append("</p>");
            else
                sb.Append("<p>").Append(L(
                    $"{report.problems.Count} difference(s) found in {report.viewsCompared} compared view(s). Average colour difference: {N(report.averageDifference)} out of 255.",
                    $"{report.problems.Count} différence(s) trouvée(s) sur {report.viewsCompared} vue(s) comparée(s). Écart de couleur moyen : {N(report.averageDifference)} sur 255.")).Append("</p>");

            if (report.xray.issues.Count > 0)
            {
                sb.Append("<h2>").Append(L("Materials and meshes", "Matériaux et maillages")).Append("</h2><ul>");
                foreach (var i in report.xray.issues) sb.Append("<li><code>").Append(H(i.code)).Append("</code> ").Append(H(i.objectName)).Append(": ").Append(H(i.detail)).Append("</li>");
                sb.Append("</ul>");
            }

            string Pic(string folder, string view, Problem p) =>
                $"<div class=\"pic\"><img loading=\"lazy\" src=\"{folder}/{H(view)}\">" + (p == null ? "" : $"<i style=\"left:{N(p.box[0])}%;top:{N(p.box[1])}%;width:{N(p.box[2])}%;height:{N(p.box[3])}%\"></i>") + "</div>";

            if (report.problems.Count > 0)
            {
                sb.Append("<h2>").Append(L("Differences, largest first", "Différences, les plus grandes d'abord")).Append("</h2><p class=\"muted\">").Append(L("Left: the Three.js page. Right: Unity.", "À gauche : la page Three.js. À droite : Unity.")).Append("</p>");
                foreach (var p in report.problems.Take(40))
                {
                    sb.Append("<figure><figcaption><b>").Append(H(p.nearestObject)).Append("</b> ").Append(p.exactPosition || p.nothingThere ? "" : L("(probably) ", "(probablement) "))
                      .Append(p.nothingThere ? L("seen from ", "vu depuis ") : L("at ", "en ")).Append($"<code>{N(p.unityPosition[0])}, {N(p.unityPosition[1])}, {N(p.unityPosition[2])}</code>. ")
                      .Append(L($"Colour off by {N(p.colorDifference)}, on {N(p.screenPercent)}% of the picture.", $"Couleur décalée de {N(p.colorDifference)}, sur {N(p.screenPercent)} % de l'image."))
                      .Append(p.alsoIn.Count > 0 ? L($" Also in {p.alsoIn.Count} other view(s).", $" Aussi dans {p.alsoIn.Count} autre(s) vue(s).") : "")
                      .Append("</figcaption><div class=\"pair\">").Append(Pic("threejs", p.view, p)).Append(Pic("unity", p.view, p)).Append("</div></figure>");
                }
            }

            if (tour?.views != null && report.viewsCompared > 0)
            {
                sb.Append("<h2>").Append(L("All views", "Toutes les vues")).Append("</h2>");
                foreach (var v in tour.views)
                {
                    string safe = SanitizeName(v.name);
                    sb.Append("<figure><div class=\"pair\">").Append(Pic("threejs", safe, null)).Append(Pic("unity", safe, null)).Append("</div></figure>");
                }
            }
            sb.Append("</body></html>");
            return sb.ToString();
        }

        private static T2UShaderGlobals[] FindAllShaderGlobals()
        {
#pragma warning disable CS0618
            return UnityEngine.Object.FindObjectsByType<T2UShaderGlobals>(FindObjectsSortMode.None);
#pragma warning restore CS0618
        }

        private static GameObject FindActiveMapRoot()
        {
            var reg = UnityEngine.Object.FindFirstObjectByType<T2UMapRegistry>();
            if (reg != null) return reg.gameObject;
            var sel = Selection.activeGameObject;
            if (sel != null) return sel.transform.root.gameObject;
            return null;
        }

        private static XRayReport RunSceneXRayAudit(GameObject root)
        {
            var report = new XRayReport
            {
                sceneName = root.name,
                scannedAt = DateTime.UtcNow.ToString("o")
            };

            var renderers = root.GetComponentsInChildren<Renderer>(true);
            var seenMats = new HashSet<Material>();
            var seenShaders = new HashSet<Shader>();
            report.totalRenderers = renderers.Length;

            foreach (var r in renderers)
            {
                if (!r.enabled || !r.gameObject.activeInHierarchy) continue;

                var mf = r.GetComponent<MeshFilter>();
                if (r is MeshRenderer && (mf == null || mf.sharedMesh == null || mf.sharedMesh.vertexCount == 0))
                {
                    report.issues.Add(new XRayIssue
                    {
                        severity = "HIGH",
                        code = "EMPTY_MESH",
                        objectName = r.name,
                        detail = "MeshRenderer has null or 0-vertex mesh"
                    });
                }

                var mats = r.sharedMaterials;
                if (mats == null || mats.Length == 0)
                {
                    report.issues.Add(new XRayIssue
                    {
                        severity = "CRITICAL",
                        code = "NO_MATERIALS",
                        objectName = r.name,
                        detail = "Renderer has no materials"
                    });
                    continue;
                }

                for (int i = 0; i < mats.Length; i++)
                {
                    var m = mats[i];
                    if (m == null)
                    {
                        report.issues.Add(new XRayIssue
                        {
                            severity = "CRITICAL",
                            code = "NULL_MATERIAL",
                            objectName = r.name,
                            detail = $"Material slot {i} is null (renders magenta!)"
                        });
                        continue;
                    }
                    if (seenMats.Add(m) && IsShaderFallback(m))
                    {
                        report.issues.Add(new XRayIssue
                        {
                            severity = "CRITICAL",
                            code = "SHADER_FALLBACK",
                            objectName = r.name,
                            detail = $"Material '{m.name}' uses URP/Lit because its converted shader does not compile"
                        });
                    }

                    if (m.shader == null || m.shader.name == "Hidden/InternalErrorShader")
                    {
                        report.issues.Add(new XRayIssue
                        {
                            severity = "CRITICAL",
                            code = "ERROR_SHADER",
                            objectName = r.name,
                            detail = $"Material '{m.name}' uses InternalErrorShader (magenta!)"
                        });
                        continue;
                    }

                    if (seenShaders.Add(m.shader) && ShaderUtil.ShaderHasError(m.shader))
                    {
                        report.issues.Add(new XRayIssue
                        {
                            severity = "CRITICAL",
                            code = "SHADER_COMPILE_ERROR",
                            objectName = m.shader.name,
                            detail = $"Shader failed to compile in Unity ({ShaderUtil.GetShaderMessageCount(m.shader)} messages)"
                        });
                    }

                    // Check if custom shader uses TEXCOORD1..4 in struct Attributes but the mesh has empty uv2
                    if (mf != null && mf.sharedMesh != null && m.shader.name.StartsWith("Three2Unity/", StringComparison.Ordinal))
                    {
                        string shaderAssetPath = AssetDatabase.GetAssetPath(m.shader);
                        if (!string.IsNullOrEmpty(shaderAssetPath) && File.Exists(shaderAssetPath))
                        {
                            string src = File.ReadAllText(shaderAssetPath);
                            int attrIdx = src.IndexOf("struct Attributes", StringComparison.Ordinal);
                            int attrEnd = attrIdx >= 0 ? src.IndexOf("};", attrIdx, StringComparison.Ordinal) : -1;
                            string attrBlock = (attrIdx >= 0 && attrEnd > attrIdx) ? src.Substring(attrIdx, attrEnd - attrIdx) : "";
                            if (attrBlock.Contains(": TEXCOORD1;") && mf.sharedMesh.uv2.Length == 0)
                            {
                                report.issues.Add(new XRayIssue
                                {
                                    severity = "HIGH",
                                    code = "MISSING_CUSTOM_UV1",
                                    objectName = r.name,
                                    detail = $"Shader '{m.shader.name}' expects TEXCOORD1 custom attribute, but Mesh '{mf.sharedMesh.name}' has empty uv2 (risk of black/exploded geometry!)"
                                });
                            }
                        }
                    }
                }
            }

            var procs = root.GetComponentsInChildren<T2UInstancedProcedural>(true);
            report.instancedProceduralCount = procs.Length;
            foreach (var p in procs)
            {
                if (p.baseMesh == null || p.material == null || p.instanceCount <= 0)
                {
                    report.issues.Add(new XRayIssue
                    {
                        severity = "HIGH",
                        code = "BROKEN_INSTANCED_PROC",
                        objectName = p.name,
                        detail = $"Missing baseMesh/material or 0 instances (count={p.instanceCount})"
                    });
                }
                else if (IsShaderFallback(p.material))
                {
                    report.issues.Add(new XRayIssue
                    {
                        severity = "CRITICAL",
                        code = "SHADER_FALLBACK",
                        objectName = p.name,
                        detail = $"Instanced material '{p.material.name}' uses URP/Lit because its converted shader does not compile"
                    });
                }
                else if (p.material.shader != null && ShaderUtil.ShaderHasError(p.material.shader))
                {
                    report.issues.Add(new XRayIssue
                    {
                        severity = "CRITICAL",
                        code = "INSTANCED_SHADER_ERROR",
                        objectName = p.name,
                        detail = $"Instanced shader '{p.material.shader.name}' has compile errors"
                    });
                }
            }

            report.totalMaterials = seenMats.Count;
            report.totalShaders = seenShaders.Count;
            return report;
        }

        private static bool IsShaderFallback(Material m) =>
            Array.IndexOf(AssetDatabase.GetLabels(m), T2UMapImporter.FallbackLabel) >= 0;

        private static readonly HashSet<string> ReservedDeviceNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "CON", "PRN", "AUX", "NUL",
            "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
            "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"
        };

        private static string SanitizeName(string name)
        {
            if (string.IsNullOrWhiteSpace(name)) return "map";
            var sb = new System.Text.StringBuilder(name.Length);
            foreach (char c in name)
            {
                sb.Append((char.IsLetterOrDigit(c) || c == '.' || c == '_' || c == '-') ? c : '_');
            }
            string clean = sb.ToString().Trim().TrimEnd('.');
            if (string.IsNullOrWhiteSpace(clean) || clean == "." || clean == "..")
                return "map";
            string stem = Path.GetFileNameWithoutExtension(clean);
            if (ReservedDeviceNames.Contains(clean) || ReservedDeviceNames.Contains(stem))
                clean = "_" + clean;
            return clean;
        }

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
    }
}
