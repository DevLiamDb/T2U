/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.glsl': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

function isContainedPath(baseDir, candidatePath) {
  const normBase = process.platform === 'win32' ? baseDir.toLowerCase() : baseDir;
  const normCand = process.platform === 'win32' ? candidatePath.toLowerCase() : candidatePath;
  const prefix = normBase.endsWith(path.sep) ? normBase : normBase + path.sep;
  return normCand.startsWith(prefix);
}

/**
 * Resolves `relPath` strictly inside `baseDir`, blocking path traversal (`..`),
 * Windows ADS (`:`), null bytes, directories, and symlinks/junctions escaping `baseDir`.
 * Returns `{ status: 'ok', filePath }` | `{ status: 'forbidden' }` | `{ status: 'not_found' }`.
 */
export async function resolveContainedFile(baseDir, relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0 || relPath.includes('\0') || relPath.includes(':')) {
    return { status: 'forbidden' };
  }
  const normalizedRel = relPath.replace(/\\/g, '/');
  if (normalizedRel.startsWith('/') || path.isAbsolute(relPath)) {
    return { status: 'forbidden' };
  }
  const segments = normalizedRel.split('/');
  if (segments.some((s) => s === '..')) {
    return { status: 'forbidden' };
  }

  let baseReal;
  try {
    baseReal = await fs.realpath(path.resolve(baseDir));
  } catch {
    return { status: 'not_found' };
  }

  const candidate = path.resolve(baseReal, ...segments.filter(Boolean));
  if (!isContainedPath(baseReal, candidate)) {
    return { status: 'forbidden' };
  }

  let realTarget;
  try {
    realTarget = await fs.realpath(candidate);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      return { status: 'not_found' };
    }
    return { status: 'forbidden' };
  }

  if (!isContainedPath(baseReal, realTarget)) {
    return { status: 'forbidden' };
  }

  try {
    const st = await fs.stat(realTarget);
    if (!st.isFile()) {
      return { status: 'forbidden' };
    }
  } catch {
    return { status: 'not_found' };
  }

  return { status: 'ok', filePath: realTarget };
}

function isAllowedLoopbackHost(hostHeader, boundPort) {
  if (!hostHeader || typeof hostHeader !== 'string') return false;
  const h = hostHeader.trim().toLowerCase();
  return (
    h === `127.0.0.1:${boundPort}` ||
    h === `localhost:${boundPort}` ||
    h === `[::1]:${boundPort}`
  );
}

/**
 * Starts a lightweight local HTTP server that serves:
 * - the target Three.js project directory at `/`
 * - when `enableT2URoutes` is true (export mode):
 *   - project/package `node_modules` at `/node_modules/` (strictly confined)
 *   - our browser probe module at `/__t2u__/probe.js`
 * - `page` ({ path, html }): one page that is not on the disk
 */
export async function startStaticServer(rootDir, port = 0, { enableT2URoutes = true, allowThreeOnly = false, sharedWith = null, page = null } = {}) {
  const absRoot = path.resolve(rootDir);
  let boundPort = port;

  const server = http.createServer(async (req, res) => {
    try {
      // The probe runs in a page that another server sends
      if (sharedWith) res.setHeader('Access-Control-Allow-Origin', sharedWith);
      // Anti DNS-rebinding: enforce strict loopback Host header
      if (!isAllowedLoopbackHost(req.headers.host, boundPort)) {
        res.writeHead(403, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }

      let urlPath;
      try {
        urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      } catch {
        res.writeHead(400, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }

      if (urlPath.includes('\0')) {
        res.writeHead(403, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      if (page && urlPath === page.path) {
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': MIME_TYPES['.html'], 'Cache-Control': 'no-store' });
        res.end(req.method === 'HEAD' ? undefined : page.html);
        return;
      }

      let filePath;
      if (enableT2URoutes && urlPath === '/__t2u__/probe.js') {
        filePath = path.join(__dirname, 'browser-probe.js');
      } else if (enableT2URoutes && urlPath === '/__t2u__/stable-names.js') {
        filePath = path.join(__dirname, 'stable-names.js');
      } else if (enableT2URoutes && urlPath === '/__t2u__/GLTFExporter.js') {
        const raw = await fs.readFile(
          path.join(REPO_ROOT, 'node_modules/three/examples/jsm/exporters/GLTFExporter.js'),
          'utf8'
        );
        const rewritten = raw.replace(/from\s+['"]three['"]/g, "from '/node_modules/three/build/three.module.js'");
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(req.method === 'HEAD' ? undefined : rewritten);
        return;
      } else if (enableT2URoutes && urlPath.startsWith('/node_modules/')) {
        const rel = urlPath.slice('/node_modules/'.length);
        // Prefer project-local node_modules, fallback to three2unity's node_modules — both strictly confined
        const localCheck = await resolveContainedFile(path.join(absRoot, 'node_modules'), rel);
        if (localCheck.status === 'forbidden') {
          res.writeHead(403, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Forbidden');
          return;
        }
        if (localCheck.status === 'ok') {
          filePath = localCheck.filePath;
        } else {
          const repoCheck = await resolveContainedFile(path.join(REPO_ROOT, 'node_modules'), rel);
          if (repoCheck.status === 'forbidden') {
            res.writeHead(403, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Forbidden');
            return;
          }
          if (repoCheck.status !== 'ok') {
            res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not found');
            return;
          }
          filePath = repoCheck.filePath;
        }
      } else if (!enableT2URoutes && allowThreeOnly && urlPath.startsWith('/node_modules/three/')) {
        const relThree = urlPath.slice('/node_modules/three/'.length);
        const threeCheck = await resolveContainedFile(path.join(REPO_ROOT, 'node_modules', 'three'), relThree);
        if (threeCheck.status === 'forbidden') {
          res.writeHead(403, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Forbidden');
          return;
        }
        if (threeCheck.status !== 'ok') {
          res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not found');
          return;
        }
        filePath = threeCheck.filePath;
      } else {
        const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
        // .env, .git and the like are never part of a page
        const isHidden = rel.split(/[\\/]/).some((s) => /^\.[^.]/.test(s) && s !== '.well-known');
        const check = isHidden ? { status: 'forbidden' } : await resolveContainedFile(absRoot, rel);
        if (check.status === 'forbidden') {
          res.writeHead(403, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Forbidden');
          return;
        }
        if (check.status !== 'ok') {
          res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not found');
          return;
        }
        filePath = check.filePath;
      }

      const data = await fs.readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch {
      res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });

  const addr = server.address();
  boundPort = addr.port;
  return {
    server,
    port: addr.port,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
