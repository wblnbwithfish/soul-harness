/**
 * A bounded, metadata-only snapshot. No payload, key pointer, fragment, event
 * body or factual record is selected. An over-limit graph is never silently
 * interpreted as a complete graph.
 */
import type {
  EmotionJson,
  MemoryEdgeId,
  MemoryNodeId,
  PersonaEpoch,
  PersonaId,
} from '@soul-harness/contracts';
import { readDatabaseOf } from '../db/read.js';
import { allRows, oneRow } from '../db/rows.js';
import type { Store } from '../db/store.js';
import { fromDbBoolean } from '../mapping.js';
import { decodeEmotionJson } from '../memory/emotion-codec.js';
import { currentTransactionMode, withRead } from '../tx/coordinator.js';
import type { MemoryNodeRow, MemoryEdgeRow } from '../types/rows.js';
import {
  assertPersonaId,
  assertSafeNonNegativeInt,
  assertSafePositiveInt,
  invalidArgument,
} from './p3-shared.js';

const MAX_NODES = 5000;
const MAX_EDGES = 10000;

type NodeRow = Pick<
  MemoryNodeRow,
  | 'personaId'
  | 'lifecycle'
  | 'contentEpoch'
  | 'stateVersion'
  | 'sourceImpression'
  | 'subjectiveTime'
> & {
  readonly nodeId: MemoryNodeId;
  readonly emotion: EmotionJson['vector'] | null;
};
type EdgeRow = Pick<
  MemoryEdgeRow,
  | 'personaId'
  | 'srcId'
  | 'dstId'
  | 'relation'
  | 'weight'
  | 'gain'
  | 'decay'
  | 'confidence'
  | 'directional'
  | 'stateVersion'
> & {
  readonly edgeId: MemoryEdgeId;
};

type Unavailable = { readonly status: 'not_running' | 'over_limit' | 'stale' };
interface Projection {
  readonly status: 'ready';
  readonly personaId: PersonaId;
  readonly baseEpoch: PersonaEpoch;
  readonly baseVersion: number;
  readonly nodes: readonly NodeRow[];
  readonly edges: readonly EdgeRow[];
}

export type AssociationSnapshot =
  Unavailable | (Projection & { readonly isCurrent: () => boolean });

// Matching order and limits are shared by the initial projection and the
// recheck. Each subquery can use the existing persona-prefixed index.
const OWNER = "SELECT epoch, version FROM personas WHERE id = ? AND state = 'RUNNING'";
const NODES = `SELECT id AS nodeId, persona_id AS personaId, lifecycle, content_epoch AS contentEpoch,
    state_version AS stateVersion, source_impression AS sourceImpression,
    subjective_time AS subjectiveTime, emotion_json AS emotionJson
  FROM memory_nodes WHERE persona_id = ? AND lifecycle IN ('ACTIVE','FADING')
  ORDER BY lifecycle, kind, rowid LIMIT ?`;
const EDGES = `SELECT id AS edgeId, persona_id AS personaId, src_id AS srcId, dst_id AS dstId,
    relation, weight, gain, decay, confidence, directional, state_version AS stateVersion
  FROM memory_edges WHERE persona_id = ? ORDER BY src_id, rowid LIMIT ?`;

// Compare the complete ordered rows, not a count, a sum, or a max version.
// A delete + insert can reuse a key and version. Preserve round-trip precision
// of edge weights and exclude emotion labels. No second JS graph is allocated.
type Guard = { epoch: number; version: number; nodes: string; edges: string };
function guard(store: Store, personaId: PersonaId): Guard | undefined {
  return withRead(store, (tx) =>
    oneRow<Guard>(
      tx.prepare(`
  SELECT epoch,version,
    (SELECT json_group_array(json_array(nodeId,lifecycle,contentEpoch,stateVersion,
       sourceImpression,subjectiveTime,emotionJson -> '$.vector')) FROM (${NODES})) AS nodes,
    (SELECT json_group_array(json_array(edgeId,srcId,dstId,relation,stateVersion,directional,
       printf('%!.17g:%!.17g:%!.17g:%!.17g',weight,gain,decay,confidence))) FROM (${EDGES})) AS edges
  FROM (${OWNER})`),
      personaId,
      MAX_NODES + 1,
      personaId,
      MAX_EDGES + 1,
      personaId,
    ),
  );
}

function project(store: Store, personaId: PersonaId): Projection | Unavailable {
  return withRead(store, (tx) => {
    const owner = oneRow<{ epoch: PersonaEpoch; version: number }>(tx.prepare(OWNER), personaId);
    if (!owner) return { status: 'not_running' } as const;
    assertSafePositiveInt(owner.epoch, 'epoch');
    assertSafeNonNegativeInt(owner.version, 'version');
    const nodes = allRows<Omit<NodeRow, 'emotion'> & { emotionJson: string | null }>(
      tx.prepare(NODES),
      personaId,
      MAX_NODES + 1,
    );
    if (nodes.length > MAX_NODES) return { status: 'over_limit' } as const;
    const edges = allRows<Omit<EdgeRow, 'directional'> & { directional: number }>(
      tx.prepare(EDGES),
      personaId,
      MAX_EDGES + 1,
    );
    if (edges.length > MAX_EDGES) return { status: 'over_limit' } as const;
    const eligible = new Set(nodes.map((n) => n.nodeId));
    return {
      status: 'ready',
      personaId,
      baseEpoch: owner.epoch,
      baseVersion: owner.version,
      nodes: nodes.map(({ emotionJson, ...rest }) => ({
        ...rest,
        emotion: decodeEmotionJson('emotion_json', emotionJson)?.vector ?? null,
      })),
      edges: edges
        .filter((edge) => eligible.has(edge.srcId) && eligible.has(edge.dstId))
        .map((edge) => ({
          ...edge,
          directional: fromDbBoolean('directional', edge.directional),
        })),
    } as const;
  });
}

// Only compare within the same connection, outside *every* transaction.
// data_version detects other connections, total_changes() detects our writes.
// A change is a hint to recheck this persona, not grounds to evict a different one.
function revision(store: Store): string {
  if (currentTransactionMode(store) !== 'idle')
    invalidArgument('transaction', 'association requires committed state');
  const db = readDatabaseOf(store);
  const external = db.prepare('PRAGMA main.data_version').get()?.['data_version'];
  const local = db.prepare('SELECT total_changes() AS changes').get()?.['changes'];
  assertSafeNonNegativeInt(external, 'dataVersion');
  assertSafeNonNegativeInt(local, 'totalChanges');
  return external + '/' + local;
}

export function openAssociationSnapshot(store: Store, personaId: PersonaId): AssociationSnapshot {
  assertPersonaId(personaId);
  let stamp = revision(store);
  const snapshot = project(store, personaId);
  if (snapshot.status !== 'ready') return snapshot;
  const original = guard(store, personaId);
  if (!original || stamp !== revision(store)) return { status: 'stale' };
  function isCurrent(): boolean {
    const before = revision(store);
    if (before === stamp) return true;
    const latest = guard(store, personaId);
    if (
      !original ||
      !latest ||
      latest.epoch !== original.epoch ||
      latest.version !== original.version ||
      latest.nodes !== original.nodes ||
      latest.edges !== original.edges ||
      before !== revision(store)
    )
      return false;
    stamp = before;
    return true;
  }
  return { ...snapshot, isCurrent };
}
