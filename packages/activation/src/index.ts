/**
 * @soul-harness/activation — SH-013 E6 spreading activation numeric engine.
 *
 * What this package IS:
 *   - deterministic, in-memory, read-only step(dt) propagation over a snapshot
 *   - lazy exponential decay, threshold/hub suppression, propagation budget, subgraph caps
 *
 * What this package is NOT:
 *   - no persistence/sqlite/file/network IO, no writes to authoritative memory tables
 *   - no fragment/payload content access, no vector embedding, no HTTP/daemon/logging
 *   - no cognition policy, rendering, forgetting or dreams
 */

export {
  ACTIVATION_DEFAULTS,
  ACTIVATION_LIMITS,
  type ActivationEngine,
  type ActivationGraphEdge,
  type ActivationGraphNode,
  type ActivationGraphSnapshot,
  type ActivationParams,
  type ActivationResult,
  type ActivationSeed,
  type ActivationStepInput,
  type ActivatedEdge,
  type ActivatedNode,
} from './types.js';

export {
  ACTIVATION_ERROR_CODES,
  ActivationError,
  type ActivationErrorCode,
  type ActivationErrorDetails,
} from './errors.js';

export {
  activationHubFactor,
  createActivationEngine,
  stepActivation,
  type CreateActivationEngineOptions,
} from './engine.js';

export {
  ASSOCIATION_LIMITS,
  type AssociationNode,
  type AssociationTick,
  type SemanticCue,
  type SemanticScores,
} from './cues.js';
export {
  createAssociationSession,
  type AssociationFrame,
  type AssociationGraph,
  type AssociationOptions,
  type AssociationSession,
} from './association.js';
