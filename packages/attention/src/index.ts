/**
 * @soul-harness/attention — SH-013 E5 minimal attention gate (DP2 = A).
 *
 * What this package IS:
 *   - a deterministic, configured envelope-metadata-only attention verdict
 *   - the closed list of attention outcomes that allow encoding
 *
 * What this package is NOT:
 *   - it never reads stimulus text, event bodies, or buffered content
 *   - no model calls, no persistence, no scheduler, no HTTP
 *   - no full attention algorithm, priorities, wake levels, or cognition loop
 */

import { isAttentionOutcome } from '@soul-harness/contracts';
import type { AdapterId, AttentionOutcome, SourceId } from '@soul-harness/contracts';

/** Outcomes that pass the E5 encoding gate (D7). */
export const ENCODE_ATTENTION_OUTCOMES = [
  'partially_aware',
  'fully_aware',
  'forced_control',
] as const;

export type EncodeAttentionOutcome = (typeof ENCODE_ATTENTION_OUTCOMES)[number];

/** Ordinary accepted external stimuli start here so the E5 gate can run. */
export const DEFAULT_ATTENTION_OUTCOME: AttentionOutcome = 'partially_aware';

export interface AttentionErrorDetails {
  readonly field: string;
}

export class AttentionError extends Error {
  readonly code = 'attention_invalid_argument' as const;
  readonly details: AttentionErrorDetails;

  constructor(details: AttentionErrorDetails) {
    super('attention argument is invalid');
    this.name = 'AttentionError';
    this.details = details;
  }
}

/**
 * Envelope metadata that may influence attention. Deliberately contains no
 * content field; the gate never asks for text.
 */
export interface AttentionEnvelopeMeta {
  readonly adapterId: AdapterId;
  readonly source: SourceId;
  readonly salience: number;
  readonly receivedAt: number;
  readonly occurredAt: number | null;
  readonly hasSession: boolean;
}

export interface AttentionRule {
  readonly source?: SourceId;
  readonly adapterId?: AdapterId;
  readonly outcome: AttentionOutcome;
}

export interface AttentionPolicyOptions {
  readonly defaultOutcome?: AttentionOutcome;
  readonly rules?: readonly AttentionRule[];
}

export interface AttentionGate {
  /** Envelope-only verdict. Reads no content and performs no IO. */
  evaluate(meta: AttentionEnvelopeMeta): AttentionOutcome;
}

function invalid(field: string): never {
  throw new AttentionError({ field });
}

function assertVerdict(
  value: unknown,
  field: string,
): asserts value is EncodeAttentionOutcome | 'ignored' | 'queued' {
  if (!isAttentionOutcome(value) || value === 'not_evaluated') {
    invalid(field);
  }
}

function assertMeta(meta: AttentionEnvelopeMeta): void {
  if (typeof meta !== 'object' || meta === null) {
    invalid('meta');
  }
  if (typeof meta.adapterId !== 'string' || meta.adapterId.length === 0) {
    invalid('adapterId');
  }
  if (typeof meta.source !== 'string' || meta.source.length === 0) {
    invalid('source');
  }
  if (typeof meta.salience !== 'number' || !Number.isFinite(meta.salience)) {
    invalid('salience');
  }
  if (
    typeof meta.receivedAt !== 'number' ||
    !Number.isSafeInteger(meta.receivedAt) ||
    meta.receivedAt < 0
  ) {
    invalid('receivedAt');
  }
  if (
    meta.occurredAt !== null &&
    (typeof meta.occurredAt !== 'number' ||
      !Number.isSafeInteger(meta.occurredAt) ||
      meta.occurredAt < 0)
  ) {
    invalid('occurredAt');
  }
  if (typeof meta.hasSession !== 'boolean') {
    invalid('hasSession');
  }
}

export function isEncodingAttentionOutcome(outcome: unknown): outcome is EncodeAttentionOutcome {
  return (
    typeof outcome === 'string' &&
    (ENCODE_ATTENTION_OUTCOMES as readonly string[]).includes(outcome)
  );
}

/**
 * Builds a gate from trusted configuration. `forced_control` is only reachable
 * through an operator-provided rule; stimulus metadata cannot choose it.
 */
export function createAttentionGate(options: AttentionPolicyOptions = {}): AttentionGate {
  if (typeof options !== 'object' || options === null) {
    invalid('options');
  }
  const defaultOutcome = options.defaultOutcome ?? DEFAULT_ATTENTION_OUTCOME;
  assertVerdict(defaultOutcome, 'defaultOutcome');

  const rawRules = options.rules ?? [];
  if (!Array.isArray(rawRules)) {
    invalid('rules');
  }
  const rules: AttentionRule[] = rawRules.map((rule, index) => {
    if (typeof rule !== 'object' || rule === null) {
      invalid(`rules[${index}]`);
    }
    assertVerdict(rule.outcome, `rules[${index}].outcome`);
    const normalized: { source?: SourceId; adapterId?: AdapterId; outcome: AttentionOutcome } = {
      outcome: rule.outcome,
    };
    if (rule.source !== undefined) {
      if (typeof rule.source !== 'string' || rule.source.length === 0) {
        invalid(`rules[${index}].source`);
      }
      normalized.source = rule.source;
    }
    if (rule.adapterId !== undefined) {
      if (typeof rule.adapterId !== 'string' || rule.adapterId.length === 0) {
        invalid(`rules[${index}].adapterId`);
      }
      normalized.adapterId = rule.adapterId;
    }
    if (normalized.source === undefined && normalized.adapterId === undefined) {
      invalid(`rules[${index}]`);
    }
    return normalized;
  });

  return {
    evaluate(meta: AttentionEnvelopeMeta): AttentionOutcome {
      assertMeta(meta);
      const matched = rules.find(
        (rule) =>
          (rule.source === undefined || rule.source === meta.source) &&
          (rule.adapterId === undefined || rule.adapterId === meta.adapterId),
      );
      return matched?.outcome ?? defaultOutcome;
    },
  };
}

/** Convenience wrapper for one-off evaluation with an explicit policy. */
export function evaluateAttention(
  meta: AttentionEnvelopeMeta,
  options: AttentionPolicyOptions = {},
): AttentionOutcome {
  return createAttentionGate(options).evaluate(meta);
}
