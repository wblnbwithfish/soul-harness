/**
 * One-shot plaintext handle (SH-013 E3 D4, plan §4.2 + Owner R1).
 *
 * The plaintext buffer lives in a `#private` field, so it is not an enumerable
 * property and cannot be reached by `JSON.stringify`, `util.inspect`, template
 * literals, or property-copy helpers. `toString`/`toJSON` are overridden with
 * content-free representations as defense in depth; the structural guarantee
 * is the private field itself.
 *
 * JS strings cannot be zeroed in place; this class zeroes its buffer on
 * `take()`/`dispose()`, but the returned string's lifetime is the caller's
 * responsibility (P3 plan §5.4.5 A2d).
 */

import { MemoryGraphError } from '../errors.js';

export class EphemeralText {
  #buffer: Buffer | null;
  #consumed = false;

  constructor(plaintext: string | Uint8Array) {
    if (typeof plaintext === 'string') {
      this.#buffer = Buffer.from(plaintext, 'utf8');
    } else if (plaintext instanceof Uint8Array) {
      // Copy so the caller can zero its buffer independently.
      this.#buffer = Buffer.alloc(plaintext.byteLength);
      this.#buffer.set(plaintext);
    } else {
      throw new MemoryGraphError('memory_invalid_argument', { details: { field: 'plaintext' } });
    }
  }

  get consumed(): boolean {
    return this.#consumed;
  }

  /** Returns the plaintext once, then zeroes the internal buffer. */
  take(): string {
    if (this.#consumed || this.#buffer === null) {
      throw new MemoryGraphError('memory_plaintext_consumed');
    }
    const buffer = this.#buffer;
    this.#buffer = null;
    this.#consumed = true;
    try {
      return buffer.toString('utf8');
    } finally {
      buffer.fill(0);
    }
  }

  /** Zeroes the buffer without reading it. Idempotent. */
  dispose(): void {
    if (this.#buffer !== null) {
      this.#buffer.fill(0);
      this.#buffer = null;
    }
    this.#consumed = true;
  }

  toString(): string {
    return `[EphemeralText consumed=${String(this.#consumed)}]`;
  }

  toJSON(): { readonly type: 'EphemeralText'; readonly consumed: boolean } {
    return { type: 'EphemeralText', consumed: this.#consumed };
  }
}
