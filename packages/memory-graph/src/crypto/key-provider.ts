/**
 * KeyProvider interface and in-memory implementation (SH-013 E3 D3, plan §3).
 *
 * E3 delivers only an injected, purely in-process key store: no file reads,
 * no environment reads, no writes, no logging. File master keys, wrapping,
 * rotation, and destruction state machines belong to E7/Daemon. There is no
 * `archive` domain (R1).
 */

import { isPersonaId } from '@soul-harness/contracts';
import type { PersonaId } from '@soul-harness/contracts';
import { isKeyPointerFor } from '@soul-harness/persistence';
import type { KeyDomain, KeyPointer } from '@soul-harness/persistence';

import { MemoryGraphError } from '../errors.js';
import { AEAD_KEY_BYTES } from './aead.js';

export const MEMORY_KEY_DOMAINS = ['subjective', 'factual'] as const;
export type MemoryKeyDomain = (typeof MEMORY_KEY_DOMAINS)[number];

export interface KeySeed {
  readonly personaId: PersonaId;
  readonly domain: MemoryKeyDomain;
  readonly keyPointer: KeyPointer;
  /** 32-byte raw content key; copied on injection. */
  readonly key: Uint8Array;
}

export interface ResolveKeyInput {
  readonly personaId: PersonaId;
  readonly domain: MemoryKeyDomain;
  readonly keyPointer: KeyPointer;
}

export interface InvalidateKeyInput {
  readonly personaId: PersonaId;
  readonly domain: MemoryKeyDomain;
  readonly keyPointer: KeyPointer;
}

export interface InvalidateDomainInput {
  readonly personaId: PersonaId;
  readonly domain: MemoryKeyDomain;
}

export interface KeyProvider {
  /** Returns an independent copy; the caller must zero it after use. */
  resolveKey(input: ResolveKeyInput): Uint8Array;
  /** Zeroes and removes the key; true only when this exact entry existed. */
  invalidate(input: InvalidateKeyInput): boolean;
  /**
   * Zeroes and removes every held key for one (personaId, domain), writes exact
   * composite-key tombstones for each destroyed pointer, and returns the count.
   */
  invalidateDomain(input: InvalidateDomainInput): number;
  /**
   * Trusted in-memory injection (same validation as constructor seeds). New
   * pointers are accepted; an exact tombstoned pointer fails closed.
   */
  injectKey(seed: KeySeed): void;
  /** Zeroes every held key. Intended for shutdown/test cleanup. */
  destroyAll?(): void;
}

export interface MemoryKeyProvider extends KeyProvider {
  destroyAll(): void;
}

function invalidArgument(field: string): never {
  throw new MemoryGraphError('memory_invalid_argument', { details: { field } });
}

function invalidPointer(): never {
  throw new MemoryGraphError('memory_key_pointer_invalid', { details: { field: 'keyPointer' } });
}

function assertDomain(domain: unknown): asserts domain is MemoryKeyDomain {
  if (domain !== 'subjective' && domain !== 'factual') {
    throw new MemoryGraphError('memory_key_pointer_invalid', { details: { field: 'domain' } });
  }
}

function assertRequest(input: unknown, operation: string): ResolveKeyInput {
  if (typeof input !== 'object' || input === null) {
    invalidArgument(operation);
  }
  const candidate = input as Partial<ResolveKeyInput>;
  if (!isPersonaId(candidate.personaId)) {
    invalidArgument('personaId');
  }
  assertDomain(candidate.domain);
  if (!isKeyPointerFor(candidate.domain, candidate.keyPointer)) {
    invalidPointer();
  }
  return {
    personaId: candidate.personaId,
    domain: candidate.domain,
    keyPointer: candidate.keyPointer,
  };
}

function compositeKey(input: {
  readonly personaId: PersonaId;
  readonly domain: MemoryKeyDomain;
  readonly keyPointer: KeyPointer;
}): string {
  return `${input.personaId}\n${input.domain}\n${input.keyPointer}`;
}

function pointerOf(composite: string): string {
  const parts = composite.split('\n');
  return parts[2] ?? '';
}

function validateSeed(seed: KeySeed): {
  readonly id: string;
  readonly stored: Buffer;
} {
  if (typeof seed !== 'object' || seed === null) {
    invalidArgument('seeds');
  }
  if (!isPersonaId(seed.personaId)) {
    invalidArgument('personaId');
  }
  if (!MEMORY_KEY_DOMAINS.includes(seed.domain as KeyDomain)) {
    throw new MemoryGraphError('memory_key_pointer_invalid', { details: { field: 'domain' } });
  }
  if (!isKeyPointerFor(seed.domain, seed.keyPointer)) {
    invalidPointer();
  }
  if (!(seed.key instanceof Uint8Array) || seed.key.byteLength !== AEAD_KEY_BYTES) {
    throw new MemoryGraphError('memory_key_invalid');
  }
  const id = compositeKey(seed);
  // Copy so caller-owned buffers cannot alias or mutate stored key material.
  const stored = Buffer.alloc(AEAD_KEY_BYTES);
  stored.set(seed.key);
  return { id, stored };
}

/** Builds the in-memory key store from injected seeds. Never touches disk/env. */
export function createMemoryKeyProvider(seeds: readonly KeySeed[]): MemoryKeyProvider {
  if (!Array.isArray(seeds)) {
    invalidArgument('seeds');
  }
  const keys = new Map<string, Buffer>();
  const tombstones = new Set<string>();

  for (const seed of seeds) {
    const { id, stored } = validateSeed(seed);
    if (keys.has(id) || tombstones.has(id)) {
      stored.fill(0);
      invalidArgument('seeds');
    }
    keys.set(id, stored);
  }

  function findForeignPointer(pointer: string, ownId: string): boolean {
    for (const id of keys.keys()) {
      if (id !== ownId && pointerOf(id) === pointer) {
        return true;
      }
    }
    for (const id of tombstones) {
      if (id !== ownId && pointerOf(id) === pointer) {
        return true;
      }
    }
    return false;
  }

  return {
    resolveKey(input: ResolveKeyInput): Uint8Array {
      const request = assertRequest(input, 'resolveKey');
      const id = compositeKey(request);
      if (tombstones.has(id)) {
        throw new MemoryGraphError('memory_key_invalidated');
      }
      const stored = keys.get(id);
      if (stored === undefined) {
        // Distinguish "wrong persona/domain for this pointer" from "unknown
        // pointer" without revealing which persona owns the pointer.
        if (findForeignPointer(request.keyPointer, id)) {
          throw new MemoryGraphError('memory_key_scope_mismatch');
        }
        throw new MemoryGraphError('memory_key_not_found');
      }
      const copy = Buffer.alloc(stored.byteLength);
      copy.set(stored);
      return copy;
    },

    invalidate(input: InvalidateKeyInput): boolean {
      const request = assertRequest(input, 'invalidate');
      const id = compositeKey(request);
      const stored = keys.get(id);
      if (stored === undefined) {
        return false;
      }
      stored.fill(0);
      keys.delete(id);
      tombstones.add(id);
      return true;
    },

    invalidateDomain(input: InvalidateDomainInput): number {
      if (typeof input !== 'object' || input === null) {
        invalidArgument('invalidateDomain');
      }
      if (!isPersonaId(input.personaId)) {
        invalidArgument('personaId');
      }
      assertDomain(input.domain);
      const prefix = `${input.personaId}\n${input.domain}\n`;
      let count = 0;
      for (const [id, stored] of keys) {
        if (!id.startsWith(prefix)) {
          continue;
        }
        stored.fill(0);
        keys.delete(id);
        tombstones.add(id);
        count += 1;
      }
      return count;
    },

    injectKey(seed: KeySeed): void {
      const { id, stored } = validateSeed(seed);
      if (tombstones.has(id)) {
        stored.fill(0);
        throw new MemoryGraphError('memory_key_invalidated');
      }
      if (keys.has(id)) {
        stored.fill(0);
        invalidArgument('keyPointer');
      }
      keys.set(id, stored);
    },

    destroyAll(): void {
      for (const stored of keys.values()) {
        stored.fill(0);
      }
      keys.clear();
      tombstones.clear();
    },
  };
}

/** Compile-time proof that the supported domain list stays closed. */
export const MEMORY_KEY_DOMAINS_MATCH_PERSISTENCE: ReadonlyArray<KeyDomain> = MEMORY_KEY_DOMAINS;
