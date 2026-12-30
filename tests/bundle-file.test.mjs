import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packBundle, unpackBundle, withBundleFolder } from '../src/extractor/bundle-file.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = (...args) => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'three2unity.js'), ...args, '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 300000 });
  return { code: r.status, json: JSON.parse(r.stdout), stderr: r.stderr };
};
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2u-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const put = (dir, files) => {
  for (const [name, bytes] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), bytes);
  }
};

test('a folder comes back identical out of its file', async (t) => {
  const dir = tmp(t), file = path.join(dir, 'a.t2u');
  const files = { 'manifest.json': '{}'.repeat(5000), 'textures/noise.png': crypto.randomBytes(70000), 'meshes/été 1.bin': crypto.randomBytes(300), 'empty.txt': '' };
  put(path.join(dir, 'in'), files);
  await packBundle(path.join(dir, 'in'), file);
  await unpackBundle(file, path.join(dir, 'out'));
  for (const [name, bytes] of Object.entries(files)) assert.ok(fs.readFileSync(path.join(dir, 'out', name)).equals(Buffer.from(bytes)), name);
  assert.ok(fs.statSync(file).size < 75000, 'text is compressed');

  const first = fs.readFileSync(file);
  await packBundle(path.join(dir, 'in'), file);
  assert.ok(first.equals(fs.readFileSync(file)), 'same content, same file');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['a.t2u', 'in', 'out']);
});

test('a damaged or hostile file is refused', async (t) => {
  const dir = tmp(t), file = path.join(dir, 'a.t2u');
  put(path.join(dir, 'in'), { 'aa/bb.txt': 'hello', 'cc.png': 'picture' });
  await packBundle(path.join(dir, 'in'), file);
  const good = fs.readFileSync(file);
  const open = async (bytes) => {
    fs.writeFileSync(file, bytes);
    await unpackBundle(file, path.join(dir, 'out'));
  };
  await assert.rejects(open(good.subarray(0, good.length - 30)), /not a complete \.t2u file/);
  await assert.rejects(open(Buffer.from('hello')), /not a complete \.t2u file/);
  const flipped = Buffer.from(good);
  flipped[flipped.indexOf('picture')] ^= 1;
  await assert.rejects(open(flipped), /damaged cc\.png/);
  await assert.rejects(open(Buffer.from(good.toString('latin1').replaceAll('aa/bb.txt', '../bb.txt'), 'latin1')), /Unsafe path/);
  assert.ok(!fs.existsSync(path.join(dir, 'bb.txt')));
});

test('an export is one file that verify opens, and a new export keeps its names', async (t) => {
  const dir = tmp(t), file = path.join(dir, 'coastal.t2u');
  const page = 'examples/coastal-town/index.html';
  const { code, json } = cli('export', page, '--out', file);
  assert.equal(code, 0);
  assert.equal(json.out, file);
  assert.ok(fs.statSync(file).isFile());
  assert.equal(cli('verify', file).code, 0);

  const manifest = () => withBundleFolder(file, (d) => JSON.parse(fs.readFileSync(path.join(d, 'manifest.json'), 'utf8')));
  // A name only the last export knows
  const edited = path.join(dir, 'edited');
  await unpackBundle(file, edited);
  const m = JSON.parse(fs.readFileSync(path.join(edited, 'manifest.json'), 'utf8'));
  const renamed = m.names.materials[0].name;
  m.names.materials[0].name = 'KeptName';
  fs.writeFileSync(path.join(edited, 'manifest.json'), JSON.stringify(m));
  await packBundle(edited, file);
  assert.equal(cli('export', page, '--out', file).code, 0);
  const names = (await manifest()).names.materials.map((x) => x.name);
  assert.ok(names.includes('KeptName') && !names.includes(renamed), names.join(', '));

  const refused = cli('export', path.join(ROOT, 'examples/torture/light-day.html'), '--out', file);
  assert.equal(refused.code, 1);
  assert.match(refused.json.error, /holds the export of another page/);
  assert.ok(refused.json.error.includes(file), 'names the file, not a temporary folder');

  fs.writeFileSync(file, 'something of mine');
  assert.equal(cli('export', page, '--out', file).code, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), 'something of mine');
  put(path.join(dir, 'mine'), { 'photo.png': 'mine' });
  await packBundle(path.join(dir, 'mine'), file);
  assert.match(cli('export', page, '--out', file).json.error, /not made by T2U/);
});

test('an earlier export that is a folder stays a folder', (t) => {
  const file = path.join(tmp(t), 'map.t2u');
  assert.equal(cli('export', 'examples/coastal-town/index.html', '--out', file, '--folder').code, 0);
  const again = cli('export', 'examples/coastal-town/index.html', '--out', file);
  assert.equal(again.code, 0);
  assert.match(again.stderr, /objects keep the names/);
  assert.ok(fs.existsSync(path.join(file, 'manifest.json')));
});
