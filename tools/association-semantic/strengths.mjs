/** One reference encoder's policy, deliberately outside the shared activation package.
 * This is a ranking strength, not a probability. Tune only on a separate corpus.
 */
import { clauses, comparePolarity, polarity } from './polarity.mjs';
import { compareRoles, questionClause, role } from './roles.mjs';

export const policy = Object.freeze({
  revision: 's2',
  maxCorrection: 0.12,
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

function describe(parts) {
  return { role: role(parts), polarity: polarity(parts) };
}

// Only the query can address the listener. Unwrap at most one polite lead
// and one recall question, with or without a comma. Keep the original
// wording for the encoder, stored passages and questions about recall itself.
function readQuery(text) {
  const parts = clauses(text);
  if (!parts.length) return describe(parts);
  parts[0] = parts[0].replace(/^请问(?:一下)?/u, '');
  if (!parts[0]) parts.shift();
  if (!parts.length) return describe(parts);

  // "记不记得密码" asks about remembering, not forgetting. A real
  // "不记得" is left untouched, including when there is no inner event.
  parts[0] = parts[0].replace(/^([你您]?还?)记不记得/u, '$1记得');
  const inner = parts.slice();
  inner[0] = inner[0].replace(/^(?:[你您]还?(?:记得|能想起|知道)|还?记得)/u, '');
  if (!inner[0]) inner.shift();
  if (!inner.length) return describe(parts);
  inner[0] = questionClause(inner[0]);
  if (inner.length === parts.length && inner[0] === parts[0]) return describe(parts);
  const claim = describe(inner);
  if (claim.role || claim.polarity.events.size || claim.polarity.denials.size) return claim;
  return describe(parts);
}

const read = (text) => describe(clauses(text));

// A role is a constraint, not a new score. The raw maximum still bounds
// which alternative may win, so rejecting it cannot promote a weak match.
function compare(query, candidate) {
  const roles = compareRoles(query.role, candidate.role);
  if (roles !== 'unknown' && roles !== 'aligned') return { veto: roles };
  const sign = comparePolarity(
    query.polarity,
    candidate.polarity,
    roles === 'aligned' ? query.role.kind : undefined,
  );
  if (sign === 'negation' || sign === 'opposite') return { veto: sign };
  if (roles === 'aligned') return { support: 'role-match' };
  if (query.role) return { missing: true };
  if (sign === 'aligned') return { support: 'state-match' };
  return {};
}

/** A graph neighbour need not describe the same event. Only evidence of a
 * conflict vetoes final text. Never send additional passages to the encoder. */
export function acceptAssociationHit(query, passage) {
  return query === passage || !compare(readQuery(query), read(passage)).veto;
}

export function assess(query, passages, cosines) {
  const original = strengths(cosines);
  if (passages.length !== original.length) throw new Error('unexpected batch size');
  const first = Math.max(...cosines);
  const skip = (reason) => ({ reason, scores: original.map(() => 0) });
  if (first < policy.floor) return skip('below');
  const exact = passages.map((p, i) => (p === query && cosines[i] === first ? 1 : 0));
  if (exact.some(Boolean)) return { reason: 'retrieved', scores: exact };

  const subject = readQuery(query);
  const evidence = passages.map((p) => compare(subject, read(p)));
  const eligible = evidence.map((e, i) => (!e.veto && !e.missing ? cosines[i] : -1));
  const best = Math.max(...eligible);
  const excluded = evidence.filter((e, i) => (e.veto || e.missing) && cosines[i] === first);
  const reason = excluded.map((e) => e.veto ?? 'uncertain').sort()[0] ?? 'competing';
  if (best < policy.floor) return skip(reason);
  const winner = evidence[eligible.indexOf(best)];
  // Explicit direction and agreement on a predicate are the only reasons
  // to reconsider a blocked or tied leader. Keep unqualified ties silent.
  const scores = strengths(eligible);
  if (!scores.some(Boolean)) return skip('competing');
  const changed = excluded.length > 0 || !original.some(Boolean);
  if (changed && (!winner.support || best < policy.strong || first - best > policy.maxCorrection))
    return skip(reason);
  if (subject.role || changed) {
    return {
      reason: winner.support ?? 'retrieved',
      scores: scores.map((s, i) => (eligible[i] === best ? s : 0)),
    };
  }
  return { reason: 'retrieved', scores };
}
