/** SH-015. Two capability checks surround inference in the external adapter.
 * The bridge retains a committed-state guard, never a graph, passage or vector.
 */
import { createHash, randomBytes } from 'node:crypto';
import { Ajv } from 'ajv';
import {
  EPHEMERAL_KEYWORD,
  SEMANTIC_WINDOW as limits,
  associationReadRequestSchema,
  type AssociationHit,
  type AssociationReadRequest,
  type AssociationReadResponse,
  type MemoryNodeId,
  type PersonaId,
  type SemanticFragment,
  type SemanticSelection,
  type ResolveAssociation,
} from '@soul-harness/contracts';
import { openAssociationSnapshot, type Store } from '@soul-harness/persistence';
import { sessionForProjection, type ReadyProjection } from './association.js';
import { MemoryReadError, isMemoryReadError } from './read-errors.js';
import type { MemoryReadService, ReadMemoryInput } from './read-service.js';

const ajv = new Ajv({ strict: true, ownProperties: true, allErrors: false });
ajv.addKeyword(EPHEMERAL_KEYWORD);
const validate = ajv.compile<AssociationReadRequest>(associationReadRequestSchema);
const TTL_MS = 60_000;
const MAX_PENDING = 32;

export interface AssociationReadService {
  read(input: ReadMemoryInput & { readonly capabilityId: string }): AssociationReadResponse;
  dispose(): void;
}

interface Pending {
  readonly receipt: string;
  readonly personaId: PersonaId;
  readonly expires: number;
  readonly current: () => boolean;
  readonly order: string;
}

function refuse(): never {
  throw new MemoryReadError('untrusted_source');
}
function invalid(): never {
  throw new MemoryReadError('schema_invalid');
}

function requestOf(body: unknown): AssociationReadRequest {
  try {
    const value: unknown = structuredClone(body);
    if (validate(value)) return value;
    return invalid();
  } catch {
    return invalid();
  } finally {
    validate.errors = null;
  }
}

// An order mismatch would give a passage the score of a different passage.
// The digest is over opaque identifiers only and is never written or returned.
function orderOf(selection: SemanticSelection, rows: readonly SemanticFragment[]): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        selection.seedMode,
        selection.seedMode === 'explicit' ? selection.seedNodeIds : [],
        rows.map((r) => [r.nodeId, r.fragmentId]),
      ]),
    )
    .digest('hex');
}

function select(reads: MemoryReadService, snapshot: ReadyProjection, selection: SemanticSelection) {
  const { personaId, baseEpoch, baseVersion } = snapshot;
  const response = reads.read({
    boundPersonaId: personaId,
    body: { personaId, limit: limits.nodes, ...selection },
  });
  const { activeSet } = response;
  if (
    activeSet.personaId !== personaId ||
    activeSet.baseEpoch !== baseEpoch ||
    response.baseVersion !== baseVersion ||
    !snapshot.isCurrent()
  )
    refuse();
  const candidates: SemanticFragment[] = [];
  let bytes = 0,
    truncated = response.truncated === true;
  // Give every node a first chance before taking additional fragments.
  const rows = [...activeSet.fragments].sort((a, b) => a.ordinal - b.ordinal);
  for (const { nodeId, fragmentId, text } of rows) {
    if (!text?.trim()) continue;
    const size = Buffer.byteLength(text);
    if (
      size > limits.fragmentBytes ||
      bytes + size > limits.totalBytes ||
      candidates.length >= limits.fragments
    ) {
      truncated = true;
      continue;
    }
    candidates.push({ nodeId, fragmentId, text });
    bytes += size;
  }
  return { candidates, truncated };
}

function rank(
  snapshot: ReadyProjection,
  rows: readonly SemanticFragment[],
  input: ResolveAssociation,
) {
  const { personaId, baseEpoch } = snapshot;
  const epochs = new Map(snapshot.nodes.map((n) => [n.nodeId, n.contentEpoch]));
  const best = new Map<MemoryNodeId, { row: SemanticFragment; score: number }>();
  for (const [index, row] of rows.entries()) {
    const score = input.scores[index]!;
    if (score > (best.get(row.nodeId)?.score ?? -1)) best.set(row.nodeId, { row, score });
  }
  const candidates = Array.from(best, ([nodeId, { score }]) => {
    const contentEpoch = epochs.get(nodeId);
    if (contentEpoch === undefined) refuse();
    return { nodeId, contentEpoch, score };
  });
  const session = sessionForProjection(snapshot);
  try {
    let frame = session.step({
      now: 0,
      semanticScores: { personaId, baseEpoch, candidates },
      ...(input.emotion ? { emotion: input.emotion, bindEmotionToEvent: true } : {}),
    });
    const { foci } = frame;
    const peaks = new Map<MemoryNodeId, number>();
    let truncated = false;
    // Same one-shot cue, clock and peak ordering as H15. No resident scheduler.
    for (let i = 0; i <= 8; i++) {
      if (i) frame = session.step({ now: i * 200 });
      truncated ||= frame.truncatedNodes || frame.budgetHit || frame.truncatedCues;
      for (const node of frame.nodes)
        peaks.set(node.nodeId, Math.max(node.activation, peaks.get(node.nodeId) ?? 0));
      if (frame.idle) break;
    }
    const ordered = [...peaks]
      .sort(([a, x], [b, y]) => y - x || a.localeCompare(b, 'en'))
      .slice(0, limits.hits);
    return { ordered, foci, best, truncated };
  } finally {
    session.dispose();
  }
}

export function createAssociationReadService(options: {
  readonly store: Store;
  readonly reads: MemoryReadService;
  readonly now?: () => number;
}): AssociationReadService {
  const { store, reads, now = () => performance.now() } = options;
  const pending = new Map<string, Pending>();
  let closed = false;
  let busy = false;

  function perform(body: AssociationReadRequest, capabilityId: string): AssociationReadResponse {
    const { personaId, selection } = body;
    const t = now();
    if (!Number.isFinite(t)) refuse();
    for (const [key, p] of pending) if (t >= p.expires) pending.delete(key);
    const previous = pending.get(capabilityId);
    if (body.phase === 'resolve') {
      if (!previous || previous.receipt !== body.receipt || previous.personaId !== personaId)
        refuse();
      // Consume before any graph access. A stale or failed attempt cannot retry.
      pending.delete(capabilityId);
      if (!previous.current()) refuse();
    } else {
      if (!previous && pending.size >= MAX_PENDING) refuse();
      pending.delete(capabilityId);
    }

    const snapshot = openAssociationSnapshot(store, personaId);
    if (snapshot.status !== 'ready') refuse();
    const { baseVersion, baseEpoch } = snapshot;
    const { candidates, truncated } = select(reads, snapshot, selection);
    const order = orderOf(selection, candidates);
    if (body.phase === 'prepare') {
      if (closed || !snapshot.isCurrent()) refuse();
      const receipt = randomBytes(16).toString('hex');
      pending.set(capabilityId, {
        receipt,
        personaId,
        expires: t + TTL_MS,
        current: snapshot.isCurrent,
        order,
      });
      return {
        phase: 'prepared',
        personaId,
        baseEpoch,
        baseVersion,
        receipt,
        truncated,
        candidates,
      };
    }
    if (!previous || previous.order !== order || !previous.current()) refuse();
    if (candidates.length !== body.scores.length) invalid();
    const ranked = rank(snapshot, candidates, body);
    const hits: AssociationHit[] = [];
    let partial = truncated || ranked.truncated;
    if (ranked.ordered.length) {
      // A spread can reach a node outside the first window. Apply the normal
      // explicit read policy again and never expose its unrelated neighbours.
      const result = select(reads, snapshot, {
        seedMode: 'explicit',
        seedNodeIds: ranked.ordered.map(([id]) => id),
      });
      partial ||= result.truncated;
      for (const [nodeId, activation] of ranked.ordered) {
        const semantic = ranked.foci.semantic.includes(nodeId);
        const preferred = semantic ? ranked.best.get(nodeId)?.row.fragmentId : undefined;
        const row = result.candidates.find(
          (r) => r.nodeId === nodeId && (!preferred || r.fragmentId === preferred),
        );
        if (!row) {
          partial = true;
          continue;
        }
        hits.push({ ...row, activation, semantic, emotion: ranked.foci.emotion.includes(nodeId) });
      }
    }
    if (closed || !previous.current() || !snapshot.isCurrent() || !(now() < previous.expires))
      refuse();
    return {
      phase: 'resolved',
      personaId,
      baseVersion,
      baseEpoch,
      receipt: body.receipt,
      truncated: partial,
      hits,
    };
  }

  return {
    read({ body, boundPersonaId, capabilityId }) {
      if (
        busy ||
        closed ||
        typeof capabilityId !== 'string' ||
        !capabilityId ||
        capabilityId.length > 256
      )
        refuse();
      busy = true;
      try {
        const input = requestOf(body);
        if (input.personaId !== boundPersonaId) refuse();
        return perform(input, capabilityId);
      } catch (error) {
        if (isMemoryReadError(error)) throw error;
        throw new MemoryReadError('internal_error');
      } finally {
        busy = false;
      }
    },
    dispose() {
      closed = true;
      pending.clear();
    },
  };
}
