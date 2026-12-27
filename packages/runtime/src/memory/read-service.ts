/**
 * SH-013 E6 read-only subjective memory read service (runtime orchestration).
 *
 * - Validates the frozen contracts `soul.memory.read.request.v1` Schema in
 *   strict ajv mode (unknown fields rejected); personal binding is enforced.
 * - Never writes: reads personas / graph views / fragments only; activation is a
 *   single stateless numeric step (DP2-A pure memory; DP4 seedMode default
 *   `explicit` = explicit `seedNodeIds` only, no valid seed -> empty active set).
 * - `seedMode: 'baseline'` is adapter opt-in only: a deterministic kernel baseline
 *   selects up to `maxSeeds` ACTIVE/FADING nodes by `accessibility × salience`,
 *   `vividness`, `updatedAt`, `nodeId` (non-cognitive, not a policy/strategy).
 *   Entry-strategy ownership stays with the external adapter; no automatic
 *   fallback, and no vector build on the read path (vector index is a separate
 *   memory-graph capability).
 * - Only decrypted fragments of selected active nodes are opened, consumed once
 *   and disposed; no response/cache/log plaintext retention.
 * - Persona epoch/version are rechecked before returning plaintext; stale epoch
 *   discards the active set and returns a valid empty set with the latest
 *   baseline (never old-epoch plaintext).
 */

import { Ajv } from 'ajv';
import type { ValidateFunction } from 'ajv';
import { EPHEMERAL_KEYWORD, isPersonaId, memoryReadRequestSchema } from '@soul-harness/contracts';
import type {
  ActiveMemoryEdge,
  ActiveMemoryFragment,
  ActiveMemoryNode,
  MemoryEdgeId,
  MemoryNodeId,
  MemoryReadRequest,
  MemoryReadResponse,
  PersonaEpoch,
  PersonaId,
} from '@soul-harness/contracts';
import { isMemoryGraphError, type MemoryGraphService } from '@soul-harness/memory-graph';
import { MAX_LIST_LIMIT, createRepositories, type Store } from '@soul-harness/persistence';
import {
  ACTIVATION_DEFAULTS,
  stepActivation,
  type ActivationGraphEdge,
  type ActivationGraphNode,
  type ActivationParams,
  type ActivationSeed,
} from '@soul-harness/activation';

import type { RuntimeLogger } from '../persona/lifecycle.js';
import { MemoryReadError } from './read-errors.js';

const ajv = new Ajv({ allErrors: false, strict: true });
ajv.addKeyword(EPHEMERAL_KEYWORD as unknown as Parameters<Ajv['addKeyword']>[0]);
const validateReadRequest: ValidateFunction = ajv.compile(
  memoryReadRequestSchema as unknown as Record<string, unknown>,
);

export const MEMORY_READ_DEFAULT_LIMIT = ACTIVATION_DEFAULTS.maxActiveNodes;
export const MEMORY_READ_MAX_GRAPH_NODES = 5_000;
export const MEMORY_READ_MAX_GRAPH_EDGES = 10_000;
export const MEMORY_READ_MAX_RESPONSE_BYTES = 256 * 1024;
export const MEMORY_READ_MAX_FRAGMENTS = 256;

export interface MemoryReadServiceOptions {
  readonly store: Store;
  readonly memoryGraph: MemoryGraphService;
  readonly logger?: RuntimeLogger;
  readonly now?: () => number;
  readonly activationDefaults?: Partial<ActivationParams>;
  readonly maxGraphNodes?: number;
  readonly maxGraphEdges?: number;
  readonly maxResponseBytes?: number;
}

export interface ReadMemoryInput {
  readonly body: unknown;
  readonly boundPersonaId: PersonaId;
}

export interface MemoryReadService {
  read(input: ReadMemoryInput): MemoryReadResponse;
  dispose(): void;
}

function safeLog(
  logger: RuntimeLogger | undefined,
  level: 'debug' | 'info' | 'warn' | 'error',
  event: string,
  fields: Readonly<Record<string, string | number | boolean | null>>,
): void {
  if (logger === undefined) return;
  try {
    logger[level](event, fields);
  } catch {
    // Diagnostics never alter a read result.
  }
}

function invalidRequest(): never {
  throw new MemoryReadError('schema_invalid');
}

function validateBody(body: unknown): MemoryReadRequest {
  const ok = validateReadRequest(body) === true;
  validateReadRequest.errors = null;
  if (!ok) invalidRequest();
  return body as MemoryReadRequest;
}

function isSkippableDecryptError(error: unknown): boolean {
  return (
    isMemoryGraphError(error) &&
    (error.code === 'memory_key_not_found' ||
      error.code === 'memory_key_invalidated' ||
      error.code === 'memory_key_invalid' ||
      error.code === 'memory_decrypt_failed' ||
      error.code === 'memory_key_scope_mismatch')
  );
}

function resolvePositiveOption(value: number | undefined, fallback: number, field: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new MemoryReadError('internal_error', { cause: new Error(`${field} invalid`) });
  }
  return value;
}

export function createMemoryReadService(options: MemoryReadServiceOptions): MemoryReadService {
  const repos = createRepositories(options.store);
  const clock = options.now ?? Date.now;
  const memoryGraph = options.memoryGraph;
  const maxGraphNodes = resolvePositiveOption(
    options.maxGraphNodes,
    MEMORY_READ_MAX_GRAPH_NODES,
    'maxGraphNodes',
  );
  const maxGraphEdges = resolvePositiveOption(
    options.maxGraphEdges,
    MEMORY_READ_MAX_GRAPH_EDGES,
    'maxGraphEdges',
  );
  const maxResponseBytes = resolvePositiveOption(
    options.maxResponseBytes,
    MEMORY_READ_MAX_RESPONSE_BYTES,
    'maxResponseBytes',
  );
  const maxSeeds = resolvePositiveOption(
    options.activationDefaults?.maxSeeds,
    ACTIVATION_DEFAULTS.maxSeeds,
    'maxSeeds',
  );
  let disposed = false;

  interface GraphSnapshot {
    readonly nodes: readonly ActivationGraphNode[];
    readonly nodeViews: ReadonlyMap<
      MemoryNodeId,
      {
        readonly kind: ActiveMemoryNode['kind'];
        readonly sourceImpression: ActiveMemoryNode['sourceImpression'];
        readonly emotionJson: ActiveMemoryNode['emotionJson'];
        readonly subjectiveTime: ActiveMemoryNode['subjectiveTime'];
        readonly lifecycle: ActivationGraphNode['lifecycle'];
        readonly vividness: number;
        readonly accessibility: number;
        readonly salience: number;
        readonly updatedAt: number;
      }
    >;
    readonly edges: readonly ActivationGraphEdge[];
    readonly edgeViews: ReadonlyMap<
      MemoryEdgeId,
      { readonly srcId: MemoryNodeId; readonly dstId: MemoryNodeId }
    >;
    readonly truncatedGraph: boolean;
  }

  const readGraphSnapshot = (personaId: PersonaId): GraphSnapshot => {
    const nodeViews = new Map<
      MemoryNodeId,
      {
        readonly kind: ActiveMemoryNode['kind'];
        readonly sourceImpression: ActiveMemoryNode['sourceImpression'];
        readonly emotionJson: ActiveMemoryNode['emotionJson'];
        readonly subjectiveTime: ActiveMemoryNode['subjectiveTime'];
        readonly lifecycle: ActivationGraphNode['lifecycle'];
        readonly vividness: number;
        readonly accessibility: number;
        readonly salience: number;
        readonly updatedAt: number;
      }
    >();
    const nodes: ActivationGraphNode[] = [];
    let afterNodeId: MemoryNodeId | undefined;
    let truncatedGraph = false;

    for (;;) {
      const views = memoryGraph.listNodes({
        personaId,
        limit: MAX_LIST_LIMIT,
        ...(afterNodeId === undefined ? {} : { afterId: afterNodeId }),
      });
      if (views.length === 0) break;
      for (const view of views) {
        if (nodes.length >= maxGraphNodes) {
          truncatedGraph = true;
          break;
        }
        nodes.push({
          nodeId: view.nodeId,
          personaId,
          lifecycle: view.lifecycle,
          contentEpoch: view.contentEpoch,
        });
        nodeViews.set(view.nodeId, {
          kind: view.kind,
          sourceImpression: view.sourceImpression,
          emotionJson: view.emotionJson,
          subjectiveTime: view.subjectiveTime,
          lifecycle: view.lifecycle,
          vividness: view.vividness,
          accessibility: view.accessibility,
          salience: view.salience,
          updatedAt: view.updatedAt,
        });
      }
      if (truncatedGraph) break;
      const last = views[views.length - 1];
      if (last === undefined || views.length < MAX_LIST_LIMIT) break;
      afterNodeId = last.nodeId;
    }

    const edges: ActivationGraphEdge[] = [];
    const edgeViews = new Map<MemoryEdgeId, { srcId: MemoryNodeId; dstId: MemoryNodeId }>();
    let afterEdgeId: MemoryEdgeId | undefined;
    for (;;) {
      const views = memoryGraph.listEdges({
        personaId,
        limit: MAX_LIST_LIMIT,
        ...(afterEdgeId === undefined ? {} : { afterId: afterEdgeId }),
      });
      if (views.length === 0) break;
      for (const view of views) {
        if (edges.length >= maxGraphEdges) {
          truncatedGraph = true;
          break;
        }
        if (!nodeViews.has(view.srcId) || !nodeViews.has(view.dstId)) continue;
        edges.push({
          edgeId: view.edgeId,
          personaId,
          srcId: view.srcId,
          dstId: view.dstId,
          relation: view.relation,
          weight: view.weight,
          gain: view.gain,
          decay: view.decay,
          confidence: view.confidence,
          directional: view.directional,
        });
        edgeViews.set(view.edgeId, { srcId: view.srcId, dstId: view.dstId });
      }
      if (truncatedGraph && edges.length >= maxGraphEdges) break;
      const last = views[views.length - 1];
      if (last === undefined || views.length < MAX_LIST_LIMIT) break;
      afterEdgeId = last.edgeId;
    }
    return { nodes, nodeViews, edges, edgeViews, truncatedGraph };
  };

  const buildBaselineSeeds = (
    snapshot: GraphSnapshot,
  ): { readonly seeds: ActivationSeed[]; readonly truncated: boolean } => {
    const eligible = [...snapshot.nodeViews.entries()].filter(
      ([, view]) => view.lifecycle === 'ACTIVE' || view.lifecycle === 'FADING',
    );
    eligible.sort(([nodeIdA, viewA], [nodeIdB, viewB]) => {
      const scoreA = viewA.accessibility * viewA.salience;
      const scoreB = viewB.accessibility * viewB.salience;
      if (scoreA !== scoreB) return scoreB - scoreA;
      if (viewA.vividness !== viewB.vividness) return viewB.vividness - viewA.vividness;
      if (viewA.updatedAt !== viewB.updatedAt) return viewB.updatedAt - viewA.updatedAt;
      return nodeIdA < nodeIdB ? -1 : nodeIdA > nodeIdB ? 1 : 0;
    });
    return {
      seeds: eligible.slice(0, maxSeeds).map(([nodeId]) => ({ nodeId, activation: 1 })),
      truncated: eligible.length > maxSeeds,
    };
  };

  interface AttemptResult {
    readonly status: 'stable' | 'empty';
    readonly response: MemoryReadResponse;
    readonly stats: {
      readonly nodeCount: number;
      readonly edgeCount: number;
      readonly fragmentCount: number;
      readonly skippedFragmentCount: number;
      readonly readBytes: number;
      readonly seedCount: number;
      readonly truncatedGraph: boolean;
      readonly truncatedNodes: boolean;
      readonly truncatedEdges: boolean;
      readonly truncatedSeeds: boolean;
    };
  }

  const emptyAttempt = (
    personaId: PersonaId,
    personaVersion: number,
    personaEpoch: number,
    seedCount: number,
    truncatedGraph: boolean,
  ): AttemptResult => ({
    status: 'empty',
    response: {
      baseVersion: personaVersion,
      activeSet: {
        personaId,
        baseEpoch: personaEpoch as PersonaEpoch,
        nodes: [],
        edges: [],
        fragments: [],
      },
      truncated: truncatedGraph,
      fragmentBudget: {
        maxFragments: MEMORY_READ_MAX_FRAGMENTS,
        maxBytes: maxResponseBytes,
        returnedFragments: 0,
        returnedBytes: 0,
        truncated: false,
      },
    },
    stats: {
      nodeCount: 0,
      edgeCount: 0,
      fragmentCount: 0,
      skippedFragmentCount: 0,
      readBytes: 0,
      seedCount,
      truncatedGraph,
      truncatedNodes: false,
      truncatedEdges: false,
      truncatedSeeds: false,
    },
  });

  const readOnce = (
    personaId: PersonaId,
    request: MemoryReadRequest,
    limit: number,
  ): AttemptResult | 'retry' => {
    const persona = repos.personas.getById(personaId);
    if (persona === null) throw new MemoryReadError('untrusted_source');
    const baseVersion = persona.version;
    const baseEpoch = persona.epoch as PersonaEpoch;
    const snapshot = readGraphSnapshot(personaId);

    let seeds: ActivationSeed[];
    let baselineTruncated = false;
    if ((request.seedMode ?? 'explicit') === 'baseline') {
      const baseline = buildBaselineSeeds(snapshot);
      seeds = baseline.seeds;
      baselineTruncated = baseline.truncated;
    } else {
      seeds = [];
      for (const seedNodeId of request.seedNodeIds ?? []) {
        const node = snapshot.nodeViews.get(seedNodeId);
        if (node === undefined) continue;
        if (node.lifecycle !== 'ACTIVE' && node.lifecycle !== 'FADING') continue;
        seeds.push({ nodeId: seedNodeId, activation: 1 });
      }
    }

    const activation = stepActivation({
      personaId,
      baseEpoch,
      now: clock(),
      dtMs: 0,
      seeds,
      graph: { personaId, nodes: snapshot.nodes, edges: snapshot.edges },
      params: { ...options.activationDefaults, maxActiveNodes: limit },
    });

    const checkSnapshot = (): AttemptResult | 'retry' | null => {
      const latest = repos.personas.getById(personaId);
      if (latest === null) throw new MemoryReadError('untrusted_source');
      if (latest.epoch !== baseEpoch) {
        return emptyAttempt(
          personaId,
          latest.version,
          latest.epoch,
          seeds.length,
          snapshot.truncatedGraph,
        );
      }
      return latest.version === baseVersion ? null : 'retry';
    };
    const beforeDecrypt = checkSnapshot();
    if (beforeDecrypt !== null) return beforeDecrypt;

    const activeNodes: ActiveMemoryNode[] = [];
    for (const node of activation.nodes) {
      const view = snapshot.nodeViews.get(node.nodeId);
      if (view === undefined) continue;
      activeNodes.push({
        nodeId: node.nodeId,
        kind: view.kind,
        activation: node.activation,
        sourceImpression: view.sourceImpression,
        emotionJson: view.emotionJson,
        subjectiveTime: view.subjectiveTime,
      });
    }
    const activeEdges: ActiveMemoryEdge[] = [];
    for (const edge of activation.edges) {
      const view = snapshot.edgeViews.get(edge.edgeId);
      if (view === undefined) continue;
      activeEdges.push({
        edgeId: edge.edgeId,
        srcId: view.srcId,
        dstId: view.dstId,
        relation: edge.relation,
        activation: edge.activation,
      });
    }

    const fragments: ActiveMemoryFragment[] = [];
    let skippedFragmentCount = 0;
    let readBytes = 0;
    let fragmentBudgetHit = false;
    for (const node of activeNodes) {
      const views = memoryGraph.listFragmentsByNode(personaId, node.nodeId, MAX_LIST_LIMIT);
      for (const fragmentView of views) {
        if (fragments.length >= MEMORY_READ_MAX_FRAGMENTS) {
          fragmentBudgetHit = true;
          break;
        }
        let result;
        try {
          result = memoryGraph.getFragment(personaId, fragmentView.fragmentId);
        } catch (error) {
          if (isSkippableDecryptError(error)) {
            skippedFragmentCount += 1;
            continue;
          }
          throw error;
        }
        if (result === null || result.text === null) {
          skippedFragmentCount += 1;
          continue;
        }
        try {
          const text = result.text.take();
          const bytes = Buffer.byteLength(text, 'utf8');
          if (readBytes + bytes > maxResponseBytes) {
            fragmentBudgetHit = true;
            break;
          }
          readBytes += bytes;
          fragments.push({
            fragmentId: fragmentView.fragmentId,
            nodeId: fragmentView.nodeId,
            ordinal: fragmentView.ordinal,
            text,
          });
        } finally {
          result.text.dispose();
        }
      }
      if (fragmentBudgetHit) break;
    }

    // Another connection can commit a forget between fetching a fragment and
    // resolving its still-live key. Fence the entire result after disposal,
    // including graph metadata, empty fragments and byte-budget truncation.
    const afterDecrypt = checkSnapshot();
    if (afterDecrypt !== null) return afterDecrypt;

    const truncated =
      snapshot.truncatedGraph ||
      activation.truncatedNodes ||
      activation.truncatedEdges ||
      activation.truncatedSeeds ||
      baselineTruncated ||
      fragmentBudgetHit;
    return {
      status: 'stable',
      response: {
        baseVersion,
        activeSet: {
          personaId,
          baseEpoch,
          nodes: activeNodes,
          edges: activeEdges,
          fragments,
        },
        truncated,
        fragmentBudget: {
          maxFragments: MEMORY_READ_MAX_FRAGMENTS,
          maxBytes: maxResponseBytes,
          returnedFragments: fragments.length,
          returnedBytes: readBytes,
          truncated: fragmentBudgetHit,
        },
      },
      stats: {
        nodeCount: activeNodes.length,
        edgeCount: activeEdges.length,
        fragmentCount: fragments.length,
        skippedFragmentCount,
        readBytes,
        seedCount: seeds.length,
        truncatedGraph: snapshot.truncatedGraph,
        truncatedNodes: activation.truncatedNodes,
        truncatedEdges: activation.truncatedEdges,
        truncatedSeeds: activation.truncatedSeeds || baselineTruncated,
      },
    };
  };

  return {
    read(input: ReadMemoryInput): MemoryReadResponse {
      if (disposed) throw new MemoryReadError('internal_error');
      try {
        if (typeof input !== 'object' || input === null)
          throw new MemoryReadError('schema_invalid');
        if (!isPersonaId(input.boundPersonaId)) {
          throw new MemoryReadError('untrusted_source');
        }
        const request = validateBody(input.body);
        if (request.personaId !== input.boundPersonaId) {
          throw new MemoryReadError('untrusted_source');
        }
        const limit = request.limit ?? MEMORY_READ_DEFAULT_LIMIT;
        const personaId = request.personaId;
        let result: AttemptResult | 'retry' = readOnce(personaId, request, limit);
        if (result === 'retry') {
          result = readOnce(personaId, request, limit);
          if (result === 'retry') {
            const latest = repos.personas.getById(personaId);
            if (latest === null) throw new MemoryReadError('untrusted_source');
            result = emptyAttempt(personaId, latest.version, latest.epoch, 0, false);
          }
        }
        if (result.stats.truncatedGraph) {
          safeLog(options.logger, 'warn', 'memory_read_graph_truncated', {
            personaId,
            nodeCount: result.stats.nodeCount,
            edgeCount: result.stats.edgeCount,
          });
        }
        if (result.stats.skippedFragmentCount > 0) {
          safeLog(options.logger, 'warn', 'memory_read_fragment_skipped', {
            personaId,
            skippedFragmentCount: result.stats.skippedFragmentCount,
          });
        }
        safeLog(options.logger, 'info', 'memory_read_completed', {
          personaId,
          baseVersion: result.response.baseVersion,
          baseEpoch: result.response.activeSet.baseEpoch,
          nodeCount: result.stats.nodeCount,
          edgeCount: result.stats.edgeCount,
          fragmentCount: result.stats.fragmentCount,
          readBytes: result.stats.readBytes,
          seedCount: result.stats.seedCount,
        });
        return result.response;
      } catch (error) {
        if (error instanceof MemoryReadError) {
          safeLog(options.logger, 'warn', 'memory_read_failed', {
            code: error.code,
            outcome: 'rejected',
          });
          throw error;
        }
        safeLog(options.logger, 'error', 'memory_read_failed', {
          code: 'internal_error',
          outcome: 'failed',
        });
        throw new MemoryReadError('internal_error', { cause: error });
      }
    },
    dispose(): void {
      disposed = true;
    },
  };
}
