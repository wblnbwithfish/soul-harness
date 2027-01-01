/** Closed evaluation sets shared by the optional runner and the no-model report. */
import { stories, trials, challenge, confirmation } from './cases.mjs';
import { contrast } from './contrast.mjs';
import { unseen } from './unseen.mjs';
import { relations } from './relations.mjs';
import { validation } from './validation.mjs';

export const samples = [
  { set: 'initial', title: '原题', stories, trials },
  { set: 'challenge', title: '难题', ...challenge },
  { set: 'confirmation', title: 'S1 验证', ...confirmation },
  { set: 'contrast', title: '人物与反义', ...contrast },
  { set: 'unseen', title: '扩展题', ...unseen },
  { set: 'relations', title: '关系与态度', ...relations },
  { set: 'validation', title: 'S2 验证', ...validation },
];
export function resultPath(base, set) {
  if (!samples.some((s) => s.set === set)) throw new Error('unknown evaluation');
  return set === 'initial' ? base : base + '.' + set + '.json';
}
