import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { detectBrowserExecutable, openWithWebGl } from '../src/extractor/extract.js';

const NO_WEBGL = ['--disable-gpu', '--disable-software-rasterizer', '--disable-webgl', '--disable-webgl2'];
const executablePath = await detectBrowserExecutable();
const start = (args) => chromium.launch({ headless: true, executablePath, args, chromiumSandbox: process.platform !== 'linux' });

test('without a usable graphics card, the page is drawn by the processor and the export says so', async () => {
  const warnings = [];
  const launches = [];
  const { browser, software } = await openWithWebGl((extra) => {
    launches.push(extra);
    return start(extra.length ? ['--use-gl=angle', ...extra] : NO_WEBGL);
  }, (w) => warnings.push(w));
  try {
    assert.equal(launches.length, 2);
    assert.ok(software);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /No usable graphics card/);
    const page = await browser.newPage();
    const pixel = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      gl.clearColor(0, 1, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const out = new Uint8Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
      return [...out];
    });
    assert.deepEqual(pixel, [0, 255, 0, 255]);
  } finally {
    await browser.close();
  }
});

test('the second way to draw without a card is tried when the first one fails', { skip: process.platform !== 'win32' && 'only Windows has two' }, async () => {
  const launches = [];
  const { browser } = await openWithWebGl((extra) => {
    launches.push(extra);
    return start(extra.some((a) => a.includes('swiftshader')) ? ['--use-gl=angle', ...extra] : NO_WEBGL);
  }, () => {});
  await browser.close();
  assert.equal(launches.length, 3);
});

test('a browser that cannot draw 3D at all stops the export with a reason', async () => {
  await assert.rejects(openWithWebGl(() => start(NO_WEBGL), () => {}), /cannot draw 3D \(WebGL\)/);
});
