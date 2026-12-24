/**
 * Row types for the P1 tables.
 *
 * Naming: camelCase, matching the API surface (DATA-MODEL §1). Identifiers reuse
 * the branded types from `@soul-harness/contracts` so a `PersonaId` cannot be
 * passed where an `EventId` is expected.
 *
 * Trust note: these types describe what the database contains. Repositories do
 * not re-validate identifier *format* on read — rows are written through
 * validated paths, and the database is storage, not an authentication boundary.
 * Contracts validation happens at the ingress edge.
 *
 * Gap note: `contracts` defines the event-lifecycle enums (`EventStatus`,
 * `AttentionOutcome`, `ArchiveState`, `ArchiveDisposition`, `StatusReason`,
 * `Channel`) and this package reuses them. `PersonaState` and `TaskState` are
 * **not** in contracts today, so they are defined here from the DATA-MODEL §3
 * CHECK lists; moving them into contracts is a contract change for a later stage.
 */

import type {
  AdapterId,
  ArchiveDisposition,
  ArchiveRef,
  ArchiveState,
  AttentionOutcome,
  BootId,
  Channel,
  ContentEpoch,
  EmotionJson,
  EventId,
  EventStatus,
  FactualGateAuditResult,
  FactualRecordId,
  JsonObject,
  MemoryEdgeId,
  MemoryFragmentId,
  MemoryLifecycle,
  MemoryNodeId,
  PersonaId,
  SecurityMode,
  SessionId,
  SourceId,
  SourceImpression,
  StateVersion,
  StatusReason,
  SubjectiveTime,
  TaskId,
} from '@soul-harness/contracts';

/** DATA-MODEL §3 `personas.state` CHECK list (also RUNTIME-LIFECYCLE §5). */
export const PERSONA_STATES = [
  'CREATED',
  'STARTING',
  'RUNNING',
  'SUSPENDED',
  'STOPPING',
  'STOPPED',
  'FAILED',
] as const;

export type PersonaState = (typeof PERSONA_STATES)[number];

/** DATA-MODEL §3 `tasks.state` CHECK list. */
export const TASK_STATES = ['queued', 'running', 'paused', 'done', 'failed', 'cancelled'] as const;

export type TaskState = (typeof TASK_STATES)[number];

export interface PersonaRow {
  readonly id: PersonaId;
  readonly displayName: string;
  readonly state: PersonaState;
  readonly version: number;
  readonly epoch: number;
  readonly bootId: BootId | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly securityMode: SecurityMode;
}

export interface SessionRow {
  readonly id: SessionId;
  readonly personaId: PersonaId;
  readonly adapterId: AdapterId;
  readonly externalId: string | null;
  readonly openedAt: number;
  readonly closedAt: number | null;
  readonly metaJson: JsonObject | null;
}

export interface EventRow {
  readonly id: EventId;
  readonly personaId: PersonaId;
  readonly sessionId: SessionId | null;
  readonly source: SourceId;
  readonly adapterId: AdapterId;
  readonly adapterEventRef: string;
  readonly status: EventStatus;
  readonly attentionOutcome: AttentionOutcome | null;
  readonly salience: number;
  readonly summary: string | null;
  readonly archiveRef: ArchiveRef | null;
  readonly receivedAt: number;
  readonly occurredAt: number | null;
  readonly updatedAt: number;
  readonly archiveDisposition: ArchiveDisposition | null;
  readonly archiveState: ArchiveState;
  readonly statusReason: StatusReason | null;
  /** Persona epoch at acceptance; NULL for legacy rows (fail-closed at encode). */
  readonly acceptedEpoch: number | null;
}

export interface TaskRow {
  readonly id: TaskId;
  readonly personaId: PersonaId;
  readonly kind: string;
  readonly channel: Channel;
  readonly state: TaskState;
  readonly priority: number;
  readonly runId: string | null;
  readonly payloadJson: JsonObject | null;
  readonly scheduledAt: number | null;
  readonly startedAt: number | null;
  readonly finishedAt: number | null;
  readonly attempt: number;
}

export interface RuntimeStateRow {
  readonly personaId: PersonaId;
  readonly state: string;
  readonly bootId: BootId | null;
  readonly epoch: number;
  readonly updatedAt: number;
}

/** Read-only projection of `schema_migrations`; writes belong to the migrator. */
export interface AppliedMigrationRow {
  readonly version: number;
  readonly name: string;
  readonly checksum: string;
  readonly appliedAt: number;
}

/**
 * P3 storage rows (SH-013 E2).
 *
 * Keys are mechanically mapped from columns: the primary key stays `id`, not
 * the wire semantic names (`nodeId`/`edgeId`/`fragmentId`). Ciphertext columns
 * and key pointers are present on the storage row; wire views that omit them
 * belong to E3/E4/E6.
 */
export interface MemoryNodeRow {
  readonly id: MemoryNodeId;
  readonly personaId: PersonaId;
  readonly sourceEventId: EventId | null;
  readonly kind: string;
  readonly payloadEnc: Uint8Array | null;
  readonly keyId: string | null;
  readonly vividness: number;
  readonly accessibility: number;
  readonly stability: number;
  readonly salience: number;
  readonly subjectiveConfidence: number;
  readonly sourceImpression: SourceImpression | null;
  readonly sourceGroup: string | null;
  readonly causalRootId: MemoryNodeId | null;
  readonly emotionJson: EmotionJson | null;
  readonly subjectiveTime: SubjectiveTime | null;
  readonly contentEpoch: ContentEpoch;
  readonly stateVersion: StateVersion;
  readonly lifecycle: MemoryLifecycle;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface MemoryFragmentRow {
  readonly id: MemoryFragmentId;
  readonly personaId: PersonaId;
  readonly nodeId: MemoryNodeId;
  readonly ordinal: number;
  readonly contentEnc: Uint8Array | null;
  readonly keyId: string | null;
}

export interface MemoryEdgeRow {
  readonly id: MemoryEdgeId;
  readonly personaId: PersonaId;
  readonly srcId: MemoryNodeId;
  readonly dstId: MemoryNodeId;
  readonly relation: string;
  readonly weight: number;
  readonly gain: number;
  readonly decay: number;
  readonly directional: boolean;
  readonly originGroup: string | null;
  readonly confidence: number;
  readonly lastCoactivatedAt: number | null;
  readonly stateVersion: StateVersion;
}

export interface ActivationStateRow {
  readonly personaId: PersonaId;
  readonly nodeId: MemoryNodeId;
  readonly activation: number;
  readonly updatedTick: number;
}

export interface FactualRecordRow {
  readonly id: FactualRecordId;
  readonly personaId: PersonaId;
  readonly contentEnc: Uint8Array;
  readonly encKeyId: string;
  readonly sourceEventId: EventId | null;
  readonly ciphertextSha256: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface FactualGateAuditRow {
  readonly id: number;
  readonly personaId: PersonaId;
  readonly recordId: FactualRecordId;
  readonly at: number;
  readonly caller: string;
  readonly resultCode: FactualGateAuditResult;
}

export const SECURITY_MODE_SWITCH_DISPOSITIONS = [
  'delete_factual_records',
  'retain_ciphertext_without_key',
  'new_records_only',
] as const;
export type SecurityModeSwitchDisposition = (typeof SECURITY_MODE_SWITCH_DISPOSITIONS)[number];

export interface PersonaSecurityModeAuditRow {
  readonly id: number;
  readonly personaId: PersonaId;
  readonly fromMode: SecurityMode;
  readonly toMode: SecurityMode;
  readonly at: number;
  readonly actor: string;
  readonly disposition: SecurityModeSwitchDisposition;
}
