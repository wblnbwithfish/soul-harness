/** Verify the actual file:// handoff in a fresh offline Chromium profile. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { buildDeck, renderPage } from './generate.mjs';
import { dimensions, emotionEdition, rubric } from './scoring.mjs';
import { tally } from './tally.mjs';

const { chromium } = createRequire(new URL('../../apps/soul-studio/package.json', import.meta.url))(
  '@playwright/test',
);
const channel = process.env.PLAYWRIGHT_CHANNEL;
const widths = [1280, 960, 768, 390, 320];
const dir = mkdtempSync(join(tmpdir(), 'h15-browser-'));

async function exercise(page, file, deck) {
  const { methods, channels, names, prefix } = rubric(deck.edition);
  const url = pathToFileURL(file).href;
  const errors = [];
  const downloads = [];
  page.setDefaultTimeout(8000);
  page.on('request', (r) => {
    if (r.url() !== url) errors.push(r.url());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('download', (d) => downloads.push(d));
  await page.goto(url);
  const get = (id) => page.locator('#' + id);
  const jump = (i) => get('steps').getByRole('button').nth(i).click();
  const choose = (name, option) =>
    page
      .locator('input[name="' + name + '"]+span')
      .nth(option)
      .click();
  const visible = () => page.locator('body').innerText();

  async function layouts() {
    for (const width of widths) {
      await page.setViewportSize({ width, height: 800 });
      assert.equal(
        await page.evaluate(() => {
          const doc = globalThis.document;
          const nodes = doc.querySelectorAll('main,article,label span,table,td,th');
          return (
            doc.documentElement.scrollWidth <= globalThis.innerWidth &&
            [...nodes].every((n) => n.scrollWidth <= n.clientWidth + 1)
          );
        }),
        true,
        'content overflow at ' + width,
      );
    }
  }

  async function fresh() {
    assert.equal(await get('progress').textContent(), '已完成 0 / 12');
    assert.ok((await get('edition').textContent()).endsWith(deck.deckId.slice(0, 8)));
    assert.equal(await page.locator('input:checked').count(), 0);
    assert.equal(await get('back').isDisabled(), true);
    assert.equal(await get('next').isDisabled(), true);
    assert.equal(await get('summary').isVisible(), false);
    assert.equal(await page.locator('article li').count(), 6);
    assert.equal(await page.getByRole('radiogroup').count(), 3);
    assert.doesNotMatch(
      await visible(),
      /词法|持续联想|仅情绪|事件加情绪|emotionOnly|eventBound|semantic|association|lexical/u,
    );
  }
  await fresh();
  await get('help').click();
  assert.equal(await get('guide').isVisible(), true);
  await layouts();
  await get('help').click();

  // Skip around, enter partial answers by keyboard and edit them.
  await jump(11);
  await page.getByRole('radio', { name: 'A 组' }).first().press('Space');
  assert.equal(await get('next').isDisabled(), true);
  await choose('breadth', 2);
  await choose('drift', 3);
  assert.equal(await get('next').textContent(), '继续未完成题目 →');
  await get('next').click();
  assert.equal(await get('cue').textContent(), deck.trials[0].prompt);
  await jump(11);
  assert.deepEqual(
    await page.locator('input:checked').evaluateAll((ns) => ns.map((n) => n.value)),
    ['0', '2', '3'],
  );
  await choose('breadth', 0);
  await choose('drift', 0);
  await get('back').click();
  assert.equal(await get('cue').textContent(), deck.trials[10].prompt);
  await jump(0);

  const shown = [];
  for (const [i, trial] of deck.trials.entries()) {
    await page.setViewportSize({ width: widths[i % widths.length], height: 800 });
    if (i === 11) await jump(i);
    assert.equal(await get('cue').textContent(), trial.prompt);
    assert.doesNotMatch(
      await visible(),
      /词法|持续联想|仅情绪|事件加情绪|emotionOnly|eventBound|semantic|association|lexical/u,
    );
    const groups = await page
      .locator('article ol')
      .evaluateAll((lists) => lists.map((list) => [...list.children].map((li) => li.textContent)));
    shown.push(groups);
    if (i < 11) {
      for (const { id } of dimensions) await choose(id, 0);
      if (i < 10) await get('next').click();
    }
  }

  assert.equal(await get('progress').textContent(), '已完成 12 / 12');
  assert.equal(await get('next').textContent(), '锁定并揭晓');
  assert.equal(await get('save').isVisible(), false);
  assert.equal(downloads.length, 0);
  await get('next').click();
  assert.equal(await get('summary').isVisible(), true);
  assert.equal(await page.locator('#tables table').count(), 4);
  for (const [i, table] of (await page.locator('table').all()).entries()) {
    const n = i === 0 ? '6' : '2';
    assert.deepEqual(
      await table.locator('td').allTextContents(),
      Array(3).fill([n, n, '0', '0']).flat(),
    );
  }
  await page.locator('summary').click();
  await layouts();
  await get('inspect').click();
  assert.equal(await page.locator('input:disabled').count(), 12);
  assert.equal(await page.locator('input:checked').count(), 3);
  for (const name of Object.values(names)) assert.ok((await visible()).includes(name));
  await get('next').click();
  assert.equal(await get('cue').textContent(), deck.trials[1].prompt);
  await get('results').click();

  const fileName = join(dir, 'test.json');
  const download = page.waitForEvent('download');
  await get('save').click();
  const saved = await download;
  assert.ok(saved.suggestedFilename().startsWith(prefix));
  assert.match(saved.suggestedFilename().slice(prefix.length), /^[a-f0-9]{32}\.json$/u);
  await saved.saveAs(fileName);
  const data = readFileSync(fileName, 'utf8');
  assert.doesNotMatch(
    data,
    /[\p{Script=Han}]|H15_PRIVATE_|subjective:key-|(?:mem|frg|psn|ses|edg)_\d{26}/u,
  );
  const record = JSON.parse(data);
  assert.equal(record.deckId, deck.deckId);
  for (const [i, { a }] of record.rows.entries()) {
    const trial = deck.trials[i];
    assert.deepEqual(shown[i], [trial[a], trial[methods.find((m) => m !== a)]]);
  }
  const totals = tally([fileName]);
  assert.equal(totals.ballots, 1);
  for (const kind of channels)
    assert.deepEqual(totals.results[kind].match, {
      [methods[0]]: 2,
      [methods[1]]: 2,
      both: 0,
      neither: 0,
    });
  assert.equal(downloads.length, 1);
  assert.deepEqual(
    await page.evaluate(() => [globalThis.localStorage.length, globalThis.sessionStorage.length]),
    [0, 0],
  );
  await page.reload();
  await fresh();
  assert.deepEqual(errors, []);
}

async function check(edition, path) {
  const deck = buildDeck(edition);
  const html = renderPage(deck);
  const target = path ?? join(dir, deck.edition + '.html');
  if (path)
    assert.ok(readFileSync(path, 'utf8') === html, 'page differs from fresh synthetic output');
  else writeFileSync(target, html, { flag: 'wx' });
  const browser = await chromium.launch(channel ? { channel } : {});
  try {
    const page = await browser.newPage({
      offline: true,
      acceptDownloads: true,
      reducedMotion: 'reduce',
    });
    await exercise(page, target, deck);
  } finally {
    await browser.close();
  }
  console.log(
    'H15 offline review OK · 12 trials · 36 choices · 5 widths · balanced sides · lock, export, aggregate, reset · ' +
      deck.deckId,
  );
}
try {
  const args = process.argv.slice(2);
  if (!args.length) {
    await check();
    await check(emotionEdition);
  } else if (args[0] === '--emotion') {
    assert.ok(args.length <= 2);
    await check(emotionEdition, args[1]);
  } else {
    assert.equal(args.length, 1);
    await check(undefined, args[0]);
  }
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
