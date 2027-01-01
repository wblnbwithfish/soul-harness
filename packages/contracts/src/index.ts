/**
 * @soul-harness/contracts — the single source of truth for wire-level contracts.
 *
 * What this package IS:
 *   - protocol types, branded identifier types, controlled enums
 *   - JSON Schemas for every wire message
 *   - pure format validators (shape only)
 *   - version and capability constants
 *
 * What this package is NOT and must never become:
 *   - no ID generation (the runtime owns identity; IDENTITY-PROTOCOL §2)
 *   - no database access, no column mapping (persistence owns that)
 *   - no IO, no network, no filesystem, no clock access
 *   - no registry lookups (adapter-sdk owns registration)
 *   - no business rules beyond the encoded protocol constraints
 */

export type {
  ActionId,
  AdapterEventRef,
  AdapterId,
  ArchiveRef,
  AuxiliaryId,
  BootId,
  ConflictRecordId,
  CoreId,
  EventId,
  FactualRecordId,
  HarnessId,
  MemoryEdgeId,
  MemoryFragmentId,
  MemoryNodeId,
  PersonaId,
  RequestNonce,
  RunId,
  SessionId,
  SourceId,
  TaskId,
  ThreadId,
} from './ids/types.js';

export {
  ADAPTER_EVENT_REF_PATTERN,
  ADAPTER_ID_PATTERN,
  ARCHIVE_REF_PATTERN,
  AUXILIARY_ID_PATTERN,
  AUXILIARY_ID_PREFIXES,
  BOOT_ID_PATTERN,
  CONFLICT_RECORD_ID_PATTERN,
  CORE_ID_PATTERN,
  CORE_ID_PREFIXES,
  EVENT_ID_PATTERN,
  FACTUAL_RECORD_ID_PATTERN,
  ID_ALPHABET,
  MEMORY_EDGE_ID_PATTERN,
  MEMORY_FRAGMENT_ID_PATTERN,
  MEMORY_GROUP_ID_PATTERN,
  MEMORY_KIND_PATTERN,
  MEMORY_NODE_ID_PATTERN,
  MEMORY_RELATION_PATTERN,
  MEMORY_TEMP_ID_PATTERN,
  ID_BODY_LENGTH,
  ID_TOTAL_LENGTH,
  PAYLOAD_KIND_PATTERN,
  PERSONA_ID_PATTERN,
  REQUEST_NONCE_PATTERN,
  ACTION_ID_PATTERN,
  RUN_ID_PATTERN,
  SESSION_ID_PATTERN,
  SOURCE_PATTERN,
  TASK_ID_PATTERN,
  THREAD_ID_PATTERN,
} from './ids/patterns.js';

export {
  isActionId,
  isAdapterEventRef,
  isAdapterId,
  isArchiveRef,
  isAuxiliaryId,
  isBootId,
  isConflictRecordId,
  isCoreId,
  isEventId,
  isFactualRecordId,
  isMemoryEdgeId,
  isMemoryFragmentId,
  isMemoryNodeId,
  isPayloadKind,
  isPersonaId,
  isRequestNonce,
  isRunId,
  isSessionId,
  isSourceId,
  isTaskId,
  isThreadId,
  parseActionId,
  parseAdapterEventRef,
  parseAdapterId,
  parseArchiveRef,
  parseBootId,
  parseConflictRecordId,
  parseEventId,
  parseFactualRecordId,
  parseMemoryEdgeId,
  parseMemoryFragmentId,
  parseMemoryNodeId,
  parsePersonaId,
  parseRequestNonce,
  parseRunId,
  parseSessionId,
  parseSourceId,
  parseTaskId,
  parseThreadId,
} from './ids/validate.js';

export type { JsonObject, JsonPrimitive, JsonValue } from './json.js';

export {
  CONTRACTS_VERSION,
  STIMULUS_INPUT_VERSION,
  STIMULUS_VERSION,
  SUPPORTED_STIMULUS_INPUT_VERSIONS,
} from './version.js';
export type { StimulusInputVersion, StimulusVersion } from './version.js';

export { WS_V1_SUBPROTOCOL, WS_V2_SUBPROTOCOL, selectWsSubprotocol } from './ws/subprotocol.js';
export type { WsSubprotocol } from './ws/subprotocol.js';

export { WS_V2_ERROR_CODES, WS_V2_INVALIDATION_REASONS } from './ws/v2.js';
export type {
  WsV2Auth,
  WsV2C6Boundary,
  WsV2ClientMessage,
  WsV2Error,
  WsV2ErrorCode,
  WsV2EventRow,
  WsV2EventSnapshot,
  WsV2EventStatus,
  WsV2Hello,
  WsV2InvalidationReason,
  WsV2Page,
  WsV2ProjectionInvalidation,
  WsV2ProjectionMembership,
  WsV2Pull,
  WsV2Scope,
  WsV2ServerMessage,
  WsV2ShuttingDown,
  WsV2Snapshot,
  WsV2SnapshotComplete,
  WsV2SnapshotCompletePersona,
} from './ws/v2.js';

export {
  ARCHIVE_DISPOSITIONS,
  ARCHIVE_STATES,
  ARCHIVE_WRITER_STATES,
  ATTENTION_OUTCOMES,
  CHANNELS,
  EVENT_STATUSES,
  RETENTION_CLASSES,
  isArchiveDisposition,
  isArchiveState,
  isArchiveWriterState,
  isAttentionOutcome,
  isChannel,
  isEventStatus,
  isRetentionClass,
} from './events/enums.js';
export type {
  ArchiveDisposition,
  ArchiveState,
  ArchiveWriterState,
  AttentionOutcome,
  Channel,
  EventStatus,
  RetentionClass,
} from './events/enums.js';

export {
  EXPIRED_REASONS,
  NON_TERMINAL_EVENT_STATUSES,
  REJECTED_REASONS,
  STATUS_REASONS,
  isExpiredReason,
  isRejectedReason,
  isStatusReason,
} from './events/status-reason.js';
export type {
  EventStatusWithReason,
  ExpiredReason,
  NonTerminalEventStatus,
  RejectedReason,
  StatusReason,
} from './events/status-reason.js';

export {
  ERROR_CODES,
  ERROR_HTTP_STATUS,
  ERROR_MESSAGES,
  RETRYABLE_ERROR_CODES,
  isCanonicalErrorMessage,
  isErrorCode,
  isRetryableErrorCode,
} from './errors/codes.js';
export type { ErrorCode, RetryableErrorCode } from './errors/codes.js';
export type { ErrorBody, ErrorResponse } from './errors/error-response.js';

export type { StimulusInputV1, StimulusPayload, StimulusV1 } from './envelope/v1.js';
export type { AckResponse } from './ack.js';

export { ARCHIVE_APPEND_RESULTS, ARCHIVE_COMPARE_RESULTS } from './archive/ipc.js';
export type {
  ArchiveAppendArchived,
  ArchiveAppendConflict,
  ArchiveAppendDuplicate,
  ArchiveAppendError,
  ArchiveAppendRequest,
  ArchiveAppendResponse,
  ArchiveAppendResult,
  ArchiveCompareRequest,
  ArchiveCompareResponse,
  ArchiveCompareResult,
  ArchiveStatusRequest,
  ArchiveStatusResponse,
} from './archive/ipc.js';

export { CAPABILITY_SCOPES, isCapabilityScope } from './capability/scopes.js';
export type { CapabilityScope } from './capability/scopes.js';

export {
  EMOTION_LABELS,
  MEMORY_LIFECYCLES,
  SECURITY_MODES,
  SOURCE_IMPRESSIONS,
  SUBJECTIVE_TIMES,
  isEmotionLabel,
  isMemoryLifecycle,
  isSecurityMode,
  isSourceImpression,
  isSubjectiveTime,
} from './memory/enums.js';
export type {
  EmotionLabel,
  MemoryLifecycle,
  SecurityMode,
  SourceImpression,
  SubjectiveTime,
} from './memory/enums.js';

export {
  MEMORY_KIND_SEEDS,
  MEMORY_RELATION_SEEDS,
  isMemoryKind,
  isMemoryRelation,
  isRegisteredMemoryKind,
  isRegisteredMemoryRelation,
} from './memory/registry.js';
export type { MemoryKind, MemoryRelation } from './memory/registry.js';

export type {
  ActiveMemoryEdge,
  ActiveMemoryFragment,
  ActiveMemoryNode,
  ActiveMemorySet,
  ContentEpoch,
  EmotionJson,
  PersonaEpoch,
  MemoryDraftEdge,
  MemoryDraftNode,
  MemoryEdge,
  MemoryEncodeProposal,
  MemoryFragment,
  MemoryNode,
  MemoryReadFragmentBudget,
  MemoryReadRequest,
  MemoryReadResponse,
  MemoryReadSeedMode,
  RenderedMemoryView,
  StateVersion,
} from './memory/types.js';

export {
  SEMANTIC_WINDOW,
  type AssociationHit,
  type AssociationReadRequest,
  type AssociationReadResponse,
  type PreparedAssociation,
  type PrepareAssociation,
  type ResolvedAssociation,
  type ResolveAssociation,
  type SemanticFragment,
  type SemanticSelection,
} from './memory/association.js';

export { FACTUAL_GATE_AUDIT_RESULTS, FACTUAL_GATE_CALLER_PATTERN } from './factual/types.js';
export type {
  FactualGateAudit,
  FactualGateAuditResult,
  FactualGateRequest,
  FactualGateResponse,
} from './factual/types.js';

export {
  SCHEMAS,
  SCHEMA_IDS,
  ackResponseSchema,
  activeMemorySetSchema,
  associationReadRequestSchema,
  associationReadResponseSchema,
  archiveAppendRequestSchema,
  archiveAppendResponseSchema,
  archiveCompareRequestSchema,
  archiveCompareResponseSchema,
  archiveStatusRequestSchema,
  archiveStatusResponseSchema,
  errorResponseSchema,
  EPHEMERAL_KEYWORD,
  EMOTION_SCHEMA_ID,
  emotionV1Schema,
  factualGateRequestSchema,
  factualGateResponseSchema,
  memoryEdgeSchema,
  memoryEncodeProposalSchema,
  memoryFragmentSchema,
  memoryNodeSchema,
  memoryReadRequestSchema,
  memoryReadResponseSchema,
  renderedMemoryViewSchema,
  stimulusInputV1Schema,
  stimulusV1Schema,
  wsV2AuthSchema,
  wsV2ErrorSchema,
  wsV2EventSnapshotSchema,
  wsV2EventStatusSchema,
  wsV2HelloSchema,
  wsV2ProjectionInvalidationSchema,
  wsV2ProjectionMembershipSchema,
  wsV2PullSchema,
  wsV2ShuttingDownSchema,
  wsV2SnapshotCompleteSchema,
  wsV2SnapshotSchema,
} from './schemas/index.js';
export type { JsonSchema, SchemaId } from './schemas/index.js';
