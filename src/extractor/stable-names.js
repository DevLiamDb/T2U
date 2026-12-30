/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */

// Names that say nothing: "Mesh_12", "Object3D", "Material.001", "default"
const EMPTY_NAME = /^(?:mesh|object(?:3d)?|group|scene|node|root|auxscene|default|untitled|unnamed|null|material|(?:shader|rawshader|mesh\w*)material)?[\s_.\-\d]*$/i;

export const saysSomething = (name) => typeof name === 'string' && !EMPTY_NAME.test(name.trim());

/** Animation paths and asset files give these characters another meaning. */
export const cleanLabel = (name) => String(name).replace(/[\\/.:[\]*?"<>|\x00-\x1f]+/g, '_').replace(/^[\s_]+|[\s_]+$/g, '').slice(0, 60);

/**
 * Gives every item its own name, and gives it the name of the last export when that one had the same item:
 * what someone changed in Unity is attached to names.
 * An item is { label, key, shape }: `key` is what makes it this very item, `shape` what stays when it moves.
 */
export function stableNames(items, previous = [], { taken = [], joint = '_' } = {}) {
  const used = new Set([...taken].map((n) => n.toLowerCase()));
  const names = new Array(items.length).fill(null);
  let left = previous.filter((p) => !used.has(p.name.toLowerCase()));

  const pair = (same) => {
    const waiting = new Map();
    for (const p of left) waiting.set(same(p), [...(waiting.get(same(p)) ?? []), p]);
    const gone = new Set();
    items.forEach((item, i) => {
      if (names[i] !== null) return;
      const p = waiting.get(same(item))?.shift();
      if (!p) return;
      names[i] = p.name;
      gone.add(p);
    });
    left = left.filter((p) => !gone.has(p));
  };
  pair((x) => JSON.stringify([x.label, x.shape, x.key]));
  pair((x) => JSON.stringify([x.label, x.shape]));
  // As many as before under this name: they changed, but they are the same ones
  const count = (list) => list.reduce((m, x) => m.set(x.label, (m.get(x.label) ?? 0) + 1), new Map());
  const now = count(items.filter((_, i) => names[i] === null)), then = count(left);
  pair((x) => (now.get(x.label) === then.get(x.label) ? x.label : x));

  const total = count(items);
  for (const n of [...names, ...left.map((p) => p.name)]) if (n !== null) used.add(n.toLowerCase());
  const next = new Map();
  items.forEach((item, i) => {
    if (names[i] !== null) return;
    let name = item.label;
    if (item.own ? used.has(name.toLowerCase()) : used.has(name.toLowerCase()) || total.get(item.label) > 1) {
      let n = next.get(item.label) ?? 1;
      while (used.has(`${item.label}${joint}${n}`.toLowerCase())) n++;
      name = `${item.label}${joint}${n}`;
      next.set(item.label, n + 1);
    }
    used.add(name.toLowerCase());
    names[i] = name;
  });
  return names;
}

/**
 * The page numbers its textures as it meets them. Gives each one the name of what it is for instead, everywhere in the
 * manifest. `contents` holds a hash of each file. Returns the files to rename, and the names for the next export.
 */
export function nameTextures(manifest, contents, previous = []) {
  const uses = new Map();
  const use = (id, name) => { if (typeof id === 'string' && !uses.has(id)) uses.set(id, name); };
  for (const m of manifest.materials ?? []) for (const [slot, id] of Object.entries(m.maps ?? {})) use(id, `${m.name}_${slot}`);
  for (const sh of manifest.shaders ?? []) {
    use(sh.baseMapId, `${sh.materialName}_map`);
    for (const [slot, u] of Object.entries(sh.uniforms ?? {})) use(u?.value, `${sh.materialName}_${slot}`);
  }
  const file = (name) => cleanLabel(name).replace(/[^a-zA-Z0-9_-]+/g, '_') || 'Texture';
  const list = (manifest.textures ?? []).filter((t) => typeof t?.id === 'string' && typeof t.file === 'string');
  const items = list.map((t) => ({
    own: true,
    label: file(saysSomething(t.name) && t.name !== t.id ? t.name : uses.get(t.id) ?? 'Texture'),
    shape: `${t.width}x${t.height} ${t.format}`,
    key: contents.get(t.file) ?? '',
  }));
  const names = stableNames(items, previous);
  const renamed = new Map(), files = [];
  list.forEach((t, i) => {
    const to = t.file.replace(/[^/]+(?=\.[^.]+$)/, names[i]);
    if (to !== t.file) files.push({ from: t.file, to });
    renamed.set(t.id, names[i]);
    t.file = to;
  });
  const walk = (o) => {
    for (const k of Object.keys(o)) {
      if (typeof o[k] === 'string') o[k] = renamed.get(o[k]) ?? o[k];
      else if (o[k] && typeof o[k] === 'object') walk(o[k]);
    }
  };
  for (const part of ['textures', 'environment', 'materials', 'shaders', 'lights', 'renderer', 'mirrors']) if (manifest[part]) walk(manifest[part]);
  return { files, record: items.map(({ label, shape, key }, i) => ({ name: names[i], label, shape, key })) };
}
