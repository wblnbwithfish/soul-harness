/**
 * Repository set.
 *
 * One factory per table keeps the surface explicit; `createRepositories` is the
 * convenience entry point for callers that need several of them. Repositories
 * never expose the database handle, and every write goes through `withWrite`.
 */

import type { Store } from '../db/store.js';
import { createCheckpointRepository } from './checkpoint.js';
import { createAdapterRegistryRepository } from './adapter-registry.js';
import { createAdapterAuditRepository } from './adapter-audit.js';
import { createEventRepository } from './events.js';
import type { EventNotificationOptions } from './event-status-notifications.js';
export type { EventNotificationOptions } from './event-status-notifications.js';
import { createNotificationRepository } from './notifications.js';
import { createNotificationReadRepository } from './notification-reads.js';
import { createRetentionRepository } from './retention.js';
import { createDispositionRepository } from './dispositions.js';
import { pageEventSnapshot, readEventSnapshot } from './event-snapshot.js';
import { createPersonaRepository } from './personas.js';
import { createRuntimeStateRepository } from './runtime-state.js';
import { createSchemaMigrationsRepository } from './schema-migrations.js';
import { createSessionRepository } from './sessions.js';
import { createTaskRepository } from './tasks.js';
import { createActivationStateRepository } from './activation-states.js';
import { createFactualGateAuditRepository } from './factual-gate-audits.js';
import { createFactualRecordRepository } from './factual-records.js';
import { createMemoryEdgeRepository } from './memory-edges.js';
import { createMemoryConsolidationRepository } from './memory-consolidation.js';
import { createMemoryEncodeBatchRepository } from './memory-encode-batches.js';
import { createMemoryFragmentRepository } from './memory-fragments.js';
import { createMemoryNodeRepository } from './memory-nodes.js';
import {
  createMemoryKeyLedgerRepository,
  type MemoryKeyLedgerOptions,
} from './memory-key-ledger.js';
import { createMemoryForgetAftercareRepository } from './memory-forget-aftercare.js';
import { auditLegacyMemoryKeys } from './memory-key-audit.js';
import { createPersonaSecurityModeAuditRepository } from './security-mode-audits.js';
import {
  createErasureTombstoneRepository,
  forgetPersonaRecordsInTx,
} from './erasure-tombstones.js';

export { createCheckpointRepository } from './checkpoint.js';
export { createAdapterRegistryRepository } from './adapter-registry.js';
export { createAdapterAuditRepository } from './adapter-audit.js';
export type {
  AdapterAuditAction,
  AdapterAuditRecord,
  AdapterAuditRepository,
  InsertAdapterAuditInput,
} from './adapter-audit.js';
export type {
  AdapterRegistryRecord,
  AdapterRegistryRepository,
  AdapterRegistryStatus,
  InsertAdapterRegistryInput,
  RevokeAdapterRegistryInput,
  RotateAdapterRegistryInput,
} from './adapter-registry.js';
export type {
  CheckpointLoadResult,
  CheckpointRepository,
  SaveCheckpointInput,
  StoredCheckpoint,
} from './checkpoint.js';

export { createNotificationRepository } from './notifications.js';
export { createNotificationReadRepository } from './notification-reads.js';
export type {
  DeadLetterEntry,
  ListDlqInput,
  ListDlqResult,
  ListSubscribersInput,
  ListSubscribersResult,
  NotificationReadRepository,
} from './notification-reads.js';
export type {
  AcknowledgeNotificationInput,
  AcknowledgeNotificationResult,
  ClaimNextNotificationInput,
  ClaimNotificationResult,
  FailNotificationAttemptInput,
  FailNotificationAttemptResult,
  NotificationAttemptState,
  NotificationClaim,
  NotificationCursorRow,
  NotificationRepository,
  NotificationRow,
  NotificationSubscriberRow,
  NotificationSubscriberState,
  NotificationSubscriberStateValue,
  NotificationSubscriptionRef,
  RegisterNotificationSubscriberInput,
} from './notifications.js';

export { createRetentionRepository } from './retention.js';
export type {
  CleanupBlockReason,
  CleanupInput,
  CleanupPlan,
  CleanupReport,
  DisableSubscriberInput,
  DisconnectedActiveSubscriber,
  EnableSubscriberInput,
  EnableSubscriberResult,
  RecordSubscriberDisconnectInput,
  RetentionRepository,
} from './retention.js';

export { createDispositionRepository } from './dispositions.js';
export type {
  DeleteSubscriberInput,
  DeleteSubscriberResult,
  DispositionRepository,
  OperationAuthorization,
  ResyncSubscriberInput,
  ResyncSubscriberResult,
  SkipDlqInput,
  SkipDlqResult,
} from './dispositions.js';

export { createPersonaRepository } from './personas.js';
export type {
  CommitPersonaLifecycleInput,
  CommittedPersonaLifecycle,
  CompareAndSetSecurityModeInput,
  InsertPersonaInput,
  PersonaRepository,
  UpdatePersonaStateInput,
} from './personas.js';

export { createPersonaSecurityModeAuditRepository } from './security-mode-audits.js';
export type {
  AppendSecurityModeAuditInput,
  ListPersonaSecurityModeAuditPageInput,
  PersonaSecurityModeAuditRepository,
  PersonaSecurityModeAuditRow,
  SecurityModeSwitchDisposition,
} from './security-mode-audits.js';
export { SECURITY_MODE_SWITCH_DISPOSITIONS } from './security-mode-audits.js';

export {
  createErasureTombstoneRepository,
  forgetPersonaRecordsInTx,
} from './erasure-tombstones.js';
export type {
  ErasureTombstoneRepository,
  ErasureTombstoneRow,
  ForgetPersonaTxInput,
  ForgetPersonaTxResult,
  InsertErasureTombstoneInput,
  ListErasureTombstonePageInput,
} from './erasure-tombstones.js';

export { createMemoryNodeRepository } from './memory-nodes.js';
export type {
  InsertMemoryNodeInput,
  ListMemoryNodePageInput,
  MemoryNodePatch,
  MemoryNodeRepository,
  UpdateMemoryNodeCasInput,
} from './memory-nodes.js';

export { createMemoryFragmentRepository } from './memory-fragments.js';
export type { InsertMemoryFragmentInput, MemoryFragmentRepository } from './memory-fragments.js';

export { createMemoryEdgeRepository } from './memory-edges.js';
export type {
  InsertMemoryEdgeInput,
  ListMemoryEdgePageInput,
  MemoryEdgePatch,
  MemoryEdgeRepository,
  UpdateMemoryEdgeCasInput,
} from './memory-edges.js';

export {
  DEFAULT_KEY_CLAIM_LEASE_MS,
  DEFAULT_STAGED_RESERVATION_LEASE_MS,
  MEMORY_KEY_LEDGER_STATES,
  activateStagedKeyInTx,
  createMemoryKeyLedgerRepository,
  markKeyPendingDestroyInTx,
} from './memory-key-ledger.js';
export type {
  AbandonKeyReservationInput,
  AcquireOrphanReclaimInput,
  ActivateStagedKeyInput,
  ClaimKeyWorkInput,
  ClaimDestroyInput,
  FailKeyWorkInput,
  FencedKeyWriteInput,
  KeyDestructionOrigin,
  KeyLedgerTraceEvent,
  KeyLedgerTraceInfo,
  MarkPendingDestroyInput,
  MemoryKeyLedgerOptions,
  MemoryKeyLedgerRepository,
  MemoryKeyLedgerRow,
  MemoryKeyLedgerState,
  MemoryKeyOwnerKind,
  StageKeyReservationInput,
} from './memory-key-ledger.js';

export {
  AFTERCARE_BACKOFF_BASE_MS,
  AFTERCARE_BACKOFF_MAX_MS,
  AFTERCARE_DEFAULT_LEASE_MS,
  AFTERCARE_STEP_ORDER,
  aftercareBackoffMs,
  createMemoryForgetAftercareRepository,
  enqueueAftercareInTx,
} from './memory-forget-aftercare.js';
export type {
  AftercareOptions,
  AftercareRow,
  AftercareStep,
  AftercareStepsPending,
  ClaimAftercareInput,
  ClaimAftercareExactInput,
  ClearAftercareStepInput,
  EnqueueAftercareInput,
  FailAftercareInput,
  MemoryForgetAftercareRepository,
  RenewAftercareInput,
} from './memory-forget-aftercare.js';

export {
  auditFactualKeyPointers,
  auditLegacyMemoryKeys,
  summarizeFactualKeyAudit,
  summarizeLegacyKeyAudit,
} from './memory-key-audit.js';
export type {
  CrossTableDuplicateEvidence,
  DuplicateKeyEvidence,
  FactualKeyAuditReport,
  LegacyMemoryKeyAuditOptions,
  LegacyMemoryKeyAuditReport,
  RowKeyEvidence,
} from './memory-key-audit.js';

export {
  createMemoryConsolidationRepository,
  MAX_CONSOLIDATION_NODES,
} from './memory-consolidation.js';
export type {
  ConsolidationNode,
  ConsolidationCommit,
  ConsolidationCommitResult,
  ConsolidationSnapshot,
  MemoryConsolidationRepository,
} from './memory-consolidation.js';

export { createMemoryEncodeBatchRepository } from './memory-encode-batches.js';
export type {
  MemoryEncodeBatchInput,
  MemoryEncodeBatchRepository,
  MemoryEncodeBatchResult,
  MemoryEncodeCommittedResult,
  MemoryEncodeDuplicateResult,
  MemoryEncodeStaleReason,
  MemoryEncodeStaleResult,
} from './memory-encode-batches.js';

export {
  MAX_ACTIVATION_SNAPSHOT_ENTRIES,
  createActivationStateRepository,
} from './activation-states.js';
export type {
  ActivationStateEntry,
  ActivationStateRepository,
  ListActivationStatePageInput,
} from './activation-states.js';

export { createFactualRecordRepository } from './factual-records.js';
export type {
  FactualRecordRepository,
  InsertFactualRecordInput,
  ListFactualRecordPageInput,
} from './factual-records.js';

export { createFactualGateAuditRepository } from './factual-gate-audits.js';
export type {
  AppendFactualGateAuditInput,
  FactualGateAuditRepository,
  ListFactualGateAuditPageInput,
} from './factual-gate-audits.js';

export { ACTIVE_SESSION_EXTERNAL_ID_MAX_LENGTH, createSessionRepository } from './sessions.js';
export type {
  CloseSessionInput,
  InsertSessionInput,
  OpenActiveSessionInput,
  OpenActiveSessionResult,
  ScopedSessionId,
  SessionRepository,
} from './sessions.js';

export { createEventRepository } from './events.js';
export { pageEventSnapshot, readEventSnapshot } from './event-snapshot.js';
export type {
  EventSnapshot,
  EventSnapshotLimits,
  EventSnapshotPage,
  EventSnapshotPersona,
  EventSnapshotRow,
  EventSnapshotScope,
  PageEventSnapshotInput,
  ReadEventSnapshotInput,
} from './event-snapshot.js';
export type {
  CommitP1EventInput,
  EventRepository,
  ExpireActiveEventInput,
  RejectActiveEventInput,
  P1CommitOutcome,
  ScopedEventId,
  SetAttentionOutcomeInput,
} from './events.js';

export { createTaskRepository } from './tasks.js';
export type {
  ClaimNextTaskInput,
  CompleteTaskInput,
  FailExhaustedTaskInput,
  FailTaskInput,
  InsertQueuedTaskInput,
  ListTaskPageInput,
  NextDueTaskQuery,
  RecoverRunningTaskInput,
  ScopedTaskId,
  SetTaskStateInput,
  TaskAttemptFilter,
  TaskPayloadRefs,
  TaskRepository,
} from './tasks.js';

export { createRuntimeStateRepository } from './runtime-state.js';
export type { RuntimeStateRepository, UpsertRuntimeStateInput } from './runtime-state.js';

export { createSchemaMigrationsRepository } from './schema-migrations.js';
export type { SchemaMigrationsRepository } from './schema-migrations.js';

export { DEFAULT_LIST_LIMIT, JSON_SCHEMA_IDS, MAX_LIST_LIMIT } from './shared.js';

export function createRepositories(
  store: Store,
  eventNotificationOptions: EventNotificationOptions = {},
  maintenanceOptions: MemoryKeyLedgerOptions = {},
) {
  return {
    adapterRegistry: createAdapterRegistryRepository(store),
    adapterAudits: createAdapterAuditRepository(store),
    personas: createPersonaRepository(store),
    sessions: createSessionRepository(store),
    events: createEventRepository(store, eventNotificationOptions),
    eventSnapshot: { read: readEventSnapshot, page: pageEventSnapshot },
    notifications: createNotificationRepository(store),
    notificationReads: createNotificationReadRepository(store),
    retention: createRetentionRepository(store),
    dispositions: createDispositionRepository(store),
    tasks: createTaskRepository(store),
    runtimeState: createRuntimeStateRepository(store),
    checkpoints: createCheckpointRepository(store),
    schemaMigrations: createSchemaMigrationsRepository(store),
    memoryNodes: createMemoryNodeRepository(store, maintenanceOptions),
    memoryFragments: createMemoryFragmentRepository(store, maintenanceOptions),
    memoryEdges: createMemoryEdgeRepository(store),
    memoryConsolidation: createMemoryConsolidationRepository(store),
    memoryEncodes: createMemoryEncodeBatchRepository(store, maintenanceOptions),
    memoryKeyLedger: createMemoryKeyLedgerRepository(store, maintenanceOptions),
    memoryForgetAftercare: createMemoryForgetAftercareRepository(store, maintenanceOptions),
    auditLegacyMemoryKeys,
    activationStates: createActivationStateRepository(store),
    factualRecords: createFactualRecordRepository(store),
    factualGateAudits: createFactualGateAuditRepository(store),
    securityModeAudits: createPersonaSecurityModeAuditRepository(store),
    erasureTombstones: createErasureTombstoneRepository(store),
    forgetPersonaRecordsInTx,
  };
}

export type Repositories = ReturnType<typeof createRepositories>;
