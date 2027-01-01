/** Real browser smoke for the single-file replay. No HTTP server or user profile. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Reuse Studio's pinned test runner and its CI Chromium installation.
const { chromium } = createRequire(new URL('../../apps/soul-studio/package.json', import.meta.url))(
  '@playwright/test',
);
const channel = process.env.PLAYWRIGHT_CHANNEL;
async function checkFile(path) {
  const browser = await chromium.launch(channel ? { channel } : {});
  try {
    const page = await browser.newPage({
      offline: true,
      reducedMotion: 'reduce',
      viewport: { width: 1280, height: 720 },
    });
    page.setDefaultTimeout(6000);
    const errors = [];
    const url = pathToFileURL(path).href;
    page.on('request', (r) => {
      if (r.url() !== url) errors.push(r.url());
    });
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    await page.goto(url);
    const text = (id) => page.locator('#' + id).textContent();
    const cue = (bit) => page.locator('[data-bit="' + bit + '"]');
    const range = page.locator('#timeline input');
    assert.equal(await page.locator('.node').count(), 15);
    assert.equal(await text('phase'), '联想扩散');
    assert.equal(await text('name'), '潮声');
    assert.equal(await page.locator('.node.extra').count(), 1);
    await cue(8).click();
    assert.equal(await page.locator('.node.extra').count(), 0);
    await page.locator('#prev').click();
    assert.equal(await text('phase'), '线索注入');
    for (const bit of [1, 2, 4]) await cue(bit).click();
    assert.equal(await page.locator('.node.lit').count(), 0);
    await cue(8).click();
    await page.locator('#next').click();
    assert.equal(await text('phase'), '等待线索');
    assert.equal(await page.locator('.node.lit').count(), 0);
    await cue(1).click();
    await page.locator('#next').click();
    await page.getByRole('button', { name: /^海鸟/ }).press('Enter');
    assert.equal(await text('path'), '港口→潮声→海鸟');
    await page.locator('#path button').first().click();
    assert.equal(await text('name'), '港口');
    await range.press('End');
    assert.equal(await text('phase'), '已静息');
    assert.equal(await text('value'), '0.000');
    assert.equal(await text('action'), '重播');
    await page.selectOption('#speed', '2');
    await page.locator('#play').click();
    await page.waitForFunction(
      () => globalThis.document.querySelector('#action').textContent === '暂停',
    );
    await page.locator('#play').click();
    assert.equal(await text('action'), '播放');
    await range.press('End');
    await range.press('ArrowLeft');
    await page.locator('#play').click();
    await page.waitForFunction(
      () => globalThis.document.querySelector('#action').textContent === '重播',
    );
    assert.equal(await text('phase'), '已静息');
    for (const width of [1280, 840, 768, 375, 320]) {
      await page.setViewportSize({ width, height: width === 1280 ? 720 : 820 });
      await page.waitForFunction(
        () =>
          globalThis.document.querySelector('#network').viewBox.baseVal.width ===
          (globalThis.innerWidth > 600 ? 758 : 410),
      );
      assert.ok(
        await page.evaluate(
          () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
        ),
        String(width),
      );
      if (width === 1280 || width <= 375)
        assert.ok(
          await page
            .locator('#play')
            .evaluate((b) => b.getBoundingClientRect().bottom <= globalThis.innerHeight),
        );
    }
    await range.press('Home');
    await page.getByRole('button', { name: /^港口，/ }).click();
    assert.ok(Number(await text('value')) > 0.99);
    assert.deepEqual(errors, []);
    console.log(
      'SH-015 browser ok: offline controls, selection, provenance, natural stop, 5 viewport widths.',
    );
  } finally {
    await browser.close();
  }
}

if (process.argv[2]) {
  await checkFile(process.argv[2]);
} else {
  const dir = mkdtempSync(join(tmpdir(), 'sh015-ui-'));
  try {
    const file = join(dir, '联想回放.html');
    execFileSync(
      process.execPath,
      [fileURLToPath(new URL('./generate.mjs', import.meta.url)), file],
      { stdio: 'inherit' },
    );
    await checkFile(file);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}
