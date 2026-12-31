import { lstatSync, readFileSync } from 'node:fs';
import { TextDecoder } from 'node:util';
import { buildDeck } from './generate.mjs';
import { summarize } from './scoring.mjs';

// Never echo file names, input text or individual answers in errors or output.
export function tally(paths) {
  const invalid = '请提供 1 至 100 份同一题库的有效评分文件，每份仅一次。';
  try {
    if (!paths.length || paths.length > 100) throw Error();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const records = paths.map((path) => {
      if (!/\.json$/iu.test(path)) throw Error();
      const info = lstatSync(path);
      if (!info.isFile() || info.size > 65536) throw Error();
      return JSON.parse(decoder.decode(readFileSync(path)));
    });
    const deck = buildDeck(records[0]?.edition);
    return { edition: deck.edition, deckId: deck.deckId, ...summarize(deck, records) };
  } catch {
    throw Error(invalid);
  }
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(tally(process.argv.slice(2)), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
