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
export const MAX_PULL_ATTEMPTS = 3;
export const MAX_RECONNECT_ATTEMPTS = 6;

export type V2PauseReason =
  'gap' | 'membership_inconsistent' | 'stale_boundary' | 'overflow' | 'pull_exhausted';

export type V2Phase =
  | 'idle'
  | 'connecting'
  | 'authenticating'
  | 'no_personas'
  | 'syncing'
  | 'live'
  | 'reconnecting'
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
  | 'slow_client'
  | 'snapshot_too_large'
  | 'notification_unavailable'
  | 'reconnect_exhausted'
  | 'closed';

export interface V2PersonaState {
  readonly events: Readonly<Record<string, WsV2EventRow>>;
  readonly members: Readonly<Record<string, true>>;
  readonly tombstones: Readonly<Record<string, true>>;
  readonly h: number;
  readonly c6: WsV2C6Boundary;
  readonly lastApplied: number;
  readonly calibrated: boolean;
  readonly pausedReason: V2PauseReason | null;
  readonly recovering: boolean;
  readonly pullAttempts: number;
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
  readonly mode: 'initial' | 'local';
  readonly targets: readonly string[];
  readonly pages: Readonly<Record<string, StagingPersona>>;
}

export interface V2PullRequest {
  readonly personaId: string;
  readonly attempt: number;
}

export interface V2State {
  readonly phase: V2Phase;
  readonly status: StatusView | null;
  readonly personas: Readonly<Record<string, V2PersonaState>>;
  readonly staging: Staging | null;
  readonly pending: Readonly<Record<string, readonly WsV2EventStatus[]>>;
  readonly pullRequests: readonly V2PullRequest[];
  readonly error: V2ErrorCode | null;
  readonly generation: number;
  readonly reconnectAttempt: number;
}

export type V2Action =
  | { readonly type: 'start' }
  | { readonly type: 'transport_open'; readonly protocol: string }
  | { readonly type: 'server_message'; readonly message: unknown }
  | { readonly type: 'protocol_error' }
  | { readonly type: 'transport_error' }
  | {
      readonly type: 'transport_closed';
      readonly code: number;
      readonly reason: string;
      readonly willRetry: boolean;
      readonly attempt: number;
    }
  | { readonly type: 'reconnect' }
  | { readonly type: 'pull_sent'; readonly personaIds: readonly string[] }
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
  slow_client: '连接过慢，正在降级重连',
  snapshot_too_large: 'Snapshot 超出资源上限，当前投影未替换',
  notification_unavailable: 'Daemon 通知服务不可用',
  reconnect_exhausted: '重连次数已达上限，请手动重连',
  closed: 'v2 连接已关闭',
};

export function v2ErrorMessage(error: V2ErrorCode | null): string {
  return error === null ? '—' : V2_ERROR_MESSAGES[error];
}

export function v2PhaseLabel(phase: V2Phase): string {
  switch (phase) {
    case 'reconnecting':
      return '重连中';
    case 'connecting':
      return '连接中';
    case 'authenticating':
      return '认证中';
    case 'no_personas':
      return '暂无人格';
    case 'syncing':
      return '同步中';
    case 'live':
      return '实时';
    case 'unsupported':
      return '不支持 v2';
    case 'failed':
      return '不可用';
    case 'closed':
      return '已关闭';
    case 'idle':
      return '未连接';
  }
}

export const INITIAL_V2_STATE: V2State = Object.freeze({
  phase: 'idle',
  status: null,
  personas: Object.freeze({}),
  staging: null,
  pending: Object.freeze({}),
  pullRequests: Object.freeze([]),
  error: null,
  generation: 0,
  reconnectAttempt: 0,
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
    pullRequests: [],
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
    isNonNegativeInteger(value['terminalItems'])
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

function emptyMembers(
  events: Readonly<Record<string, WsV2EventRow>>,
): Readonly<Record<string, true>> {
  return Object.freeze(
    Object.fromEntries(Object.keys(events).map((eventId) => [eventId, true as const])),
  );
}

function applyStatusRow(persona: V2PersonaState, message: WsV2EventStatus): V2PersonaState {
  const current = persona.events[message.eventId];
  const events =
    current === undefined
      ? persona.events
      : {
          ...persona.events,
          [message.eventId]: {
            ...current,
            status: message.status,
            statusReason: message.statusReason,
          } as WsV2EventRow,
        };
  return {
    ...persona,
    events,
    lastApplied: message.sequence,
  };
}

function appendPending(state: V2State, message: WsV2EventStatus): V2State {
  const current = state.pending[message.personaId] ?? [];
  if (current.some((item) => item.sequence === message.sequence)) return state;
  const next = [...current, message].sort((left, right) => left.sequence - right.sequence);
  if (next.length > MAX_PENDING_PER_PERSONA) {
    return state.phase === 'live'
      ? pausePersona(state, message.personaId, 'overflow')
      : fail(state, 'pending_overflow');
  }
  return {
    ...state,
    pending: { ...state.pending, [message.personaId]: next },
  };
}

function requestPull(state: V2State, personaId: string): V2State {
  const persona = state.personas[personaId];
  if (persona === undefined) return state;
  if (state.pullRequests.some((request) => request.personaId === personaId)) return state;
  if (persona.pullAttempts >= MAX_PULL_ATTEMPTS) {
    return {
      ...state,
      personas: {
        ...state.personas,
        [personaId]: {
          ...persona,
          calibrated: false,
          pausedReason: 'pull_exhausted',
          recovering: false,
        },
      },
    };
  }
  return {
    ...state,
    personas: {
      ...state.personas,
      [personaId]: {
        ...persona,
        calibrated: false,
        pausedReason: persona.pausedReason ?? 'gap',
        recovering: true,
        pullAttempts: persona.pullAttempts + 1,
      },
    },
    pullRequests: [...state.pullRequests, { personaId, attempt: persona.pullAttempts + 1 }],
  };
}

function pausePersona(state: V2State, personaId: string, reason: V2PauseReason): V2State {
  const persona = state.personas[personaId];
  if (persona === undefined) return state;
  const paused: V2State = {
    ...state,
    personas: {
      ...state.personas,
      [personaId]: {
        ...persona,
        calibrated: false,
        pausedReason: reason,
        recovering: true,
      },
    },
  };
  return requestPull(paused, personaId);
}

interface DrainResult {
  readonly persona: V2PersonaState;
  readonly pending: readonly WsV2EventStatus[];
  readonly gap: boolean;
}

function drainPending(persona: V2PersonaState, pending: readonly WsV2EventStatus[]): DrainResult {
  let current = persona;
  let cursor = 0;
  // Drop anything the new calibration or the live cursor already covers.
  while (cursor < pending.length && (pending[cursor]?.sequence ?? 0) <= current.lastApplied) {
    cursor += 1;
  }
  let nextPending = pending.slice(cursor);
  while (nextPending.length > 0) {
    const first = nextPending[0];
    if (first === undefined) break;
    if (first.sequence !== current.lastApplied + 1) break;
    current = applyStatusRow(current, first);
    nextPending = nextPending.slice(1);
  }
  if (nextPending.length > 0) {
    const first = nextPending[0];
    if (first !== undefined && first.sequence > current.lastApplied + 1) {
      return { persona: current, pending: nextPending, gap: true };
    }
  }
  return { persona: current, pending: nextPending, gap: false };
}

function applyDrain(state: V2State, personaId: string, persona: V2PersonaState): V2State {
  const result = drainPending(persona, state.pending[personaId] ?? []);
  const next: V2State = {
    ...state,
    personas: { ...state.personas, [personaId]: result.persona },
    pending: { ...state.pending, [personaId]: result.pending },
  };
  return result.gap ? pausePersona(next, personaId, 'gap') : next;
}

function reduceEventSnapshot(state: V2State, message: WsV2EventSnapshot): V2State {
  const local = state.phase === 'live';
  if (!local && state.phase !== 'authenticating' && state.phase !== 'syncing') {
    return fail(state, 'protocol_error');
  }
  if (typeof message.snapshotId !== 'string' || message.snapshotId.length === 0) {
    return local
      ? pausePersona({ ...state, staging: null }, message.personaId, 'stale_boundary')
      : fail(state, 'snapshot_invalid');
  }
  if (!isPersonaId(message.personaId)) return fail(state, 'snapshot_invalid');
  if (!isNonNegativeInteger(message.watermark)) {
    return local
      ? pausePersona({ ...state, staging: null }, message.personaId, 'stale_boundary')
      : fail(state, 'snapshot_invalid');
  }
  if (!isC6(message.c6)) {
    return local
      ? pausePersona({ ...state, staging: null }, message.personaId, 'stale_boundary')
      : fail(state, 'snapshot_invalid');
  }
  if (!isScope(message.scope) || !message.scope.complete) {
    return local
      ? pausePersona({ ...state, staging: null }, message.personaId, 'stale_boundary')
      : fail(state, 'snapshot_invalid');
  }
  if (!isPage(message.page)) {
    return local
      ? pausePersona({ ...state, staging: null }, message.personaId, 'stale_boundary')
      : fail(state, 'snapshot_invalid');
  }
  if (!Array.isArray(message.events) || !message.events.every(isEventRow)) {
    return local
      ? pausePersona({ ...state, staging: null }, message.personaId, 'stale_boundary')
      : fail(state, 'snapshot_invalid');
  }

  const mode = state.staging?.mode ?? (local ? 'local' : 'initial');
  const targets = state.staging?.targets ?? (local ? [message.personaId] : []);
  if (local) {
    const persona = state.personas[message.personaId];
    if (persona === undefined || persona.pausedReason === null) {
      return fail(state, 'protocol_error');
    }
    if (state.staging !== null && !targets.includes(message.personaId)) {
      return pausePersona(
        { ...state, staging: null },
        targets[0] ?? message.personaId,
        'stale_boundary',
      );
    }
  }
  if (state.staging !== null && state.staging.snapshotId !== message.snapshotId) {
    return local
      ? pausePersona({ ...state, staging: null }, message.personaId, 'stale_boundary')
      : fail(state, 'stale_snapshot');
  }

  const existing = state.staging?.pages[message.personaId];
  if (existing !== undefined) {
    if (
      existing.watermark !== message.watermark ||
      !sameC6(existing.c6, message.c6) ||
      existing.scope.complete !== message.scope.complete ||
      existing.scope.terminalCutoffAt !== message.scope.terminalCutoffAt ||
      existing.scope.terminalItems !== message.scope.terminalItems
    ) {
      return local
        ? pausePersona({ ...state, staging: null }, message.personaId, 'membership_inconsistent')
        : fail(state, 'snapshot_invalid');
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
    mode,
    targets: local ? targets : [],
    pages: {
      ...(state.staging?.pages ?? {}),
      [message.personaId]: page,
    },
  };
  return {
    ...state,
    phase: state.phase === 'live' ? 'live' : 'syncing',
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
  const staging = state.staging;
  if (staging === null || (state.phase !== 'syncing' && state.phase !== 'live')) {
    return fail(state, 'protocol_error');
  }
  const local = staging.mode === 'local';
  const failLocal = (personaId: string): V2State =>
    pausePersona({ ...state, staging: null }, personaId, 'stale_boundary');
  if (message.snapshotId !== staging.snapshotId) {
    return local && staging.targets[0] !== undefined
      ? failLocal(staging.targets[0])
      : fail(state, 'stale_snapshot');
  }
  if (!Array.isArray(message.personas)) {
    return local && staging.targets[0] !== undefined
      ? failLocal(staging.targets[0])
      : fail(state, 'snapshot_invalid');
  }
  const completeIds = new Set<string>();
  for (const entry of message.personas) {
    if (
      !isRecord(entry) ||
      !isPersonaId(entry['personaId']) ||
      !isNonNegativeInteger(entry['watermark'])
    ) {
      return local && staging.targets[0] !== undefined
        ? failLocal(staging.targets[0])
        : fail(state, 'snapshot_invalid');
    }
    if (completeIds.has(entry['personaId'])) {
      return local && staging.targets[0] !== undefined
        ? failLocal(staging.targets[0])
        : fail(state, 'snapshot_invalid');
    }
    completeIds.add(entry['personaId']);
    const page = staging.pages[entry['personaId']];
    if (page === undefined || !page.complete || page.watermark !== entry['watermark']) {
      return local && staging.targets[0] !== undefined
        ? failLocal(staging.targets[0])
        : fail(state, 'snapshot_invalid');
    }
  }
  for (const personaId of Object.keys(staging.pages)) {
    if (!completeIds.has(personaId)) {
      return local && staging.targets[0] !== undefined
        ? failLocal(staging.targets[0])
        : fail(state, 'snapshot_invalid');
    }
  }

  if (local) {
    if (staging.targets.length !== 1) {
      return fail(state, 'protocol_error');
    }
    const personaId = staging.targets[0];
    if (personaId === undefined || completeIds.size !== 1) return fail(state, 'protocol_error');
    const page = staging.pages[personaId];
    if (page === undefined) return fail(state, 'protocol_error');
    const replaced: V2PersonaState = {
      events: page.events,
      members: emptyMembers(page.events),
      tombstones: {},
      h: page.watermark,
      c6: page.c6,
      lastApplied: page.watermark,
      calibrated: true,
      pausedReason: null,
      recovering: false,
      pullAttempts: 0,
    };
    const merged: V2State = {
      ...state,
      phase: 'live',
      staging: null,
      personas: { ...state.personas, [personaId]: replaced },
      pullRequests: state.pullRequests.filter((request) => request.personaId !== personaId),
      error: null,
    };
    return applyDrain(merged, personaId, replaced);
  }

  const personas: Record<string, V2PersonaState> = {};
  for (const entry of message.personas) {
    const personaId = entry['personaId'];
    const page = staging.pages[personaId];
    if (page === undefined) return fail(state, 'snapshot_invalid');
    personas[personaId] = {
      events: page.events,
      members: emptyMembers(page.events),
      tombstones: {},
      h: page.watermark,
      c6: page.c6,
      lastApplied: page.watermark,
      calibrated: true,
      pausedReason: null,
      recovering: false,
      pullAttempts: 0,
    };
  }
  let next: V2State = {
    ...state,
    phase: 'live',
    personas,
    staging: null,
    pullRequests: [],
    error: null,
  };
  for (const personaId of Object.keys(personas)) {
    const persona = personas[personaId];
    if (persona !== undefined) next = applyDrain(next, personaId, persona);
  }
  return next;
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

  const persona = state.personas[message.personaId];
  if (
    state.phase !== 'live' ||
    persona === undefined ||
    !persona.calibrated ||
    persona.pausedReason !== null
  ) {
    return appendPending(state, message);
  }
  if (message.sequence <= persona.lastApplied) {
    // Duplicate or late notification: never move the UI or lastApplied backwards.
    return state;
  }
  if (message.sequence > persona.lastApplied + 1) {
    const paused = pausePersona(state, message.personaId, 'gap');
    return appendPending(paused, message);
  }
  const applied = applyStatusRow(persona, message);
  const next: V2State = {
    ...state,
    personas: { ...state.personas, [message.personaId]: applied },
  };
  return applyDrain(next, message.personaId, applied);
}

function reduceMembership(state: V2State, message: unknown): V2State {
  if (state.phase !== 'live') return state;
  if (!isRecord(message) || !isPersonaId(message['personaId'])) {
    return fail(state, 'protocol_error');
  }
  const personaId = message['personaId'];
  const persona = state.personas[personaId];
  if (persona === undefined) return state;
  if (
    persona.pausedReason !== null ||
    !persona.calibrated ||
    !isC6(message['c6']) ||
    !sameC6(persona.c6, message['c6']) ||
    (message['kind'] !== 'enter' && message['kind'] !== 'exit') ||
    typeof message['memberId'] !== 'string' ||
    message['memberId'].length === 0
  ) {
    return pausePersona(state, personaId, 'membership_inconsistent');
  }
  const memberId = message['memberId'];
  const members: Record<string, true> = { ...persona.members };
  const tombstones: Record<string, true> = { ...persona.tombstones };
  if (message['kind'] === 'enter') {
    members[memberId] = true;
    delete tombstones[memberId];
  } else {
    delete members[memberId];
    if (message['tombstone'] === true) tombstones[memberId] = true;
  }
  return {
    ...state,
    personas: {
      ...state.personas,
      [personaId]: { ...persona, members, tombstones },
    },
  };
}

function reduceInvalidation(state: V2State, message: unknown): V2State {
  if (state.phase !== 'live') return state;
  if (!isRecord(message) || !isPersonaId(message['personaId'])) {
    return fail(state, 'protocol_error');
  }
  const personaId = message['personaId'];
  if (state.personas[personaId] === undefined) return state;
  const reason =
    message['reason'] === 'membership_inconsistent' ||
    message['reason'] === 'stale_boundary' ||
    message['reason'] === 'overflow'
      ? message['reason']
      : 'gap';
  const staging =
    state.staging !== null && state.staging.targets.includes(personaId) ? null : state.staging;
  return pausePersona({ ...state, staging }, personaId, reason);
}

function reduceServerMessage(state: V2State, message: unknown): V2State {
  if (
    state.phase === 'failed' ||
    state.phase === 'unsupported' ||
    state.phase === 'closed' ||
    state.phase === 'no_personas'
  ) {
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
      return reduceMembership(state, message);
    case 'projection_invalidation':
      return reduceInvalidation(state, message);
    case 'error': {
      const code = message['code'];
      if (code === 'stale_snapshot') {
        if (state.staging?.mode === 'local' && state.staging.targets[0] !== undefined) {
          return pausePersona(
            { ...state, staging: null, error: 'stale_snapshot' },
            state.staging.targets[0],
            'stale_boundary',
          );
        }
        return { ...state, staging: null, error: 'stale_snapshot' };
      }
      if (code === 'snapshot_too_large') {
        return {
          ...state,
          staging: null,
          error: 'snapshot_too_large',
          phase: state.phase === 'live' ? 'live' : 'failed',
        };
      }
      if (code === 'notification_unavailable') {
        return {
          ...state,
          error: 'notification_unavailable',
          personas: Object.fromEntries(
            Object.entries(state.personas).map(([id, persona]) => [
              id,
              { ...persona, calibrated: false },
            ]),
          ),
        };
      }
      return fail(state, 'server_error');
    }
    case 'shutting_down':
      return { ...state, phase: 'closed', error: 'closed' };
    default:
      return fail(state, 'protocol_error');
  }
}

export function reduceV2(state: V2State, action: V2Action): V2State {
  switch (action.type) {
    case 'start':
      if (
        state.phase !== 'idle' &&
        state.phase !== 'closed' &&
        state.phase !== 'failed' &&
        state.phase !== 'no_personas'
      ) {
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
      // The daemon has authenticated the client but has no initial subscription.
      // This is not a live projection. Creation or an explicit refresh can retry.
      if (
        state.phase === 'authenticating' &&
        action.code === 1011 &&
        action.reason === 'no_personas'
      ) {
        return { ...INITIAL_V2_STATE, phase: 'no_personas', generation: state.generation };
      }
      if (
        action.code === 1008 &&
        (state.phase === 'authenticating' || action.reason === 'studio_session_ended')
      ) {
        return {
          ...state,
          phase: 'failed',
          error: 'auth_failed',
          staging: null,
          pullRequests: [],
        };
      }
      if (action.code === 1000) {
        return { ...state, phase: 'closed', error: 'closed', staging: null, pullRequests: [] };
      }
      if (!action.willRetry) {
        return {
          ...state,
          phase: 'failed',
          error: 'reconnect_exhausted',
          staging: null,
          pullRequests: [],
        };
      }
      return {
        ...state,
        phase: 'reconnecting',
        status: null,
        personas: {},
        staging: null,
        pending: {},
        pullRequests: [],
        error: action.code === 1013 ? 'slow_client' : 'closed',
        reconnectAttempt: action.attempt,
      };
    case 'reconnect':
      return {
        ...INITIAL_V2_STATE,
        phase: 'connecting',
        generation: state.generation + 1,
        reconnectAttempt: state.reconnectAttempt,
      };
    case 'pull_sent':
      return {
        ...state,
        pullRequests: state.pullRequests.filter(
          (request) => !action.personaIds.includes(request.personaId),
        ),
      };
    case 'stop':
      return {
        ...state,
        phase: 'idle',
        staging: null,
        pullRequests: [],
        reconnectAttempt: 0,
      };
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

export function pausedCount(state: V2State): number {
  return Object.values(state.personas).filter((persona) => persona.pausedReason !== null).length;
}

// Kept private to the reducer; exported only for type-level clarity in tests.
export type { Staging };
export { pageKey };
