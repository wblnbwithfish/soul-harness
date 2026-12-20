/**
 * Vector index abstraction — interface placeholder only (SH-013 E3 D5).
 *
 * E3 defines the shape but ships no implementation and no table. E6 will
 * provide an in-memory volatile vector index and own forgetting rebuilds.
 */

import type { MemoryFragmentId, PersonaId } from '@soul-harness/contracts';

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
