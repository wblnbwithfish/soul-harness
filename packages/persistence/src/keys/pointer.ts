/**
 * Key pointer contract (SH-013 E2 D4).
 *
 * A pointer is an opaque token stored in a row; it is never key material.
 * Domains are kept disjoint by a mandatory prefix:
 *   - `subjective:` — memory_nodes.key_id / memory_fragments.key_id
 *   - `factual:`    — factual_records.enc_key_id
 *
 * Archive keys do not belong to this package: Daemon never holds them (R1), so
 * there is deliberately no Archive domain here. Generating, wrapping, rotating
 * and destroying keys is E3/E4 work, not persistence.
 */

export const KEY_DOMAINS = ['subjective', 'factual'] as const;

export type KeyDomain = (typeof KEY_DOMAINS)[number];

/** Opaque, path-free pointer token with a mandatory domain prefix. */
export const KEY_POINTER_PATTERN = '^(subjective|factual):[A-Za-z0-9._:-]{8,120}$' as const;

export type KeyPointer = string;

export interface ParsedKeyPointer {
  readonly domain: KeyDomain;
  readonly token: string;
}

const KEY_POINTER_RE = new RegExp(KEY_POINTER_PATTERN, 'u');

/** Parses a pointer into its domain and token; returns null when malformed. */
export function parseKeyPointer(value: unknown): ParsedKeyPointer | null {
  if (typeof value !== 'string') {
    return null;
  }
  const match = KEY_POINTER_RE.exec(value);
  if (match === null) {
    return null;
  }
  const separator = value.indexOf(':');
  return {
    domain: match[1] as KeyDomain,
    token: value.slice(separator + 1),
  };
}

export function isKeyPointer(value: unknown): value is KeyPointer {
  return parseKeyPointer(value) !== null;
}

/** True only when the pointer is well-formed and belongs to the requested domain. */
export function isKeyPointerFor(domain: KeyDomain, value: unknown): value is KeyPointer {
  const parsed = parseKeyPointer(value);
  return parsed !== null && parsed.domain === domain;
}
