import { describe, expect, it } from 'vitest';

import { TOKEN_STORAGE_KEY, TokenStore, type StorageLike } from '../src/auth/token-store';

class MemoryStorage implements StorageLike {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
}

describe('Studio token store', () => {
  it('uses session storage by default and can load it again', () => {
    const storage = new MemoryStorage();
    const store = new TokenStore(storage);
    store.save('  secret-token-123  ', true);
    expect(storage.values.get(TOKEN_STORAGE_KEY)).toBe('secret-token-123');
    expect(new TokenStore(storage).load()).toBe('secret-token-123');
    expect(store.remembered).toBe(true);
  });

  it('strict memory mode clears session storage and keeps only memory', () => {
    const storage = new MemoryStorage();
    const store = new TokenStore(storage);
    store.save('secret-token-123', true);
    store.save('strict-token', false);
    expect(storage.values.has(TOKEN_STORAGE_KEY)).toBe(false);
    expect(store.load()).toBe('strict-token');
    expect(store.remembered).toBe(false);
    expect(new TokenStore(storage).load()).toBeNull();
  });

  it('clears both storage and memory', () => {
    const storage = new MemoryStorage();
    const store = new TokenStore(storage);
    store.save('secret-token-123', true);
    store.clear();
    expect(storage.values.has(TOKEN_STORAGE_KEY)).toBe(false);
    expect(store.load()).toBeNull();
  });

  it('never falls back to stored admin access if the browser refuses new writes', () => {
    const store = new TokenStore({
      getItem: () => 'old-admin',
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => {
        throw new Error('read only');
      },
    });
    store.save('new-session', true);
    expect(store.load()).toBe('new-session');
    store.clear();
    expect(store.load()).toBeNull();
  });

  it('falls back to memory when storage throws', () => {
    const storage: StorageLike = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    const store = new TokenStore(storage);
    store.save('secret-token-123', true);
    expect(store.load()).toBe('secret-token-123');
  });
});
