/** Exercise the generated, self-contained report in an offline browser profile. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { samples } from './samples.mjs';

const { chromium } = createRequire(new URL('../../apps/soul-studio/package.json', import.meta.url))(
  '@playwright/test',
);
const file = pathToFileURL(resolve(process.argv[2])).href;
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
const errors = [];
try {
  const context = await browser.newContext({ offline: true, acceptDownloads: false });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('request', (r) => {
    if (r.url() !== file) errors.push(r.url());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('download', () => errors.push('download'));
  await page.goto(file);
  const get = (id) => page.locator('#' + id);
  assert.equal(await get('question').textContent(), samples.at(-1).trials[0][1]);
  const { all } = JSON.parse(await get('dataset').textContent());
  const stats = await page.locator('#highlights strong').allTextContents();
  assert.deepEqual(stats, ['46 / 46', '44 / 44', '46 / 46']);
  assert.equal(await page.locator('#sets button').count(), samples.length);
  let removed = 0,
    remaining = 0,
    changed = 0;
  for (const [i, sample] of samples.entries()) {
    await page.locator('#sets button').nth(i).click();
    const buttons = page.locator('#rows button');
    const { rows } = all[i];
    const describe = (ids) => ids.map((n) => sample.stories[n]).join('　') || '没有返回记忆';
    assert.equal(await get('subset').inputValue(), 'all');
    assert.equal(await get('groups').inputValue(), '');
    assert.equal(await buttons.count(), sample.trials.length);
    for (const [j, trial] of sample.trials.entries()) {
      await buttons.nth(j).click();
      assert.equal(await get('question').textContent(), trial[1]);
      assert.equal(
        await get('expected').textContent(),
        trial[2] === null ? '应当留空' : sample.stories[trial[2]],
      );
      const row = rows[j];
      assert.equal(await get('response').textContent(), describe(row.hits));
      assert.equal(await get('previous').textContent(), describe(row.before));
      assert.equal(await get('reason').textContent(), row.reason);
      assert.equal(await get('omission').isVisible(), trial[2] !== null);
      if (trial[2] !== null) {
        assert.equal(
          await get('without-before').textContent(),
          'S1　' + describe(row.without.before),
        );
        assert.equal(await get('without-after').textContent(), 'S2　' + describe(row.without.hits));
        assert.equal(await get('without-explain').textContent(), row.without.reason);
        removed++;
      }
      assert.equal(await page.locator('#rank meter').count(), 3);
    }
    assert.equal(await get('next').isDisabled(), true);
    await get('prev').click();
    assert.equal(await get('question').textContent(), sample.trials.at(-2)[1]);
    let count = 0;
    for (const key of ['wrong', 'miss', 'quiet', 'hit']) {
      await page.locator('[data-key="' + key + '"]').click();
      count += await buttons.count();
    }
    assert.equal(count, sample.trials.length);
    await page.locator('[data-key="all"]').click();
    await get('subset').selectOption('changed');
    assert.equal(
      await buttons.count(),
      rows.filter((r) => r.before.join() !== r.hits.join()).length,
    );
    changed += await buttons.count();
    await get('subset').selectOption('missing');
    assert.equal(await buttons.count(), rows.filter((r) => r.without?.hits.length).length);
    remaining += await buttons.count();
    await get('subset').selectOption('all');
    await get('groups').selectOption({ label: '方向关系' });
    assert.equal(await buttons.count(), sample.trials.filter((t) => t[0] === 'direction').length);
    await page.locator('[data-key="quiet"]').click();
    assert.equal(await buttons.count(), 0);
    assert.equal(await get('detail').isVisible(), false);
  }
  assert.equal(removed, 111);
  assert.ok(changed > 0);
  assert.ok((await get('total').textContent()).includes('其中 ' + remaining + ' 次'));
  await page.reload();
  await get('contrast').click();
  const pairs = page.locator('#pairs details');
  assert.equal(await pairs.count(), 12);
  for (let i = 0; i < 12; i++) {
    const pair = pairs.nth(i);
    await pair.locator('summary').click();
    assert.equal(await pair.locator('.block').count(), 2);
    assert.ok(await pair.locator('.block').first().isVisible());
    await pair.locator('summary').click();
  }
  await get('contrast').click();
  for (const width of [1280, 960, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    );
    await get('next').click();
    assert.equal(await get('question').textContent(), samples.at(-1).trials[1][1]);
    await get('prev').click();
    if (process.argv[3] && [1280, 390].includes(width))
      await page.screenshot({
        path: resolve(process.argv[3], 'sem-' + width + '.png'),
        fullPage: true,
      });
  }
  assert.deepEqual(errors, []);
  console.log(
    'S2 offline report passed 188 queries, ' +
      changed +
      ' differences, ' +
      removed +
      ' omissions (' +
      remaining +
      ' nonempty), 12 emotion pairs, 7 groups and 5 widths. No requests beyond the local file.',
  );
} finally {
  await browser.close();
}
