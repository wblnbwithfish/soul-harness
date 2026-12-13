import { isPersonaId } from '@soul-harness/contracts';
import type {
  WsV2C6Boundary,
  WsV2EventRow,
  WsV2EventSnapshot,
  WsV2EventStatus,
  WsV2Scope,
  WsV2SnapshotComplete,
} from '@soul-harness/contracts';

import type { StatusView } from '../api/types';

export const V2_PROTOCOL = 'soul.ws.v2';
export const MAX_PENDING_PER_PERSONA = 256;

export type V2Phase =
  | 'idle'
  | 'connecting'
  | 'authenticating'
  | 'syncing'
  | 'live'
  | 'failed'
  | 'unsupported'
  | 'closed';

export type V2ErrorCode =
  | 'unsupported_v2'
  | 'auth_failed'
  | 'protocol_error'
  | 'stale_snapshot'
  | 'snapshot_invalid'
  | 'pending_overflow'
  | 'transport_error'
  | 'server_error'
  | 'closed';

export interface V2PersonaState {
  readonly events: Readonly<Record<string, WsV2EventRow>>;
  readonly h: number;
  readonly c6: WsV2C6Boundary;
  readonly lastApplied: number;
  readonly calibrated: boolean;
}

interface StagingPersona {
  readonly events: Readonly<Record<string, WsV2EventRow>>;
  readonly watermark: number;
  readonly c6: WsV2C6Boundary;
  readonly scope: WsV2Scope;
  readonly complete: boolean;
}

interface Staging {
  readonly snapshotId: string;
  readonly pages: Readonly<Record<string, StagingPersona>>;
}

export interface V2State {
  readonly phase: V2Phase;
  readonly status: StatusView | null;
  readonly personas: Readonly<Record<string, V2PersonaState>>;
  readonly staging: Staging | null;
  readonly pending: Readonly<Record<string, readonly WsV2EventStatus[]>>;
  readonly error: V2ErrorCode | null;
  readonly generation: number;
}

export type V2Action =
  | { readonly type: 'start' }
  | { readonly type: 'transport_open'; readonly protocol: string }
  | { readonly type: 'server_message'; readonly message: unknown }
  | { readonly type: 'protocol_error' }
  | { readonly type: 'transport_error' }
  | { readonly type: 'transport_closed'; readonly code: number; readonly reason: string }
  | { readonly type: 'stop' };

export const V2_ERROR_MESSAGES: Readonly<Record<V2ErrorCode, string>> = {
  unsupported_v2: '当前 Daemon 不支持 v2',
  auth_failed: '认证失败，请重新连接或重新输入 Token',
  protocol_error: 'v2 协议错误',
  stale_snapshot: 'Snapshot 已过期，需要重新校准',
  snapshot_invalid: 'Snapshot 不完整，未替换当前投影',
  pending_overflow: '同步消息过多，连接已暂停',
  transport_error: 'v2 连接失败',
  server_error: 'Daemon 拒绝了 v2 校准',
  closed: 'v2 连接已关闭',
};

export function v2ErrorMessage(error: V2ErrorCode | null): string {
  return error === null ? '—' : V2_ERROR_MESSAGES[error];
}

export const INITIAL_V2_STATE: V2State = Object.freeze({
  phase: 'idle',
  status: null,
  personas: Object.freeze({}),
  staging: null,
  pending: Object.freeze({}),
  error: null,
  generation: 0,
});

function fail(state: V2State, error: V2ErrorCode): V2State {
  const personas = Object.fromEntries(
    Object.entries(state.personas).map(([id, persona]) => [id, { ...persona, calibrated: false }]),
  );
  return {
    ...state,
    phase: error === 'unsupported_v2' ? 'unsupported' : 'failed',
    personas,
    staging: null,
    error,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isC6(value: unknown): value is WsV2C6Boundary {
  if (!isRecord(value)) return false;
  if (!isNonNegativeInteger(value['version']) || !isNonNegativeInteger(value['epoch'])) {
    return false;
  }
  const token = value['invalidationToken'];
  return token === undefined || typeof token === 'string';
}

function isScope(value: unknown): value is WsV2Scope {
  if (!isRecord(value)) return false;
  return (
    typeof value['complete'] === 'boolean' &&
    typeof value['olderTerminalOmitted'] === 'boolean' &&
    (value['terminalCutoffAt'] === null ||
      (typeof value['terminalCutoffAt'] === 'number' &&
        Number.isFinite(value['terminalCutoffAt']))) &&
    isNonNegativeInteger(value['terminalMaxItems'])
  );
}

function isPage(
  value: unknown,
): value is { readonly cursor: string | null; readonly hasMore: boolean } {
  if (!isRecord(value)) return false;
  if (typeof value['hasMore'] !== 'boolean') return false;
  const cursor = value['cursor'];
  if (cursor !== null && typeof cursor !== 'string') return false;
  if (value['hasMore'] && (typeof cursor !== 'string' || cursor.length === 0)) return false;
  return true;
}

function isEventRow(value: unknown): value is WsV2EventRow {
  if (!isRecord(value)) return false;
  return (
    typeof value['eventId'] === 'string' &&
    value['eventId'].length > 0 &&
    isNonNegativeInteger(value['sequence']) &&
    typeof value['status'] === 'string' &&
    (value['statusReason'] === null || typeof value['statusReason'] === 'string')
  );
}

function pageKey(snapshotId: string, personaId: string): string {
  return `${snapshotId}\u0000${personaId}`;
}

function mergeRows(
  current: Readonly<Record<string, WsV2EventRow>>,
  rows: readonly WsV2EventRow[],
): Readonly<Record<string, WsV2EventRow>> {
  const next: Record<string, WsV2EventRow> = { ...current };
  for (const row of rows) next[row.eventId] = row;
  return next;
}

function sameC6(left: WsV2C6Boundary, right: WsV2C6Boundary): boolean {
  return (
    left.version === right.version &&
    left.epoch === right.epoch &&
    left.invalidationToken === right.invalidationToken
  );
}

function reduceEventSnapshot(state: V2State, message: WsV2EventSnapshot): V2State {
  if (state.phase !== 'authenticating' && state.phase !== 'syncing') {
    return fail(state, 'protocol_error');
  }
  if (typeof message.snapshotId !== 'string' || message.snapshotId.length === 0) {
    return fail(state, 'snapshot_invalid');
  }
  if (!isPersonaId(message.personaId)) return fail(state, 'snapshot_invalid');
  if (!isNonNegativeInteger(message.watermark)) return fail(state, 'snapshot_invalid');
  if (!isC6(message.c6)) return fail(state, 'snapshot_invalid');
  if (!isScope(message.scope) || !message.scope.complete) return fail(state, 'snapshot_invalid');
  if (!isPage(message.page)) return fail(state, 'snapshot_invalid');
  if (!Array.isArray(message.events) || !message.events.every(isEventRow)) {
    return fail(state, 'snapshot_invalid');
  }

  if (state.staging !== null && state.staging.snapshotId !== message.snapshotId) {
    return fail(state, 'stale_snapshot');
  }

  const existing = state.staging?.pages[message.personaId];
  if (existing !== undefined) {
    if (
      existing.watermark !== message.watermark ||
      !sameC6(existing.c6, message.c6) ||
      existing.scope.complete !== message.scope.complete ||
      existing.scope.terminalCutoffAt !== message.scope.terminalCutoffAt ||
      existing.scope.terminalMaxItems !== message.scope.terminalMaxItems
    ) {
      return fail(state, 'snapshot_invalid');
    }
  }

  const page: StagingPersona = {
    events: mergeRows(existing?.events ?? {}, message.events),
    watermark: message.watermark,
    c6: message.c6,
    scope: message.scope,
    complete: existing?.complete === true || message.page.hasMore === false,
  };
  const staging: Staging = {
    snapshotId: message.snapshotId,
    pages: {
      ...(state.staging?.pages ?? {}),
      [message.personaId]: page,
    },
  };
  return {
    ...state,
    phase: 'syncing',
    staging,
  };
}

function reduceSnapshotComplete(state: V2State, message: WsV2SnapshotComplete): V2State {
  if (
    state.phase === 'authenticating' &&
    state.staging === null &&
    Array.isArray(message.personas) &&
    message.personas.length === 0
  ) {
    return { ...state, phase: 'live', personas: {}, staging: null, error: null };
  }
  if (state.phase !== 'syncing' || state.staging === null) {
    return fail(state, 'protocol_error');
  }
  if (message.snapshotId !== state.staging.snapshotId) {
    return fail(state, 'stale_snapshot');
  }
  if (!Array.isArray(message.personas)) return fail(state, 'snapshot_invalid');
  const completeIds = new Set<string>();
  for (const entry of message.personas) {
    if (
      !isRecord(entry) ||
      !isPersonaId(entry['personaId']) ||
      !isNonNegativeInteger(entry['watermark'])
    ) {
      return fail(state, 'snapshot_invalid');
    }
    if (completeIds.has(entry['personaId'])) return fail(state, 'snapshot_invalid');
    completeIds.add(entry['personaId']);
    const page = state.staging.pages[entry['personaId']];
    if (page === undefined || !page.complete || page.watermark !== entry['watermark']) {
      return fail(state, 'snapshot_invalid');
    }
  }
  for (const personaId of Object.keys(state.staging.pages)) {
    if (!completeIds.has(personaId)) return fail(state, 'snapshot_invalid');
  }

  const personas: Record<string, V2PersonaState> = {};
  for (const entry of message.personas) {
    const personaId = entry['personaId'];
    const page = state.staging.pages[personaId];
    if (page === undefined) return fail(state, 'snapshot_invalid');
    personas[personaId] = {
      events: page.events,
      h: page.watermark,
      c6: page.c6,
      lastApplied: page.watermark,
      calibrated: true,
    };
  }

  return {
    ...state,
    phase: 'live',
    personas,
    staging: null,
    error: null,
  };
}

function reduceEventStatus(state: V2State, message: WsV2EventStatus): V2State {
  if (state.phase !== 'authenticating' && state.phase !== 'syncing' && state.phase !== 'live') {
    return state;
  }
  if (
    !isPersonaId(message.personaId) ||
    typeof message.eventId !== 'string' ||
    message.eventId.length === 0 ||
    !isNonNegativeInteger(message.sequence) ||
    typeof message.status !== 'string' ||
    (message.statusReason !== null && typeof message.statusReason !== 'string')
  ) {
    return fail(state, 'protocol_error');
  }
  const current = state.pending[message.personaId] ?? [];
  if (current.some((item) => item.sequence === message.sequence)) return state;
  const next = [...current, message].sort((left, right) => left.sequence - right.sequence);
  if (next.length > MAX_PENDING_PER_PERSONA) return fail(state, 'pending_overflow');
  return {
    ...state,
    pending: { ...state.pending, [message.personaId]: next },
  };
}

function reduceServerMessage(state: V2State, message: unknown): V2State {
  if (state.phase === 'failed' || state.phase === 'unsupported' || state.phase === 'closed') {
    return state;
  }
  if (!isRecord(message) || typeof message['type'] !== 'string') {
    return fail(state, 'protocol_error');
  }
  switch (message['type']) {
    case 'hello':
      if (state.phase !== 'authenticating') return fail(state, 'protocol_error');
      if (message['protocol'] !== V2_PROTOCOL) return fail(state, 'unsupported_v2');
      return state;
    case 'snapshot': {
      const status = message['status'];
      if (!isRecord(status)) return fail(state, 'protocol_error');
      return { ...state, status: status as unknown as StatusView };
    }
    case 'event_snapshot':
      return reduceEventSnapshot(state, message as unknown as WsV2EventSnapshot);
    case 'snapshot_complete':
      return reduceSnapshotComplete(state, message as unknown as WsV2SnapshotComplete);
    case 'event_status':
      return reduceEventStatus(state, message as unknown as WsV2EventStatus);
    case 'projection_membership':
    case 'projection_invalidation':
      // C6 live handling is E4; E3 must not apply it.
      return state;
    case 'error':
      return fail(state, 'server_error');
    case 'shutting_down':
      return { ...state, phase: 'closed', error: 'closed' };
    default:
      return fail(state, 'protocol_error');
  }
}

export function reduceV2(state: V2State, action: V2Action): V2State {
  switch (action.type) {
    case 'start':
      if (state.phase !== 'idle' && state.phase !== 'closed' && state.phase !== 'failed') {
        return state;
      }
      return {
        ...INITIAL_V2_STATE,
        phase: 'connecting',
        generation: state.generation + 1,
      };
    case 'transport_open':
      if (state.phase !== 'connecting') return state;
      if (action.protocol !== V2_PROTOCOL) return fail(state, 'unsupported_v2');
      return { ...state, phase: 'authenticating', error: null };
    case 'server_message':
      return reduceServerMessage(state, action.message);
    case 'protocol_error':
      return fail(state, 'protocol_error');
    case 'transport_error':
      return fail(state, 'transport_error');
    case 'transport_closed':
      if (state.phase === 'authenticating' && action.code === 1008) {
        return { ...state, phase: 'failed', error: 'auth_failed', staging: null };
      }
      if (state.phase === 'closed') return state;
      return { ...state, phase: 'closed', error: 'closed', staging: null };
    case 'stop':
      return { ...state, phase: 'idle', staging: null };
  }
}

/** Total pending messages across every Persona; E4 will drain these. */
export function pendingCount(state: V2State): number {
  return Object.values(state.pending).reduce((total, list) => total + list.length, 0);
}

/** Number of Personas that completed the E3 snapshot calibration. */
export function calibratedCount(state: V2State): number {
  return Object.values(state.personas).filter((persona) => persona.calibrated).length;
}

// Kept private to the reducer; exported only for type-level clarity in tests.
export type { Staging };
export { pageKey };
