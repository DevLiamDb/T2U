/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { auditBundleDeep } from './watchdog.mjs';

const MAX_PNG_DIM = 8192;
const MAX_PNG_COMPRESSED_BYTES = 64 * 1024 * 1024;

export function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isContained(baseDir, candidate) {
  const b = process.platform === 'win32' ? path.resolve(baseDir).toLowerCase() : path.resolve(baseDir);
  const c = process.platform === 'win32' ? path.resolve(candidate).toLowerCase() : path.resolve(candidate);
  const prefix = b.endsWith(path.sep) ? b : b + path.sep;
  return c.startsWith(prefix);
}

/**
 * Pure Node.js PNG decoder (supports 8-bit RGB & RGBA non-interlaced PNGs — 0 external deps).
 * Hardened against malformed chunk lengths and zlib decompression bombs.
 */
export function decodePng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) {
    throw new Error('Invalid or truncated PNG buffer');
  }
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== sig[i]) throw new Error('Invalid PNG signature');
  }
  let pos = 8;
  let width = 0, height = 0, bitDepth = 8, colorType = 2;
  let sawIhdr = false;
  let totalIdatBytes = 0;
  const idatChunks = [];
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    if (len > MAX_PNG_COMPRESSED_BYTES || pos + 12 + len > buf.length) {
      throw new Error(`Malformed or truncated PNG chunk length: ${len}`);
    }
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') {
      if (len < 13) throw new Error('Truncated PNG IHDR chunk');
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) {
        throw new Error('Interlaced PNGs (Adam7) are not supported');
      }
      sawIhdr = true;
    } else if (type === 'IDAT') {
      totalIdatBytes += len;
      if (totalIdatBytes > MAX_PNG_COMPRESSED_BYTES) {
        throw new Error('PNG IDAT payload exceeds safety limit');
      }
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  if (!sawIhdr || width < 1 || height < 1 || width > MAX_PNG_DIM || height > MAX_PNG_DIM) {
    throw new Error(`Invalid PNG dimensions: ${width}x${height} (max ${MAX_PNG_DIM}x${MAX_PNG_DIM})`);
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth}, colorType=${colorType}`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const expectedRawLen = height * (1 + stride);
  const raw = zlib.inflateSync(Buffer.concat(idatChunks), { maxOutputLength: expectedRawLen + 1024 });
  if (raw.length < expectedRawLen) {
    throw new Error(`Truncated PNG pixel stream: ${raw.length} < ${expectedRawLen}`);
  }
  const pixels = new Uint8Array(width * height * 4);
  const prevRow = new Uint8Array(stride);
  const curRow = new Uint8Array(stride);

  function paeth(a, b, c) {
    const p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  }

  let src = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[src++];
    for (let x = 0; x < stride; x++) {
      const val = raw[src++];
      const a = x >= bpp ? curRow[x - bpp] : 0;
      const b = prevRow[x];
      const c = x >= bpp ? prevRow[x - bpp] : 0;
      let out = val;
      if (filter === 1) out = (val + a) & 255;
      else if (filter === 2) out = (val + b) & 255;
      else if (filter === 3) out = (val + ((a + b) >> 1)) & 255;
      else if (filter === 4) out = (val + paeth(a, b, c)) & 255;
      curRow[x] = out;
    }
    prevRow.set(curRow);
    const dstRow = y * width * 4;
    for (let x = 0; x < width; x++) {
      const s = x * bpp;
      const d = dstRow + x * 4;
      pixels[d] = curRow[s];
      pixels[d + 1] = curRow[s + 1];
      pixels[d + 2] = curRow[s + 2];
      pixels[d + 3] = bpp === 4 ? curRow[s + 3] : 255;
    }
  }
  return { width, height, data: pixels };
}

// CRC32 table for pure-Node PNG encoder
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function encodePngRgb(width, height, rgba) {
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 3);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4;
      const d = rowStart + 1 + x * 3;
      raw[d] = rgba[s];
      raw[d + 1] = rgba[s + 1];
      raw[d + 2] = rgba[s + 2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 3 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function isMagenta(r, g, b) {
  return r > 205 && g < 50 && b > 205;
}

/**
 * Compares one Three.js PNG against one Unity PNG and emits a bug heatmap + alarms.
 */
function analyzePair(name, refImg, unityImg) {
  const w = Math.min(refImg.width, unityImg.width);
  const h = Math.min(refImg.height, unityImg.height);
  const totalPixels = w * h;
  const heatmap = new Uint8Array(w * h * 4);

  let magentaPixels = 0;
  let blackoutPixels = 0;
  let strongDiffPixels = 0;
  let sumAbsDiff = 0;
  let refBrightnessSum = 0;
  let unityBrightnessSum = 0;

  // 16x9 regional grid to pinpoint exact bug hotspots on screen
  const COLS = 16, ROWS = 9;
  const cellDiff = new Float64Array(COLS * ROWS);
  const cellBlackout = new Uint32Array(COLS * ROWS);
  const cellMagenta = new Uint32Array(COLS * ROWS);
  const cellCount = new Uint32Array(COLS * ROWS);

  for (let y = 0; y < h; y++) {
    const gy = Math.min(ROWS - 1, Math.floor((y / h) * ROWS));
    for (let x = 0; x < w; x++) {
      const gx = Math.min(COLS - 1, Math.floor((x / w) * COLS));
      const cellIdx = gy * COLS + gx;

      const ri = (y * refImg.width + x) * 4;
      const ui = (y * unityImg.width + x) * 4;
      const hi = (y * w + x) * 4;

      const rr = refImg.data[ri], rg = refImg.data[ri + 1], rb = refImg.data[ri + 2];
      const ur = unityImg.data[ui], ug = unityImg.data[ui + 1], ub = unityImg.data[ui + 2];

      const rLuma = 0.299 * rr + 0.587 * rg + 0.114 * rb;
      const uLuma = 0.299 * ur + 0.587 * ug + 0.114 * ub;
      refBrightnessSum += rLuma;
      unityBrightnessSum += uLuma;

      const dr = Math.abs(rr - ur);
      const dg = Math.abs(rg - ug);
      const db = Math.abs(rb - ub);
      const d = (dr + dg + db) / 3;
      sumAbsDiff += d;
      cellDiff[cellIdx] += d;
      cellCount[cellIdx]++;

      const mag = isMagenta(ur, ug, ub) && !isMagenta(rr, rg, rb);
      const blk = rLuma > 55 && uLuma < 14 && d > 40;

      if (mag) {
        magentaPixels++;
        cellMagenta[cellIdx]++;
        heatmap[hi] = 255; heatmap[hi + 1] = 0; heatmap[hi + 2] = 255; heatmap[hi + 3] = 255;
      } else if (blk) {
        blackoutPixels++;
        cellBlackout[cellIdx]++;
        heatmap[hi] = 255; heatmap[hi + 1] = 220; heatmap[hi + 2] = 0; heatmap[hi + 3] = 255;
      } else if (d > 48) {
        strongDiffPixels++;
        const t = Math.min(1, (d - 48) / 110);
        heatmap[hi] = Math.round(ur * (1 - 0.72 * t) + 255 * 0.72 * t);
        heatmap[hi + 1] = Math.round(ug * (1 - 0.72 * t) + 35 * 0.72 * t);
        heatmap[hi + 2] = Math.round(ub * (1 - 0.72 * t) + 25 * 0.72 * t);
        heatmap[hi + 3] = 255;
      } else {
        // Dimmed grayscale context so bugs pop out unmistakably
        const g = Math.round(uLuma * 0.55);
        heatmap[hi] = g; heatmap[hi + 1] = g; heatmap[hi + 2] = Math.min(255, g + 12); heatmap[hi + 3] = 255;
      }
    }
  }

  const meanDelta = sumAbsDiff / totalPixels;
  const fidelityPct = Math.max(0, Math.min(100, 100 * (1 - meanDelta / 128)));
  const strongDiffPct = (100 * strongDiffPixels) / totalPixels;
  const blackoutPct = (100 * blackoutPixels) / totalPixels;
  const magentaPct = (100 * magentaPixels) / totalPixels;

  // Identify top hotspot regions (grid cells with worst mismatch)
  const hotspots = [];
  for (let gy = 0; gy < ROWS; gy++) {
    for (let gx = 0; gx < COLS; gx++) {
      const idx = gy * COLS + gx;
      const avg = cellDiff[idx] / Math.max(1, cellCount[idx]);
      if (avg > 38 || cellMagenta[idx] > 15 || cellBlackout[idx] > 80) {
        const horiz = gx < 5 ? 'gauche' : gx > 10 ? 'droite' : 'centre';
        const vert = gy < 3 ? 'haut' : gy > 5 ? 'bas' : 'milieu';
        hotspots.push({
          cell: `[${gx},${gy}]`,
          zone: `${vert}-${horiz}`,
          meanDelta: +avg.toFixed(1),
          magentaPx: cellMagenta[idx],
          blackoutPx: cellBlackout[idx],
        });
      }
    }
  }
  hotspots.sort((a, b) => (b.magentaPx * 10 + b.blackoutPx * 2 + b.meanDelta) - (a.magentaPx * 10 + a.blackoutPx * 2 + a.meanDelta));

  const alarms = [];
  if (magentaPixels > 25) {
    alarms.push({ severity: 'CRITICAL', code: 'MAGENTA_SHADER', message: `${magentaPixels} pixels magenta (${magentaPct.toFixed(2)}%) — shader cassé ou matériau manquant` });
  }
  if (blackoutPct > 0.35) {
    alarms.push({ severity: 'HIGH', code: 'BLACKOUT_OBJECT', message: `${blackoutPixels} pixels noirs anormaux (${blackoutPct.toFixed(2)}%) — objet éclairé dans Three.js devenu noir dans Unity` });
  }
  if (strongDiffPct > 12) {
    alarms.push({ severity: 'MEDIUM', code: 'GEOM_OR_COLOR_DIFF', message: `${strongDiffPct.toFixed(1)}% de pixels fortement différents (delta moyen ${meanDelta.toFixed(1)}/255)` });
  } else if (strongDiffPct > 4) {
    alarms.push({ severity: 'LOW', code: 'MINOR_VISUAL_DIFF', message: `${strongDiffPct.toFixed(1)}% de pixels différents (zones localisées)` });
  }

  return {
    name,
    width: w,
    height: h,
    fidelityPct: +fidelityPct.toFixed(1),
    meanDelta: +meanDelta.toFixed(1),
    magentaPixels,
    magentaPct: +magentaPct.toFixed(3),
    blackoutPixels,
    blackoutPct: +blackoutPct.toFixed(2),
    strongDiffPct: +strongDiffPct.toFixed(2),
    brightnessDelta: +((unityBrightnessSum - refBrightnessSum) / totalPixels).toFixed(1),
    alarms,
    topHotspots: hotspots.slice(0, 5),
    heatmapBuf: encodePngRgb(w, h, heatmap),
  };
}

/**
 * Structural X-Ray audit of the exported .t2u bundle (checks 100% of meshes, shaders, textures, attrs).
 */
export async function auditBundleXRay(bundleDir, { useFxc = false, useDxc = false, repoRoot = null } = {}) {
  const issues = [];
  if (!bundleDir || !fsSync.existsSync(path.join(bundleDir, 'manifest.json'))) {
    return { audited: false, issues };
  }
  const manifest = JSON.parse(await fs.readFile(path.join(bundleDir, 'manifest.json'), 'utf8'));

  const realBundleRoot = fsSync.realpathSync(path.resolve(bundleDir));

  // 1. Check .attrs.bin byte-size integrity (with strict containment + symlink realpath guard inside bundleDir)
  for (const ma of manifest.meshAttributes || []) {
    if (typeof ma.file !== 'string' || ma.file.includes(':') || ma.file.includes('\0') || path.isAbsolute(ma.file)) {
      issues.push({ severity: 'CRITICAL', code: 'UNSAFE_ATTR_PATH', target: String(ma.meshName || ''), detail: `Chemin attribut refusé: ${String(ma.file)}` });
      continue;
    }
    const fp = path.resolve(realBundleRoot, ma.file);
    if (!isContained(realBundleRoot, fp)) {
      issues.push({ severity: 'CRITICAL', code: 'UNSAFE_ATTR_PATH', target: String(ma.meshName || ''), detail: `Path traversal refusé: ${ma.file}` });
      continue;
    }
    const exp = ma.vertexCount * (ma.channels?.length || 0) * 16;
    if (!fsSync.existsSync(fp)) {
      issues.push({ severity: 'CRITICAL', code: 'MISSING_ATTR_BIN', target: ma.meshName, detail: `Fichier manquant: ${ma.file}` });
    } else {
      const realFp = fsSync.realpathSync(fp);
      if (!isContained(realBundleRoot, realFp)) {
        issues.push({ severity: 'CRITICAL', code: 'UNSAFE_ATTR_PATH', target: String(ma.meshName || ''), detail: `Symlink hors du bundle refusé: ${ma.file}` });
        continue;
      }
      const sz = fsSync.statSync(realFp).size;
      if (sz !== exp) {
        issues.push({ severity: 'CRITICAL', code: 'ATTR_BIN_COLLISION', target: ma.meshName, detail: `${ma.file}: ${sz} o != ${exp} o attendus` });
      }
    }
  }

  // 2. Check textures with null file (failed extraction)
  for (const t of manifest.textures || []) {
    if (!t.file) {
      issues.push({ severity: 'HIGH', code: 'NULL_TEXTURE', target: t.name || t.id, detail: `Texture non extraite (${t.sourceType})` });
    }
  }

  // 3. Deep Watchdog binary + schema + HLSL audit (+ optional real Microsoft fxc.exe & dxc.exe)
  const deep = await auditBundleDeep(bundleDir, { repoRoot, useFxc, useDxc });
  const seenKey = new Set(issues.map((i) => `${i.code}|${i.target}`));
  for (const iss of deep.issues) {
    // Avoid duplicating missing/unsafe meshAttributes already flagged in step 1
    if ((iss.code === 'MISSING_BIN_FILE' || iss.code === 'UNSAFE_BUNDLE_PATH') && issues.some((x) => (x.code === 'MISSING_ATTR_BIN' || x.code === 'UNSAFE_ATTR_PATH') && x.detail.includes(iss.target))) {
      continue;
    }
    const k = `${iss.code}|${iss.target}`;
    if (!seenKey.has(k)) {
      seenKey.add(k);
      issues.push(iss);
    }
  }
  const shaderDir = path.join(bundleDir, 'unity-shaders');

  return {
    audited: true,
    stats: manifest.stats,
    shaderCount: (manifest.shaders || []).length,
    uniqueShaderFiles: fsSync.existsSync(shaderDir) ? (await fs.readdir(shaderDir)).filter((f) => f.endsWith('.shader')).length : 0,
    issues,
  };
}

export function generateHtmlReport(mapName, results, bundleXRay, unityXRay) {
  const safeMapName = escapeHtml(mapName);
  const avgFidelity = results.length
    ? (results.reduce((s, r) => s + r.fidelityPct, 0) / results.length).toFixed(1)
    : '0.0';
  const totalMagenta = results.reduce((s, r) => s + r.magentaPixels, 0);
  const totalBlackout = results.reduce((s, r) => s + r.blackoutPixels, 0);

  const cards = results.map((r) => {
    const safeName = escapeHtml(r.name);
    const safeImgSrc = encodeURIComponent(String(r.name || ''));
    const badgeColor = r.alarms.some((a) => a.severity === 'CRITICAL')
      ? '#ff2e63'
      : r.alarms.some((a) => a.severity === 'HIGH')
      ? '#ff9f1c'
      : r.alarms.some((a) => a.severity === 'MEDIUM')
      ? '#f4d35e'
      : '#2ec4b6';
    const alarmHtml = r.alarms.length
      ? r.alarms.map((a) => {
          const sevClass = ['critical', 'high', 'medium', 'low'].includes(String(a.severity).toLowerCase())
            ? String(a.severity).toLowerCase()
            : 'low';
          return `<div class="alarm ${sevClass}">[${escapeHtml(a.severity)}] ${escapeHtml(a.code)}: ${escapeHtml(a.message)}</div>`;
        }).join('')
      : '<div class="alarm ok">✅ Aucun bug critique détecté</div>';
    const hotspotHtml = r.topHotspots.length
      ? `<div class="hotspots">Zones chaudes: ${r.topHotspots.map((h) => `${escapeHtml(h.zone)} (Δ=${Number(h.meanDelta)}${h.magentaPx ? `, mag=${Number(h.magentaPx)}` : ''}${h.blackoutPx ? `, noir=${Number(h.blackoutPx)}` : ''})`).join(' · ')}</div>`
      : '';
    return `
      <section class="card">
        <div class="card-head">
          <h2>${safeName}</h2>
          <span class="badge" style="background:${badgeColor}">Fidélité ${Number(r.fidelityPct)}% · Δ ${Number(r.meanDelta)}</span>
        </div>
        ${alarmHtml}
        ${hotspotHtml}
        <div class="grid3">
          <figure><img src="threejs/${safeImgSrc}" /><figcaption>Three.js (Original)</figcaption></figure>
          <figure><img src="unity/${safeImgSrc}" /><figcaption>Unity 6 URP (T2U)</figcaption></figure>
          <figure><img src="heatmaps/${safeImgSrc}" /><figcaption>Heatmap Bugs (Violet=Magenta, Jaune=Noir, Rouge=Diff)</figcaption></figure>
        </div>
      </section>`;
  }).join('\n');

  return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none';" />
<title>T2U Auto-Scan Report — ${safeMapName}</title>
<style>
  body { font-family: system-ui, sans-serif; background: #0e1320; color: #e8eefc; margin: 0; padding: 24px; }
  h1 { margin: 0 0 8px; }
  .summary { display: flex; gap: 16px; flex-wrap: wrap; margin: 16px 0 24px; }
  .kpi { background: #182034; padding: 14px 18px; border-radius: 10px; border: 1px solid #2a3756; }
  .kpi strong { display: block; font-size: 22px; margin-top: 4px; }
  .card { background: #151c2e; border: 1px solid #273350; border-radius: 12px; padding: 16px; margin-bottom: 20px; }
  .card-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
  .card-head h2 { margin: 0; font-size: 18px; }
  .badge { padding: 4px 10px; border-radius: 999px; color: #0b0f18; font-weight: 700; font-size: 13px; }
  .alarm { padding: 6px 10px; border-radius: 6px; margin: 4px 0; font-size: 13px; }
  .alarm.critical { background: #4a1226; border-left: 4px solid #ff2e63; }
  .alarm.high { background: #45290d; border-left: 4px solid #ff9f1c; }
  .alarm.medium { background: #3d3510; border-left: 4px solid #f4d35e; }
  .alarm.low { background: #1a2d40; border-left: 4px solid #4ea8de; }
  .alarm.ok { background: #10352e; border-left: 4px solid #2ec4b6; }
  .hotspots { font-size: 12px; color: #9db0d6; margin: 6px 0 12px; }
  .grid3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
  figure { margin: 0; }
  img { width: 100%; border-radius: 6px; border: 1px solid #2d3a5a; display: block; }
  figcaption { font-size: 12px; color: #9ab0d9; margin-top: 4px; text-align: center; }
</style>
</head>
<body>
  <h1>🚁 T2U Drone Auto-Scan — ${safeMapName}</h1>
  <p style="color:#96a9cf;margin:0">Analyse 100 % déterministe (0 token IA) · ${new Date().toISOString()}</p>
  <div class="summary">
    <div class="kpi">Vues analysées<strong>${results.length}</strong></div>
    <div class="kpi">Fidélité moyenne<strong>${avgFidelity}%</strong></div>
    <div class="kpi">Pixels Magenta<strong>${totalMagenta}</strong></div>
    <div class="kpi">Pixels Noir anormal<strong>${totalBlackout}</strong></div>
    <div class="kpi">Alertes Bundle X-Ray<strong>${bundleXRay.issues?.length ?? 0}</strong></div>
    <div class="kpi">Alertes Unity X-Ray<strong>${unityXRay ? (unityXRay.issues?.length ?? 0) : 'N/A'}</strong></div>
  </div>
  ${cards}
</body>
</html>`;
}

export async function runVisualAutoScan({ mapName, refRoot = 'image-reference', bundleDir = null }) {
  if (typeof mapName !== 'string' || !/^[a-zA-Z0-9._-]+$/.test(mapName) || mapName === '.' || mapName === '..') {
    throw new Error(`Invalid mapName rejected: "${String(mapName)}"`);
  }
  const absRefRoot = path.resolve(refRoot);
  const mapDir = path.resolve(absRefRoot, mapName);
  if (!isContained(absRefRoot, mapDir)) {
    throw new Error(`Path traversal rejected for mapName: "${mapName}"`);
  }
  const threeDir = path.join(mapDir, 'threejs');
  const unityDir = path.join(mapDir, 'unity');
  const heatmapDir = path.join(mapDir, 'heatmaps');
  for (const dir of [threeDir, unityDir]) {
    if (!fsSync.existsSync(dir)) throw new Error(`Nothing to compare for "${mapName}": missing folder ${dir}`);
  }
  await fs.mkdir(heatmapDir, { recursive: true });

  const absDist = path.resolve('dist');
  const resolvedBundle = bundleDir ? path.resolve(bundleDir) : path.resolve(absDist, `${mapName}.t2u`);
  if (!bundleDir && !isContained(absDist, resolvedBundle)) {
    throw new Error(`Path traversal rejected for bundle: "${mapName}"`);
  }
  const bundleXRay = await auditBundleXRay(resolvedBundle);

  const unityXRayPath = path.join(mapDir, 'xray-unity.json');
  let unityXRay = null;
  if (fsSync.existsSync(unityXRayPath)) {
    unityXRay = JSON.parse(await fs.readFile(unityXRayPath, 'utf8'));
  }

  const threeFiles = fsSync.existsSync(threeDir)
    ? (await fs.readdir(threeDir)).filter((f) => f.endsWith('.png')).sort()
    : [];

  const results = [];
  const missingUnityViews = [];
  for (const f of threeFiles) {
    const tp = path.join(threeDir, f);
    const up = path.join(unityDir, f);
    if (!fsSync.existsSync(up)) {
      missingUnityViews.push(f);
      continue;
    }
    const refImg = decodePng(await fs.readFile(tp));
    const unityImg = decodePng(await fs.readFile(up));
    const res = analyzePair(f, refImg, unityImg);
    await fs.writeFile(path.join(heatmapDir, f), res.heatmapBuf);
    const { heatmapBuf, ...serializable } = res;
    results.push(serializable);
  }

  const report = {
    mapName,
    scannedAt: new Date().toISOString(),
    viewsScanned: results.length,
    missingUnityViews,
    avgFidelityPct: results.length
      ? +(results.reduce((s, r) => s + r.fidelityPct, 0) / results.length).toFixed(1)
      : 0,
    totalMagentaPixels: results.reduce((s, r) => s + r.magentaPixels, 0),
    totalBlackoutPixels: results.reduce((s, r) => s + r.blackoutPixels, 0),
    bundleXRay,
    unityXRay,
    views: results,
  };

  const jsonPath = path.join(mapDir, 'scan-report.json');
  const htmlPath = path.join(mapDir, 'scan-report.html');
  await fs.writeFile(jsonPath, JSON.stringify(report, null, 2), 'utf8');
  await fs.writeFile(htmlPath, generateHtmlReport(mapName, results, bundleXRay, unityXRay), 'utf8');

  return { report, jsonPath, htmlPath, heatmapDir };
}
