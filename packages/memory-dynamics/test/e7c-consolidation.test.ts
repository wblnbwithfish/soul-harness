/** E7C metric decisions over actual encrypted graph records and SQLite transactions. */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FactualRecordId, MemoryNodeId } from '@soul-harness/contracts';

import {
  openConsolidationWindow,
  type ConsolidationPolicy,
  type ConsolidationWindow,
} from '../src/index.js';
import {
  CANARY,
  CLOCK,
  FACTUAL_A,
  FRAG_A1,
  KEY_A1,
  NODE_A1,
  NODE_A2,
  PERSONA_A,
  PERSONA_B,
  insertUnkeyedNode,
  makeR1CFixture,
  seedPersonaA,
  seedPersonaB,
  type R1CFixture,
} from './r1c-fixture.js';

let fx: R1CFixture;
const day = 86_400_000;
const policy = { cycleMs: 100, halfLifeMs: 100 };
const newId = 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB3' as MemoryNodeId;
const factualId = 'fact_00000000000000000000000000000001' as FactualRecordId;

beforeEach(() => {
  fx = makeR1CFixture();
  seedPersonaA(fx);
  seedPersonaB(fx);
});
afterEach(() => fx.close());

function options(overrides: Partial<ConsolidationPolicy> = {}) {
  return { store: fx.store, personaId: PERSONA_A, now: () => fx.clock.value, policy: overrides };
}

function begin(overrides?: Partial<ConsolidationPolicy>): ConsolidationWindow {
  const window = openConsolidationWindow(options(overrides));
  if (window.status !== 'ready') throw new Error('test persona not available');
  return window;
}

function recall(window: ConsolidationWindow, ...nodeIds: MemoryNodeId[]) {
  return {
    personaId: window.personaId,
    baseEpoch: window.baseEpoch,
    baseVersion: window.baseVersion,
    trigger: window.recallTrigger,
    nodeIds,
  };
}

function node(id = NODE_A1) {
  const row = fx.repos.memoryNodes.getById(PERSONA_A, id);
  if (!row) throw new Error('test node missing');
  return row;
}

describe('E7C subjective decisions', () => {
  it('pins the defaults, deduplicates recall and settles exactly one observed day', () => {
    const before = node();
    const window = begin();
    expect(window).toMatchObject({ startMs: CLOCK, endMs: CLOCK + day, recallTrigger: 'rendered' });
    expect(window.record(recall(window, NODE_A1, NODE_A1))).toBe(true);
    fx.clock.value = window.endMs - 1;
    expect(window.record(recall(window, NODE_A1))).toBe(true);
    expect(window.finish(true)).toEqual({ status: 'not_due' });
    expect(node()).toEqual(before);
    fx.clock.value++;
    expect(window.record(recall(window, NODE_A2))).toBe(false);
    fx.clock.value += 3 * day;
    expect(window.finish(true)).toEqual({ status: 'committed', updated: 2, skipped: 0 });
    expect(node()).toEqual({
      ...before,
      stateVersion: before.stateVersion + 1,
      updatedAt: window.endMs,
      accessibility: 0.5,
      stability: 0.7,
    });
    expect(node(NODE_A2).accessibility).toBeCloseTo(0.4 * 2 ** (-1 / 7), 12);
    expect(node(NODE_A2).stability).toBe(0.6);
    expect(window.finish(true)).toEqual({ status: 'closed' });
    expect(window.record(recall(window, NODE_A2))).toBe(false);
  });

  it('fades strictly below the threshold and revives without rewriting the payload', () => {
    const first = begin(policy);
    fx.clock.value = first.endMs;
    first.finish(true);
    expect(node()).toMatchObject({ accessibility: 0.2, lifecycle: 'ACTIVE' });

    const second = begin(policy);
    fx.clock.value = second.endMs;
    second.finish(true);
    expect(node()).toMatchObject({ accessibility: 0.1, lifecycle: 'FADING' });
    const old = node();
    const third = begin({
      ...policy,
      recallTrigger: 'activated',
      accessibilityGain: 1,
      stabilityGain: 1,
    });
    third.record(recall(third, NODE_A1));
    fx.clock.value = third.endMs;
    third.finish(true);
    expect(node()).toMatchObject({
      accessibility: 1,
      stability: 1,
      lifecycle: 'ACTIVE',
      contentEpoch: old.contentEpoch,
      keyId: old.keyId,
      payloadEnc: old.payloadEnc,
    });
    expect(fx.graph.getNode(PERSONA_A, NODE_A1)?.payload?.take()).toBe(CANARY + '_node1');
    const capped = node();
    const fourth = begin(policy);
    fourth.record(recall(fourth, NODE_A1));
    fx.clock.value = fourth.endMs;
    expect(fourth.finish(true)).toEqual({ status: 'committed', updated: 1, skipped: 0 });
    expect(node()).toEqual(capped);
  });

  it('freezes per-window configuration and skips new and concurrently replaced nodes', () => {
    const config = { ...policy, accessibilityGain: 0.3 };
    const window = begin(config);
    config.accessibilityGain = 0;
    window.record(recall(window, NODE_A1, NODE_A2));
    fx.clock.value += 5;
    insertUnkeyedNode(fx, newId);
    const fresh = node(newId);
    const old = node();
    const keyPointer = 'subjective:replace-e7c-0001';
    fx.keyProvider.injectKey({
      personaId: PERSONA_A,
      domain: 'subjective',
      keyPointer,
      key: randomBytes(32),
    });
    fx.graph.replaceNodeContent({
      personaId: PERSONA_A,
      id: NODE_A1,
      expectedContentEpoch: old.contentEpoch,
      expectedStateVersion: old.stateVersion,
      payload: { text: 'replacement', keyPointer },
    });
    const replaced = node();
    fx.clock.value = window.endMs;
    expect(window.finish(true)).toEqual({ status: 'committed', updated: 1, skipped: 1 });
    expect(node()).toEqual(replaced);
    expect(replaced.contentEpoch).toBe(old.contentEpoch + 1);
    expect(node(NODE_A2).accessibility).toBeCloseTo(0.7);
    expect(node(newId)).toEqual(fresh);
  });

  it('does not open the factual domain, write evidence, or alter the other persona', () => {
    fx.rawRun("UPDATE personas SET security_mode = 'complete_record' WHERE id = ?", PERSONA_A);
    fx.repos.factualRecords.insert({
      id: factualId,
      personaId: PERSONA_A,
      contentEnc: new Uint8Array([9, 8, 7]),
      encKeyId: FACTUAL_A,
      ciphertextSha256: 'a'.repeat(64),
      createdAt: CLOCK,
      updatedAt: CLOCK,
    });
    const factual = fx.repos.factualRecords.getById(PERSONA_A, factualId);
    const fragment = fx.repos.memoryFragments.getById(PERSONA_A, FRAG_A1);
    const other = fx.repos.memoryConsolidation.snapshot(PERSONA_B);
    const before = fx.repos.personas.getById(PERSONA_A);
    const window = begin(policy);
    window.record(recall(window, NODE_A1));
    fx.clock.value = window.endMs;
    const result = window.finish(true);
    expect(result).toMatchObject({ status: 'committed' });
    expect(fx.repos.personas.getById(PERSONA_A)).toEqual(before);
    expect(fx.repos.memoryConsolidation.snapshot(PERSONA_B)).toEqual(other);
    expect(fx.repos.factualRecords.getById(PERSONA_A, factualId)).toEqual(factual);
    expect(fx.repos.memoryFragments.getById(PERSONA_A, FRAG_A1)).toEqual(fragment);
    const output = JSON.stringify({ result, window, logs: fx.logs });
    for (const value of [CANARY, KEY_A1, NODE_A1, FACTUAL_A]) expect(output).not.toContain(value);
    for (const file of [fx.file, fx.file + '-wal']) {
      expect(readFileSync(file).includes(Buffer.from(CANARY))).toBe(false);
    }
  });

  it('does not resurrect a retained or forgotten node from an older epoch', () => {
    const window = begin(policy);
    window.record(recall(window, NODE_A1));
    fx.clock.value += 1;
    fx.dynamics().forgetPersona({ personaId: PERSONA_A });
    const newEpoch = fx.repos.personas.getById(PERSONA_A)?.epoch;
    expect(newEpoch).toBe(window.baseEpoch + 1);
    insertUnkeyedNode(fx, newId);
    const fresh = node(newId);
    fx.clock.value = window.endMs;
    expect(window.finish(true)).toEqual({ status: 'stale' });
    expect(node(newId)).toEqual(fresh);
    expect(fx.graph.getNode(PERSONA_A, NODE_A1)).toBeNull();
    expect(fx.repos.memoryConsolidation.snapshot(PERSONA_A)).toMatchObject({ throughMs: null });
    expect(() =>
      fx.keyProvider.resolveKey({ personaId: PERSONA_A, domain: 'subjective', keyPointer: KEY_A1 }),
    ).toThrow();
  });
});

describe('E7C incomplete, stale and invalid observations', () => {
  it('distinguishes no reads during a complete cycle from a missing observation interval', () => {
    const before = node();
    const partial = begin(policy);
    const complete = begin(policy);
    const competing = begin(policy);
    fx.clock.value += 100;
    expect(partial.finish(false)).toEqual({ status: 'incomplete' });
    expect(partial.finish(true)).toEqual({ status: 'closed' });
    expect(node()).toEqual(before);
    expect(complete.finish(true)).toMatchObject({ status: 'committed', updated: 2 });
    expect(node().accessibility).toBe(0.2);
    expect(competing.finish(true)).toEqual({ status: 'overlap' });
    fx.clock.value--;
    expect(openConsolidationWindow(options(policy))).toEqual({ status: 'overlap' });
  });

  it.each(['persona', 'epoch', 'version', 'source'] as const)(
    'discards the window on mismatched %s',
    (field) => {
      const window = begin(policy);
      const before = node();
      const signal = recall(window, NODE_A1);
      if (field === 'persona') signal.personaId = PERSONA_B;
      if (field === 'epoch') signal.baseEpoch++;
      if (field === 'version') signal.baseVersion++;
      if (field === 'source') signal.trigger = 'activated';
      expect(window.record(signal)).toBe(false);
      fx.clock.value = window.endMs;
      expect(window.finish(true)).toEqual({ status: 'closed' });
      expect(node()).toEqual(before);
    },
  );

  it('never promotes an invalid signal or a clock fault to a verified empty observation', () => {
    const badId = begin(policy);
    expect(() => badId.record(recall(badId, NODE_A1, 'secret' as MemoryNodeId))).toThrow(
      'memory_dynamics_invalid_argument',
    );
    const before = node();
    const regressed = begin(policy);
    fx.clock.value++;
    regressed.record(recall(regressed, NODE_A1));
    fx.clock.value--;
    expect(() => regressed.finish(true)).toThrow('memory_dynamics_invalid_argument');
    fx.clock.value += 100;
    expect(badId.finish(true).status).toBe('closed');
    expect(regressed.finish(true).status).toBe('closed');
    expect(node()).toEqual(before);
  });

  it('honors cancellation from the clock before settlement', () => {
    const control: { cancel?: () => void } = {};
    const window = openConsolidationWindow({
      ...options(policy),
      now: () => {
        control.cancel?.();
        return fx.clock.value;
      },
    });
    if (window.status !== 'ready') throw new Error('test persona not available');
    control.cancel = window.cancel;
    fx.clock.value = window.endMs;
    expect(window.finish(true)).toEqual({ status: 'closed' });
    expect(fx.repos.memoryConsolidation.snapshot(PERSONA_A)).toMatchObject({ throughMs: null });
  });

  it('rejects invalid and unrecognized rules and a time window that overflows', () => {
    for (const overrides of [
      { recallTrigger: 'factual' },
      { cycleMs: 0 },
      { halfLifeMs: 1.5 },
      { halfLifeMs: 0 },
      { stabilityGain: -1 },
      { accessibilityGain: Infinity },
      { fadingThreshold: NaN },
      { fadingThreshold: 1.1 },
      { deleteUnrecalled: true },
      { cycleMs: Number.MAX_SAFE_INTEGER },
    ]) {
      expect(() => begin(overrides as Partial<ConsolidationPolicy>)).toThrow(
        'memory_dynamics_invalid_argument',
      );
    }
    expect(fx.repos.memoryConsolidation.snapshot(PERSONA_A)).toMatchObject({ throughMs: null });
  });

  it('does not disclose database failures or leave a committed cursor on failed settlement', () => {
    const window = begin(policy);
    const before = node();
    fx.rawExec(`CREATE TRIGGER broken_cycle BEFORE INSERT ON memory_consolidation_watermarks
      BEGIN SELECT RAISE(ABORT, '${CANARY}'); END`);
    fx.clock.value = window.endMs;
    expect(() => window.finish(true)).toThrowError(/^memory_dynamics_transaction_failed$/);
    expect(node()).toEqual(before);
    expect(fx.repos.memoryConsolidation.snapshot(PERSONA_A)).toMatchObject({ throughMs: null });
    expect(window.finish(true)).toEqual({ status: 'closed' });
  });
});
