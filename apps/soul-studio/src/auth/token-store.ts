export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const TOKEN_STORAGE_KEY = 'soul.studio.session.token';

function defaultStorage(): StorageLike | null {
  try {
    return globalThis.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Session-scoped token holder.
 *
 * The only persistent location is `sessionStorage`; strict mode keeps the token
 * in this object only. `localStorage`, cookies and URLs are never touched.
 */
export class TokenStore {
  readonly #storage: StorageLike | null;
  #memory: string | null = null;
  #remembered = false;
  #initialized = false;

  constructor(storage: StorageLike | null = defaultStorage()) {
    this.#storage = storage;
  }

  load(): string | null {
    // A refused storage write must never revive a previous admin credential.
    if (this.#initialized) return this.#memory;
    this.#initialized = true;
    try {
      const stored = this.#storage?.getItem(TOKEN_STORAGE_KEY) ?? null;
      if (stored !== null && stored.length > 0) {
        this.#remembered = true;
        this.#memory = stored;
      }
    } catch {
      // Storage can be disabled by the browser; fall through to memory.
    }
    return this.#memory;
  }

  save(token: string, remember: boolean): void {
    this.#initialized = true;
    const value = token.trim();
    this.#memory = value;
    this.#remembered = remember;
    try {
      if (remember) {
        this.#storage?.setItem(TOKEN_STORAGE_KEY, value);
      } else {
        this.#storage?.removeItem(TOKEN_STORAGE_KEY);
      }
    } catch {
      // Memory remains usable when the browser refuses storage.
    }
  }

  clear(): void {
    this.#initialized = true;
    this.#memory = null;
    this.#remembered = false;
    try {
      this.#storage?.removeItem(TOKEN_STORAGE_KEY);
    } catch {
      // Nothing else to clear.
    }
  }

  get remembered(): boolean {
    return this.#remembered;
  }
}
