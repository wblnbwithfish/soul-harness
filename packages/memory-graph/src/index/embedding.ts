/**
 * EmbeddingProvider port + deterministic non-semantic baseline (SH-013 E6 DP3-A).
 *
 * The baseline is a pure local feature-hashing embedder: no model, no network,
 * no third-party dependency, no persistence, no logging. It is NOT a semantic
 * model; E8/models may inject a replacement provider through the same port.
 */

import { invalidArgument, assertPlainObject } from '../service/validators.js';

export interface EmbeddingProvider {
  readonly id: string;
  readonly dimension: number;
  embed(text: string): Float32Array;
}

export const EMBEDDING_DEFAULT_DIMENSION = 64;
export const EMBEDDING_MAX_DIMENSION = 1024;
export const DETERMINISTIC_EMBEDDING_ID = 'deterministic-hash-v1';

const TOKEN_RE = /[\p{L}\p{N}]+/gu;

function fnv1a(input: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function addHashedFeature(vector: Float32Array, feature: string, weight: number): void {
  const hash = fnv1a(feature);
  const index = hash % vector.length;
  const sign = (hash & 0x80000000) !== 0 ? -1 : 1;
  vector[index] = (vector[index] ?? 0) + sign * weight;
}

/**
 * Deterministic feature-hashing baseline: NFKC + lower-case, token features +
 * character trigrams, L2 normalized. Same text always yields the same vector;
 * empty/no-token text yields a zero vector.
 */
export function embedDeterministicText(text: string, dimension: number): Float32Array {
  if (typeof text !== 'string') invalidArgument('text');
  if (
    typeof dimension !== 'number' ||
    !Number.isSafeInteger(dimension) ||
    dimension < 1 ||
    dimension > EMBEDDING_MAX_DIMENSION
  ) {
    invalidArgument('dimension');
  }
  const normalized = text.normalize('NFKC').toLowerCase();
  const tokens = normalized.match(TOKEN_RE) ?? [];
  const vector = new Float32Array(dimension);
  for (const token of tokens) {
    addHashedFeature(vector, `w:${token}`, 1);
    const chars = Array.from(token);
    for (let i = 0; i + 2 < chars.length; i += 1) {
      addHashedFeature(
        vector,
        `g:${chars[i] ?? ''}${chars[i + 1] ?? ''}${chars[i + 2] ?? ''}`,
        0.5,
      );
    }
  }
  let sumSquares = 0;
  for (let i = 0; i < vector.length; i += 1) {
    const value = vector[i] ?? 0;
    sumSquares += value * value;
  }
  if (sumSquares > 0) {
    const norm = Math.sqrt(sumSquares);
    for (let i = 0; i < vector.length; i += 1) {
      vector[i] = (vector[i] ?? 0) / norm;
    }
  }
  return vector;
}

export interface DeterministicEmbeddingOptions {
  readonly dimension?: number;
  readonly id?: string;
}

export function createDeterministicEmbeddingProvider(
  options: DeterministicEmbeddingOptions = {},
): EmbeddingProvider {
  assertPlainObject(options, 'options');
  const raw = options as Record<string, unknown>;
  const rawDimension = raw['dimension'];
  const dimension = rawDimension === undefined ? EMBEDDING_DEFAULT_DIMENSION : rawDimension;
  if (
    typeof dimension !== 'number' ||
    !Number.isSafeInteger(dimension) ||
    dimension < 1 ||
    dimension > EMBEDDING_MAX_DIMENSION
  ) {
    invalidArgument('dimension');
  }
  const rawId = raw['id'];
  const id = rawId === undefined ? DETERMINISTIC_EMBEDDING_ID : rawId;
  if (typeof id !== 'string' || id.length === 0) invalidArgument('id');
  return {
    id,
    dimension,
    embed(text: string): Float32Array {
      return embedDeterministicText(text, dimension);
    },
  };
}

export function assertEmbeddingProvider(provider: unknown): asserts provider is EmbeddingProvider {
  if (typeof provider !== 'object' || provider === null) invalidArgument('embeddingProvider');
  const candidate = provider as Record<string, unknown>;
  if (typeof candidate['id'] !== 'string' || candidate['id'].length === 0) {
    invalidArgument('embeddingProvider.id');
  }
  if (
    typeof candidate['dimension'] !== 'number' ||
    !Number.isSafeInteger(candidate['dimension']) ||
    candidate['dimension'] < 1 ||
    candidate['dimension'] > EMBEDDING_MAX_DIMENSION
  ) {
    invalidArgument('embeddingProvider.dimension');
  }
  if (typeof candidate['embed'] !== 'function') invalidArgument('embeddingProvider.embed');
}
