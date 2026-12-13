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

const SNAPSHOT = 'snap-1';
const C6: WsV2C6Boundary = { version: 1, epoch: 1 };
const C6_B: WsV2C6Boundary = { version: 1, epoch: 1, invalidationToken: 'token-b' };
const SCOPE: WsV2Scope = {
  complete: true,
  olderTerminalOmitted: false,
  terminalCutoffAt: null,
  terminalMaxItems: 10,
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
  it('commits a complete snapshot atomically and never applies Event status', () => {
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
    expect(state.personas[PERSONA]?.lastApplied).toBe(1);
    expect(state.personas[PERSONA]?.calibrated).toBe(true);
    expect(state.personas[PERSONA]?.events[row().eventId]?.status).toBe('accepted');
    // E3 holds pending for E4; it must not apply the rejected status.
    expect(state.pending[PERSONA]).toHaveLength(1);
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
