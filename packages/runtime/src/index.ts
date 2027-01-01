/**
 * @soul-harness/runtime — cognitive runtime.
 *
 * SH-008A: allocate the six core identities and the auxiliary `tsk` / `cnf`
 * forms. Clock, entropy, and occupancy are injectable. Collision retries, then
 * fails. It never overwrites and never accepts a caller-chosen id.
 *
 * SH-008B: in-process persona lifecycle on top of `@soul-harness/persistence`.
 * Create, query, start, suspend, resume, stop, restore by id, and normalize
 * STARTING / STOPPING to STOPPED. No epoch bump.
 *
 * SH-008C: in-process P1 ingress. Validate the stimulus, dedupe without
 * comparing bodies, map sessions, commit the envelope, and hold the body in
 * a per-persona TTL buffer. No Archive, no HTTP.
 *
 * SH-008D: Recovery (D2) and the in-process Scheduler (D3). The Scheduler
 * claims due tasks through persistence, dispatches registered handlers with
 * bounded concurrency, settles through CAS, and coordinates with Recovery via
 * a process-local Store lease.
 *
 * What this package is NOT yet, and must not pretend to be:
 *   - no checkpoint load/save orchestration and no Daemon wiring
 *   - no HTTP surface
 *   - no SQL in this package; persistence owns every statement
 *   - no Archive, Action Gateway, or Dream Sandbox
 *   - no path that accepts an externally chosen internal id
 *   - no claim that P1 `accepted` means audited, understood, or remembered
 */

export { RUNTIME_ERROR_CODES, RuntimeError, isRuntimeError } from './errors.js';
export type { RuntimeErrorCode } from './errors.js';

export { PERSONA_DISPLAY_NAME_MAX_LENGTH, createPersonaLifecycle } from './persona/lifecycle.js';
export type {
  PersonaCommitView,
  PersonaLifecycle,
  PersonaLifecycleOptions,
  PersonaQuery,
  PersonaRuntimeSnapshot,
  PersonaSnapshot,
  RuntimeLogFields,
  RuntimeLogger,
} from './persona/lifecycle.js';

export {
  ALLOCATABLE_PREFIXES,
  ID_ALLOCATION_MAX_ATTEMPTS,
  ID_ENTROPY_BYTES,
  allocateActionId,
  allocateConflictRecordId,
  allocateEventId,
  allocateId,
  allocateMemoryEdgeId,
  allocateMemoryFragmentId,
  allocateMemoryNodeId,
  allocatePersonaId,
  allocateRunId,
  allocateSessionId,
  allocateTaskId,
  allocateThreadId,
} from './ids/allocate.js';
export type { AllocateOptions, AllocatablePrefix } from './ids/allocate.js';

export { DEDUPE_BODY_UNVERIFIABLE_METRIC, createStimulusIngress } from './events/bus.js';
export type {
  AcceptStimulusInput,
  AcceptedStimulusHookInfo,
  BufferedStimulus,
  CloseSessionResult,
  IngressAccepted,
  IngressBackpressure,
  IngressChannelLimits,
  IngressDuplicate,
  IngressExpired,
  IngressMetrics,
  IngressPersistView,
  IngressRefused,
  IngressRejected,
  IngressResult,
  QueuedStimulus,
  SessionClosedHookInfo,
  StimulusIngress,
  StimulusIngressConfig,
  StimulusIngressOptions,
  TtlClose,
} from './events/bus.js';
export type { BufferCloseReason } from './events/bus.js';
export type { IngressScheduler, IngressTimer } from './events/buffer.js';

export { recoverRuntime } from './recovery/recover.js';
export type {
  RecoverRuntimeOptions,
  RecoveryIncomplete,
  RecoveryIncompleteDetail,
  RecoveryIncompleteReason,
  RecoveryPolicy,
  RecoveryReport,
} from './recovery/recover.js';
export { PER_PERSONA_SCAN_QUERIES, computeDefaultMaxScanQueries } from './recovery/budget.js';
export type { ScanQueryBudgetInput } from './recovery/budget.js';

export { createProjectionConsumer } from './notifications/projection.js';
export type {
  C6ProjectionBoundary,
  PersonaProjectionState,
  ProjectionAcceptResult,
  ProjectionCalibration,
  ProjectionCalibrationResult,
  ProjectionConsumer,
  ProjectionConsumerConfig,
  ProjectionConsumerOptions,
  ProjectionInvalidation,
  ProjectionMemberState,
  ProjectionMembershipChange,
  ProjectionMembershipResult,
  ProjectionNotification,
  ProjectionRecoverySignal,
  ProjectionSubscription,
} from './notifications/projection.js';

export { createRuntimeSnapshotService } from './notifications/snapshot.js';
export type {
  RuntimeAuthoritativeMembership,
  RuntimeAuthoritativeMembershipPersona,
  RuntimeAuthoritativeMembershipReadInput,
  RuntimeSnapshot,
  RuntimeSnapshotEventRow,
  RuntimeSnapshotPage,
  RuntimeSnapshotPersona,
  RuntimeSnapshotReadInput,
  RuntimeSnapshotService,
  RuntimeSnapshotServiceOptions,
  RuntimeSnapshotSubscription,
} from './notifications/snapshot.js';

export { createProjectionMembershipCoordinator } from './notifications/membership.js';
export type {
  MembershipTimers,
  ProjectionMembershipCoordinator,
  ProjectionMembershipCoordinatorOptions,
  RuntimeMembershipMessage,
  RuntimeMembershipState,
} from './notifications/membership.js';

export { createNotificationSubscriberLifecycle } from './notifications/subscriber-lifecycle.js';
export type {
  DisableSubscriberLifecycleInput,
  EnableSubscriberLifecycleInput,
  NotificationSubscriberLifecycle,
  RecordSubscriberDisconnectLifecycleInput,
  RegisterSubscriberLifecycleInput,
  SubscriberLifecycleOptions,
} from './notifications/subscriber-lifecycle.js';

export { createNotificationConsumerRouter } from './notifications/consumer-router.js';
export type { NotificationConsumerRouter } from './notifications/consumer-router.js';

export { createNotificationOperations } from './notifications/operations.js';
export { createNotificationManagementReads } from './notifications/management-reads.js';
export type {
  NotificationManagementReads,
  NotificationManagementReadsOptions,
  DeadLetterEntry,
  ListDlqInput,
  ListDlqResult,
  ListSubscribersInput,
  ListSubscribersResult,
} from './notifications/management-reads.js';
export type { NotificationOperations } from './notifications/operations.js';

export { createRetentionCoordinator } from './notifications/retention.js';
export type {
  RetentionCoordinator,
  RetentionCoordinatorConfig,
  RetentionCoordinatorOptions,
  RetentionCoordinatorState,
  RetentionCoordinatorStats,
  RetentionCoordinatorTimers,
  RetentionRunReport,
} from './notifications/retention.js';

export { createNotificationDispatcher } from './notifications/dispatcher.js';
export type {
  NotificationConsumer,
  NotificationDeliveryContext,
  NotificationDispatcher,
  NotificationDispatcherConfig,
  NotificationDispatcherOptions,
  NotificationDispatcherState,
  NotificationDispatcherStats,
  NotificationDispatcherTimers,
  RegisterSubscriberInput,
} from './notifications/dispatcher.js';

export { createScheduler } from './scheduler/scheduler.js';
export type {
  EnqueueTaskInput,
  ScopedTaskRef,
  SchedulerConfig,
  SchedulerOptions,
  SchedulerPolicy,
  SchedulerState,
  SchedulerStats,
  SchedulerTimers,
  TaskHandler,
  TaskHandlerContext,
  TaskScheduler,
  TickReport,
} from './scheduler/scheduler.js';

// SH-013 E5 memory encode submitter (submitter side only).
export {
  MEMORY_BATCH_MAX_BYTES,
  MEMORY_EDGE_DEFAULT_CONFIDENCE,
  MEMORY_EDGE_DEFAULT_DECAY,
  MEMORY_EDGE_DEFAULT_GAIN,
  MEMORY_EDGE_DEFAULT_WEIGHT,
  MEMORY_ENCODE_ATTEMPT_WAIT_MS,
  MEMORY_ENCODE_ATTENTION_OUTCOMES,
  MEMORY_ENCODE_TASK_KIND,
  MEMORY_FRAGMENT_MAX_BYTES,
  MEMORY_NODE_DEFAULT_METRIC,
} from './memory/constants.js';
export {
  MEMORY_SUBMIT_ERROR_CODES,
  MemorySubmitError,
  isMemorySubmitError,
} from './memory/errors.js';
export type { MemorySubmitErrorCode } from './memory/errors.js';
export { createMemorySubmitter } from './memory/submitter.js';
export type {
  MemoryEncodeCommittedMetadata,
  MemoryEncodeSubmitResult,
  MemoryEncodeSubmitter,
  MemorySubmitterOptions,
  MemoryWaiterTimers,
  MemoryWaitOutcome,
  SubmitProposalInput,
  WaitForProposalInput,
} from './memory/submitter.js';
export { createEncodeTaskHandler } from './memory/encode-task.js';
export type { EncodeTaskHandlerOptions } from './memory/encode-task.js';
export { createMemoryEncodeSessionCleanup } from './memory/session-cleanup.js';
export type {
  CancelSessionInput,
  CancelSessionResult,
  MemoryEncodeSessionCleanup,
  SessionCleanupOptions,
} from './memory/session-cleanup.js';
export { findEncodedNodesForEvent } from './memory/idempotency.js';

// SH-013 E6 read-only subjective memory API service.
export {
  MEMORY_READ_ERROR_CODES,
  MemoryReadError,
  isMemoryReadError,
} from './memory/read-errors.js';
export type { MemoryReadErrorCode } from './memory/read-errors.js';
export {
  MEMORY_READ_DEFAULT_LIMIT,
  MEMORY_READ_MAX_FRAGMENTS,
  MEMORY_READ_MAX_GRAPH_EDGES,
  MEMORY_READ_MAX_GRAPH_NODES,
  MEMORY_READ_MAX_RESPONSE_BYTES,
  createMemoryReadService,
} from './memory/read-service.js';
export type {
  MemoryReadService,
  MemoryReadServiceOptions,
  ReadMemoryInput,
} from './memory/read-service.js';

// SH-013 E7C trusted, opt-in observation and scheduling port.
export { beginObservedConsolidation } from './memory/consolidation.js';
export type {
  BeginConsolidationResult,
  ObservedConsolidation,
  ObservedConsolidationOptions,
  ObservedMemoryRead,
} from './memory/consolidation.js';

export {
  createAssociationReadService,
  type AssociationReadService,
} from './memory/association-read.js';

// SH-015 trusted, explicitly advanced association sessions.
export {
  openMemoryAssociation,
  type MemoryAssociation,
  type MemoryAssociationOptions,
  type OpenAssociationResult,
} from './memory/association.js';
