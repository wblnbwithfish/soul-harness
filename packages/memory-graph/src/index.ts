/**
 * @soul-harness/memory-graph — SH-013 E3 memory graph encryption capability.
 *
 * What this package IS:
 *   - AES-256-GCM AEAD primitives with mandatory AAD context binding
 *   - KeyProvider interface + injected in-memory key store (no file/env/disk)
 *   - encrypt/decrypt memory graph service over the E2 repositories
 *   - one-shot EphemeralText plaintext handles
 *   - temporary in-memory lexical index sessions (Plan A, discarded on close)
 *   - opaque group/causal-root consistency checks and fragment forget primitives
 *
 * What this package is NOT:
 *   - no cognition, no gate/mode switching (E4), no submitter (E5),
 *     no activation engine/API routes (E6), no forgetting transaction (E7)
 *   - no Archive domain or Archive keys (R1)
 *   - no persistent FTS/vector tables, no plaintext cache, no key material on disk
 */

export {
  MEMORY_GRAPH_ERROR_CODES,
  MEMORY_GRAPH_ERROR_MESSAGES,
  MemoryGraphError,
  isMemoryGraphError,
} from './errors.js';
export type { MemoryGraphErrorCode, MemoryGraphErrorDetails } from './errors.js';

export {
  AEAD_HEADER_BYTES,
  AEAD_KEY_BYTES,
  AEAD_MIN_BLOB_BYTES,
  AEAD_NONCE_BYTES,
  AEAD_TAG_BYTES,
  AEAD_VERSION,
  buildAad,
  decrypt,
  encrypt,
} from './crypto/aead.js';
export type { AeadContext, AeadDomain, AeadEntity, AeadField, AeadOptions } from './crypto/aead.js';

export {
  MEMORY_KEY_DOMAINS,
  createMemoryKeyProvider,
  validateKeyScope,
  validateKeyRequest,
  validateKeySeed,
} from './crypto/key-provider.js';
export type {
  InvalidateDomainInput,
  InvalidateKeyInput,
  KeyProvider,
  KeySeed,
  MemoryKeyDomain,
  MemoryKeyProvider,
  ResolveKeyInput,
} from './crypto/key-provider.js';

export { EphemeralText } from './service/ephemeral.js';

export { createMemoryGraphService } from './service/memory-graph-service.js';
export type {
  CreateMemoryEdgeInput,
  CreateMemoryFragmentInput,
  CreateMemoryNodeInput,
  ForgetFragmentResult,
  ForgetNodeFragmentsResult,
  GetMemoryFragmentResult,
  GetMemoryNodeResult,
  ListMemoryEdgesInput,
  ListMemoryNodesInput,
  MemoryEdgeChanges,
  MemoryEdgeView,
  MemoryFragmentView,
  MemoryGraphService,
  MemoryGraphServiceOptions,
  MemoryNodeMetadataChanges,
  MemoryNodeView,
  MemoryPayloadInput,
  ReplaceNodeContentInput,
  UpdateMemoryEdgeInput,
  UpdateMemoryNodeInput,
} from './service/memory-graph-service.js';

export {
  LEXICAL_INDEX_DEFAULT_BUDGET,
  LEXICAL_INDEX_DEFAULT_LIMIT,
  LEXICAL_INDEX_MAX_LIMIT,
  openLexicalIndexSession,
} from './index/lexical-index.js';
export type {
  LexicalIndexBudget,
  LexicalIndexHit,
  LexicalIndexSession,
  OpenLexicalIndexInput,
} from './index/lexical-index.js';

export {
  createVolatileVectorIndexCache,
  createInMemoryVectorIndexFactory,
  openVectorIndexSession,
  VECTOR_INDEX_BUILD_DEFAULT_BUDGET,
  VECTOR_INDEX_DEFAULT_DIMENSION,
  VECTOR_INDEX_DEFAULT_LIMIT,
  VECTOR_INDEX_DEFAULT_MAX_ENTRIES,
  VECTOR_INDEX_MAX_DIMENSION,
  VECTOR_INDEX_MAX_ENTRIES,
  VECTOR_INDEX_MAX_LIMIT,
} from './index/vector-index.js';
export type {
  OpenVectorIndexSessionInput,
  VectorIndexBuildBudget,
  VectorIndexCacheRefreshInput,
  VectorIndexEntry,
  VectorIndexFactory,
  VectorIndexOpenInput,
  VectorIndexSearchHit,
  VectorIndexSession,
  VolatileVectorIndexCache,
} from './index/vector-index.js';

export {
  DETERMINISTIC_EMBEDDING_ID,
  EMBEDDING_DEFAULT_DIMENSION,
  EMBEDDING_MAX_DIMENSION,
  createDeterministicEmbeddingProvider,
  embedDeterministicText,
} from './index/embedding.js';
export type { DeterministicEmbeddingOptions, EmbeddingProvider } from './index/embedding.js';
