/** Frozen S1 comparator for synthetic diagnostics only. Not used for live decisions. */
import { policy, strengths } from './strengths.mjs';

// A Chinese negator directly followed by a shared phrase is a reason
// to abstain. This cannot infer entailment, indirect antonyms or speaker roles.
function denied(text) {
  const phrases = new Set();
  const pattern =
    /(?:没有|没能|不再|并未|从未|未曾|没|未|不)([\p{Script=Han}]{2}|[\p{Script=Han}](?=$|[\p{P}\s]))/gu;
  for (const match of text.matchAll(pattern)) phrases.add(match[1]);
  return phrases;
}

function conflict(a, b) {
  const left = denied(a),
    right = denied(b);
  function affirmed(text, phrase) {
    if (Array.from(phrase).length > 1) return text.includes(phrase);
    // Only a Han character can reach this branch, never an arbitrary regex.
    return new RegExp(phrase + '(?:[了过着]|[\\p{P}\\s]|$)', 'u').test(text);
  }
  for (const phrase of left) if (affirmed(b, phrase) && !right.has(phrase)) return true;
  for (const phrase of right) if (affirmed(a, phrase) && !left.has(phrase)) return true;
  return false;
}

// The same guard applies regardless of candidate order. Reject the whole
// suggestion rather than silently promoting a weaker, unrelated candidate.
export function previous(query, passages, cosines) {
  const scores = strengths(cosines);
  if (passages.length !== scores.length) throw new Error('unexpected batch size');
  const first = Math.max(...cosines);
  const abstain = (reason) => ({ reason, scores: scores.map(() => 0) });
  if (first < policy.floor) return abstain('below');
  if (!scores.some(Boolean)) {
    const exact = passages.map((p, i) => (p === query && cosines[i] === first ? 1 : 0));
    if (exact.some(Boolean)) return { reason: 'retrieved', scores: exact };
    return abstain('competing');
  }
  for (const [i, score] of scores.entries()) {
    if (score > 0 && conflict(query, passages[i])) return abstain('negation');
  }
  return { reason: 'retrieved', scores };
}
