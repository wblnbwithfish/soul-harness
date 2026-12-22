/** SH-013 E5 submitter constants (Owner decisions). */

/** DP6: per-fragment UTF-8 text budget. */
export const MEMORY_FRAGMENT_MAX_BYTES = 8 * 1024;
/** DP6: whole-proposal UTF-8 text budget. */
export const MEMORY_BATCH_MAX_BYTES = 32 * 1024;

/** Node numeric defaults. */
export const MEMORY_NODE_DEFAULT_METRIC = 0.5;

/** Edge defaults. */
export const MEMORY_EDGE_DEFAULT_WEIGHT = 0.5;
export const MEMORY_EDGE_DEFAULT_GAIN = 1;
export const MEMORY_EDGE_DEFAULT_DECAY = 0.1;
export const MEMORY_EDGE_DEFAULT_CONFIDENCE = 0.5;

/** Outcome of the attention gate that may create/accept an encode. */
export const MEMORY_ENCODE_ATTENTION_OUTCOMES = [
  'partially_aware',
  'fully_aware',
  'forced_control',
] as const;

/** Task kind consumed by the Daemon scheduler handler map. */
export const MEMORY_ENCODE_TASK_KIND = 'stimulus.encode';

/** Default per-attempt wait for an adapter proposal (bounded by remaining TTL). */
export const MEMORY_ENCODE_ATTEMPT_WAIT_MS = 30_000;
