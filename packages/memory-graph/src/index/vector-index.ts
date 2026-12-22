/**
 * Volatile in-memory vector index (SH-013 E6 DP3-A; E3 interface placeholder now implemented).
 *
 * - Process memory only: no SQLite table, no migration, no file/WAL/network/log IO.
 * - Sessions are per persona; close()/remove() zero stored Float32Arrays.
 * - Search returns ids/scores only, never text or vectors.
 * - Embeddings come from an injected EmbeddingProvider; the default is the
 *   deterministic non-semantic baseline (E8/models may replace it later).
 * - No plaintext cache: build helper decrypts each fragment into EphemeralText,
 *   embeds the transient string, consumes/disposes the handle and stores only vectors.
 */

import type {
  MemoryFragmentId,
  MemoryNodeId,
  PersonaId,
  PersonaEpoch,
} from '@soul-harness/contracts';
import { MAX_LIST_LIMIT } from '@soul-harness/persistence';

import { isMemoryGraphError, MemoryGraphError } from '../errors.js';
import {
  assertEmbeddingProvider,
  createDeterministicEmbeddingProvider,
  EMBEDDING_DEFAULT_DIMENSION,
  EMBEDDING_MAX_DIMENSION,
  type EmbeddingProvider,
} from './embedding.js';
import type { MemoryGraphService } from '../service/memory-graph-service.js';
import {
  assertMemoryFragmentId,
  assertMemoryNodeId,
  assertPersonaId,
  assertPlainObject,
  assertPositiveInt,
  invalidArgument,
} from '../service/validators.js';

export interface VectorIndexEntry {
  readonly fragmentId: MemoryFragmentId;
  readonly vector: Float32Array;
}

export interface VectorIndexSearchHit {
  readonly fragmentId: MemoryFragmentId;
  readonly score: number;
}

export interface VectorIndexSession {
  readonly closed: boolean;
  upsert(entry: VectorIndexEntry): void;
  remove(fragmentId: MemoryFragmentId): boolean;
  search(
    vector: Float32Array,
    options?: { readonly limit?: number },
  ): readonly VectorIndexSearchHit[];
  close(): void;
}

export interface VectorIndexOpenInput {
  readonly personaId: PersonaId;
  readonly dimension: number;
  readonly budget?: { readonly maxEntries?: number };
}

export interface VectorIndexFactory {
  open(input: VectorIndexOpenInput): VectorIndexSession;
}

export const VECTOR_INDEX_DEFAULT_DIMENSION = EMBEDDING_DEFAULT_DIMENSION;
export const VECTOR_INDEX_MAX_DIMENSION = EMBEDDING_MAX_DIMENSION;
export const VECTOR_INDEX_DEFAULT_MAX_ENTRIES = 5_000;
export const VECTOR_INDEX_MAX_ENTRIES = 100_000;
export const VECTOR_INDEX_DEFAULT_LIMIT = 20;
export const VECTOR_INDEX_MAX_LIMIT = 100;
export const VECTOR_INDEX_BUILD_DEFAULT_BUDGET = Object.freeze({
  maxNodes: 1_000,
  maxFragments: 5_000,
});

function assertVector(
  value: unknown,
  dimension: number,
  field: string,
): asserts value is Float32Array {
  if (!(value instanceof Float32Array)) invalidArgument(field);
  if (value.length !== dimension) invalidArgument(field);
  for (let i = 0; i < value.length; i += 1) {
    if (!Number.isFinite(value[i])) invalidArgument(field);
  }
}

function resolveDimension(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > VECTOR_INDEX_MAX_DIMENSION
  ) {
    invalidArgument('dimension');
  }
  return value;
}

function resolveMaxEntries(value: unknown): number {
  if (value === undefined) return VECTOR_INDEX_DEFAULT_MAX_ENTRIES;
  assertPositiveInt(value, 'budget.maxEntries');
  if (value > VECTOR_INDEX_MAX_ENTRIES) invalidArgument('budget.maxEntries');
  return value;
}

class InMemoryVectorIndexSession implements VectorIndexSession {
  #closed = false;
  readonly #dimension: number;
  readonly #maxEntries: number;
  readonly #entries = new Map<MemoryFragmentId, Float32Array>();

  constructor(dimension: number, maxEntries: number) {
    this.#dimension = dimension;
    this.#maxEntries = maxEntries;
  }

  get closed(): boolean {
    return this.#closed;
  }

  upsert(entry: VectorIndexEntry): void {
    if (this.#closed) throw new MemoryGraphError('memory_index_session_closed');
    assertPlainObject(entry, 'entry');
    assertMemoryFragmentId(entry.fragmentId, 'fragmentId');
    assertVector(entry.vector, this.#dimension, 'vector');
    const existing = this.#entries.get(entry.fragmentId);
    if (existing !== undefined) {
      existing.fill(0);
      this.#entries.set(entry.fragmentId, new Float32Array(entry.vector));
      return;
    }
    if (this.#entries.size >= this.#maxEntries) {
      throw new MemoryGraphError('memory_index_budget_exceeded', {
        details: { budget: 'maxEntries' },
      });
    }
    this.#entries.set(entry.fragmentId, new Float32Array(entry.vector));
  }

  remove(fragmentId: MemoryFragmentId): boolean {
    if (this.#closed) throw new MemoryGraphError('memory_index_session_closed');
    assertMemoryFragmentId(fragmentId, 'fragmentId');
    const existing = this.#entries.get(fragmentId);
    if (existing === undefined) return false;
    existing.fill(0);
    this.#entries.delete(fragmentId);
    return true;
  }

  search(
    vector: Float32Array,
    options?: { readonly limit?: number },
  ): readonly VectorIndexSearchHit[] {
    if (this.#closed) throw new MemoryGraphError('memory_index_session_closed');
    assertVector(vector, this.#dimension, 'vector');
    let limit = VECTOR_INDEX_DEFAULT_LIMIT;
    if (options !== undefined) {
      assertPlainObject(options, 'options');
      if (options.limit !== undefined) {
        assertPositiveInt(options.limit, 'limit');
        if (options.limit > VECTOR_INDEX_MAX_LIMIT) invalidArgument('limit');
        limit = options.limit;
      }
    }
    let queryNorm = 0;
    for (let i = 0; i < vector.length; i += 1) {
      const value = vector[i] ?? 0;
      queryNorm += value * value;
    }
    if (!(queryNorm > 0)) return [];
    const queryMagnitude = Math.sqrt(queryNorm);
    const hits: VectorIndexSearchHit[] = [];
    for (const [fragmentId, stored] of this.#entries) {
      let dot = 0;
      let storedNorm = 0;
      for (let i = 0; i < stored.length; i += 1) {
        const storedValue = stored[i] ?? 0;
        dot += (vector[i] ?? 0) * storedValue;
        storedNorm += storedValue * storedValue;
      }
      if (!(storedNorm > 0)) continue;
      const score = dot / (queryMagnitude * Math.sqrt(storedNorm));
      if (!Number.isFinite(score)) continue;
      hits.push({ fragmentId, score: Math.max(-1, Math.min(1, score)) });
    }
    hits.sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;
      if (left.fragmentId < right.fragmentId) return -1;
      if (left.fragmentId > right.fragmentId) return 1;
      return 0;
    });
    return hits.slice(0, limit);
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const vector of this.#entries.values()) vector.fill(0);
    this.#entries.clear();
  }
}

export function createInMemoryVectorIndexFactory(): VectorIndexFactory {
  return {
    open(input: VectorIndexOpenInput): VectorIndexSession {
      assertPlainObject(input, 'input');
      assertPersonaId(input.personaId);
      const dimension = resolveDimension(input.dimension);
      let maxEntries = VECTOR_INDEX_DEFAULT_MAX_ENTRIES;
      if (input.budget !== undefined) {
        assertPlainObject(input.budget, 'budget');
        maxEntries = resolveMaxEntries(input.budget.maxEntries);
      }
      return new InMemoryVectorIndexSession(dimension, maxEntries);
    },
  };
}

export interface VectorIndexBuildBudget {
  readonly maxNodes?: number;
  readonly maxFragments?: number;
  readonly budget?: { readonly maxEntries?: number };
}

export interface OpenVectorIndexSessionInput {
  readonly personaId: PersonaId;
  readonly embeddingProvider?: EmbeddingProvider;
  readonly dimension?: number;
  readonly budget?: VectorIndexBuildBudget;
}

function resolveBuildBudget(budget: VectorIndexBuildBudget | undefined): {
  readonly maxNodes: number;
  readonly maxFragments: number;
  readonly maxEntries: number | undefined;
} {
  if (budget === undefined) {
    return {
      maxNodes: VECTOR_INDEX_BUILD_DEFAULT_BUDGET.maxNodes,
      maxFragments: VECTOR_INDEX_BUILD_DEFAULT_BUDGET.maxFragments,
      maxEntries: undefined,
    };
  }
  assertPlainObject(budget, 'budget');
  const raw = budget as {
    readonly maxNodes?: number;
    readonly maxFragments?: number;
    readonly budget?: { readonly maxEntries?: number };
  };
  const maxNodes = raw.maxNodes ?? VECTOR_INDEX_BUILD_DEFAULT_BUDGET.maxNodes;
  const maxFragments = raw.maxFragments ?? VECTOR_INDEX_BUILD_DEFAULT_BUDGET.maxFragments;
  assertPositiveInt(maxNodes, 'budget.maxNodes');
  assertPositiveInt(maxFragments, 'budget.maxFragments');
  if (raw.budget !== undefined) assertPlainObject(raw.budget, 'budget.budget');
  const maxEntries = raw.budget?.maxEntries;
  if (maxEntries !== undefined) resolveMaxEntries(maxEntries);
  return { maxNodes, maxFragments, maxEntries };
}

/**
 * Build a volatile vector session from decrypted eligible (ACTIVE/FADING)
 * fragment content. No plaintext is retained; fragment handles are consumed
 * and disposed immediately after embedding.
 */
export function openVectorIndexSession(
  service: MemoryGraphService,
  input: OpenVectorIndexSessionInput,
): VectorIndexSession {
  if (typeof service !== 'object' || service === null) invalidArgument('service');
  assertPlainObject(input, 'input');
  assertPersonaId(input.personaId);
  const personaId = input.personaId;
  const budget = resolveBuildBudget(input.budget);
  let provider: EmbeddingProvider;
  if (input.embeddingProvider === undefined) {
    provider = createDeterministicEmbeddingProvider(
      input.dimension === undefined ? {} : { dimension: resolveDimension(input.dimension) },
    );
  } else {
    assertEmbeddingProvider(input.embeddingProvider);
    if (
      input.dimension !== undefined &&
      resolveDimension(input.dimension) !== input.embeddingProvider.dimension
    ) {
      invalidArgument('dimension');
    }
    provider = input.embeddingProvider;
  }
  const dimension = resolveDimension(provider.dimension);
  const factory = createInMemoryVectorIndexFactory();
  const session = factory.open({
    personaId,
    dimension,
    ...(budget.maxEntries === undefined ? {} : { budget: { maxEntries: budget.maxEntries } }),
  });

  let nodeCount = 0;
  let fragmentCount = 0;
  let afterId: MemoryNodeId | undefined;
  try {
    for (;;) {
      const nodes = service.listNodes({
        personaId,
        limit: MAX_LIST_LIMIT,
        ...(afterId === undefined ? {} : { afterId }),
      });
      if (nodes.length === 0) break;
      for (const node of nodes) {
        nodeCount += 1;
        if (nodeCount > budget.maxNodes) {
          throw new MemoryGraphError('memory_index_budget_exceeded', {
            details: { budget: 'maxNodes' },
          });
        }
        if (node.lifecycle !== 'ACTIVE' && node.lifecycle !== 'FADING') continue;
        const fragments = service.listFragmentsByNode(personaId, node.nodeId, MAX_LIST_LIMIT);
        for (const fragment of fragments) {
          fragmentCount += 1;
          if (fragmentCount > budget.maxFragments) {
            throw new MemoryGraphError('memory_index_budget_exceeded', {
              details: { budget: 'maxFragments' },
            });
          }
          let result;
          try {
            result = service.getFragment(personaId, fragment.fragmentId);
          } catch (error) {
            if (
              isMemoryGraphError(error) &&
              (error.code === 'memory_key_not_found' ||
                error.code === 'memory_key_invalidated' ||
                error.code === 'memory_key_invalid' ||
                error.code === 'memory_decrypt_failed' ||
                error.code === 'memory_key_scope_mismatch')
            ) {
              continue;
            }
            throw error;
          }
          if (result === null || result.text === null) continue;
          try {
            const text = result.text.take();
            const vector = provider.embed(text);
            assertVector(vector, dimension, 'embedding');
            session.upsert({ fragmentId: fragment.fragmentId, vector });
          } finally {
            result.text.dispose();
          }
        }
      }
      const last = nodes[nodes.length - 1];
      if (last === undefined || nodes.length < MAX_LIST_LIMIT) break;
      afterId = last.nodeId;
    }
    return session;
  } catch (error) {
    session.close();
    throw error;
  }
}

export interface VectorIndexCacheRefreshInput {
  readonly service: MemoryGraphService;
  readonly personaId: PersonaId;
  readonly baseEpoch: PersonaEpoch;
  readonly embeddingProvider?: EmbeddingProvider;
  readonly dimension?: number;
  readonly budget?: VectorIndexBuildBudget;
}

export interface VolatileVectorIndexCache {
  refresh(input: VectorIndexCacheRefreshInput): VectorIndexSession;
  get(personaId: PersonaId): VectorIndexSession | null;
  invalidatePersona(personaId: PersonaId): void;
  invalidateNode(personaId: PersonaId, _nodeId?: MemoryNodeId): void;
  invalidateFragment(personaId: PersonaId, _fragmentId?: MemoryFragmentId): void;
  close(): void;
}

function graphFingerprint(
  service: MemoryGraphService,
  personaId: PersonaId,
  baseEpoch: PersonaEpoch,
): string {
  const parts: string[] = [String(baseEpoch)];
  let afterId: MemoryNodeId | undefined;
  for (;;) {
    const nodes = service.listNodes({
      personaId,
      limit: MAX_LIST_LIMIT,
      ...(afterId === undefined ? {} : { afterId }),
    });
    if (nodes.length === 0) break;
    for (const node of nodes) {
      parts.push(`${node.nodeId}:${String(node.contentEpoch)}:${node.lifecycle}`);
      if (node.lifecycle === 'ACTIVE' || node.lifecycle === 'FADING') {
        const fragments = service.listFragmentsByNode(personaId, node.nodeId, MAX_LIST_LIMIT);
        parts.push(
          `[${fragments.map((fragment) => `${fragment.fragmentId}@${fragment.ordinal}`).join(',')}]`,
        );
      }
    }
    const last = nodes[nodes.length - 1];
    if (last === undefined || nodes.length < MAX_LIST_LIMIT) break;
    afterId = last.nodeId;
  }
  return parts.join('|');
}

/**
 * Volatile vector cache keyed by persona epoch + contentEpoch/fragment metadata
 * fingerprint. Any contentEpoch change, lifecycle change, fragment change or
 * persona epoch change closes the old session and rebuilds lazily on refresh.
 * Never persists anything; holds only vectors after close/evict zeroed.
 */
export function createVolatileVectorIndexCache(): VolatileVectorIndexCache {
  const entries = new Map<
    PersonaId,
    { baseEpoch: PersonaEpoch; fingerprint: string; session: VectorIndexSession }
  >();

  const drop = (personaId: PersonaId): void => {
    const existing = entries.get(personaId);
    if (existing === undefined) return;
    existing.session.close();
    entries.delete(personaId);
  };

  return {
    refresh(input: VectorIndexCacheRefreshInput): VectorIndexSession {
      assertPlainObject(input, 'input');
      if (typeof input.service !== 'object' || input.service === null) invalidArgument('service');
      assertPersonaId(input.personaId);
      if (
        typeof input.baseEpoch !== 'number' ||
        !Number.isSafeInteger(input.baseEpoch) ||
        input.baseEpoch < 1
      ) {
        invalidArgument('baseEpoch');
      }
      const fingerprint = graphFingerprint(input.service, input.personaId, input.baseEpoch);
      const existing = entries.get(input.personaId);
      if (existing !== undefined && existing.fingerprint === fingerprint) {
        return existing.session;
      }
      drop(input.personaId);
      const session = openVectorIndexSession(input.service, {
        personaId: input.personaId,
        ...(input.embeddingProvider === undefined
          ? {}
          : { embeddingProvider: input.embeddingProvider }),
        ...(input.dimension === undefined ? {} : { dimension: input.dimension }),
        ...(input.budget === undefined ? {} : { budget: input.budget }),
      });
      entries.set(input.personaId, { baseEpoch: input.baseEpoch, fingerprint, session });
      return session;
    },
    get(personaId: PersonaId): VectorIndexSession | null {
      assertPersonaId(personaId);
      return entries.get(personaId)?.session ?? null;
    },
    invalidatePersona(personaId: PersonaId): void {
      assertPersonaId(personaId);
      drop(personaId);
    },
    invalidateNode(personaId: PersonaId, nodeId?: MemoryNodeId): void {
      assertPersonaId(personaId);
      if (nodeId !== undefined) assertMemoryNodeId(nodeId, 'nodeId');
      drop(personaId);
    },
    invalidateFragment(personaId: PersonaId, fragmentId?: MemoryFragmentId): void {
      assertPersonaId(personaId);
      if (fragmentId !== undefined) assertMemoryFragmentId(fragmentId, 'fragmentId');
      drop(personaId);
    },
    close(): void {
      for (const personaId of [...entries.keys()]) drop(personaId);
    },
  };
}
