/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const TOUR_BUDGET_MS = 45000;

// The functions below run inside the page: each one must stand on its own.

/**
 * Finds the particles that JavaScript moves every frame (flames, smoke, sparks). Unity has no copy of that
 * JavaScript, so they would hang in the air as they were when the page was exported.
 */
async function findEffects() {
  const { scene } = window.__THREE2UNITY__;
  const DYNAMIC = new Set([35048, 35040]);
  const SCENERY = /cloud|fog|mist|haze|sky|star|water|sea|ocean|river|lake|fall|rain|snow|grass|leaf|leaves|foliage|tree/i;
  const shown = (o) => { for (let p = o; p; p = p.parent) if (p.visible === false) return false; return true; };
  const attributes = (o) => [...Object.entries(o.geometry?.attributes ?? {}), ['instanceMatrix', o.instanceMatrix], ['instanceColor', o.instanceColor]].filter(([, a]) => a);
  const buffer = (a) => a.data ?? a;
  const ADDITIVE = 2;
  const CUSTOM = 5;
  const glows = (m) => m.blending === ADDITIVE || (m.blending === CUSTOM && m.blendDst === 201);

  const named = (o) => {
    const names = [...[o.material].flat().map((m) => m?.name), ...attributes(o).map(([k]) => k)];
    for (let p = o; p && p !== scene; p = p.parent) names.push(p.name);
    return names.some((n) => SCENERY.test(n ?? ''));
  };

  const watched = [];
  scene.traverse((o) => {
    if (!(o.isMesh || o.isPoints || o.isSprite) || !shown(o)) return;
    const mats = [o.material].flat().filter(Boolean);
    if (!mats.length || mats.some((m) => m.depthWrite !== false)) return;
    const instanced = Boolean(o.isInstancedMesh || o.geometry?.isInstancedBufferGeometry || o.isPoints);
    // A lone sheet with moving vertices is more often water than fire
    if (!instanced && !mats.every(glows)) return;
    if (named(o)) return;
    watched.push({ o, mats, instanced, writes: 0, counts: new Set(), last: null, look: null, changes: 0 });
  });

  const hiddenAtFirst = window.__T2U_BORN_HIDDEN__?.get(scene);
  const framesBefore = window.__T2U_FRAMES__;

  const buffers = (w) => (w.o.isSprite ? '' : attributes(w.o).map(([, a]) => buffer(a).version).join());
  const look = (w) => `${w.o.matrixWorld.elements.map((v) => v.toFixed(4))},${w.mats.map((m) => m.opacity)}`;
  for (let frame = 0; frame < 24; frame++) {
    for (const w of watched) {
      const now = buffers(w);
      if (w.last !== null && now !== w.last) w.writes++;
      w.last = now;
      if (w.o.isSprite) {
        const l = look(w);
        if (w.look !== null && l !== w.look) w.changes++;
        w.look = l;
      }
      w.counts.add(w.o.count ?? w.o.geometry?.instanceCount);
    }
    await new Promise((r) => { const t = setTimeout(r, 250); requestAnimationFrame(() => { clearTimeout(t); r(); }); });
  }

  const effects = new Map();
  for (const w of watched) {
    const dynamic = attributes(w.o).filter(([, a]) => DYNAMIC.has(buffer(a).usage)).map(([k]) => k);
    if (!(w.o.isSprite ? w.changes >= 2 : dynamic.length || w.writes >= 2)) continue;
    const why = w.o.isSprite
      ? `glowing sprite that changed ${w.changes} times`
      : `${dynamic.length ? `dynamic ${dynamic.join(' ')}` : 'rewritten buffers'}, ${w.writes} writes in 24 frames${w.counts.size > 1 ? ', changing count' : ''}`;
    effects.set(w.o, why);
  }

  // Games draw each spell once while loading, so that it does not stutter later, and hide it on the next frame.
  // When the page then waits for a click, that next frame never comes.
  if (hiddenAtFirst && window.__T2U_FRAMES__ === framesBefore) {
    scene.traverse((o) => {
      if (!(o.isMesh || o.isPoints || o.isSprite) || effects.has(o) || !hiddenAtFirst.has(o) || !shown(o)) return;
      if (o.count === 0 || o.geometry?.instanceCount === 0 || named(o)) return;
      const mats = [o.material].flat().filter(Boolean);
      if (mats.length && mats.every((m) => m.transparent || m.depthWrite === false || m.alphaToCoverage || glows(m))) effects.set(o, 'hidden at first, then left on by a page that stopped');
    });
  }
  window.__T2U_EFFECTS__ = effects;
  return effects.size;
}

/** Picks viewpoints on lanes over the part of the world that holds something, one pass along X and one along Z. */
function planTour() {
  const { scene, camera } = window.__THREE2UNITY__;
  const effects = window.__T2U_EFFECTS__ ?? new Map();
  const shown = (o) => { for (let p = o; p; p = p.parent) if (p.visible === false) return false; return true; };
  scene.updateMatrixWorld(true);
  const solid = [];
  scene.traverse((o) => {
    const pos = o.geometry?.attributes?.position;
    if (!o.isMesh || !pos || o.isBatchedMesh || effects.has(o) || !shown(o)) return;
    if (o.geometry.isInstancedBufferGeometry && !o.isInstancedMesh) return;
    const mats = [o.material].flat().filter(Boolean);
    if (!mats.length || mats.some((m) => m.side === 1 || m.depthWrite === false || m.visible === false)) return;
    solid.push(o);
  });
  if (!solid.length) return null;

  function eachPoint(o, most, visit) {
    const pos = o.geometry.attributes.position;
    const w = o.matrixWorld.elements;
    const copies = o.isInstancedMesh ? Math.min(o.count, 400) : 1;
    const verts = Math.min(pos.count, o.isInstancedMesh ? 24 : most);
    for (let c = 0; c < copies; c++) {
      const at = Math.floor((c * o.count) / copies) * 16;
      const im = o.isInstancedMesh ? o.instanceMatrix.array : null;
      for (let i = 0; i < verts; i++) {
        const v = Math.floor((i * pos.count) / verts);
        let x = pos.getX(v), y = pos.getY(v), z = pos.getZ(v);
        if (im) {
          [x, y, z] = [0, 1, 2].map((r) => im[at + r] * x + im[at + 4 + r] * y + im[at + 8 + r] * z + im[at + 12 + r]);
        }
        const p = [0, 1, 2].map((r) => w[r] * x + w[4 + r] * y + w[8 + r] * z + w[12 + r]);
        if (!p.every(Number.isFinite) || p.some((n) => Math.abs(n) > 5000)) continue;
        visit(p, c);
      }
    }
  }

  // One entry per object, or per copy of an instanced one
  const things = [];
  for (const o of solid) {
    let copy = -1, lo, hi;
    const close = () => { if (copy >= 0) things.push({ lo, hi, size: Math.hypot(hi[0] - lo[0], hi[2] - lo[2]) }); };
    eachPoint(o, 600, (p, c) => {
      if (c !== copy) { close(); copy = c; lo = [...p]; hi = [...p]; }
      for (let r = 0; r < 3; r++) { lo[r] = Math.min(lo[r], p[r]); hi[r] = Math.max(hi[r], p[r]); }
    });
    close();
  }
  if (!things.length) return null;
  // Hills on the horizon and the sea are a backdrop: the world is where the small things are
  const whole = Math.max(...[0, 2].map((r) => Math.max(...things.map((t) => t.hi[r])) - Math.min(...things.map((t) => t.lo[r]))));
  const small = things.filter((t) => t.size < whole / 6);
  const kept = small.length >= 8 ? small : things;
  const spread = { x: [], y: [], z: [] };
  for (const t of kept) ['x', 'y', 'z'].forEach((k, r) => spread[k].push(t.lo[r], t.hi[r]));

  const eye = [12, 13, 14].map((i) => camera?.matrixWorld?.elements[i] ?? 0);
  const range = (list, e) => {
    let s = list.sort((a, b) => a - b);
    // Spare parts and other levels wait far away from the one on show
    for (let pass = 0; pass < 3; pass++) {
      let gap = 0, cut = 0;
      for (let i = 1; i < s.length; i++) if (s[i] - s[i - 1] > gap) { gap = s[i] - s[i - 1]; cut = i; }
      const few = Math.min(cut, s.length - cut);
      if (gap < (s[s.length - 1] - s[0]) * 0.4 || few > s.length * 0.2) break;
      s = few === cut ? s.slice(cut) : s.slice(0, cut);
    }
    const at = (q) => s[Math.floor(q * (s.length - 1))];
    let lo = at(0.03), hi = at(0.97);
    // The player starts where there is something to see
    if (Math.abs(e - (lo + hi) / 2) < (hi - lo) * 1.5) { lo = Math.min(lo, e); hi = Math.max(hi, e); }
    const pad = kept === small ? (hi - lo) * 0.15 : 0;
    lo -= pad;
    hi += pad;
    if (hi - lo < 4) { const m = (lo + hi) / 2; lo = m - 2; hi = m + 2; }
    return [lo, hi];
  };
  const [x0, x1] = range(spread.x, eye[0]);
  const [z0, z1] = range(spread.z, eye[2]);
  const size = Math.max(x1 - x0, z1 - z0);

  // Highest thing in each cell, so that the drone passes over it
  const N = 40;
  const top = new Float64Array(N * N).fill(-Infinity);
  const cell = (v, lo, hi) => Math.max(0, Math.min(N - 1, Math.floor(((v - lo) / (hi - lo)) * N)));
  for (const o of solid) {
    eachPoint(o, 200000, ([x, y, z]) => {
      if (x < x0 || x > x1 || z < z0 || z > z1) return;
      const c = cell(z, z0, z1) * N + cell(x, x0, x1);
      if (y > top[c]) top[c] = y;
    });
  }
  const around = (grid, cx, cz, r) => {
    let m = -Infinity;
    for (let z = Math.max(0, cz - r); z <= Math.min(N - 1, cz + r); z++) for (let x = Math.max(0, cx - r); x <= Math.min(N - 1, cx + r); x++) m = Math.max(m, grid[z * N + x]);
    return m;
  };
  const low = spread.y.sort((a, b) => a - b)[Math.floor(spread.y.length * 0.1)];
  const height = (x, z) => {
    const cx = cell(x, x0, x1), cz = cell(z, z0, z1);
    for (let r = 1; r < N; r++) { const h = around(top, cx, cz, r); if (h > -Infinity) return h; }
    return low;
  };
  // Under a ceiling nearly everywhere: stay in the room, at eye level
  let covered = 0, filled = 0;
  for (const h of top) if (h > -Infinity) { filled++; if (h > eye[1] + 0.3) covered++; }
  const indoor = size < 60 && covered > filled * 0.8;

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const LANES = 5;
  const inset = 0.06;
  const passes = [
    { along: 0, lift: clamp(size * 0.04, 1, 12), pitch: 0.3 },
    { along: 2, lift: clamp(size * 0.12, 2.5, 40), pitch: 0.6 },
  ];
  const box = { 0: [x0 + (x1 - x0) * inset, x1 - (x1 - x0) * inset], 2: [z0 + (z1 - z0) * inset, z1 - (z1 - z0) * inset] };
  const shots = [];
  for (const { along, lift, pitch } of passes) {
    const across = 2 - along;
    const STEPS = 16;
    const lanes = [];
    for (let l = 0; l < LANES; l++) {
      for (let s = 0; s <= STEPS; s++) {
        const p = [0, 0, 0];
        const t = l % 2 ? 1 - s / STEPS : s / STEPS;
        p[along] = box[along][0] + (box[along][1] - box[along][0]) * t;
        p[across] = box[across][0] + ((box[across][1] - box[across][0]) * l) / (LANES - 1);
        p[1] = indoor ? eye[1] : height(p[0], p[2]) + lift;
        lanes.push(p);
      }
    }
    // Climb before an obstacle, not on it
    const raised = lanes.map((_, i) => Math.max(...lanes.slice(Math.max(0, i - 2), i + 3).map((p) => p[1])));
    lanes.forEach((p, i) => {
      const near = raised.slice(Math.max(0, i - 2), i + 3);
      p[1] = Math.max(p[1], near.reduce((a, b) => a + b, 0) / near.length);
    });
    for (let l = 0; l < LANES; l++) {
      for (const s of [3, 10]) {
        const p = lanes[l * (STEPS + 1) + s];
        const look = [...p];
        look[along] += (l % 2 ? -1 : 1) * Math.cos(pitch);
        look[1] -= Math.sin(pitch);
        shots.push({ eye: p, look });
      }
    }
  }
  return { zone: { min: [x0, low, z0], max: [x1, spread.y[Math.floor(spread.y.length * 0.97)], z1] }, indoor, shots };
}

/** Draws the page's own scene, with its own post-processing, from the planned viewpoints. */
async function shootTour({ shots, budgetMs, width }) {
  const hook = window.__THREE2UNITY__;
  const { scene, renderer, camera } = hook;
  if (!renderer?.domElement || !camera?.isPerspectiveCamera) return [];
  const effects = [...(window.__T2U_EFFECTS__?.keys() ?? [])];
  const canvas = renderer.domElement;
  const paper = document.createElement('canvas');
  paper.width = Math.min(width, canvas.width);
  paper.height = Math.round((canvas.height * paper.width) / canvas.width);
  const pen = paper.getContext('2d');
  const started = performance.now();
  const done = [];
  // Pages that only draw when something moves are drawn by hand, once one of them has been waited for
  let idle = false;

  // Skies that follow the camera, and shaders that are told where it is, only know the page's own camera
  const near = (v, eye) => v && Math.hypot(v.x - eye.x, v.y - eye.y, v.z - eye.z) < 0.01;
  function moveWithCamera(cam) {
    const eye = home?.position ?? camera.position;
    const undo = [];
    const seen = new Set();
    scene.traverse((o) => {
      const mats = [o.material].flat().filter(Boolean);
      if (o.isMesh && o.parent === scene && mats.some((m) => m.side === 1) && near(o.position, eye)) {
        const was = o.position.clone();
        o.position.copy(cam.position);
        undo.push(() => o.position.copy(was));
      }
      for (const m of mats) {
        if (seen.has(m)) continue;
        seen.add(m);
        for (const [name, u] of Object.entries(m.uniforms ?? {})) {
          if (!u?.value?.isVector3 || !/cam|eye|view/i.test(name) || !near(u.value, eye)) continue;
          // Often the camera's own vector, which must not move: lend the shader another one
          const was = u.value;
          u.value = cam.position.clone();
          undo.push(() => { u.value = was; });
        }
      }
    });
    return () => { for (const back of undo) back(); };
  }

  // Matrices handed to shaders, light shafts, mirrors: the page works them out from its own camera before it draws.
  // Until the picture is taken that camera says it is where the drone is
  function standIn(cam) {
    const world = camera.matrixWorld.clone(), inverse = camera.matrixWorldInverse.clone();
    const own = ['updateMatrixWorld', 'updateWorldMatrix'].map((k) => [k, Object.getOwnPropertyDescriptor(camera, k)]);
    const place = () => {
      camera.matrixWorld.copy(cam.matrixWorld);
      camera.matrixWorldInverse.copy(cam.matrixWorldInverse);
    };
    for (const [k] of own) camera[k] = place;
    place();
    return () => {
      for (const [k, was] of own) {
        if (was) Object.defineProperty(camera, k, was);
        else delete camera[k];
      }
      camera.matrixWorld.copy(world);
      camera.matrixWorldInverse.copy(inverse);
    };
  }

  // The game moves with the camera's position: it is lent from the drawing of the scene to the end of the frame only,
  // for the passes that come after
  let home = null;
  function lendPlace(cam) {
    if (home || (camera.parent && camera.parent !== scene)) return;
    home = { position: camera.position.clone(), quaternion: camera.quaternion.clone() };
    camera.position.copy(cam.position);
    camera.quaternion.copy(cam.quaternion);
  }
  function takeBack() {
    if (!home) return;
    camera.position.copy(home.position);
    camera.quaternion.copy(home.quaternion);
    home = null;
  }

  const views = [null, ...shots].map((shot, i) => ({ shot, i }));
  // Spread out, so that a page too slow for all of them is still covered end to end
  const order = views.map((_, k) => views[(k * 8) % views.length]);
  for (const { shot, i } of order) {
    if (performance.now() - started > budgetMs) break;
    // No children: whatever the player holds stays with the page's camera
    const cam = new camera.constructor().copy(camera, false);
    cam.matrixAutoUpdate = true;
    if (shot) {
      cam.position.set(...shot.eye);
      cam.up.set(0, 1, 0);
      cam.lookAt(...shot.look);
    } else {
      camera.updateMatrixWorld(true);
      camera.matrixWorld.decompose(cam.position, cam.quaternion, cam.scale);
    }
    cam.updateMatrixWorld(true);
    cam.matrixWorldInverse.copy(cam.matrixWorld);
    // three.js renamed it in r123
    if (cam.matrixWorldInverse.invert) cam.matrixWorldInverse.invert();
    else cam.matrixWorldInverse.getInverse(cam.matrixWorld);
    const giveBack = shot ? standIn(cam) : () => {};

    const png = await new Promise((resolve) => {
      let frames = 0, queued = false, over = false;
      const finish = (v) => { if (over) return; over = true; clearTimeout(timer); window.__T2U_VIEW__ = null; resolve(v); };
      const grab = () => {
        queued = false;
        // The first frame may still show the previous viewpoint in passes that lag one frame behind
        if (over || ++frames < 2) return;
        try {
          pen.fillStyle = window.__T2U_BEHIND__(canvas);
          pen.fillRect(0, 0, paper.width, paper.height);
          pen.drawImage(canvas, 0, 0, paper.width, paper.height);
          finish(paper.toDataURL('image/png').split(',')[1]);
        } catch { finish(null); }
      };
      window.__T2U_VIEW__ = {
        scene,
        camera,
        draw(render) {
          const seen = effects.map((o) => o.visible);
          for (const o of effects) o.visible = false;
          this.drawn = true;
          this.target = renderer.getRenderTarget?.() ?? null;
          const putBack = moveWithCamera(cam);
          if (shot) lendPlace(cam);
          try { return render(scene, cam); } finally {
            putBack();
            effects.forEach((o, k) => { o.visible = seen[k]; });
            // Runs once the page's own frame is over, before the browser clears the canvas
            if (!queued) { queued = true; queueMicrotask(() => { takeBack(); grab(); }); }
          }
        },
      };
      const timer = setTimeout(async () => {
        idle ||= frames === 0;
        // A page whose own drawing throws has no picture to give, but must not hold up the export
        try {
          for (let k = 0; k < 2 && !over; k++) {
            window.__T2U_REPLAY__();
            await null;
            await null;
          }
        } catch { /* no picture */ }
        finish(null);
      }, idle ? 0 : 5000);
    });
    giveBack();
    if (!png) continue;
    const m = cam.projectionMatrix.elements;
    done.push({
      name: `view_${String(i).padStart(2, '0')}.png`,
      position: cam.position.toArray(),
      quaternion: cam.quaternion.toArray(),
      fov: (2 * Math.atan(1 / m[5]) * 180) / Math.PI,
      near: cam.near,
      far: cam.far,
      width: paper.width,
      height: paper.height,
      png,
    });
  }
  return done.sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** Writes `tour/tour.json` and the reference pictures. A page that cannot be toured still exports. */
export async function recordTour(page, absOut, writeInside) {
  const found = await page.evaluate(findEffects).catch((e) => { console.warn(`[three2unity] Effects not looked for: ${e.message}`); return 0; });
  await fs.rm(path.join(absOut, 'tour'), { recursive: true, force: true });
  try {
    const plan = await page.evaluate(planTour);
    if (!plan) return { effects: found, views: 0 };
    const views = await page.evaluate(shootTour, { shots: plan.shots, budgetMs: TOUR_BUDGET_MS, width: 960 });
    // Back to the page's own view before anything else looks at it
    await page.evaluate(async () => {
      const before = window.__T2U_FRAMES__;
      await new Promise((r) => setTimeout(r, 300));
      if (window.__T2U_FRAMES__ === before) window.__T2U_REPLAY__();
    }).catch(() => {});
    for (const v of views) {
      await writeInside(absOut, `tour/${v.name}`, Buffer.from(v.png, 'base64'), new Set(['.png']));
      delete v.png;
    }
    const tour = { zone: plan.zone, indoor: plan.indoor, views };
    await writeInside(absOut, 'tour/tour.json', JSON.stringify(tour, null, 1), new Set(['.json']), 'utf8');
    return { effects: found, views: views.length, planned: plan.shots.length + 1 };
  } catch (e) {
    console.warn(`[three2unity] No reference pictures for the Unity drone: ${e.message}`);
    return { effects: found, views: 0 };
  }
}
