/**
 * Internal safety helpers for the synchronous maintenance protocol.
 *
 * Three concerns live here:
 *   1. Error classification: external errors (providers, hooks, invalidators)
 *      are never trusted for log or persistence metadata. Only codes from the
 *      closed internal protocol sets (persistence, memory-graph, memory-dynamics
 *      and the fixed maintenance codes below) are preserved; everything else
 *      maps to a fixed, safe fallback code. Classification never throws, even
 *      for hostile getters, proxies or non-Error values.
 *   2. Sync-return inspection: the maintenance protocol is synchronous. A
 *      Promise/thenable returned by a provider, hook or invalidator must never
 *      be treated as a completed operation; its rejection is observed so it
 *      cannot surface as an unhandledRejection.
 *   3. Diagnostics: logger failures are observed without waiting for them or
 *      changing business outcomes.
 */

import { isPromise } from 'node:util/types';

import { MEMORY_GRAPH_ERROR_CODES } from '@soul-harness/memory-graph';
import { PERSISTENCE_ERROR_CODES } from '@soul-harness/persistence';

import { MEMORY_DYNAMICS_ERROR_CODES } from './errors.js';
import type { MaintenanceLogFields, MemoryMaintenanceLogger } from './maintenance.js';

/** Fixed, content-free internal codes emitted by maintenance code itself. */
export const MAINTENANCE_ERROR_CODES = [
  'internal_error',
  'key_invalidate_failed',
  'derived_invalidation_failed',
  'checkpoint_failed',
  'provider_invalid_return',
  'async_return_rejected',
  'key_ledger_row_missing',
  'key_ledger_unexpected_state',
  'key_claim_unavailable',
  'key_settlement_failed',
  'key_claim_lost',
  'aftercare_settlement_failed',
  'aftercare_claim_unavailable',
  'aftercare_row_missing',
  'aftercare_claim_lost',
] as const;

const TRUSTED_ERROR_CODES: ReadonlySet<string> = new Set<string>([
  ...PERSISTENCE_ERROR_CODES,
  ...MEMORY_GRAPH_ERROR_CODES,
  ...MEMORY_DYNAMICS_ERROR_CODES,
  ...MAINTENANCE_ERROR_CODES,
]);

/**
 * Classify an arbitrary thrown value into a trusted internal error code.
 * Never reads message/stack/name and never throws.
 */
export function classifyErrorCode(error: unknown, fallback = 'internal_error'): string {
  try {
    if ((typeof error === 'object' || typeof error === 'function') && error !== null) {
      const code = (error as { code?: unknown }).code;
      if (typeof code === 'string' && TRUSTED_ERROR_CODES.has(code)) {
        return code;
      }
    }
  } catch {
    // Hostile getter/proxy: fall through to the fixed safe fallback.
  }
  return fallback;
}

const discard = (): undefined => undefined;

function observePromise(promise: Promise<unknown>): void {
  // Native promises can shadow their own then/catch properties.
  Promise.prototype.then.call(promise, discard, discard);
}

/** Observe rejections without waiting. Unreadable then properties fail closed. */
function observeAsyncValue(value: unknown): boolean {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
    return false;
  }
  try {
    if (isPromise(value)) {
      observePromise(value);
      return true;
    }
    const then = (value as { then?: unknown }).then;
    if (typeof then !== 'function') {
      return false;
    }
    // Assimilate the captured method asynchronously, preserving its receiver.
    // A nonstandard async then method can also reject its own return promise,
    // which the ordinary resolution procedure would ignore.
    const captured = {
      then(resolve: (result: unknown) => void, reject: (reason: unknown) => void): void {
        const returned: unknown = Reflect.apply(then, value, [resolve, reject]);
        if (isPromise(returned)) observePromise(returned);
      },
    };
    observePromise(Promise.resolve(captured));
  } catch {
    // An unreadable return value cannot certify synchronous completion.
  }
  return true;
}

/** Keep metadata-only diagnostics outside the synchronous success/failure protocol. */
export function safeLog(
  logger: MemoryMaintenanceLogger | undefined,
  level: keyof MemoryMaintenanceLogger,
  event: string,
  fields: MaintenanceLogFields,
): void {
  if (logger === undefined) {
    return;
  }
  try {
    // A void-typed logger can still return a Promise at runtime.
    observeAsyncValue(logger[level](event, fields));
  } catch {
    // Never report a diagnostic failure through the same logger.
  }
}

export type SyncReturnInspection =
  | { readonly kind: 'value'; readonly value: unknown }
  | { readonly kind: 'async'; readonly errorCode: 'async_return_rejected' };

/**
 * Inspect the synchronous return value of a callback. Promise/thenable
 * results (including objects whose `then` getter throws) are rejected as
 * invalid async returns. Plain synchronous values are returned unchanged.
 */
export function inspectSyncReturn(value: unknown): SyncReturnInspection {
  return observeAsyncValue(value)
    ? { kind: 'async', errorCode: 'async_return_rejected' }
    : { kind: 'value', value };
}

export type ProviderInvalidateInspection =
  | { readonly ok: true; readonly removed: boolean }
  | { readonly ok: false; readonly errorCode: 'provider_invalid_return' | 'async_return_rejected' };

/**
 * `KeyProvider.invalidate` is strictly synchronous boolean:
 *   true  -> key material actually removed
 *   false -> key already absent (idempotent completion, not counted as removed)
 * Anything else (undefined, null, numbers, strings, objects, Promise/thenable)
 * is an invalid return and must take the failure-settlement path.
 */
export function inspectProviderInvalidateResult(value: unknown): ProviderInvalidateInspection {
  const inspected = inspectSyncReturn(value);
  if (inspected.kind === 'async') {
    return { ok: false, errorCode: 'async_return_rejected' };
  }
  if (value === true) {
    return { ok: true, removed: true };
  }
  if (value === false) {
    return { ok: true, removed: false };
  }
  return { ok: false, errorCode: 'provider_invalid_return' };
}

/** Safe property/function probe for external option objects (never throws). */
export function hasFunctionProperty(value: unknown, key: string): boolean {
  try {
    return (
      (typeof value === 'object' || typeof value === 'function') &&
      value !== null &&
      typeof (value as Record<string, unknown>)[key] === 'function'
    );
  } catch {
    return false;
  }
}
