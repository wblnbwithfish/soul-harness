import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { runTrials } from './trials.mjs';
import { dimensions, methods } from './scoring.mjs';

export function buildDeck() {
  const { deck } = runTrials();
  // Include the rubric so a changed option order cannot relabel an old vote.
  const deckId = createHash('sha256')
    .update(JSON.stringify({ deck, dimensions, methods }))
    .digest('hex');
  return { ...deck, deckId };
}

const source = (file) =>
  readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

export function renderPage(deck) {
  const script = source('scoring.mjs') + '\n' + source('review.mjs');
  const data = JSON.stringify(deck)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026');
  const parts = { __STYLE__: source('review.css'), __DECK__: data, __MODULE__: script };
  return source('review.html').replace(/__STYLE__|__DECK__|__MODULE__/gu, (slot) => parts[slot]);
}

export function generate(path) {
  const deck = buildDeck();
  const html = renderPage(deck);
  if (path !== '--check') writeFileSync(path, html, { flag: 'wx', mode: 0o600 });
  return { edition: deck.edition, deckId: deck.deckId, trials: deck.trials.length };
}

if (import.meta.main) {
  const [path, ...other] = process.argv.slice(2);
  if (!path || other.length || (path !== '--check' && !/\.html$/iu.test(path))) {
    console.error('用法  pnpm run review:sh015 新文件.html | --check');
    process.exitCode = 1;
  } else {
    const result = generate(path);
    console.log('H15 · ' + result.trials + ' 题 · ' + result.edition + ' · ' + result.deckId);
  }
}
