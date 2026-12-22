import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AdapterId, EventId, PersonaId, SourceId } from '@soul-harness/contracts';
import { createRepositories, migrate, openStore, type Store } from '@soul-harness/persistence';
import { afterEach, describe, expect, it } from 'vitest';

import {
  createStimulusIngress,
  type AcceptedStimulusHookInfo,
  type SessionClosedHookInfo,
} from '../src/index.js';

const BODY = '01JQ8Z3K5M7P9R2T4V6X8Z';
const PERSONA = `psn_${BODY}0D10` as PersonaId;
const ADAPTER = 'cli' as AdapterId;
const SOURCE = 'cli.chat' as SourceId;
const NOW = 1_731_700_000_000;

const dirs: string[] = [];
const stores: Store[] = [];

afterEach(() => {
  while (stores.length > 0) stores.pop()!.close();
  while (dirs.length > 0)
    rmSync(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
});

function open(): Store {
  const dir = mkdtempSync(join(tmpdir(), 'sh-e5-hooks-'));
  dirs.push(dir);
  const store = openStore({ file: join(dir, 'soul.db') });
  stores.push(store);
  migrate(store);
  createRepositories(store).personas.insert({
    id: PERSONA,
    displayName: 'Hooks',
    state: 'RUNNING',
    createdAt: 1,
    updatedAt: 1,
  });
  return store;
}

function stimulus(ref: string, text: string) {
  return {
    schema: 'soul.stimulus.input.v1',
    personaId: PERSONA,
    adapterId: ADAPTER,
    source: SOURCE,
    adapterEventRef: ref,
    requestNonce: 'NQ7xK2mR9tVb4Wc8',
    payload: { kind: 'text.plain' as const, version: 1 as const, text },
  };
}

describe('E5 ingress optional hooks', () => {
  it('calls onAccepted only for accepted stimuli (no overflow hook) and onSessionClosed clears the buffer', async () => {
    const store = open();
    const noop = { debug() {}, info() {}, warn() {}, error() {} };
    const acceptedInfos: AcceptedStimulusHookInfo[] = [];
    const closedInfos: SessionClosedHookInfo[] = [];
    const ingress = createStimulusIngress({
      store,
      logger: noop,
      now: () => NOW,
      config: { queueCapacity: 1, bufferTtlMs: 1_000, personaAdmissionCapacity: 10 },
      onAccepted: (info) => {
        acceptedInfos.push(info);
      },
      onSessionClosed: (info) => {
        closedInfos.push(info);
      },
    });

    const first = await ingress.acceptStimulus({
      stimulus: stimulus('hook-1', 'FIRST-CANARY'),
      externalSessionRef: 'sess-hook',
    });
    expect(first.outcome).toBe('accepted');
    if (first.outcome !== 'accepted' || first.sessionId === null) {
      throw new Error('expected accepted with session');
    }
    expect(acceptedInfos).toHaveLength(1);
    expect(acceptedInfos[0]).toMatchObject({
      personaId: PERSONA,
      eventId: first.eventId,
      sessionId: first.sessionId,
      expiresAt: NOW + 1_000,
    });
    expect('payload' in (acceptedInfos[0] as unknown as Record<string, unknown>)).toBe(false);
    expect('text' in (acceptedInfos[0] as unknown as Record<string, unknown>)).toBe(false);
    expect(JSON.stringify(acceptedInfos)).not.toContain('FIRST-CANARY');

    // Capacity 1 is full: this stimulus ends queue_overflow and never reaches the hook.
    const overflow = await ingress.acceptStimulus({
      stimulus: stimulus('hook-2', 'SECOND-CANARY'),
      externalSessionRef: 'sess-hook',
    });
    expect(overflow).toMatchObject({
      outcome: 'refused',
      status: 'expired',
      reason: 'queue_overflow',
    });
    if (overflow.outcome !== 'refused') throw new Error('expected refused overflow');
    expect(acceptedInfos).toHaveLength(1);
    expect(ingress.hasBuffered(PERSONA, overflow.eventId)).toBe(false);

    const closed = await ingress.closeSession({
      personaId: PERSONA,
      sessionId: first.sessionId,
    });
    expect(closed.eventIds).toEqual([first.eventId]);
    expect(closedInfos).toHaveLength(1);
    expect(closedInfos[0]).toEqual({
      personaId: PERSONA,
      sessionId: first.sessionId,
      eventIds: [first.eventId],
    });
    expect(ingress.hasBuffered(PERSONA, first.eventId)).toBe(false);
    expect(ingress.readBuffered(PERSONA, first.eventId)).toBeNull();
    const row = createRepositories(store).events.getById({
      personaId: PERSONA,
      id: first.eventId as EventId,
    });
    expect(row?.status).toBe('expired');
    expect(row?.statusReason).toBe('ttl_expired');
    ingress.close();
  });
});
