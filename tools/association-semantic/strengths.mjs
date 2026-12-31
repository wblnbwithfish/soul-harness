/** One reference encoder's policy, deliberately outside the shared activation package.
 * This is a ranking strength, not a probability. Tune only on a separate corpus.
 */
export const policy = Object.freeze({
  floor: 0.5,
  margin: 0.04,
  eventMargin: 0.05,
  strong: 0.65,
  activation: 0.7,
});
export function strengths(cosines) {
  if (!Array.isArray(cosines) || cosines.length > 32) throw new Error('invalid cosine batch');
  let first = -1,
    second = -1;
  for (const similarity of cosines) {
    if (!Number.isFinite(similarity) || Math.abs(similarity) > 1) throw new Error('invalid cosine');
    if (similarity > first) {
      second = first;
      first = similarity;
    } else if (similarity > second) second = similarity;
  }
  const { floor, margin, strong, activation } = policy;
  // Once two candidates both qualify, apply E1's 0.05 event separation
  // in activation space as well as the raw cosine margin.
  const calibratedGap = ((first - second) * (1 - activation)) / (1 - floor);
  const uncertain =
    first < floor ||
    first - second < margin ||
    (second >= strong && calibratedGap < policy.eventMargin);
  return cosines.map((s) => {
    if (uncertain || s < floor || (s !== first && s < strong)) return 0;
    return Math.min(1, activation + ((1 - activation) * (s - floor)) / (1 - floor));
  });
}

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
export function assess(query, passages, cosines) {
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
