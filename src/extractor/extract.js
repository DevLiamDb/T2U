/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { findPage, pageForScript } from './find-page.js';
import { startStaticServer } from './static-server.js';
import { recordTour } from './page-tour.js';
import { nameTextures } from './stable-names.js';
import { normalizeManifest, T2U_GENERATOR } from '../schema/manifest.js';
import { generateAiHandoff } from '../handoff/generate-handoff.js';
import { compileThreeShaderToURP } from '../shaders/compile-urp.js';
import { validateHlslStructure, compileShaderWithFxc, findLocalFxc } from '../qa/watchdog.mjs';

const __extractDir = path.dirname(fileURLToPath(import.meta.url));
const THREE_LIBS_ROOT = path.resolve(__extractDir, '..', '..', 'node_modules', 'three', 'examples', 'jsm', 'libs');

// ZD #49: Local bundled decoders so Draco/KTX2/Drei scenes stay 100% offline with zero CDN traffic
const LOCAL_DECODER_MAP = new Map([
  ['draco_wasm_wrapper.js', { file: path.join(THREE_LIBS_ROOT, 'draco', 'gltf', 'draco_wasm_wrapper.js'), mime: 'application/javascript; charset=utf-8' }],
  ['draco_decoder.wasm', { file: path.join(THREE_LIBS_ROOT, 'draco', 'gltf', 'draco_decoder.wasm'), mime: 'application/wasm' }],
  ['draco_decoder.js', { file: path.join(THREE_LIBS_ROOT, 'draco', 'gltf', 'draco_decoder.js'), mime: 'application/javascript; charset=utf-8' }],
  ['basis_transcoder.js', { file: path.join(THREE_LIBS_ROOT, 'basis', 'basis_transcoder.js'), mime: 'application/javascript; charset=utf-8' }],
  ['basis_transcoder.wasm', { file: path.join(THREE_LIBS_ROOT, 'basis', 'basis_transcoder.wasm'), mime: 'application/wasm' }],
]);

const CANDIDATE_BROWSERS = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

const MAX_FILES = 50000;
const MAX_FILE_BYTES = 2 ** 31;
const MAX_TOTAL_BYTES = 2 ** 33;

const WINDOWS_RESERVED_NAMES = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i;

function isInsideDir(baseDir, candidatePath) {
  const b = process.platform === 'win32' ? baseDir.toLowerCase() : baseDir;
  const c = process.platform === 'win32' ? candidatePath.toLowerCase() : candidatePath;
  const prefix = b.endsWith(path.sep) ? b : b + path.sep;
  return c.startsWith(prefix);
}

/**
 * Refuses dangerous output targets (filesystem root, home dir, or current working directory)
 * to prevent accidental file overwrite or recursive cleanup of `unity-shaders/`.
 */
export function assertSafeOutDir(absOut) {
  const resolved = path.resolve(absOut);
  const parsed = path.parse(resolved);
  const home = path.resolve(os.homedir());
  const cwd = path.resolve(process.cwd());
  const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const holds = (inner) => norm(resolved) === norm(inner) || isInsideDir(resolved, inner);
  if (norm(resolved) === norm(parsed.root) || holds(home) || holds(cwd)) {
    throw new Error(`Refusing unsafe output directory: "${resolved}". Choose a dedicated .t2u subfolder.`);
  }
  return resolved;
}

const BUNDLE_FOLDERS = ['textures', 'prefabs', 'meshes', 'shaders', 'instanced-procedural', 'unity-shaders'];

/** Only an empty folder or an earlier export of the same page may be written over. */
export async function assertOwnBundle(absOut, sourceId = null) {
  const inside = await fs.readdir(absOut).catch((err) => {
    if (err.code === 'ENOENT') return [];
    throw err;
  });
  if (!inside.length) return;
  const old = await fs.readFile(path.join(absOut, 'manifest.json'), 'utf8').then(JSON.parse).catch(() => null);
  if (typeof old?.generator !== 'string' || !old.generator.startsWith(T2U_GENERATOR.split(' ')[0])) {
    throw new Error(`"${absOut}" is not empty and was not made by T2U. Choose another --out, or pass --force to write into it.`);
  }
  if (sourceId && old.source?.id && old.source.id !== sourceId) {
    throw new Error(`"${absOut}" holds the export of another page (${old.source.entry}). Choose another --out, or pass --force to replace it.`);
  }
}

/** What objects and materials were called in the export this one replaces, so they keep their names. */
async function readLastNames(absOut) {
  const old = await fs.readFile(path.join(absOut, 'manifest.json'), 'utf8').then(JSON.parse).catch(() => null);
  const list = (l) => (Array.isArray(l) ? l.filter((n) => typeof n?.name === 'string' && typeof n.label === 'string') : []);
  return { lights: list(old?.names?.lights), objects: list(old?.names?.objects), materials: list(old?.names?.materials), textures: list(old?.names?.textures) };
}

/**
 * Validates that a relative path coming from the untrusted browser context stays strictly
 * inside `absOut` and matches an allowlisted file extension.
 */
export function resolveSafeOutputPath(absOut, relPath, allowedExts) {
  if (typeof relPath !== 'string' || relPath.length === 0 || relPath.length > 260) {
    throw new Error(`Invalid output path from extractor: ${String(relPath)}`);
  }
  if (relPath.includes('\0') || relPath.includes(':')) {
    throw new Error(`Forbidden characters in output path: ${relPath}`);
  }
  const normalized = relPath.replace(/\\/g, '/');
  if (normalized.startsWith('/') || path.isAbsolute(relPath)) {
    throw new Error(`Absolute output path rejected: ${relPath}`);
  }
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || WINDOWS_RESERVED_NAMES.test(seg)) {
      throw new Error(`Unsafe path segment "${seg}" in output path: ${relPath}`);
    }
  }
  const ext = path.extname(normalized).toLowerCase();
  if (allowedExts && !allowedExts.has(ext)) {
    throw new Error(`Disallowed output extension "${ext}" for path: ${relPath}`);
  }
  const baseResolved = path.resolve(absOut);
  const dest = path.resolve(baseResolved, ...segments);
  if (!isInsideDir(baseResolved, dest)) {
    throw new Error(`Path traversal rejected: ${relPath}`);
  }
  return dest;
}

/** What stopped the page from starting, in words that tell what to do. Null when nothing explains it. */
export function whyNoScene(errors, blockedScripts, script = null) {
  if (blockedScripts.length) {
    return `The page loads ${new URL(blockedScripts[0]).host} from the internet, which is off by default. Run the export again with --allow-network.`;
  }
  if (script && errors.length) {
    return `${script} does not start on its own (${errors[0]}). Export the .html page that loads it, or the folder of its project.`;
  }
  if (errors.some((e) => /Failed to resolve module specifier|Expected a JavaScript(?:-or-Wasm)? module script|Cannot use import statement/i.test(e))) {
    return 'This page has to be built first (Vite, Webpack, React...). Give the folder of the project and add --build, or start its server and export its address: three2unity export http://localhost:5173/';
  }
  return null;
}

async function waitForScene(page, reason, seconds = 90) {
  const deadline = Date.now() + seconds * 1000;
  let stuckSince = 0;
  while (Date.now() < deadline) {
    const found = await page
      .waitForFunction(() => Boolean(window.__THREE2UNITY__ && window.__THREE2UNITY__.scene), undefined, { timeout: 1000 })
      .then(() => true, (err) => { if (err.name !== 'TimeoutError') throw err; return false; });
    if (found) return;
    // Some pages do start in spite of an error
    if (reason()) stuckSince ||= Date.now();
    if (stuckSince && Date.now() - stuckSince > 6000) break;
  }
  throw new Error(reason() ?? `No Three.js scene after ${seconds} s. If the page waits for a click, add --click-start; if it has several scenes, see "manual hook" in the README.`);
}

// The hook sees the scene as soon as it is created, but a game behind a loading screen is still building it.
// Wait for the page to draw it, then for downloads to end and the object count to stop moving.
async function waitForFirstFrames(page, warn) {
  const autoHooked = await page.evaluate(() => Boolean(window.__THREE2UNITY__?.__t2uAutoHooked));
  if (!autoHooked) return;
  const drawn = await page
    .waitForFunction(() => window.__T2U_CHANGED_AT__ !== undefined, undefined, { timeout: 60000 })
    .then(() => true, () => false);
  if (!drawn) {
    warn('The page never drew its scene: it is exported as it is, without a camera');
    return;
  }
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
  // A big world draws little for seconds while it still goes to the graphics card. Asked once a frame, so that
  // a page blocked by its own loading does not pass for a quiet one. Games that spawn objects forever never settle.
  await page
    .waitForFunction(() => {
      const last = Math.max(window.__T2U_CHANGED_AT__, window.__T2U_UPLOAD_AT__ ?? 0);
      const quiet = window.__T2U_QUIET__;
      if (quiet?.last !== last) window.__T2U_QUIET__ = { last, frames: 0 };
      else quiet.frames++;
      const calm = window.__T2U_UPLOADS__ > 400 ? 2000 : 800;
      return performance.now() - last > calm && window.__T2U_QUIET__.frames > 15;
    }, undefined, { timeout: 45000 })
    .catch(() => warn('The scene was still changing after 45 s: it is exported as it is, and objects that load late may be missing'));
}

/**
 * Writes `data` safely inside `absOut` after verifying lexical containment, extension allowlist,
 * and post-mkdir `realpath` confinement (blocks symlinks escaping `absOut`).
 */
export async function safeWriteInside(absOut, relPath, data, allowedExts, encoding) {
  const dest = resolveSafeOutputPath(absOut, relPath, allowedExts);
  const parentDir = path.dirname(dest);
  await fs.mkdir(parentDir, { recursive: true });
  const realOut = await fs.realpath(absOut);
  const realParent = await fs.realpath(parentDir);
  if (realParent !== realOut && !isInsideDir(realOut, realParent)) {
    throw new Error(`Symlink escape rejected for output path: ${relPath}`);
  }
  // Reject overwriting a pre-existing symlink at the target path
  try {
    const lst = await fs.lstat(dest);
    if (lst.isSymbolicLink()) {
      throw new Error(`Refusing to write through symbolic link: ${relPath}`);
    }
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  if (encoding) {
    await fs.writeFile(dest, data, encoding);
  } else {
    await fs.writeFile(dest, data);
  }
  return dest;
}

export async function detectBrowserExecutable(explicitPath) {
  if (explicitPath) return explicitPath;
  for (const candidate of CANDIDATE_BROWSERS) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // keep searching
    }
  }
  return undefined;
}

// Windows draws without a card up to eight times faster than the browser's own SwiftShader (measured on two cores)
const SOFTWARE_WEBGL = [
  ...(process.platform === 'win32' ? [['--use-angle=d3d11-warp', '--ignore-gpu-blocklist']] : []),
  ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
];

/** What draws WebGL in this browser, or null when it refuses to. */
async function webglRenderer(browser) {
  const page = await browser.newPage();
  try {
    return await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
      if (!gl) return null;
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    });
  } finally {
    await page.close();
  }
}

/** Opens the browser, drawing with the processor on a machine without a usable graphics card. `launch` takes extra arguments. */
export async function openWithWebGl(launch, warn, required = true) {
  let software = false;
  let browser = await launch([]);
  try {
    let renderer = await webglRenderer(browser);
    for (const args of SOFTWARE_WEBGL) {
      if (renderer) break;
      await browser.close();
      browser = await launch(args);
      renderer = await webglRenderer(browser);
    }
    if (!renderer) {
      const message = 'This browser cannot draw 3D (WebGL) here, even without a graphics card: update it, or pass another one with --browser-path';
      if (required) throw new Error(message);
      warn(message);
    } else if (/SwiftShader|llvmpipe|softpipe|Basic Render/i.test(renderer)) {
      software = true;
      warn('No usable graphics card found: the page is drawn by the processor. The export is slower, and a heavy page may lower its own quality or not finish loading');
    }
    return { browser, software };
  } catch (err) {
    await browser.close();
    throw err;
  }
}

/** failed: Unity cannot compile it. partial: something was dropped. unchecked: no FXC on this machine. */
function judgeConversion(compiled, fxcPath) {
  const errors = validateHlslStructure(compiled.hlslSource, compiled.unityShaderFile);
  if (fxcPath) errors.push(...compileShaderWithFxc(compiled.hlslSource, compiled.unityShaderFile, fxcPath).issues);
  const blocking = errors.filter((e) => e.severity === 'CRITICAL');
  const notes = [...new Set([...blocking, ...compiled.diagnostics]
    .map((e) => `${e.code}: ${String(e.detail).replace(/(?:[A-Za-z]:)?[^\s|]*[\\/](?=pass_\d+\.hlsl)/g, '')}`))];
  const timedOut = errors.some((e) => e.code.endsWith('_TIMEOUT'));
  let status = fxcPath && !timedOut ? 'ok' : 'unchecked';
  if (compiled.diagnostics.some((d) => d.severity === 'WARNING')) status = 'partial';
  if (blocking.length) status = 'failed';
  return { status, notes };
}

function summarizeConversion(shaders, compilerRan) {
  const pick = (status) => shaders.filter((s) => s.conversionStatus === status).map((s) => ({ material: s.materialName, notes: s.conversionNotes }));
  return { total: shaders.length, compilerRan, failed: pick('failed'), partial: pick('partial'), unchecked: compilerRan ? pick('unchecked') : [] };
}

/** The address of a page that its own server must send, or null for a file. Only this machine, unless the network is allowed. */
export function parseEntryUrl(entry, allowNetwork = false) {
  if (!/^https?:\/\//i.test(entry)) return null;
  const url = new URL(entry);
  if (!allowNetwork && !/^(?:localhost|(?:[\w-]+\.)+localhost|127\.0\.0\.1|\[::1\])$/i.test(url.hostname)) {
    throw new Error(`${url.hostname} is not this computer: pass --allow-network to export from it`);
  }
  return url;
}

/**
 * Extracts a Three.js HTML entry into a deterministic `.t2u` bundle directory.
 */
export async function exportThreeToT2U({
  entryPath,
  outDir,
  waitMs = 600,
  query = '',
  browserPath = null,
  allowNetwork = false,
  unsafeWebGpu = false,
  clickStart = false,
  checkShaders = true,
  force = false,
}) {
  const entryUrl = parseEntryUrl(entryPath, allowNetwork);
  const { page: absEntry = null, script = false } = entryUrl ? {} : findPage(entryPath);
  // Next to a page that has a server of its own, ours only sends the probe
  const entryDir = entryUrl ? __extractDir : path.dirname(absEntry);
  const entryFile = entryUrl ? entryUrl.pathname : path.basename(absEntry);
  const scriptPage = script ? { path: '/__t2u-page__.html', html: pageForScript(entryFile, await fs.readFile(absEntry, 'utf8')) } : null;
  const absOut = assertSafeOutDir(path.resolve(outDir));
  if (!force) await assertOwnBundle(absOut);
  const lastNames = await readLastNames(absOut);
  const safeWaitMs = Number.isFinite(Number(waitMs)) ? Math.max(0, Math.min(60000, Math.round(Number(waitMs)))) : 600;

  const server = await startStaticServer(entryDir, 0, { enableT2URoutes: true, sharedWith: entryUrl?.origin, page: scriptPage });
  const allowedOrigins = new Set([new URL(server.baseUrl).origin, entryUrl?.origin]);
  const executablePath = await detectBrowserExecutable(browserPath);

  const warnings = [];
  const warn = (message) => {
    warnings.push(message);
    console.warn(`[three2unity] ${message}`);
  };
  let browser;
  try {
    const launchArgs = ['--use-gl=angle', '--enable-webgl'];
    if (unsafeWebGpu) {
      launchArgs.push('--enable-unsafe-webgpu', '--enable-features=Vulkan,WebGPU', '--ignore-gpu-blocklist');
    }

    // Requests that the filter below never sees (WebSocket, SharedWorker, redirects) go to a proxy that does not exist
    if (!allowNetwork) {
      const own = [...allowedOrigins].filter(Boolean).map((o) => new URL(o).host);
      launchArgs.push('--proxy-server=http://127.0.0.1:9', `--proxy-bypass-list=<-loopback>;${own.join(';')}`, '--force-webrtc-ip-handling-policy=disable_non_proxied_udp');
    }
    let chromiumSandbox = true;
    const launch = async (extraArgs) => {
      const start = () => chromium.launch({ headless: true, executablePath, args: [...launchArgs, ...extraArgs], chromiumSandbox });
      try {
        return await start();
      } catch (err) {
        if (!chromiumSandbox || process.platform !== 'linux' || !/sandbox/i.test(err.message)) throw err;
        warn('This system does not let the browser use its sandbox: only export pages you trust');
        chromiumSandbox = false;
        return start();
      }
    };
    const opened = await openWithWebGl(launch, warn, !unsafeWebGpu);
    browser = opened.browser;

    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      permissions: [],
      acceptDownloads: false,
      serviceWorkers: 'block',
      bypassCSP: Boolean(entryUrl),
    });

    const blockedScripts = [];
    // Strict SSRF / egress firewall: only allow local static server origin + in-memory data/blob URLs,
    // while transparently fulfilling remote Draco/Basis CDN decoder requests from local Three.js libs (ZD #49)!
    if (!allowNetwork) {
      await context.route('**/*', async (route) => {
        const reqUrl = route.request().url();
        if (reqUrl.startsWith('data:') || reqUrl.startsWith('blob:') || reqUrl === 'about:blank') {
          return route.continue();
        }
        try {
          const parsed = new URL(reqUrl);
          if (allowedOrigins.has(parsed.origin)) {
            return route.continue();
          }
          const baseName = path.posix.basename(parsed.pathname);
          const localDecoder = LOCAL_DECODER_MAP.get(baseName);
          if (localDecoder && (parsed.protocol === 'https:' || parsed.protocol === 'http:')) {
            try {
              const body = await fs.readFile(localDecoder.file);
              return route.fulfill({
                status: 200,
                contentType: localDecoder.mime,
                headers: { 'Access-Control-Allow-Origin': '*' },
                body,
              });
            } catch {
              // fall through to abort if local decoder missing
            }
          }
        } catch {
          // fall through to abort
        }
        if (route.request().resourceType() === 'script') blockedScripts.push(reqUrl);
        return route.abort('blockedbyclient');
      });
    }

    if (!allowNetwork) {
      await context.addInitScript(() => {
        for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport']) {
          try { delete window[name]; } catch { /* not in this browser */ }
        }
      });
    }

    if (opened.software) await context.addInitScript(() => { window.__T2U_SLOW__ = true; });
    const page = await context.newPage();
    const consoleErrors = [];
    page.on('pageerror', (err) => {
      consoleErrors.push(err.message);
      console.error('[three2unity:pageerror]', err.message);
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
        console.error('[three2unity:console.error]', msg.text());
      }
    });

    let refused = false;
    page.on('response', (res) => {
      if (refused || entryUrl || res.status() !== 405) return;
      refused = true;
      console.warn(`[three2unity] The page posts to a server of its own (${new URL(res.url()).pathname}). Start that server and export its address instead: three2unity export http://localhost:<port>/`);
    });

    // Zero-Config Auto-Hook: tap Three.js's official built-in `__THREE_DEVTOOLS__` EventTarget
    // so ANY Three.js app (vanilla, Vite, Webpack, Rollup, R3F) exports in one shot without
    // manually adding `window.__THREE2UNITY__`! Explicit user hooks always take priority.
    await page.addInitScript(() => {
      if (window.__T2U_DEVTOOLS_INSTALLED__) return;
      window.__T2U_DEVTOOLS_INSTALLED__ = true;
      const dt = window.__THREE_DEVTOOLS__ || new EventTarget();
      window.__THREE_DEVTOOLS__ = dt;

      // Big games hand their arrays back once they are on the graphics card: keep a copy of each for the export.
      // Bundled apps do not expose their classes, but every buffer passes here as its constructor marks it.
      const kept = new WeakMap();
      window.__T2U_KEPT__ = kept;
      const keepOnUpload = (callback) => function t2uUploaded(...args) {
        const before = this.array;
        const copy = ArrayBuffer.isView(before) ? before.slice() : null;
        const result = callback.apply(this, args);
        if (copy?.length && !(this.array?.length >= copy.length)) kept.set(this, copy);
        return result;
      };
      const own = (o, key, value) => Object.defineProperty(o, key, { value, writable: true, configurable: true, enumerable: true });
      for (const mark of ['isBufferAttribute', 'isInterleavedBuffer']) {
        Object.defineProperty(Object.prototype, mark, {
          configurable: true,
          get: () => undefined,
          set(value) {
            own(this, mark, value);
            let proto = Object.getPrototypeOf(this);
            while (proto && !Object.hasOwn(proto, 'onUpload')) proto = Object.getPrototypeOf(proto);
            if (!proto || proto.onUpload.t2u) return;
            const onUpload = function onUpload(callback) {
              own(this, 'onUploadCallback', keepOnUpload(callback));
              return this;
            };
            onUpload.t2u = true;
            proto.onUpload = onUpload;
          },
        });
      }

      // Clips of a loaded model often live in its mixer only. This field is one no other class has
      window.__T2U_MIXERS__ = [];
      Object.defineProperty(Object.prototype, '_accuIndex', {
        configurable: true,
        get: () => undefined,
        set(value) {
          own(this, '_accuIndex', value);
          window.__T2U_MIXERS__.push(this);
        },
      });

      // What the card holds, for pictures the page has let go of, and when something new was last sent there
      const sizes = new WeakMap();
      window.__T2U_TEXTURE_SIZES__ = sizes;
      window.__T2U_UPLOADS__ = 0;
      const Gl = window.WebGL2RenderingContext?.prototype;
      if (Gl) {
        const after = (name, note) => {
          const plain = Gl[name];
          Gl[name] = function (...args) {
            note(this, args);
            return plain.apply(this, args);
          };
        };
        const upload = () => {
          window.__T2U_UPLOADS__++;
          window.__T2U_UPLOAD_AT__ = performance.now();
        };
        for (const name of ['createBuffer', 'createTexture', 'linkProgram']) after(name, upload);
        const note = (gl, target, format, width, height, depth) => {
          const binding = target === gl.TEXTURE_2D ? gl.TEXTURE_BINDING_2D : target === gl.TEXTURE_3D ? gl.TEXTURE_BINDING_3D : target === gl.TEXTURE_2D_ARRAY ? gl.TEXTURE_BINDING_2D_ARRAY : null;
          const texture = binding && gl.getParameter(binding);
          if (texture) sizes.set(texture, { target, format, width, height, depth });
        };
        after('texStorage2D', (gl, [target, , format, w, h]) => note(gl, target, format, w, h, 1));
        after('texStorage3D', (gl, [target, , format, w, h, d]) => note(gl, target, format, w, h, d));
        after('texImage2D', (gl, a) => {
          const picture = a.length < 9 ? a[a.length - 1] : null;
          if (a[1] === 0) note(gl, a[0], a[2], picture ? picture.width : a[3], picture ? picture.height : a[4], 1);
        });
      }

      // A page that loses its context starts over, in the middle of the export
      window.addEventListener('webglcontextlost', (ev) => {
        window.__T2U_CONTEXT_LOST__ = true;
        if (window.__T2U_EXPORTING__) ev.stopImmediatePropagation();
      }, true);

      // The colours of the page under a canvas, then `over` on top, as the browser mixes them
      window.__T2U_BEHIND__ = (canvas, over, alpha = 1) => {
        const pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const paint = (color) => { pen.fillStyle = color; pen.fillRect(0, 0, 1, 1); };
        const seeThrough = canvas.getContext('webgl2')?.getContextAttributes()?.alpha ?? canvas.getContext('webgl')?.getContextAttributes()?.alpha;
        paint(seeThrough ? '#fff' : '#000');
        const layers = [];
        for (let e = canvas; seeThrough && e; e = e.parentElement) layers.unshift(getComputedStyle(e).backgroundColor);
        layers.forEach(paint);
        if (over) {
          pen.globalAlpha = alpha;
          paint(over);
        }
        const [r, g, b] = pen.getImageData(0, 0, 1, 1).data;
        return `rgb(${r}, ${g}, ${b})`;
      };

      let bestMeshScore = -1;
      let bestArea = 0;
      let lastScore = -1;
      // After a long load the first frame still carries the time the load began: a page that measures from
      // performance.now() then sees time run backwards, and some wait as long again before they draw
      const plainFrame = window.requestAnimationFrame.bind(window);
      let tick = 0, tickAt = -1;
      // Drawn by the processor, a page that never stops leaves no time for the export: it gets a few frames a second,
      // then none while the scene is read
      const slowFrames = new Map();
      let slowIds = 1e9, slowTimer = 0;
      const slowFrame = (callback) => {
        slowFrames.set(++slowIds, callback);
        slowTimer ||= setTimeout(() => plainFrame((now) => {
          slowTimer = 0;
          if (window.__T2U_PAUSED__) return;
          const due = [...slowFrames];
          slowFrames.clear();
          for (const [, run] of due) {
            try { run(now); } catch (err) { reportError(err); }
          }
        }), 150);
        return slowIds;
      };
      const plainCancel = window.cancelAnimationFrame.bind(window);
      window.cancelAnimationFrame = (id) => { if (!slowFrames.delete(id)) plainCancel(id); };
      window.requestAnimationFrame = (callback) => {
        const asked = performance.now();
        return (window.__T2U_SLOW__ ? slowFrame : plainFrame)((now) => {
          if (now !== tickAt) {
            tick++;
            tickAt = now;
          }
          return callback(Math.max(now, asked));
        });
      };
      let passFrames = 0, lastPassTick = -1;

      // First one wins: the page's three.js loads before the copy T2U brings along
      dt.addEventListener('register', (ev) => {
        window.__T2U_PAGE_REVISION__ ||= ev?.detail?.revision;
      });
      const wrappedRenderers = new WeakSet();
      window.__T2U_FRAMES__ = 0;
      window.__T2U_BORN_HIDDEN__ = new WeakMap();
      let frame = null;

      // What each scene kept hidden the first time it was drawn
      function noteHidden(scene) {
        if (window.__T2U_BORN_HIDDEN__.has(scene)) return;
        const hidden = new WeakSet();
        window.__T2U_BORN_HIDDEN__.set(scene, hidden);
        const walk = (o, above) => {
          const off = above || o.visible === false;
          if (off || o.count === 0 || o.geometry?.instanceCount === 0) hidden.add(o);
          for (const c of o.children) walk(c, off);
        };
        walk(scene, false);
      }

      // Every draw of the page's last frame, to play it again on pages that have stopped drawing
      function noteCall(r, scene, camera, clear) {
        if (!frame) {
          frame = [];
          queueMicrotask(() => {
            if (frame.some((c) => c.scene === window.__THREE2UNITY__?.scene)) {
              window.__T2U_FRAMES__++;
              window.__T2U_LAST_FRAME__ = frame;
            }
            frame = null;
          });
        }
        if (frame.length > 200) return;
        const quad = scene?.isMesh ? scene : scene?.children?.length === 1 ? scene.children[0] : null;
        frame.push({ r, scene, camera, clear, quad, material: quad?.material, target: r.getRenderTarget?.() ?? null, autoClear: r.autoClear, toneMapping: r.toneMapping });
      }

      window.__T2U_REPLAY__ = () => {
        const { scene, renderer, camera } = window.__THREE2UNITY__;
        const calls = window.__T2U_LAST_FRAME__ ?? [{ r: renderer, scene, camera, target: null, autoClear: renderer.autoClear, toneMapping: renderer.toneMapping }];
        for (const c of calls) {
          const { autoClear, toneMapping } = c.r;
          const material = c.quad?.material;
          c.r.setRenderTarget(c.target);
          if (c.clear) {
            c.r.clear(...c.clear);
            continue;
          }
          Object.assign(c.r, { autoClear: c.autoClear, toneMapping: c.toneMapping });
          if (c.quad) c.quad.material = c.material;
          try {
            c.r.render(c.scene, c.camera);
          } finally {
            if (c.quad) c.quad.material = material;
            Object.assign(c.r, { autoClear, toneMapping });
          }
        }
        renderer.setRenderTarget(null);
      };

      function scoreScene(sc) {
        if (!sc || !sc.isScene) return -1;
        let count = 0;
        const stack = [sc];
        while (stack.length > 0 && count < 2000) {
          const cur = stack.pop();
          if (cur.isMesh || cur.isPoints || cur.isLine || cur.isSprite || cur.isLight) count++;
          if (cur.children && cur.children.length) {
            for (let i = 0; i < cur.children.length; i++) stack.push(cur.children[i]);
          }
        }
        return count;
      }

      // Bloom runs as fullscreen passes, never as a scene: spot them by their uniforms so Unity
      // only adds bloom to scenes that had it (UnrealBloomPass and pmndrs/postprocessing)
      function sniffBloom(target, camera, r) {
        const quad = target?.isMesh ? target : target?.children?.length === 1 ? target.children[0] : null;
        const u = quad?.material?.uniforms;
        if (!u) return;
        if (!r.getRenderTarget?.()) window.__T2U_FINAL_PASS__ = { object: target, quad, camera };
        // GammaCorrectionShader, OutputPass and the like: the picture is encoded after the scene
        if (/LinearTosRGB|LinearToGamma|sRGBTransferOETF|linearToOutputTexel|colorspace_fragment|encodings_fragment/.test(quad.material.fragmentShader)) window.__T2U_ENCODED__ = true;
        // pmndrs merges effects into one material and prefixes their uniforms: e0Map, e0Intensity
        const pmndrs = Object.keys(u).find((k) => /^e\d+Intensity$/.test(k) && u[k.replace('Intensity', 'Map')]);
        const found = {};
        if (quad.material.name === 'LuminanceMaterial' && u.threshold) window.__T2U_LUMINANCE__ = Number(u.threshold.value);
        if (pmndrs) {
          found.bloomStrength = Number(u[pmndrs].value);
          found.bloomThreshold = window.__T2U_LUMINANCE__ ?? 1;
        }
        if (u.luminosityThreshold) found.bloomThreshold = Number(u.luminosityThreshold.value);
        if (u.bloomStrength) found.bloomStrength = Number(u.bloomStrength.value);
        if (u.bloomRadius) found.bloomRadius = Number(u.bloomRadius.value);
        if (Object.keys(found).length === 0) return;
        window.__T2U_BLOOM__ = { bloomEnabled: true, bloomStrength: 1, bloomRadius: 0.5, ...window.__T2U_BLOOM__, ...found };
      }

      function attachRenderer(r) {
        if (!r || typeof r.render !== 'function' || wrappedRenderers.has(r)) return;
        wrappedRenderers.add(r);
        const origRender = r.render.bind(r);
        const origClear = r.clear.bind(r);
        let drawing = false, outerEye = null;
        r.clear = (...args) => {
          // three.js clears from inside render() too
          if (!drawing && !window.__T2U_VIEW__) noteCall(r, null, null, args);
          return origClear(...args);
        };
        // The world drawn into a picture from another place: a mirror when that place is the reflected eye
        const noteMirror = (scene, camera) => {
          const target = r.getRenderTarget?.();
          const eye = window.__T2U_MIRROR_EYE__ ?? outerEye ?? window.__THREE2UNITY__?.camera;
          if (!target?.texture || !camera?.isPerspectiveCamera || !eye?.isPerspectiveCamera || camera === eye || scene !== window.__THREE2UNITY__?.scene) return;
          (window.__T2U_MIRRORS__ ??= new Map()).set(target.texture, { camera, eye: eye.matrixWorld.clone(), width: target.width, height: target.height });
        };
        r.render = function t2uAutoHookRender(scene, camera) {
          if (!window.__T2U_VIEW__) noteMirror(scene, camera);
          if (window.__T2U_FROZEN__) return undefined;
          try {
            sniffBloom(scene, camera, r);
            // Cube faces (CubeCamera, PMREMGenerator.fromScene) are not the user's view, and an environment room
            // can hold more meshes than the scene it lights
            const cubeFace = camera?.isPerspectiveCamera && Math.abs(camera.fov) === 90 && camera.aspect === 1 && r.getRenderTarget?.();
            // A mirror draws the scene again while the scene is being drawn
            const inner = drawing || window.__T2U_VIEW__;
            if (scene && scene.isScene && camera && camera.isCamera && !cubeFace && !inner) {
              const manual = window.__THREE2UNITY__ && !window.__THREE2UNITY__.__t2uAutoHooked;
              const score = scoreScene(scene);
              const target = r.getRenderTarget?.();
              // Minimaps draw the same scene from other cameras, but smaller
              const area = target ? target.width * target.height : r.domElement.width * r.domElement.height;
              if (score > bestMeshScore || (score === bestMeshScore && area >= bestArea)) {
                bestMeshScore = score;
                bestArea = area;
                // With an EffectComposer the scene goes to a linear target and is tone mapped afterwards
                window.__T2U_OFFSCREEN__ = Boolean(target);
                window.__T2U_SCENE_TARGET__ = target;
                if (!manual) {
                  window.__THREE2UNITY__ = {
                    scene,
                    renderer: r,
                    camera,
                    THREE: window.THREE || null,
                    __t2uAutoHooked: true,
                  };
                }
              }
              noteHidden(scene);
              // Only the main scene: a page that also draws a HUD or a fullscreen pass would never look settled
              if (scene === window.__THREE2UNITY__?.scene && score !== lastScore) {
                lastScore = score;
                // Textures made on the card at start are drawn like a scene: one square, a few times, never on screen
                const isPass = target && camera.isOrthographicCamera && scene.children.length === 1 && scene.children[0].isMesh;
                if (isPass && tick !== lastPassTick) {
                  passFrames++;
                  lastPassTick = tick;
                }
                if (!isPass || passFrames > 10) window.__T2U_CHANGED_AT__ = performance.now();
                else lastScore = -1;
              }
            }
          } catch {
            // Never interfere with the target app's render loop
          }
          const view = window.__T2U_VIEW__;
          // What is drawn over the world afterwards (held object, minimap) is not part of it
          if (view?.drawn && scene?.isScene && scene !== view.scene && scene.children.length > 1 && (r.getRenderTarget?.() ?? null) === view.target) return undefined;
          if (view && scene === view.scene && camera === view.camera) return view.draw(origRender);
          if (!view && !drawing) noteCall(r, scene, camera);
          const outer = drawing, eye = outerEye;
          drawing = true;
          outerEye = camera;
          try {
            return origRender(scene, camera);
          } finally {
            drawing = outer;
            outerEye = eye;
          }
        };
      }

      dt.addEventListener('observe', (ev) => {
        const obj = ev && ev.detail;
        if (!obj) return;
        if (typeof obj.render === 'function' && obj.domElement) {
          attachRenderer(obj);
        } else if (obj.isScene && !window.__THREE2UNITY__) {
          window.__THREE2UNITY__ = {
            scene: obj,
            renderer: null,
            camera: null,
            THREE: window.THREE || null,
            __t2uAutoHooked: true,
          };
        }
      });
    });

    const qs = query ? (query.startsWith('?') ? query : `?${query}`) : '';
    const targetUrl = entryUrl ? `${entryUrl.origin}${entryUrl.pathname}${qs || entryUrl.search}` : `${server.baseUrl}${scriptPage?.path ?? `/${encodeURIComponent(entryFile)}`}${qs}`;
    // A page that builds its world in its main script fires DOMContentLoaded only once the world is built
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 180000 });
    await waitForScene(page, () => whyNoScene(consoleErrors, blockedScripts, script ? entryFile : null), script ? 30 : 90);
    await waitForFirstFrames(page, warn);
    if (clickStart) {
      await page.waitForTimeout(Math.max(2500, Math.min(7000, Math.round(safeWaitMs * 0.55))));
      await page.mouse.move(640, 360, { steps: 4 });
      await page.waitForTimeout(180);
      await page.mouse.click(640, 360);
      await page.keyboard.press('Enter').catch(() => {});
      await page.waitForTimeout(Math.max(4500, Math.round(safeWaitMs * 0.6)));
    } else {
      await page.waitForTimeout(safeWaitMs);
    }

    // Capture a non-fatal visual reference screenshot from Three.js before exporting
    // Heavy continuous-rAF WebGL2 apps (e.g. 27k rain streaks) can stall Chromium compositor stability,
    // so use a bounded timeout + animations:'disabled' and fall back to canvas.toDataURL() rather than aborting export!
    await fs.mkdir(absOut, { recursive: true });
    const PNG_EXTS = new Set(['.png']);
    // Menus and HUDs are not part of the scene
    await page.evaluate(() => {
      const canvas = window.__THREE2UNITY__?.renderer?.domElement ?? document.querySelector('canvas');
      if (!canvas?.isConnected) return;
      for (const el of document.body.querySelectorAll('*')) {
        if (el !== canvas && !el.contains(canvas)) el.style.setProperty('visibility', 'hidden', 'important');
      }
    }).catch(() => {});
    await page.evaluate(() => {
      window.__T2U_EXPORTING__ = true;
      const kept = window.__T2U_KEPT__;
      const refill = (a) => {
        const buffer = a?.isInterleavedBufferAttribute ? a.data : a;
        if (buffer && !buffer.array?.length && kept.has(buffer)) buffer.array = kept.get(buffer);
      };
      window.__T2U_REFILL__ = () => window.__THREE2UNITY__?.scene?.traverse((o) => {
        if (!o.geometry?.attributes) return;
        for (const a of [o.geometry.index, ...Object.values(o.geometry.attributes)]) refill(a);
      });
      window.__T2U_REFILL__();
    }).catch(() => {});
    const title = entryUrl ? await page.title().catch(() => '') : '';
    const sourceId = crypto.createHash('sha1').update(`${entryUrl ? entryUrl.origin + entryUrl.pathname : absEntry}|${title}`).digest('hex').slice(0, 12);
    if (!force) await assertOwnBundle(absOut, sourceId);
    const tour = await recordTour(page, absOut, safeWriteInside);
    try {
      const shotBuf = await page.screenshot({ timeout: 8000, animations: 'disabled' });
      await safeWriteInside(absOut, 'preview-threejs.png', shotBuf, PNG_EXTS);
    } catch {
      try {
        const dataUrl = await page.evaluate(() => {
          const c = document.querySelector('canvas');
          if (!c) return null;
          try { return c.toDataURL('image/png'); } catch { return null; }
        });
        if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/png;base64,')) {
          await safeWriteInside(absOut, 'preview-threejs.png', Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64'), PNG_EXTS);
        }
      } catch {
        // Non-fatal: continue scene extraction without preview PNG
      }
    }

    await page.evaluate(() => { window.__T2U_PAUSED__ = true; });

    // Inject our probe module and execute extraction
    await page.addScriptTag({ type: 'module', url: `${server.baseUrl}/__t2u__/probe.js` });
    await page.waitForFunction(() => typeof window.__T2U_EXTRACT__ === 'function', undefined, { timeout: 60000, polling: 100 });

    if (await page.evaluate(() => Boolean(window.__T2U_CONTEXT_LOST__))) {
      warn('The browser lost its graphics card during the export (often: out of video memory). Pictures may be missing: close other 3D programs or lower the page\'s own graphics setting (--query).');
    }

    const safeEntryLabel = entryUrl ? `${entryUrl.host}${entryFile}` : `${path.basename(entryDir)}/${entryFile}`;
    const payload = await page.evaluate(async ({ label, lastNames }) => {
      window.__T2U_LAST_NAMES__ = lastNames;
      const result = await window.__T2U_EXTRACT__(label);
      // A big map in one answer is more than the browser can send
      const held = (window.__T2U_HELD__ = []);
      const hold = (data) => ({ index: held.push(data) - 1, size: data.size ?? data.length });
      result.sceneGlb = hold(result.sceneGlb);
      for (const list of [result.prefabGlbs, result.textureBlobs, result.meshAttrBlobs, result.instancedProceduralBlobs]) {
        for (const item of list ?? []) item.data = hold(item.data);
      }
      return result;
    }, { label: safeEntryLabel, lastNames });
    // The page could have put anything in there
    const files = [payload.prefabGlbs, payload.textureBlobs, payload.meshAttrBlobs, payload.instancedProceduralBlobs, payload.shaderFiles].flatMap((l) => l ?? []);
    if (files.length > MAX_FILES) throw new Error(`The page gave ${files.length} files, the limit is ${MAX_FILES}`);
    let taken = 0;
    const take = async ({ index, size }) => {
      const PIECE = 24 * 1024 * 1024;
      taken += size;
      if (!(size >= 0) || size > MAX_FILE_BYTES || !(taken <= MAX_TOTAL_BYTES)) throw new Error('The page gave more data than an export may hold');
      const pieces = [];
      for (let at = 0; at < size; at += PIECE) {
        const piece = await page.evaluate(async ([i, from, to]) => {
          const data = window.__T2U_HELD__[i];
          if (typeof data === 'string') return data.slice(from, to);
          const reader = new FileReader();
          await new Promise((resolve, reject) => {
            reader.onload = resolve;
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(data.slice(from, to));
          });
          return reader.result.slice(reader.result.indexOf(',') + 1);
        }, [index, at, at + PIECE]);
        if (typeof piece !== 'string' || piece.length > PIECE * 1.4) throw new Error('The page gave more data than it announced');
        pieces.push(Buffer.from(piece, 'base64'));
      }
      await page.evaluate((i) => { window.__T2U_HELD__[i] = null; }, index);
      return Buffer.concat(pieces);
    };

    const GLB_EXTS = new Set(['.glb']);
    const TEX_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.t2utex']);
    const BIN_EXTS = new Set(['.bin', '.bytes']);
    const GLSL_EXTS = new Set(['.glsl', '.vert', '.frag']);
    const SHADER_EXTS = new Set(['.shader']);

    // Stamp standard glTF 2.0 asset.generator metadata into GLB binary (zero visual impact, 4-byte padded per glTF spec)
    const stampGlbGenerator = (glbBuf, generatorStr = 'T2U v2.0.0 (Three.js to Unity — DevLiamDb)') => {
      try {
        if (!Buffer.isBuffer(glbBuf) || glbBuf.length < 20) return glbBuf;
        if (glbBuf.readUInt32LE(0) !== 0x46546c67 || glbBuf.readUInt32LE(4) !== 2) return glbBuf;
        const jsonChunkLen = glbBuf.readUInt32LE(12);
        const jsonChunkType = glbBuf.readUInt32LE(16);
        if (jsonChunkType !== 0x4e4f534a || 20 + jsonChunkLen > glbBuf.length) return glbBuf;
        const parsed = JSON.parse(glbBuf.subarray(20, 20 + jsonChunkLen).toString('utf8'));
        parsed.asset = Object.assign({ version: '2.0' }, parsed.asset || {}, { generator: generatorStr });
        const rawJson = Buffer.from(JSON.stringify(parsed), 'utf8');
        const padLen = (4 - (rawJson.length % 4)) % 4;
        const paddedJson = padLen ? Buffer.concat([rawJson, Buffer.alloc(padLen, 0x20)]) : rawJson;
        const rest = glbBuf.subarray(20 + jsonChunkLen);
        const out = Buffer.allocUnsafe(20 + paddedJson.length + rest.length);
        out.writeUInt32LE(0x46546c67, 0);
        out.writeUInt32LE(2, 4);
        out.writeUInt32LE(out.length, 8);
        out.writeUInt32LE(paddedJson.length, 12);
        out.writeUInt32LE(0x4e4f534a, 16);
        paddedJson.copy(out, 20);
        rest.copy(out, 20 + paddedJson.length);
        return out;
      } catch {
        return glbBuf;
      }
    };

    payload.manifest.source = { ...payload.manifest.source, id: sourceId };
    if (!force) {
      // What the last export left would follow the new one into Unity
      for (const folder of BUNDLE_FOLDERS) await fs.rm(path.join(absOut, folder), { recursive: true, force: true });
    }

    // Write scene.glb
    await safeWriteInside(absOut, 'scene.glb', stampGlbGenerator(await take(payload.sceneGlb)), GLB_EXTS);

    // Write prefab GLBs for InstancedMeshes
    for (const prefab of payload.prefabGlbs || []) {
      await safeWriteInside(absOut, prefab.file, stampGlbGenerator(await take(prefab.data)), GLB_EXTS);
    }

    // Write extracted textures (PNG + lossless RGBAFloat .t2utex)
    const contents = new Map();
    for (const tex of payload.textureBlobs || []) {
      const data = await take(tex.data);
      contents.set(tex.file, crypto.createHash('sha1').update(data).digest('hex'));
      await safeWriteInside(absOut, tex.file, data, TEX_EXTS);
    }
    const textures = nameTextures(payload.manifest, contents, lastNames.textures);
    for (const { from, to } of textures.files) {
      if (contents.has(from)) await fs.rename(resolveSafeOutputPath(absOut, from, TEX_EXTS), resolveSafeOutputPath(absOut, to, TEX_EXTS));
    }
    payload.manifest.names = { ...payload.manifest.names, textures: textures.record };

    // Write custom vertex attribute binary buffers (.attrs.bin)
    if (Array.isArray(payload.meshAttrBlobs)) {
      for (const blob of payload.meshAttrBlobs) {
        await safeWriteInside(absOut, blob.file, await take(blob.data), BIN_EXTS);
      }
    }

    // Write InstancedBufferGeometry per-instance attribute buffers (instanced-procedural/*.bin)
    if (Array.isArray(payload.instancedProceduralBlobs)) {
      for (const blob of payload.instancedProceduralBlobs) {
        await safeWriteInside(absOut, blob.file, await take(blob.data), BIN_EXTS);
      }
    }

    // The rest does not need the page, which would go on drawing
    await browser.close();
    browser = null;

    // Write extracted GLSL shaders & compile deterministically to Unity URP ShaderLab
    const shaderSourcesByFile = new Map();
    for (const sh of payload.shaderFiles || []) {
      await safeWriteInside(absOut, sh.file, String(sh.content ?? ''), GLSL_EXTS, 'utf8');
      shaderSourcesByFile.set(sh.file, String(sh.content ?? ''));
    }

    const manifest = normalizeManifest(payload.manifest);
    manifest.warnings.unshift(...warnings);
    // Deduplicate identical (vert + frag + renderState) shader programs so Unity compiles far fewer .shader files
    const compiledProgramCache = new Map();
    const fxcPath = checkShaders ? findLocalFxc() : null;

    for (const shMeta of manifest.shaders) {
      const vertSrc = shaderSourcesByFile.get(shMeta.vertexFile) || '';
      const fragSrc = shaderSourcesByFile.get(shMeta.fragmentFile) || '';
      const instAttrKey = (shMeta.instancedAttributeNames || []).slice().sort().join(',');
      const definesKey = JSON.stringify(shMeta.defines || {});
      const uniformTypesKey = JSON.stringify(
        Object.entries(shMeta.uniforms || {})
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => [k, v?.type || '', v?.arraySize || 0])
      );
      const stateKey = JSON.stringify({
        type: shMeta.type || '',
        transparent: Boolean(shMeta.transparent),
        depthWrite: shMeta.depthWrite,
        depthTest: shMeta.depthTest,
        renderOrder: shMeta.renderOrder || 0,
        alphaToCoverage: Boolean(shMeta.alphaToCoverage),
        polygonOffset: Boolean(shMeta.polygonOffset),
        polygonOffsetFactor: shMeta.polygonOffsetFactor || 0,
        polygonOffsetUnits: shMeta.polygonOffsetUnits || 0,
        side: shMeta.side || 'Front',
        blending: shMeta.blending || 'Normal',
        premultipliedAlpha: Boolean(shMeta.premultipliedAlpha),
        displayReferred: shMeta.displayReferred,
        displayBlend: Boolean(shMeta.displayBlend),
        fog: Boolean(shMeta.fog),
        sceneFog: Boolean(shMeta.sceneFog),
        untonemapExposure: shMeta.untonemapExposure,
        stencil: shMeta.stencil || null,
        clippingPlanes: shMeta.clippingPlanes || null,
        clipIntersection: Boolean(shMeta.clipIntersection),
        blendFactors: shMeta.blendFactors || null,
        receivesShadow: shMeta.receivesShadow !== false,
        hasInstancedMatrix: Boolean(shMeta.hasInstancedMatrix),
        usedByInstancedMesh: Boolean(shMeta.usedByInstancedMesh),
        displacedShadow: Boolean(shMeta.displacedShadow),
        fixedSky: Boolean(shMeta.fixedSky),
        instAttrKey,
        ownShadowMaps: Boolean(shMeta.ownShadowMaps),
        missing: shMeta.constantAttributes || null,
        steady: shMeta.steadyAttributes || null,
      });
      const programKey = crypto
        .createHash('sha1')
        .update(`${vertSrc}||${fragSrc}||${definesKey}||${uniformTypesKey}||${stateKey}`)
        .digest('hex');

      let compiled;
      if (compiledProgramCache.has(programKey)) {
        const cached = compiledProgramCache.get(programKey);
        // Recompute property mappings for this material's specific uniform values while reusing the compiled .shader
        const perMat = compileThreeShaderToURP(shMeta, vertSrc, fragSrc, cached.overrideName);
        compiled = {
          unityShaderName: cached.unityShaderName,
          unityShaderFile: cached.unityShaderFile,
          customAttributeChannels: cached.customAttributeChannels,
          propertyMappings: perMat.propertyMappings,
          conversion: cached.conversion,
        };
      } else {
        const overrideName = shMeta.id || shMeta.name;
        compiled = compileThreeShaderToURP(shMeta, vertSrc, fragSrc, overrideName);
        await safeWriteInside(absOut, compiled.unityShaderFile, compiled.hlslSource, SHADER_EXTS, 'utf8');
        compiled.conversion = judgeConversion(compiled, fxcPath);
        compiledProgramCache.set(programKey, {
          conversion: compiled.conversion,
          overrideName,
          unityShaderName: compiled.unityShaderName,
          unityShaderFile: compiled.unityShaderFile,
          customAttributeChannels: compiled.customAttributeChannels || [],
        });
      }

      shMeta.unityShaderName = compiled.unityShaderName;
      shMeta.unityShaderFile = compiled.unityShaderFile;
      shMeta.customAttributeChannels = compiled.customAttributeChannels || [];
      shMeta.conversionStatus = compiled.conversion.status;
      shMeta.conversionNotes = compiled.conversion.notes;
      shMeta.propertyMappings = compiled.propertyMappings;
      shMeta.propertyMappingsList = Object.entries(compiled.propertyMappings).map(([uniformName, info]) => ({
        uniformName,
        unityProperty: info.unityProperty || '',
        type: info.type || 'float',
        autoTime: Boolean(info.autoTime),
        arraySize: Number(info.arraySize || 0),
        floatValue: info.type === 'float' ? Number(info.value || 0) : 0,
        intValue: info.type === 'int' ? Math.round(Number(info.value || 0)) : 0,
        colorValue: info.type === 'color' && Array.isArray(info.value) ? info.value : [],
        vectorValue: (info.type === 'vec2' || info.type === 'vec3' || info.type === 'vec4') && Array.isArray(info.value) ? info.value : [],
        floatArray: info.type === 'float[]' && Array.isArray(info.value) ? info.value : [],
        vectorArrayFlat: (info.type === 'vec2[]' || info.type === 'vec3[]' || info.type === 'vec4[]') && Array.isArray(info.value) ? info.value : [],
        matrixArrayFlat: (() => {
          if (!Array.isArray(info.value)) return [];
          if (info.type === 'mat4[]' || info.type === 'mat4') return info.value;
          if (info.type === 'mat3' && info.value.length === 9) {
            const m = info.value;
            return [m[0], m[1], m[2], 0, m[3], m[4], m[5], 0, m[6], m[7], m[8], 0, 0, 0, 0, 1];
          }
          if (info.type === 'mat2' && info.value.length === 4) {
            const m = info.value;
            return [m[0], m[1], 0, 0, m[2], m[3], 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
          }
          return [];
        })(),
        textureId: info.textureId || '',
      }));
    }

    // Write normalized manifest.json and ai-handoff.md
    await safeWriteInside(absOut, 'manifest.json', JSON.stringify(manifest, null, 2), new Set(['.json']), 'utf8');
    await safeWriteInside(absOut, 'ai-handoff.md', generateAiHandoff(manifest), new Set(['.md']), 'utf8');

    return {
      outDir: absOut,
      manifest,
      consoleErrors,
      tour,
      shaderReport: summarizeConversion(manifest.shaders, Boolean(fxcPath)),
    };
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
}
