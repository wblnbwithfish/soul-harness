/** D1. Only wrapped, independently sampled keys leave the daemon. */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

import {
  isMemoryGraphError,
  MemoryGraphError,
  validateKeyScope,
  validateKeyRequest,
  validateKeySeed,
  type InvalidateDomainInput,
  type KeyProvider,
  type ResolveKeyInput,
} from '@soul-harness/memory-graph';

import { openMemoryVault, prepareRoot, unavailable, type MemoryVault } from './memory-vault.js';

function wrap(key: Uint8Array, aad: string, value: Uint8Array): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(aad));
  return Buffer.concat([nonce, cipher.update(value), cipher.final(), cipher.getAuthTag()]);
}

function unwrap(key: Uint8Array, aad: string, blob: Uint8Array): Buffer {
  const decipher = createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12), {
    authTagLength: 16,
  });
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(blob.subarray(44));
  const result = decipher.update(blob.subarray(12, 44));
  try {
    decipher.final();
    return result;
  } catch {
    result.fill(0);
    unavailable();
  }
}

function address(vault: MemoryVault, ...fields: string[]): string {
  return createHmac('sha256', vault.root)
    .update('soul.memory.address.v1')
    .update(vault.store.id)
    .update(JSON.stringify(fields))
    .digest('hex');
}

function scopeOf(vault: MemoryVault, input: InvalidateDomainInput): string {
  return address(vault, 'scope', input.personaId, input.domain);
}

function locate(vault: MemoryVault, input: ResolveKeyInput) {
  const scope = scopeOf(vault, input);
  const pointer = address(vault, 'pointer', input.keyPointer);
  return { scope, pointer, aad: 'soul.content.v1/' + scope + '/' + pointer };
}

function withScope<T>(
  vault: MemoryVault,
  scope: string,
  create: boolean,
  action: (key: Buffer) => T,
): T {
  const wrapped = vault.store.getScope(scope);
  if (!wrapped && !create) unavailable();
  const aad = 'soul.scope.v1/' + scope;
  const key = wrapped ? unwrap(vault.root, aad, wrapped) : randomBytes(32);
  try {
    if (!wrapped) vault.store.addScope(scope, wrap(vault.root, aad, key));
    return action(key);
  } finally {
    key.fill(0);
  }
}

export interface LocalKeyProvider extends KeyProvider {
  open(): void;
  destroyAll(): void;
}

/** open() runs under the daemon lock. Never reopen a closed provider from a
 * late task. An I/O error must throw, not report an authoritative absence. */
export function createLocalKeyProvider(dataDir: string): LocalKeyProvider {
  let vault: MemoryVault | undefined;
  let prepared: ReturnType<typeof prepareRoot> | undefined;
  let ready = false;
  function access<T>(action: (current: MemoryVault | undefined) => T): T {
    if (!ready) unavailable();
    try {
      vault?.check();
      return action(vault);
    } catch (error) {
      if (isMemoryGraphError(error)) throw error;
      unavailable();
    }
  }

  return {
    open() {
      if (ready) unavailable();
      vault = openMemoryVault(dataDir);
      if (!vault) prepared = prepareRoot();
      ready = true;
    },
    injectKey(seed) {
      const input = validateKeySeed(seed);
      access(() => {
        if (!vault) {
          if (!prepared) unavailable();
          try {
            vault = openMemoryVault(dataDir, prepared);
          } catch {
            ready = false;
            prepared.key.fill(0);
            unavailable();
          } finally {
            prepared = undefined;
          }
        }
        const current = vault;
        if (!current) unavailable();
        const { scope, pointer, aad } = locate(current, input);
        const existing = current.store.get(scope, pointer);
        if (existing === null) throw new MemoryGraphError('memory_key_invalidated');
        if (existing)
          throw new MemoryGraphError('memory_invalid_argument', {
            details: { field: 'keyPointer' },
          });
        withScope(current, scope, true, (key) => {
          current.store.add(scope, pointer, wrap(key, aad, seed.key));
        });
      });
    },
    resolveKey(request) {
      const input = validateKeyRequest(request, 'resolveKey');
      return access((current) => {
        if (!current) throw new MemoryGraphError('memory_key_not_found');
        const { scope, pointer, aad } = locate(current, input);
        const wrapped = current.store.get(scope, pointer);
        if (wrapped === null) throw new MemoryGraphError('memory_key_invalidated');
        if (!wrapped) {
          throw new MemoryGraphError(
            current.store.hasPointer(pointer)
              ? 'memory_key_scope_mismatch'
              : 'memory_key_not_found',
          );
        }
        return withScope(current, scope, false, (key) => unwrap(key, aad, wrapped));
      });
    },
    invalidate(request) {
      const input = validateKeyRequest(request, 'invalidate');
      return access((current) => {
        if (!current) return false;
        const { scope, pointer } = locate(current, input);
        return current.store.destroy(scope, pointer);
      });
    },
    invalidateDomain(request) {
      const input = validateKeyScope(request, 'invalidateDomain');
      return access((current) =>
        current ? current.store.destroyScope(scopeOf(current, input)) : 0,
      );
    },
    destroyAll() {
      ready = false;
      prepared?.key.fill(0);
      prepared = undefined;
      const previous = vault;
      vault = undefined;
      try {
        previous?.close();
      } catch {
        unavailable();
      }
    },
  };
}
