/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
/**
 * A `.t2u` file is an ordinary .zip of the bundle folder. Written here so that an export needs no extra package.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { deflateRaw, inflateRaw } from 'node:zlib';
import { exportThreeToT2U, resolveSafeOutputPath } from './extract.js';

const deflate = promisify(deflateRaw);
const inflate = promisify(inflateRaw);

const LOCAL = 0x04034b50, CENTRAL = 0x02014b50, END = 0x06054b50;
const UTF8 = 0x0800, DEFLATED = 8;
const DAY_ONE = 0x21; // 1980-01-01: the same scene gives the same file
const MAX_SIZE = 0xffffffff; // what a .zip can address without its 64-bit extension
const MAX_FILES = 0xffff;
const ALREADY_PACKED = new Set(['.png', '.jpg', '.jpeg', '.webp']);

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const isMissing = (err) => {
  if (err.code === 'ENOENT') return null;
  throw err;
};

/** Writes `dir` into the single file `file`. The old file stays until the new one is complete. */
export async function packBundle(dir, file) {
  const names = (await fs.readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath ?? e.path, e.name)).replaceAll(path.sep, '/'))
    .sort();
  const tooBig = () => new Error('This map does not fit in one .t2u file (4 GB). Export it again with --folder.');
  if (names.length > MAX_FILES) throw tooBig();

  await fs.mkdir(path.dirname(file), { recursive: true });
  const part = `${file}.part`;
  const out = await fs.open(part, 'w');
  try {
    const index = [];
    let offset = 0;
    const write = async (bytes) => {
      await out.writeFile(bytes);
      offset += bytes.length;
      if (offset > MAX_SIZE) throw tooBig();
    };
    for (const name of names) {
      const raw = await fs.readFile(path.join(dir, name));
      const smaller = ALREADY_PACKED.has(path.extname(name).toLowerCase()) ? raw : await deflate(raw);
      const packed = smaller.length < raw.length;
      const body = packed ? smaller : raw;
      const label = Buffer.from(name);
      const head = Buffer.alloc(26);
      head.writeUInt16LE(20, 0);
      head.writeUInt16LE(UTF8, 2);
      head.writeUInt16LE(packed ? DEFLATED : 0, 4);
      head.writeUInt16LE(DAY_ONE, 8);
      head.writeUInt32LE(crc32(raw), 10);
      head.writeUInt32LE(body.length, 14);
      head.writeUInt32LE(raw.length, 18);
      head.writeUInt16LE(label.length, 22);
      index.push({ head, label, at: offset });
      const sign = Buffer.alloc(4);
      sign.writeUInt32LE(LOCAL);
      await write(Buffer.concat([sign, head, label]));
      await write(body);
    }
    const start = offset;
    for (const { head, label, at } of index) {
      const entry = Buffer.alloc(46);
      entry.writeUInt32LE(CENTRAL, 0);
      entry.writeUInt16LE(20, 4);
      head.copy(entry, 6);
      entry.writeUInt32LE(at, 42);
      await write(Buffer.concat([entry, label]));
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(END, 0);
    end.writeUInt16LE(index.length, 8);
    end.writeUInt16LE(index.length, 10);
    end.writeUInt32LE(offset - start, 12);
    end.writeUInt32LE(start, 16);
    await write(end);
    await out.close();
    await fs.rename(part, file);
  } catch (err) {
    await out.close().catch(() => {});
    await fs.rm(part, { force: true });
    throw err;
  }
}

async function readIndex(handle, file) {
  const bad = (why) => new Error(`"${file}" is not a complete .t2u file (${why})`);
  const { size } = await handle.stat();
  const read = async (at, length) => {
    if (length < 0 || at < 0 || at + length > size) throw bad('cut short');
    const bytes = Buffer.alloc(length);
    for (let got = 0; got < length;) {
      const { bytesRead } = await handle.read(bytes, got, length - got, at + got);
      if (!bytesRead) throw bad('cut short');
      got += bytesRead;
    }
    return bytes;
  };
  const tail = await read(Math.max(0, size - 65557), Math.min(size, 65557));
  let e = tail.length - 22;
  while (e >= 0 && tail.readUInt32LE(e) !== END) e--;
  if (e < 0) throw bad('no list of files');

  const entries = [];
  const list = await read(tail.readUInt32LE(e + 16), tail.readUInt32LE(e + 12));
  for (let p = 0; p + 46 <= list.length;) {
    if (list.readUInt32LE(p) !== CENTRAL) throw bad('damaged list of files');
    const [labelSize, extraSize, noteSize] = [28, 30, 32].map((o) => list.readUInt16LE(p + o));
    const next = p + 46 + labelSize;
    entries.push({
      name: list.toString('utf8', p + 46, next),
      method: list.readUInt16LE(p + 10),
      crc: list.readUInt32LE(p + 16),
      packedSize: list.readUInt32LE(p + 20),
      size: list.readUInt32LE(p + 24),
      at: list.readUInt32LE(p + 42),
    });
    p = next + extraSize + noteSize;
  }
  return { entries: entries.filter((x) => !x.name.endsWith('/')), read, bad };
}

/** Opens the file `file` into `dir`, all of it or only the files `only` names. */
export async function unpackBundle(file, dir, only = null) {
  const handle = await fs.open(file, 'r');
  try {
    const { entries, read, bad } = await readIndex(handle, file);
    if (entries.reduce((n, x) => n + x.size, 0) > MAX_SIZE) throw bad('too large');
    for (const x of entries) {
      if (only && !only.includes(x.name)) continue;
      const dest = resolveSafeOutputPath(dir, x.name);
      const local = await read(x.at, 30);
      if (local.readUInt32LE(0) !== LOCAL) throw bad(`damaged ${x.name}`);
      const body = await read(x.at + 30 + local.readUInt16LE(26) + local.readUInt16LE(28), x.packedSize);
      let raw = body;
      if (x.method === DEFLATED) raw = await inflate(body, { maxOutputLength: Math.max(1, x.size) }).catch(() => { throw bad(`damaged ${x.name}`); });
      else if (x.method !== 0) throw bad(`${x.name} uses an unknown compression`);
      if (raw.length !== x.size || crc32(raw) !== x.crc) throw bad(`damaged ${x.name}`);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, raw);
    }
  } finally {
    await handle.close();
  }
}

const tempFolder = () => fs.mkdtemp(path.join(os.tmpdir(), 't2u-'));
const drop = (dir) => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });

/** Calls `use` with the folder of a bundle, whether `target` is that folder or a `.t2u` file. */
export async function withBundleFolder(target, use) {
  const stat = await fs.stat(target).catch(isMissing);
  if (!stat?.isFile()) return use(target);
  const dir = await tempFolder();
  try {
    await unpackBundle(target, dir);
    return await use(dir);
  } finally {
    await drop(dir);
  }
}

/** Same as exportThreeToT2U, but `outFile` is one file. */
export async function exportToFile({ outFile, ...options }) {
  const file = path.resolve(outFile);
  const dir = await tempFolder();
  try {
    // The manifest of the last export tells whose map it is, and the names its objects had
    if (await fs.stat(file).catch(isMissing)) {
      const problem = await unpackBundle(file, dir, ['manifest.json']).then(
        async () => ((await fs.stat(path.join(dir, 'manifest.json')).catch(isMissing)) ? null : `"${file}" was not made by T2U`),
        (err) => err.message,
      );
      if (problem && !options.force) throw new Error(`${problem}. Choose another --out, or pass --force to replace it.`);
    }
    const result = await exportThreeToT2U({ ...options, outDir: dir });
    await packBundle(dir, file);
    return { ...result, outDir: null, outFile: file };
  } catch (err) {
    if (err instanceof Error) err.message = err.message.replaceAll(dir, file);
    throw err;
  } finally {
    await drop(dir);
  }
}
