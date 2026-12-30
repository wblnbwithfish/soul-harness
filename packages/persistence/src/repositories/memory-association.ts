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
import { verifySchema } from '../migrations/migrator.js';
import { currentTransactionMode, withRead, type ReadTx } from '../tx/coordinator.js';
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

const NODES = `SELECT id AS nodeId, persona_id AS personaId, lifecycle, content_epoch AS contentEpoch,
    state_version AS stateVersion, source_impression AS sourceImpression,
    subjective_time AS subjectiveTime, emotion_json AS emotionJson
  FROM main.memory_nodes WHERE persona_id = ? AND lifecycle IN ('ACTIVE','FADING')
  ORDER BY lifecycle, kind, rowid LIMIT ?`;
const EDGES = `SELECT id AS edgeId, persona_id AS personaId, src_id AS srcId, dst_id AS dstId,
    relation, weight, gain, decay, confidence, directional, state_version AS stateVersion
  FROM main.memory_edges WHERE persona_id = ? ORDER BY src_id, rowid LIMIT ?`;

// A snapshot may only be opened or checked against committed state. In
// particular, never join a caller's transaction with an older WAL snapshot.
function assertCommitted(store: Store): void {
  if (currentTransactionMode(store) !== 'idle' || readDatabaseOf(store).isTransaction)
    invalidArgument('transaction', 'association requires committed state');
}

interface Stamp {
  readonly epoch: PersonaEpoch;
  readonly version: number;
  readonly generation: number;
  readonly revision: number;
  readonly schemaVersion: number;
}

// Read both rows and the schema cookie in one SQLite snapshot. A dropped
// trigger must invalidate existing sessions even if no graph row changed.
function readStamp(tx: ReadTx, personaId: PersonaId): Stamp | undefined {
  const stamp = oneRow<Stamp>(
    tx.prepare(`
    SELECT p.epoch, p.version, g.generation, g.revision,
      (SELECT schema_version FROM main.pragma_schema_version) AS schemaVersion
    FROM main.personas AS p
    LEFT JOIN main.memory_graph_revisions AS g ON g.persona_id = p.id
    WHERE p.id = ? AND p.state = 'RUNNING'`),
    personaId,
  );
  if (!stamp) return undefined;
  assertSafePositiveInt(stamp.epoch, 'epoch');
  assertSafeNonNegativeInt(stamp.version, 'version');
  assertSafePositiveInt(stamp.generation, 'generation');
  assertSafeNonNegativeInt(stamp.revision, 'revision');
  assertSafeNonNegativeInt(stamp.schemaVersion, 'schemaVersion');
  return stamp;
}

// Capture only numbers and the owner, never a graph or a transaction handle.
function makeGuard(store: Store, personaId: PersonaId, original: Stamp): () => boolean {
  return () => {
    assertCommitted(store);
    const latest = withRead(store, (tx) => readStamp(tx, personaId));
    return (
      latest !== undefined &&
      latest.epoch === original.epoch &&
      latest.version === original.version &&
      latest.generation === original.generation &&
      latest.revision === original.revision &&
      latest.schemaVersion === original.schemaVersion
    );
  };
}

export function openAssociationSnapshot(store: Store, personaId: PersonaId): AssociationSnapshot {
  assertPersonaId(personaId);
  assertCommitted(store);
  const snapshot = withRead(store, (tx) => {
    // Even callers outside daemon startup must verify the producer triggers.
    verifySchema(store);
    const owner = readStamp(tx, personaId);
    if (!owner) return { status: 'not_running' } as const;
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
      isCurrent: makeGuard(store, personaId, owner),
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
  // A writer may have committed while we materialized the bounded projection.
  if (snapshot.status === 'ready' && !snapshot.isCurrent()) return { status: 'stale' };
  return snapshot;
}
