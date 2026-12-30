/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
/**
 * Generates a clean, compact `ai-handoff.md` file inside the `.t2u` bundle.
 * Any AI (Claude, Gemini, ChatGPT, etc.) can read this file alongside the
 * original Three.js gameplay code to write accurate Unity C# scripts that
 * match every imported object, collider, trigger, prefab, and shader uniform.
 */
function escMd(val, maxLen = 180) {
  const s = String(val ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[`|]/g, '\\$&')
    .trim();
  return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s;
}

export function generateAiHandoff(manifest) {
  const lines = [];

  lines.push('# Three.js → Unity Map Handoff');
  lines.push('');
  lines.push('> Auto-generated deterministically by `three2unity` (0 AI tokens).');
  lines.push('> Give this file + your original JS gameplay logic to any AI (Claude, Gemini, ChatGPT) to write Unity C# scripts matching the exact imported scene.');
  lines.push('');

  const rawEntry = String(manifest.source.entry || '');
  const safeEntry = /^[A-Za-z]:[\\/]|^\\\\/.test(rawEntry) ? rawEntry.split(/[\\/]/).slice(-2).join('/') : rawEntry;

  lines.push('## 1. Scene Overview');
  lines.push(`- **Source**: \`${escMd(safeEntry)}\``);
  lines.push(`- **Three.js version**: \`${escMd(manifest.source.threeVersion)}\``);
  lines.push(`- **Tone Mapping**: \`${escMd(manifest.renderer.toneMapping)}\` (exposure \`${Number(manifest.renderer.toneMappingExposure || 1)}\`)`);
  lines.push(`- **Meshes**: ${manifest.stats.meshCount} static/dynamic meshes, ${manifest.stats.instancedMeshCount} \`InstancedMesh\` groups (${manifest.stats.totalInstanceCount} total instances)`);
  lines.push(`- **Colliders / Hitboxes**: ${manifest.stats.colliderCount}`);
  lines.push(`- **Custom Shaders**: ${manifest.stats.shaderMaterialCount}`);
  lines.push(`- **Lights**: ${manifest.stats.lightCount}`);
  lines.push('');

  if (manifest.gameplayHooks.length > 0) {
    lines.push('## 2. Gameplay Hooks (Spawns, Triggers, Interactables)');
    lines.push('| Name | Role | Unity Path | Position (Three.js) | Collider / Trigger |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const h of manifest.gameplayHooks) {
      const pos = h.position.map((n) => Number(n).toFixed(2)).join(', ');
      const col = h.collider ? `${escMd(h.collider.mode)}${h.collider.isTrigger ? ' (Trigger)' : ''}` : 'none';
      lines.push(`| \`${escMd(h.name)}\` | \`${escMd(h.role)}\` | \`${escMd(h.path)}\` | (${pos}) | ${col} |`);
    }
    lines.push('');
  }

  if (manifest.instancedMeshes.length > 0) {
    lines.push('## 3. Instanced Prefab Groups');
    lines.push('| Prefab Name | Instance Count | Collider | Material |');
    lines.push('| --- | --- | --- | --- |');
    for (const im of manifest.instancedMeshes) {
      const col = im.collider ? escMd(im.collider.mode) : 'none';
      lines.push(`| \`${escMd(im.name)}\` | ${im.count} | \`${col}\` | \`${escMd(im.materialName ?? 'default')}\` |`);
    }
    lines.push('');
  }

  if (manifest.shaders.length > 0) {
    lines.push('## 4. Custom Shaders & Exposed Uniforms');
    for (const sh of manifest.shaders) {
      lines.push(`### \`${escMd(sh.name)}\` (${escMd(sh.type)})`);
      lines.push(`- **Files**: \`${escMd(sh.vertexFile)}\`, \`${escMd(sh.fragmentFile)}\``);
      if (sh.conversionStatus === 'failed' || sh.conversionStatus === 'partial') {
        lines.push(`- **Conversion**: ${sh.conversionStatus}`);
        for (const note of sh.conversionNotes || []) lines.push(`  - ${escMd(note)}`);
      }
      const uniformEntries = Object.entries(sh.uniforms || {});
      if (uniformEntries.length > 0) {
        lines.push('- **Uniforms**:');
        for (const [uName, uInfo] of uniformEntries) {
          const valPreview = typeof uInfo.value === 'object' ? JSON.stringify(uInfo.value) : String(uInfo.value);
          lines.push(`  - \`${escMd(uName)}\` (\`${escMd(uInfo.type)}\`): \`${escMd(valPreview)}\``);
        }
      }
      lines.push('');
    }
  }

  if (manifest.colliders.length > 0) {
    lines.push('## 5. Colliders / Hitboxes Summary');
    lines.push('| Object | Mode | Trigger | Geometry Source |');
    lines.push('| --- | --- | --- | --- |');
    for (const c of manifest.colliders.slice(0, 60)) {
      lines.push(`| \`${escMd(c.name)}\` | \`${escMd(c.mode)}\` | ${c.isTrigger ? 'Yes' : 'No'} | \`${escMd(c.geometryType)}\` |`);
    }
    if (manifest.colliders.length > 60) {
      lines.push(`| *...and ${manifest.colliders.length - 60} more* | | | |`);
    }
    lines.push('');
  }

  if (manifest.warnings?.length > 0) {
    lines.push('## Not kept as it was');
    for (const w of manifest.warnings) lines.push(`- ${escMd(w)}`);
    lines.push('');
  }

  lines.push('## 6. Coordinate & Color Space Parity (`T2UCoords`)');
  lines.push('- Three.js is **Right-Handed (+Y up)**; Unity is **Left-Handed (+Y up)**.');
  lines.push('- `three2unity` follows the official **glTFast** X-mirror convention (`unityX = -threeX`) so visual left/right stays 1:1 with zero mirror effect and valid triangle winding.');
  lines.push('- Meshes, GPU instanced matrices, particle positions, lights, colliders and the Main Camera are **already converted automatically** at import time.');
  lines.push('- Custom shaders keep working in **Three.js space**: their uniforms (`_uSun`, `_uLamp`...), attributes and data textures are **not** converted. A script that writes a world position or direction to one of them must pass it through `T2UCoords.ToThreePosition` / `T2UCoords.ToThreeDirection` first.');
  lines.push('- When porting JS gameplay logic with hardcoded coordinates to C#, always use `Three2Unity.T2UCoords`:');
  lines.push('  - `T2UCoords.ToUnityPosition(x, y, z)` / `T2UCoords.ToUnityDirection(v)`');
  lines.push('  - `T2UCoords.ToUnityRotation(q)` / `T2UCoords.ToUnityCameraRotation(q)`');
  lines.push('  - `T2UCoords.ToUnityColor(r, g, b)` (prevents double-gamma darkening in Linear Color Space projects)');
  lines.push('- Use `T2UMapRegistry` (attached to the imported root GameObject) to reference spawns, triggers, and interactables cleanly in C#.');
  lines.push('');

  return lines.join('\n');
}
