import { describe, expect, it } from 'vitest';

import type {
  EventId,
  PersonaId,
  WsV2C6Boundary,
  WsV2EventRow,
  WsV2EventSnapshot,
  WsV2Scope,
  WsV2SnapshotComplete,
} from '@soul-harness/contracts';

import {
  browserTransportFactory,
  createV2Controller,
  parseServerMessage,
  wsUrl,
  type V2TransportHandlers,
} from '../src/ws/controller';
import { INITIAL_V2_STATE, MAX_PENDING_PER_PERSONA, reduceV2, type V2State } from '../src/ws/state';

const PERSONA = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const PERSONA_B = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD' as PersonaId;

const SNAPSHOT = 'snap-1';
const C6: WsV2C6Boundary = { version: 1, epoch: 1 };
const C6_B: WsV2C6Boundary = { version: 1, epoch: 1, invalidationToken: 'token-b' };
const SCOPE: WsV2Scope = {
  complete: true,
  olderTerminalOmitted: false,
  terminalCutoffAt: null,
  terminalItems: 10,
};

function row(sequence = 1): WsV2EventRow {
  return {
    eventId: `evt_${String(sequence).padStart(30, '0')}` as EventId,
    sequence,
    status: 'accepted',
    statusReason: null,
  };
}

function page(overrides: Partial<WsV2EventSnapshot> = {}): WsV2EventSnapshot {
  return {
    type: 'event_snapshot',
    snapshotId: SNAPSHOT,
    personaId: PERSONA,
    personaIndex: 0,
    personaCount: 1,
    watermark: 1,
    c6: C6,
    scope: SCOPE,
    events: [row()],
    page: { cursor: null, hasMore: false },
    ...overrides,
  };
}

function complete(overrides: Partial<WsV2SnapshotComplete> = {}): WsV2SnapshotComplete {
  return {
    type: 'snapshot_complete',
    snapshotId: SNAPSHOT,
    personas: [{ personaId: PERSONA, watermark: 1 }],
    ...overrides,
  };
}

function started(): V2State {
  let state = reduceV2(INITIAL_V2_STATE, { type: 'start' });
  state = reduceV2(state, { type: 'transport_open', protocol: 'soul.ws.v2' });
  return reduceV2(state, {
    type: 'server_message',
    message: { type: 'hello', protocol: 'soul.ws.v2' },
  });
}

function syncing(): V2State {
  return reduceV2(started(), { type: 'server_message', message: page() });
}

describe('Studio WS v2 reducer', () => {
  it('commits a complete snapshot atomically and drains H+1 pending', () => {
    let state = syncing();
    expect(state.phase).toBe('syncing');
    state = reduceV2(state, {
      type: 'server_message',
      message: {
        type: 'event_status',
        personaId: PERSONA,
        eventId: row(2).eventId,
        sequence: 2,
        status: 'rejected',
        statusReason: 'auth_failed',
      },
    });
    expect(state.pending[PERSONA]).toHaveLength(1);
    expect(state.personas).toStrictEqual({});

    state = reduceV2(state, { type: 'server_message', message: complete() });
    expect(state.phase).toBe('live');
    expect(state.error).toBeNull();
    expect(state.personas[PERSONA]?.h).toBe(1);
    expect(state.personas[PERSONA]?.c6).toStrictEqual(C6);
    expect(state.personas[PERSONA]?.lastApplied).toBe(2);
    expect(state.personas[PERSONA]?.calibrated).toBe(true);
    expect(state.personas[PERSONA]?.events[row().eventId]?.status).toBe('accepted');
    // H+1 is applied after the atomic commit; no pending remains.
    expect(state.pending[PERSONA]).toHaveLength(0);
  });

  it('rejects a missing H, missing C6, scope false, and incomplete pages', () => {
    const cases: Array<[string, V2State]> = [
      [
        'missing H',
        reduceV2(
          reduceV2(started(), {
            type: 'server_message',
            message: page({ watermark: 0, events: [] }),
          }),
          {
            type: 'server_message',
            message: complete({ personas: [{ personaId: PERSONA, watermark: 1 }] }),
          },
        ),
      ],
      [
        'missing C6',
        reduceV2(
          reduceV2(started(), {
            type: 'server_message',
            message: { ...page(), c6: undefined },
          }),
          { type: 'server_message', message: complete() },
        ),
      ],
      [
        'scope false',
        reduceV2(
          reduceV2(started(), {
            type: 'server_message',
            message: page({ scope: { ...SCOPE, complete: false } }),
          }),
          { type: 'server_message', message: complete() },
        ),
      ],
      [
        'page not complete',
        reduceV2(
          reduceV2(started(), {
            type: 'server_message',
            message: page({ page: { cursor: 'next', hasMore: true } }),
          }),
          { type: 'server_message', message: complete() },
        ),
      ],
    ];
    for (const [label, state] of cases) {
      expect(state.phase, label).toBe('failed');
      expect(state.error, label).toBe('snapshot_invalid');
      expect(state.personas, label).toStrictEqual({});
    }
  });

  it('rejects C6 conflicts and a stale snapshotId without partial replacement', () => {
    const first = syncing();
    const conflict = reduceV2(first, {
      type: 'server_message',
      message: page({ c6: C6_B }),
    });
    expect(conflict.phase).toBe('failed');
    expect(conflict.error).toBe('snapshot_invalid');
    expect(conflict.personas).toStrictEqual({});

    const stale = reduceV2(first, {
      type: 'server_message',
      message: page({ snapshotId: 'snap-2' }),
    });
    expect(stale.phase).toBe('failed');
    expect(stale.error).toBe('stale_snapshot');
    expect(stale.personas).toStrictEqual({});
  });

  it('deduplicates repeated pages and events by identity', () => {
    let state = syncing();
    state = reduceV2(state, { type: 'server_message', message: page() });
    state = reduceV2(state, { type: 'server_message', message: page() });
    state = reduceV2(state, { type: 'server_message', message: complete() });
    expect(state.phase).toBe('live');
    expect(Object.keys(state.personas[PERSONA]?.events ?? {})).toHaveLength(1);
  });

  it('accepts the canonical terminalItems scope', () => {
    let state = started();
    state = reduceV2(state, { type: 'server_message', message: page() });
    state = reduceV2(state, { type: 'server_message', message: complete() });
    expect(state.phase).toBe('live');
    expect(state.error).toBeNull();
    expect(state.personas[PERSONA]?.calibrated).toBe(true);
  });

  it('supports an empty snapshot complete without any page', () => {
    const state = reduceV2(started(), {
      type: 'server_message',
      message: { type: 'snapshot_complete', snapshotId: SNAPSHOT, personas: [] },
    });
    expect(state.phase).toBe('live');
    expect(state.personas).toStrictEqual({});
  });

  it('keeps syncing period event_status in a bounded pending queue', () => {
    let state = syncing();
    for (let index = 0; index < MAX_PENDING_PER_PERSONA; index += 1) {
      state = reduceV2(state, {
        type: 'server_message',
        message: {
          type: 'event_status',
          personaId: PERSONA,
          eventId: row(index + 2).eventId,
          sequence: index + 2,
          status: 'accepted',
          statusReason: null,
        },
      });
    }
    expect(state.pending[PERSONA]).toHaveLength(MAX_PENDING_PER_PERSONA);
    expect(state.personas).toStrictEqual({});
    state = reduceV2(state, {
      type: 'server_message',
      message: {
        type: 'event_status',
        personaId: PERSONA,
        eventId: row(MAX_PENDING_PER_PERSONA + 2).eventId,
        sequence: MAX_PENDING_PER_PERSONA + 2,
        status: 'accepted',
        statusReason: null,
      },
    });
    expect(state.phase).toBe('failed');
    expect(state.error).toBe('pending_overflow');
  });

  it('accepts an unsupported protocol as a terminal state and never v1-falls back', () => {
    const state = reduceV2(reduceV2(INITIAL_V2_STATE, { type: 'start' }), {
      type: 'transport_open',
      protocol: 'soul.ws.v1',
    });
    expect(state.phase).toBe('unsupported');
    expect(state.error).toBe('unsupported_v2');
  });
});

function twoLive(): V2State {
  let state = started();
  state = reduceV2(state, { type: 'server_message', message: page() });
  state = reduceV2(state, {
    type: 'server_message',
    message: page({ personaId: PERSONA_B as PersonaId, c6: C6_B }),
  });
  state = reduceV2(state, {
    type: 'server_message',
    message: complete({
      personas: [
        { personaId: PERSONA as PersonaId, watermark: 1 },
        { personaId: PERSONA_B as PersonaId, watermark: 1 },
      ],
    }),
  });
  return state;
}

function liveEvent(
  state: V2State,
  personaId: string,
  sequence: number,
  status = 'accepted',
): V2State {
  return reduceV2(state, {
    type: 'server_message',
    message: {
      type: 'event_status',
      personaId,
      eventId: row(1).eventId,
      sequence,
      status,
      statusReason: null,
    },
  });
}

describe('Studio WS v2 E4 live behavior', () => {
  it('applies live status strictly and ignores duplicate/late sequences', () => {
    let state = twoLive();
    state = liveEvent(state, PERSONA, 2, 'rejected');
    expect(state.personas[PERSONA]?.lastApplied).toBe(2);
    expect(state.personas[PERSONA]?.events[row().eventId]?.status).toBe('rejected');
    const duplicate = liveEvent(state, PERSONA, 2, 'expired');
    expect(duplicate).toBe(state);
    const late = liveEvent(state, PERSONA, 1, 'expired');
    expect(late).toBe(state);
    expect(late.personas[PERSONA]?.lastApplied).toBe(2);
  });

  it('drains <=H, H+1 and >H+1 in order after calibration', () => {
    let state = started();
    state = reduceV2(state, { type: 'server_message', message: page() });
    for (const sequence of [1, 2, 3]) {
      state = liveEvent(state, PERSONA, sequence, sequence === 1 ? 'accepted' : 'rejected');
    }
    state = reduceV2(state, { type: 'server_message', message: complete() });
    expect(state.phase).toBe('live');
    expect(state.personas[PERSONA]?.lastApplied).toBe(3);
    expect(state.pending[PERSONA]).toHaveLength(0);
    expect(state.personas[PERSONA]?.events[row().eventId]?.status).toBe('rejected');
  });

  it('pauses one Persona on a gap and requests a local pull; B stays live', () => {
    let state = twoLive();
    const beforeB = state.personas[PERSONA_B];
    state = liveEvent(state, PERSONA, 3);
    expect(state.personas[PERSONA]?.calibrated).toBe(false);
    expect(state.personas[PERSONA]?.pausedReason).toBe('gap');
    expect(state.personas[PERSONA]?.recovering).toBe(true);
    expect(state.pending[PERSONA]?.map((item) => item.sequence)).toStrictEqual([3]);
    expect(state.pullRequests).toStrictEqual([{ personaId: PERSONA, attempt: 1 }]);
    expect(state.personas[PERSONA_B]).toBe(beforeB);
  });

  it('recalibrates only the paused Persona from a local Pull', () => {
    let state = twoLive();
    const beforeB = state.personas[PERSONA_B];
    state = liveEvent(state, PERSONA, 3);
    state = reduceV2(state, {
      type: 'server_message',
      message: page({
        snapshotId: 'snap-local',
        watermark: 3,
        events: [row(1), row(2), row(3)],
      }),
    });
    expect(state.staging?.mode).toBe('local');
    expect(state.staging?.targets).toStrictEqual([PERSONA]);
    state = reduceV2(state, {
      type: 'server_message',
      message: {
        type: 'snapshot_complete',
        snapshotId: 'snap-local',
        personas: [{ personaId: PERSONA as PersonaId, watermark: 3 }],
      },
    });
    expect(state.phase).toBe('live');
    expect(state.personas[PERSONA]?.calibrated).toBe(true);
    expect(state.personas[PERSONA]?.lastApplied).toBe(3);
    expect(state.personas[PERSONA]?.pausedReason).toBeNull();
    expect(state.pending[PERSONA]).toHaveLength(0);
    expect(state.personas[PERSONA_B]).toBe(beforeB);
  });

  it('applies C6 enter and exit without deleting the Event row', () => {
    let state = twoLive();
    const member = 'evt_membership_000000000000000001';
    state = reduceV2(state, {
      type: 'server_message',
      message: {
        type: 'projection_membership',
        personaId: PERSONA,
        c6: C6,
        kind: 'enter',
        memberId: member,
      },
    });
    expect(state.personas[PERSONA]?.members[member]).toBe(true);
    state = reduceV2(state, {
      type: 'server_message',
      message: {
        type: 'projection_membership',
        personaId: PERSONA,
        c6: C6,
        kind: 'exit',
        memberId: member,
        tombstone: true,
      },
    });
    expect(state.personas[PERSONA]?.members[member]).toBeUndefined();
    expect(state.personas[PERSONA]?.tombstones[member]).toBe(true);
    expect(state.personas[PERSONA]?.events[row().eventId]).toBeDefined();
  });

  it('pauses on C6 mismatch and on projection invalidation', () => {
    let state = twoLive();
    state = reduceV2(state, {
      type: 'server_message',
      message: {
        type: 'projection_membership',
        personaId: PERSONA,
        c6: { ...C6, version: 2 },
        kind: 'enter',
        memberId: 'evt_membership_2',
      },
    });
    expect(state.personas[PERSONA]?.pausedReason).toBe('membership_inconsistent');
    expect(state.pullRequests[0]?.personaId).toBe(PERSONA);

    state = twoLive();
    state = reduceV2(state, {
      type: 'server_message',
      message: {
        type: 'projection_invalidation',
        personaId: PERSONA,
        c6: C6,
        reason: 'stale_boundary',
      },
    });
    expect(state.personas[PERSONA]?.calibrated).toBe(false);
    expect(state.personas[PERSONA]?.pausedReason).toBe('stale_boundary');
    expect(state.pullRequests[0]?.personaId).toBe(PERSONA);
  });

  it('handles stale_snapshot by dropping staging and re-pulling only that Persona', () => {
    let state = twoLive();
    state = liveEvent(state, PERSONA, 3);
    state = reduceV2(state, {
      type: 'server_message',
      message: page({ snapshotId: 'snap-local' }),
    });
    expect(state.staging?.mode).toBe('local');
    state = reduceV2(state, {
      type: 'server_message',
      message: { type: 'error', code: 'stale_snapshot', snapshotId: 'snap-local' },
    });
    expect(state.staging).toBeNull();
    expect(state.error).toBe('stale_snapshot');
    expect(state.personas[PERSONA]?.pausedReason).toBe('stale_boundary');
    expect(state.pullRequests[0]?.personaId).toBe(PERSONA);
    expect(state.personas[PERSONA_B]?.calibrated).toBe(true);
  });

  it('handles snapshot_too_large without replacing a live projection', () => {
    const state = reduceV2(twoLive(), {
      type: 'server_message',
      message: { type: 'error', code: 'snapshot_too_large' },
    });
    expect(state.phase).toBe('live');
    expect(state.error).toBe('snapshot_too_large');
    expect(state.staging).toBeNull();
    expect(state.personas[PERSONA]?.calibrated).toBe(true);
  });

  it('handles notification_unavailable by uncalibrating without faking live', () => {
    const state = reduceV2(twoLive(), {
      type: 'server_message',
      message: { type: 'error', code: 'notification_unavailable' },
    });
    expect(state.error).toBe('notification_unavailable');
    expect(state.personas[PERSONA]?.calibrated).toBe(false);
    expect(state.personas[PERSONA_B]?.calibrated).toBe(false);
    expect(state.phase).toBe('live');
  });

  it('caps local Pull attempts per Persona and marks it unavailable', () => {
    let state = twoLive();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      state = reduceV2(state, {
        type: 'server_message',
        message: {
          type: 'projection_invalidation',
          personaId: PERSONA,
          c6: C6,
          reason: 'gap',
        },
      });
      state = reduceV2(state, {
        type: 'pull_sent',
        personaIds: [PERSONA],
      });
    }
    expect(state.personas[PERSONA]?.pausedReason).toBe('pull_exhausted');
    expect(state.personas[PERSONA]?.recovering).toBe(false);
    expect(state.personas[PERSONA_B]?.calibrated).toBe(true);
  });

  it('bounds live pending by pausing the Persona instead of growing without limit', () => {
    let state = twoLive();
    for (let index = 0; index < MAX_PENDING_PER_PERSONA + 1; index += 1) {
      state = liveEvent(state, PERSONA, MAX_PENDING_PER_PERSONA + 2 + index);
    }
    expect(state.personas[PERSONA]?.pausedReason).toBe('overflow');
    const count = (state.pending[PERSONA] ?? []).length;
    expect(count).toBeLessThanOrEqual(MAX_PENDING_PER_PERSONA);
    expect(state.personas[PERSONA_B]?.calibrated).toBe(true);
  });
});

function reconnectHarness(): {
  readonly controller: ReturnType<typeof createV2Controller>;
  readonly transports: Array<{
    readonly handlers: V2TransportHandlers;
    readonly sent: string[];
    readonly closed: number[];
  }>;
  readonly timers: Array<{ readonly callback: () => void; readonly delay: number }>;
  readonly runTimer: () => void;
} {
  const transports: Array<{
    handlers: V2TransportHandlers;
    sent: string[];
    closed: number[];
  }> = [];
  const timers: Array<{ callback: () => void; delay: number }> = [];
  const controller = createV2Controller({
    token: 'secret-token-123',
    url: wsUrl('http://127.0.0.1:18700'),
    transportFactory: (_url, _protocol, handlers) => {
      const record = { handlers, sent: [] as string[], closed: [] as number[] };
      transports.push(record);
      return {
        send(data: string) {
          record.sent.push(data);
        },
        close(code: number) {
          record.closed.push(code);
        },
      };
    },
    onState: () => undefined,
    timers: {
      setTimeout(callback, delayMs) {
        timers.push({ callback, delay: delayMs });
        return timers.length - 1;
      },
      clearTimeout() {
        // The fake retains fired timers; tests inspect them by index.
      },
    },
  });
  controller.start();
  return {
    controller,
    transports,
    timers,
    runTimer: () => {
      const timer = timers.shift();
      if (timer === undefined) throw new Error('no retry timer');
      timer.callback();
    },
  };
}

function completeCurrent(
  handler: V2TransportHandlers,
  snapshotId: string,
  personaId: PersonaId = PERSONA,
): void {
  handler.onMessage(JSON.stringify({ type: 'hello', protocol: 'soul.ws.v2' }));
  handler.onMessage(JSON.stringify({ type: 'snapshot', status: {} }));
  handler.onMessage(
    JSON.stringify(
      page({
        snapshotId,
        personaId,
        c6: personaId === PERSONA ? C6 : C6_B,
      }),
    ),
  );
  handler.onMessage(
    JSON.stringify({
      type: 'snapshot_complete',
      snapshotId,
      personas: [{ personaId, watermark: 1 }],
    }),
  );
}

describe('Studio WS v2 controller', () => {
  function harness(protocol = 'soul.ws.v2'): {
    readonly controller: ReturnType<typeof createV2Controller>;
    readonly sent: string[];
    readonly states: V2State[];
    readonly handlers: () => V2TransportHandlers;
    readonly closed: number[];
  } {
    const sent: string[] = [];
    const states: V2State[] = [];
    const closed: number[] = [];
    let handlers: V2TransportHandlers | null = null;
    const transportFactory = (_url: string, _protocol: string, h: V2TransportHandlers) => {
      handlers = h;
      return {
        send(data: string) {
          sent.push(data);
        },
        close(code: number) {
          closed.push(code);
        },
      };
    };
    const controller = createV2Controller({
      token: 'secret-token-123',
      url: wsUrl('http://127.0.0.1:18700'),
      transportFactory,
      onState: (state) => states.push(state),
    });
    controller.start();
    (handlers as V2TransportHandlers | null)?.onOpen(protocol);
    return {
      controller,
      sent,
      states,
      handlers: () => {
        if (handlers === null) throw new Error('handlers missing');
        return handlers;
      },
      closed,
    };
  }

  it('sends exactly one auth frame with the v2 subprotocol and no subscription', () => {
    const h = harness();
    expect(h.sent).toHaveLength(1);
    expect(JSON.parse(h.sent[0] ?? '{}')).toStrictEqual({
      type: 'auth',
      token: 'secret-token-123',
    });
    expect(h.sent[0]).not.toContain('subscription');
    expect(h.sent[0]).not.toContain('http://');
    expect(h.states.at(-1)?.phase).toBe('authenticating');
  });

  it('does not fall back to v1 when the server negotiates v1', () => {
    const h = harness('soul.ws.v1');
    expect(h.sent).toHaveLength(0);
    expect(h.states.at(-1)?.phase).toBe('unsupported');
    expect(h.closed).toContain(1002);
  });

  it('keeps auth failure terminal and does not retry or clear a token source', () => {
    const h = harness();
    h.handlers().onClose(1008, 'unauthorized');
    expect(h.states.at(-1)?.phase).toBe('failed');
    expect(h.states.at(-1)?.error).toBe('auth_failed');
    expect(h.sent).toHaveLength(1);
  });

  it('sends a local pull when the reducer detects a gap', () => {
    const h = harness();
    h.handlers().onMessage(JSON.stringify({ type: 'hello', protocol: 'soul.ws.v2' }));
    h.handlers().onMessage(JSON.stringify({ type: 'snapshot', status: {} }));
    h.handlers().onMessage(JSON.stringify(page()));
    h.handlers().onMessage(JSON.stringify(complete()));
    h.handlers().onMessage(
      JSON.stringify({
        type: 'event_status',
        personaId: PERSONA,
        eventId: row(3).eventId,
        sequence: 3,
        status: 'accepted',
        statusReason: null,
      }),
    );
    expect(h.states.at(-1)?.personas[PERSONA]?.pausedReason).toBe('gap');
    const pull = h.sent.find((item) => item.includes('"pull"'));
    expect(pull).toBeDefined();
    expect(JSON.parse(pull ?? '{}')).toStrictEqual({
      type: 'pull',
      personaIds: [PERSONA],
    });
  });

  it('waits for the first Persona without reporting a live subscription or retrying an empty one', () => {
    const h = reconnectHarness();
    const first = h.transports[0];
    if (first === undefined) throw new Error('missing initial transport');
    first.handlers.onOpen('soul.ws.v2');
    first.handlers.onClose(1011, 'no_personas');
    expect(h.controller.state()).toMatchObject({
      phase: 'no_personas',
      error: null,
      personas: {},
      reconnectAttempt: 0,
    });
    expect(h.timers).toHaveLength(0);
    completeCurrent(first.handlers, 'late');
    expect(h.controller.state().phase).toBe('no_personas');
  });

  it('keeps reconnecting on a different 1011 failure or a close after calibration', () => {
    for (const live of [false, true]) {
      const h = reconnectHarness();
      const first = h.transports[0];
      if (first === undefined) throw new Error('missing initial transport');
      first.handlers.onOpen('soul.ws.v2');
      if (live) completeCurrent(first.handlers, 'exists');
      first.handlers.onClose(1011, live ? 'no_personas' : 'snapshot_failed');
      expect(h.controller.state().phase).toBe('reconnecting');
      expect(h.timers[0]?.delay).toBe(500);
    }
  });

  it('reconnects with backoff, drops old state and requires a fresh Snapshot', () => {
    const h = reconnectHarness();
    const first = h.transports[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    first.handlers.onOpen('soul.ws.v2');
    completeCurrent(first.handlers, 'snap-old');
    expect(h.controller.state().phase).toBe('live');

    first.handlers.onClose(1006, 'network');
    expect(h.controller.state().phase).toBe('reconnecting');
    expect(h.controller.state().personas).toStrictEqual({});
    expect(h.controller.state().pending).toStrictEqual({});
    expect(h.controller.state().staging).toBeNull();
    expect(h.timers[0]?.delay).toBe(500);

    h.runTimer();
    expect(h.transports).toHaveLength(2);
    const second = h.transports[1];
    if (second === undefined) return;
    second.handlers.onOpen('soul.ws.v2');
    expect(JSON.parse(second.sent[0] ?? '{}')).toStrictEqual({
      type: 'auth',
      token: 'secret-token-123',
    });

    // Old handlers are permanently invalidated by the connection epoch.
    first.handlers.onMessage(
      JSON.stringify({
        type: 'event_status',
        personaId: PERSONA,
        eventId: row(2).eventId,
        sequence: 2,
        status: 'accepted',
        statusReason: null,
      }),
    );
    expect(h.controller.state().personas).toStrictEqual({});

    completeCurrent(second.handlers, 'snap-new');
    expect(h.controller.state().phase).toBe('live');
    expect(h.controller.state().personas[PERSONA]?.calibrated).toBe(true);
    expect(h.controller.state().personas[PERSONA]?.events).not.toHaveProperty(row(2).eventId);
  });

  it('backs off boundedly and handles 1013 as a degraded reconnect', () => {
    const h = reconnectHarness();
    const first = h.transports[0];
    if (first === undefined) return;
    first.handlers.onOpen('soul.ws.v2');
    first.handlers.onClose(1013, 'slow_client');
    expect(h.controller.state().phase).toBe('reconnecting');
    expect(h.controller.state().error).toBe('slow_client');
    expect(h.timers[0]?.delay).toBe(1_000);

    const delays: number[] = [];
    for (let index = 0; index < 5; index += 1) {
      h.runTimer();
      const next = h.transports[h.transports.length - 1];
      if (next === undefined) break;
      next.handlers.onOpen('soul.ws.v2');
      next.handlers.onClose(1006, 'network');
      if (h.timers[0] !== undefined) delays.push(h.timers[0].delay);
    }
    expect(delays).toStrictEqual([1_000, 2_000, 4_000, 8_000, 8_000]);
    h.runTimer();
    const last = h.transports[h.transports.length - 1];
    if (last === undefined) return;
    last.handlers.onOpen('soul.ws.v2');
    last.handlers.onClose(1006, 'network');
    expect(h.controller.state().phase).toBe('failed');
    expect(h.controller.state().error).toBe('reconnect_exhausted');
    expect(h.timers).toHaveLength(0);
  });

  it('parses JSON and rejects malformed server frames as protocol errors', () => {
    const h = harness();
    expect(parseServerMessage('{bad')).toBeNull();
    h.handlers().onMessage('{bad');
    expect(h.states.at(-1)?.error).toBe('protocol_error');
  });

  it('exposes browser factory only as a transport adapter', () => {
    expect(typeof browserTransportFactory).toBe('function');
    expect(wsUrl('http://127.0.0.1:18700')).toBe('ws://127.0.0.1:18700/v1/ws');
    expect(wsUrl('https://127.0.0.1:18700')).toBe('wss://127.0.0.1:18700/v1/ws');
    expect(wsUrl('http://127.0.0.1:18700')).not.toContain('secret-token-123');
  });
});
