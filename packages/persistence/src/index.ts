/**
 * @soul-harness/persistence — SQLite storage foundation.
 *
 * What this package IS:
 *   - store lifecycle (open / close) with the documented pragmas
 *   - migrations: loading, checksum verification, transactional execution
 *   - schema verification against the expected P1 shape
 *   - transactions (`withWrite` / `withRead`), field mapping, checkpoints (C)
 *   - repositories for the six P1 tables
 *   - P3 storage foundation (SH-013 E2): 0007-0009 schema, key pointers,
 *     memory/factual/activation/gate-audit repositories, wal_checkpoint primitive
 *
 * What this package is NOT and must never become:
 *   - no business semantics: it never decides whether an event matters, whether
 *     something should be remembered, or what the persona should do
 *   - no Archive access, no Archive keys, no decryption
 *   - no direct exposure of the SQLite handle to other packages
 *   - no raw stimulus content in any long-lived table
 */

export { openStore } from './db/open-store.js';
export type { OpenStoreOptions } from './db/open-store.js';
export { Store } from './db/store.js';

export { PERSISTENCE_ERROR_CODES, PersistenceError, isPersistenceError } from './errors.js';
export type { PersistenceErrorCode } from './errors.js';

export { defaultMigrationsDir, migrate, verifySchema } from './migrations/migrator.js';
export {
  checksumOfSql,
  createMigrationFile,
  loadMigrationsFromDir,
  normalizeMigrations,
  normalizeSqlText,
} from './migrations/load.js';
export { P1_INDEXES, P1_TABLE_COLUMNS } from './migrations/expected-schema.js';
export type { P1TableName } from './migrations/expected-schema.js';
export type {
  AppliedMigration,
  MigrateOptions,
  MigrateResult,
  MigrationFile,
} from './migrations/types.js';

export { isStoreUnusable, withRead, withWrite } from './tx/coordinator.js';
export type { NotPromise, ReadTx, Tx } from './tx/coordinator.js';

export { walCheckpointTruncate } from './db/wal-checkpoint.js';
export type { WalCheckpointResult } from './db/wal-checkpoint.js';

export {
  KEY_DOMAINS,
  KEY_POINTER_PATTERN,
  isKeyPointer,
  isKeyPointerFor,
  parseKeyPointer,
} from './keys/pointer.js';
export type { KeyDomain, KeyPointer, ParsedKeyPointer } from './keys/pointer.js';
export { firstKeyword } from './tx/statements.js';
export type { GuardedStatement, StatementRunResult } from './tx/statements.js';

export {
  JSON_COLUMN_SCHEMA_KEY,
  camelizeRow,
  decodeJsonColumn,
  encodeJsonColumn,
  fromDbBoolean,
  isMappedPair,
  toCamelCase,
  toDbBoolean,
  toSnakeCase,
} from './mapping.js';

export {
  createRepositories,
  createCheckpointRepository,
  createAdapterRegistryRepository,
  createAdapterAuditRepository,
  createNotificationRepository,
  createNotificationReadRepository,
  createRetentionRepository,
  createDispositionRepository,
  ACTIVE_SESSION_EXTERNAL_ID_MAX_LENGTH,
  createEventRepository,
  pageEventSnapshot,
  readEventSnapshot,
  createPersonaRepository,
  createRuntimeStateRepository,
  createSchemaMigrationsRepository,
  createSessionRepository,
  createTaskRepository,
  createMemoryNodeRepository,
  createMemoryFragmentRepository,
  createMemoryEdgeRepository,
  createMemoryEncodeBatchRepository,
  createActivationStateRepository,
  createFactualRecordRepository,
  createFactualGateAuditRepository,
  createPersonaSecurityModeAuditRepository,
  createErasureTombstoneRepository,
  forgetPersonaRecordsInTx,
  MAX_ACTIVATION_SNAPSHOT_ENTRIES,
  DEFAULT_LIST_LIMIT,
  JSON_SCHEMA_IDS,
  MAX_LIST_LIMIT,
} from './repositories/index.js';
export type {
  AdapterAuditAction,
  AdapterAuditRecord,
  AdapterAuditRepository,
  AdapterRegistryRecord,
  AdapterRegistryRepository,
  AdapterRegistryStatus,
  CheckpointLoadResult,
  CheckpointRepository,
  InsertAdapterAuditInput,
  InsertAdapterRegistryInput,
  ClaimNextTaskInput,
  CloseSessionInput,
  CommitP1EventInput,
  CommitPersonaLifecycleInput,
  CommittedPersonaLifecycle,
  CompleteTaskInput,
  AcknowledgeNotificationInput,
  ActivationStateEntry,
  ActivationStateRepository,
  AppendFactualGateAuditInput,
  AppendSecurityModeAuditInput,
  CleanupBlockReason,
  DeleteSubscriberInput,
  DeleteSubscriberResult,
  DispositionRepository,
  CleanupInput,
  CleanupPlan,
  CleanupReport,
  DisableSubscriberInput,
  DisconnectedActiveSubscriber,
  EnableSubscriberInput,
  RecordSubscriberDisconnectInput,
  EnableSubscriberResult,
  AcknowledgeNotificationResult,
  ClaimNextNotificationInput,
  ClaimNotificationResult,
  EventNotificationOptions,
  EventSnapshot,
  EventSnapshotLimits,
  EventSnapshotPage,
  EventSnapshotPersona,
  EventSnapshotRow,
  EventSnapshotScope,
  PageEventSnapshotInput,
  ReadEventSnapshotInput,
  EventRepository,
  FailNotificationAttemptInput,
  FailNotificationAttemptResult,
  ExpireActiveEventInput,
  FailExhaustedTaskInput,
  FailTaskInput,
  FactualGateAuditRepository,
  FactualRecordRepository,
  CompareAndSetSecurityModeInput,
  ListPersonaSecurityModeAuditPageInput,
  PersonaSecurityModeAuditRepository,
  PersonaSecurityModeAuditRow,
  SecurityModeSwitchDisposition,
  ErasureTombstoneRepository,
  ErasureTombstoneRow,
  ForgetPersonaTxInput,
  ForgetPersonaTxResult,
  InsertErasureTombstoneInput,
  ListErasureTombstonePageInput,
  InsertMemoryEdgeInput,
  InsertMemoryFragmentInput,
  InsertMemoryNodeInput,
  MemoryEncodeBatchInput,
  MemoryEncodeBatchRepository,
  MemoryEncodeBatchResult,
  MemoryEncodeCommittedResult,
  MemoryEncodeDuplicateResult,
  MemoryEncodeStaleReason,
  MemoryEncodeStaleResult,
  InsertQueuedTaskInput,
  ListActivationStatePageInput,
  ListFactualGateAuditPageInput,
  ListFactualRecordPageInput,
  ListMemoryEdgePageInput,
  ListMemoryNodePageInput,
  ListTaskPageInput,
  MemoryEdgePatch,
  MemoryEdgeRepository,
  MemoryFragmentRepository,
  MemoryNodePatch,
  MemoryNodeRepository,
  UpdateMemoryEdgeCasInput,
  UpdateMemoryNodeCasInput,
  NextDueTaskQuery,
  RejectActiveEventInput,
  SetAttentionOutcomeInput,
  InsertPersonaInput,
  NotificationAttemptState,
  NotificationClaim,
  NotificationCursorRow,
  NotificationRepository,
  NotificationRow,
  DeadLetterEntry,
  ListDlqInput,
  ListDlqResult,
  ListSubscribersInput,
  ListSubscribersResult,
  NotificationReadRepository,
  NotificationSubscriberRow,
  NotificationSubscriberState,
  NotificationSubscriberStateValue,
  OperationAuthorization,
  ResyncSubscriberInput,
  RevokeAdapterRegistryInput,
  RotateAdapterRegistryInput,
  ResyncSubscriberResult,
  SkipDlqInput,
  SkipDlqResult,
  NotificationSubscriptionRef,
  RegisterNotificationSubscriberInput,
  InsertSessionInput,
  OpenActiveSessionInput,
  OpenActiveSessionResult,
  P1CommitOutcome,
  PersonaRepository,
  RetentionRepository,
  RecoverRunningTaskInput,
  Repositories,
  RuntimeStateRepository,
  SaveCheckpointInput,
  SchemaMigrationsRepository,
  ScopedEventId,
  ScopedSessionId,
  ScopedTaskId,
  SessionRepository,
  SetTaskStateInput,
  StoredCheckpoint,
  TaskAttemptFilter,
  TaskPayloadRefs,
  TaskRepository,
  UpdatePersonaStateInput,
  UpsertRuntimeStateInput,
} from './repositories/index.js';

export {
  CHECKPOINT_CURSOR_PATTERN,
  CHECKPOINT_MAX_BYTES,
  CHECKPOINT_MAX_REFS,
  CHECKPOINT_SCHEMA,
  CHECKPOINT_VERSION,
  decodeCheckpoint,
  encodeCheckpoint,
  isOpaqueCursor,
} from './checkpoint/format.js';
export type { Checkpoint, CheckpointRefs } from './checkpoint/format.js';

export { PERSONA_STATES, TASK_STATES, SECURITY_MODE_SWITCH_DISPOSITIONS } from './types/rows.js';
export type {
  ActivationStateRow,
  AppliedMigrationRow,
  EventRow,
  FactualGateAuditRow,
  FactualRecordRow,
  MemoryEdgeRow,
  MemoryFragmentRow,
  MemoryNodeRow,
  PersonaRow,
  PersonaState,
  RuntimeStateRow,
  SessionRow,
  TaskRow,
  TaskState,
} from './types/rows.js';
