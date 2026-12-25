import { inspect } from 'node:util';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  ContentEpoch,
  MemoryFragmentId,
  MemoryNodeId,
  StateVersion,
} from '@soul-harness/contracts';
import { withWrite } from '@soul-harness/persistence';

import { EphemeralText, createMemoryGraphService, isMemoryGraphError } from '../src/index.js';
import type { MemoryGraphError } from '../src/index.js';
import {
  EDGE_1,
  EDGE_2,
  EMOTION,
  FRAG_1,
  FRAG_2,
  FRAG_3,
  KEY_1,
  KEY_2,
  KEY_3,
  KEY_4,
  KEY_B1,
  NODE_1,
  NODE_2,
  NODE_3,
  PERSONA_A,
  PERSONA_B,
  baseNodeInput,
  createFixture,
} from './helpers/fixture.js';
import type { Fixture } from './helpers/fixture.js';

let fx: Fixture;

beforeEach(() => {
  fx = createFixture();
});

afterEach(() => {
  fx.close();
});

function errorOf(run: () => unknown): MemoryGraphError {
  try {
    run();
  } catch (error) {
    expect(isMemoryGraphError(error)).toBe(true);
    return error as MemoryGraphError;
  }
  throw new Error('expected the call to throw');
}

function takePayload(result: { readonly payload: EphemeralText | null } | null): string {
  expect(result).not.toBeNull();
  expect(result?.payload).not.toBeNull();
  const handle = result?.payload;
  if (handle === null || handle === undefined) {
    throw new Error('missing payload');
  }
  return handle.take();
}

describe('memory graph service — nodes and R1 one-shot plaintext', () => {
  it('encrypts on write, decrypts on read, and hides ciphertext fields from the view', () => {
    const canary = 'CANARY_NODE_ROUNDTRIP_5c1e9a7f3b2d';
    const created = fx.service.createNode(
      baseNodeInput({
        payload: { text: canary, keyPointer: KEY_1 },
        sourceGroup: 'grp:alpha-1.x_y',
        emotionJson: EMOTION,
        sourceImpression: 'direct',
        subjectiveTime: 'today',
      }),
    );
    expect(created.nodeId).toBe(NODE_1);
    expect('payloadEnc' in created).toBe(false);
    expect('keyId' in created).toBe(false);
    expect(JSON.stringify(created)).not.toContain(canary);
    expect(created.sourceGroup).toBe('grp:alpha-1.x_y');

    const row = fx.repos.memoryNodes.getById(PERSONA_A, NODE_1);
    expect(row).not.toBeNull();
    expect(row?.keyId).toBe(KEY_1);
    expect(row?.payloadEnc).not.toBeNull();
    expect(Buffer.from(row?.payloadEnc ?? new Uint8Array()).toString('utf8')).not.toContain(canary);

    const read = fx.service.getNode(PERSONA_A, NODE_1);
    expect(read?.node.nodeId).toBe(NODE_1);
    expect(takePayload(read)).toBe(canary);
    expect(read?.payload?.consumed).toBe(true);
    expect(errorOf(() => read?.payload?.take()).code).toBe('memory_plaintext_consumed');
  });

  it('R1: plaintext buffer is private — stringify, inspect, template and keys leak nothing', () => {
    const canary = 'CANARY_R1_PRIVATE_9f3a7c1e5b2d';
    const created = fx.service.createNode(
      baseNodeInput({ payload: { text: canary, keyPointer: KEY_1 } }),
    );
    expect(JSON.stringify(created)).not.toContain(canary);

    const read = fx.service.getNode(PERSONA_A, NODE_1);
    const handle = read?.payload;
    expect(handle).toBeInstanceOf(EphemeralText);
    if (handle === null || handle === undefined) throw new Error('missing handle');

    // Before consumption: no serialization path may reveal the plaintext.
    const facing = [
      JSON.stringify(handle),
      inspect(handle),
      inspect(handle, { showHidden: true, depth: 10 }),
      String(handle),
      `${handle}`,
      handle.toString(),
      JSON.stringify(read),
      JSON.stringify({ handle }),
      inspect(read, { depth: 10 }),
    ];
    for (const text of facing) {
      expect(text).not.toContain(canary);
      expect(text).not.toContain('CANARY_R1');
    }
    expect(Object.keys(handle)).toEqual([]);
    expect(Object.getOwnPropertySymbols(handle).length).toBe(0);
    expect(handle.consumed).toBe(false);
    expect(JSON.stringify(handle)).toBe('{"type":"EphemeralText","consumed":false}');
    expect(`${handle}`).toBe('[EphemeralText consumed=false]');

    // After consumption: buffer zeroed and handle still safe to serialize.
    expect(handle.take()).toBe(canary);
    for (const text of [JSON.stringify(handle), inspect(handle), `${handle}`, String(handle)]) {
      expect(text).not.toContain(canary);
    }
    expect(handle.consumed).toBe(true);
    expect(JSON.stringify(handle)).toBe('{"type":"EphemeralText","consumed":true}');

    // A fresh read decrypts again (no plaintext cache) and yields an independent handle.
    const again = fx.service.getNode(PERSONA_A, NODE_1);
    expect(again?.payload).not.toBe(handle);
    expect(takePayload(again)).toBe(canary);
  });

  it('dispose zeroes without revealing and a disposed handle cannot be taken', () => {
    const canary = 'CANARY_DISPOSE_2b4d6f8a';
    const handle = new EphemeralText(canary);
    handle.dispose();
    expect(handle.consumed).toBe(true);
    expect(JSON.stringify(handle)).not.toContain(canary);
    expect(inspect(handle)).not.toContain(canary);
    expect(errorOf(() => handle.take()).code).toBe('memory_plaintext_consumed');
    handle.dispose(); // idempotent
  });

  it('uses a fresh random nonce so identical plaintext yields different ciphertext', () => {
    const text = 'same plaintext twice';
    fx.service.createNode(baseNodeInput({ id: NODE_1, payload: { text, keyPointer: KEY_1 } }));
    // The same pointer key bytes under PERSONA_B is an isolated namespace (OD-17);
    // identical plaintext still yields a fresh nonce/ciphertext.
    fx.service.createNode(
      baseNodeInput({
        id: NODE_2,
        personaId: PERSONA_B,
        payload: { text, keyPointer: KEY_1 },
      }),
    );
    const row1 = fx.repos.memoryNodes.getById(PERSONA_A, NODE_1);
    const row2 = fx.repos.memoryNodes.getById(PERSONA_B, NODE_2);
    expect(row1?.payloadEnc).not.toBeNull();
    expect(row2?.payloadEnc).not.toBeNull();
    const blob1 = Buffer.from(row1?.payloadEnc ?? new Uint8Array());
    const blob2 = Buffer.from(row2?.payloadEnc ?? new Uint8Array());
    expect(blob1.equals(blob2)).toBe(false);
    expect(blob1.subarray(1, 13).equals(blob2.subarray(1, 13))).toBe(false);
    expect(takePayload(fx.service.getNode(PERSONA_A, NODE_1))).toBe(text);
    expect(takePayload(fx.service.getNode(PERSONA_B, NODE_2))).toBe(text);
  });

  it('supports nodes without payload and empty-string plaintext', () => {
    const plain = fx.service.createNode(baseNodeInput({ id: NODE_1 }));
    expect(plain.nodeId).toBe(NODE_1);
    const readPlain = fx.service.getNode(PERSONA_A, NODE_1);
    expect(readPlain?.payload).toBeNull();
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)?.payloadEnc).toBeNull();

    fx.service.createNode(baseNodeInput({ id: NODE_2, payload: { text: '', keyPointer: KEY_1 } }));
    const readEmpty = fx.service.getNode(PERSONA_A, NODE_2);
    expect(takePayload(readEmpty)).toBe('');
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_2)?.payloadEnc?.byteLength).toBe(29);
  });

  it('updateNode replaces payload without bumping contentEpoch (R1) and supports CAS', () => {
    fx.service.createNode(baseNodeInput({ payload: { text: 'first version', keyPointer: KEY_1 } }));
    const original = fx.repos.memoryNodes.getById(PERSONA_A, NODE_1);
    expect(original?.contentEpoch).toBe(1);
    expect(original?.stateVersion).toBe(0);

    fx.setNow(1_731_700_001_000);
    const updated = fx.service.updateNode({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 0 as StateVersion,
      changes: {
        payload: { text: 'second version', keyPointer: KEY_2 },
        vividness: 0.9,
      },
    });
    expect(updated).not.toBeNull();
    expect(updated?.stateVersion).toBe(1);
    // Per Owner E3 R1 instruction, payload replacement alone must not bump
    // contentEpoch (the node content/index generation in DATA-MODEL §6; the
    // persona-level epoch is the forgetting generation). Explicit bumps go
    // through changes.contentEpoch + expectedContentEpoch in E2 CAS.
    expect(updated?.contentEpoch).toBe(1 as ContentEpoch);
    expect(updated?.vividness).toBe(0.9);

    const row = fx.repos.memoryNodes.getById(PERSONA_A, NODE_1);
    expect(row?.keyId).toBe(KEY_2);
    expect(
      Buffer.from(row?.payloadEnc ?? new Uint8Array()).equals(
        Buffer.from(original?.payloadEnc ?? new Uint8Array()),
      ),
    ).toBe(false);
    expect(takePayload(fx.service.getNode(PERSONA_A, NODE_1))).toBe('second version');

    // Stale CAS returns null and leaves the row untouched.
    const stale = fx.service.updateNode({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 0 as StateVersion,
      changes: { payload: { text: 'stale write', keyPointer: KEY_4 } },
    });
    expect(stale).toBeNull();
    expect(takePayload(fx.service.getNode(PERSONA_A, NODE_1))).toBe('second version');

    // Metadata-only update keeps the payload.
    const metaOnly = fx.service.updateNode({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 1 as StateVersion,
      changes: { accessibility: 0.2 },
    });
    expect(metaOnly?.stateVersion).toBe(2);
    expect(takePayload(fx.service.getNode(PERSONA_A, NODE_1))).toBe('second version');

    // Clearing payload nulls both ciphertext and pointer.
    const cleared = fx.service.updateNode({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 2 as StateVersion,
      changes: { payload: null },
    });
    expect(cleared?.stateVersion).toBe(3);
    expect(cleared?.contentEpoch).toBe(1 as ContentEpoch);
    const clearedRow = fx.repos.memoryNodes.getById(PERSONA_A, NODE_1);
    expect(clearedRow?.payloadEnc).toBeNull();
    expect(clearedRow?.keyId).toBeNull();
    expect(fx.service.getNode(PERSONA_A, NODE_1)?.payload).toBeNull();
  });

  it('explicit contentEpoch change follows E2 CAS rules', () => {
    fx.service.createNode(baseNodeInput());
    const missingExpected = errorOf(() =>
      fx.service.updateNode({
        personaId: PERSONA_A,
        id: NODE_1,
        expectedStateVersion: 0 as StateVersion,
        changes: { contentEpoch: 2 as ContentEpoch },
      }),
    );
    expect(missingExpected.code).toBe('memory_invalid_argument');
    const bumped = fx.service.updateNode({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 0 as StateVersion,
      expectedContentEpoch: 1 as ContentEpoch,
      changes: { contentEpoch: 2 as ContentEpoch },
    });
    expect(bumped?.contentEpoch).toBe(2);
    expect(bumped?.stateVersion).toBe(1);
  });

  it('validates groups, causal roots, metadata and unknown change keys', () => {
    expect(
      errorOf(() => fx.service.createNode(baseNodeInput({ sourceGroup: 'bad group!' }))).code,
    ).toBe('memory_invalid_group_token');
    expect(errorOf(() => fx.service.createNode(baseNodeInput({ kind: 'not a kind' }))).code).toBe(
      'memory_invalid_argument',
    );
    expect(errorOf(() => fx.service.createNode(baseNodeInput({ vividness: 1.5 }))).code).toBe(
      'memory_invalid_argument',
    );

    const validGroup = fx.service.createNode(
      baseNodeInput({ id: NODE_1, sourceGroup: 'opaque-AZ09._:-token' }),
    );
    expect(validGroup.sourceGroup).toBe('opaque-AZ09._:-token');
    const child = fx.service.createNode(baseNodeInput({ id: NODE_2, causalRootId: NODE_1 }));
    expect(child.causalRootId).toBe(NODE_1);

    // causal root from another persona or missing is rejected.
    fx.service.createNode(baseNodeInput({ id: NODE_3, personaId: PERSONA_B }));
    expect(
      errorOf(() =>
        fx.service.createNode(
          baseNodeInput({
            id: 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB4' as MemoryNodeId,
            causalRootId: NODE_3,
          }),
        ),
      ).code,
    ).toBe('memory_invalid_causal_root');
    expect(
      errorOf(() =>
        fx.service.createNode(
          baseNodeInput({
            id: 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB4' as MemoryNodeId,
            causalRootId: 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB9' as MemoryNodeId,
          }),
        ),
      ).code,
    ).toBe('memory_invalid_causal_root');
    expect(
      errorOf(() =>
        fx.service.createNode(
          baseNodeInput({
            id: 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB4' as MemoryNodeId,
            causalRootId: 'not-a-node-id' as MemoryNodeId,
          }),
        ),
      ).code,
    ).toBe('memory_invalid_causal_root');

    expect(
      errorOf(() =>
        fx.service.updateNode({
          personaId: PERSONA_A,
          id: NODE_1,
          expectedStateVersion: 0 as StateVersion,
          changes: { sourceGroup: 'bad group!' },
        }),
      ).code,
    ).toBe('memory_invalid_group_token');
    expect(
      errorOf(() =>
        fx.service.updateNode({
          personaId: PERSONA_A,
          id: NODE_1,
          expectedStateVersion: 0 as StateVersion,
          changes: { nope: 1 } as unknown as Record<string, never>,
        }),
      ).code,
    ).toBe('memory_invalid_argument');
    expect(
      errorOf(() =>
        fx.service.updateNode({
          personaId: PERSONA_A,
          id: NODE_1,
          expectedStateVersion: 0 as StateVersion,
          changes: {},
        }),
      ).code,
    ).toBe('memory_invalid_argument');

    expect(fx.service.listNodes({ personaId: PERSONA_A }).length).toBe(2);
    expect(fx.service.listNodes({ personaId: PERSONA_A, lifecycle: 'ACTIVE' }).length).toBe(2);
    expect(fx.service.listNodes({ personaId: PERSONA_B }).length).toBe(1);
    expect(errorOf(() => fx.service.listNodes({ personaId: PERSONA_A, limit: 0 })).code).toBe(
      'memory_invalid_argument',
    );
    expect(fx.service.deleteNode(PERSONA_A, NODE_2)).toBe(true);
    expect(fx.service.deleteNode(PERSONA_A, NODE_2)).toBe(false);
    expect(fx.service.getNode(PERSONA_A, NODE_2)).toBeNull();
  });

  it('createFragment/getFragment round-trip, list views and duplicate ordinal rejection', () => {
    fx.service.createNode(baseNodeInput({ id: NODE_1 }));
    fx.service.createNode(baseNodeInput({ id: NODE_2, personaId: PERSONA_B }));

    const canary = 'CANARY_FRAGMENT_6a4e2c8b';
    fx.service.createFragment({
      id: FRAG_1,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 0,
      content: { text: canary, keyPointer: KEY_2 },
    });
    fx.service.createFragment({
      id: FRAG_2,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 1,
      content: { text: '', keyPointer: KEY_3 },
    });
    fx.service.createFragment({
      id: FRAG_3,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 2,
    });

    const row = fx.repos.memoryFragments.getById(PERSONA_A, FRAG_1);
    expect(row?.keyId).toBe(KEY_2);
    expect(Buffer.from(row?.contentEnc ?? new Uint8Array()).toString('utf8')).not.toContain(canary);

    const read = fx.service.getFragment(PERSONA_A, FRAG_1);
    expect(read?.fragment.fragmentId).toBe(FRAG_1);
    expect(JSON.stringify(read?.fragment)).not.toContain(canary);
    expect('contentEnc' in (read?.fragment ?? {})).toBe(false);
    expect(read?.text?.take()).toBe(canary);
    expect(JSON.stringify(read?.text)).not.toContain(canary);
    expect(inspect(read?.text)).not.toContain(canary);

    const empty = fx.service.getFragment(PERSONA_A, FRAG_2);
    expect(empty?.text?.take()).toBe('');
    const contentless = fx.service.getFragment(PERSONA_A, FRAG_3);
    expect(contentless?.text).toBeNull();

    const views = fx.service.listFragmentsByNode(PERSONA_A, NODE_1);
    expect(views.map((view) => view.fragmentId)).toEqual([FRAG_1, FRAG_2, FRAG_3]);
    expect(JSON.stringify(views)).not.toContain(canary);

    // Duplicate (node_id, ordinal) is rejected as a structured error.
    const duplicate = errorOf(() =>
      fx.service.createFragment({
        id: 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AB4' as MemoryFragmentId,
        personaId: PERSONA_A,
        nodeId: NODE_1,
        ordinal: 0,
        content: { text: 'dup', keyPointer: KEY_4 },
      }),
    );
    expect(duplicate.code).toBe('memory_invalid_argument');

    // Cross-persona reads return null; fragment under foreign/missing node fails.
    expect(fx.service.getFragment(PERSONA_B, FRAG_1)).toBeNull();
    expect(
      fx.service.getFragment(PERSONA_A, 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AB9' as MemoryFragmentId),
    ).toBeNull();
    expect(
      errorOf(() =>
        fx.service.createFragment({
          id: 'frg_01JQ8Z3K5M7P9R2T4V6X8Z0AB5' as MemoryFragmentId,
          personaId: PERSONA_A,
          nodeId: NODE_2,
          ordinal: 1,
          content: { text: 'cross', keyPointer: KEY_2 },
        }),
      ).code,
    ).toBe('memory_invalid_argument');
  });

  it('edge CRUD enforces same-persona endpoints, group tokens and has no cipher fields', () => {
    fx.service.createNode(baseNodeInput({ id: NODE_1 }));
    fx.service.createNode(baseNodeInput({ id: NODE_2 }));
    fx.service.createNode(baseNodeInput({ id: NODE_3, personaId: PERSONA_B }));

    const edge = fx.service.createEdge({
      id: EDGE_1,
      personaId: PERSONA_A,
      srcId: NODE_1,
      dstId: NODE_2,
      relation: 'Causal',
      weight: 0.5,
      gain: 0.2,
      decay: 0.1,
      directional: false,
      originGroup: 'grp:edge-1',
      confidence: 0.75,
    });
    expect(edge.edgeId).toBe(EDGE_1);
    expect(edge.directional).toBe(false);
    expect(edge.originGroup).toBe('grp:edge-1');
    expect('payloadEnc' in edge).toBe(false);
    expect('contentEnc' in edge).toBe(false);

    expect(fx.service.getEdge(PERSONA_A, EDGE_1)?.edgeId).toBe(EDGE_1);
    expect(fx.service.getEdge(PERSONA_B, EDGE_1)).toBeNull();
    expect(fx.service.listEdges({ personaId: PERSONA_A }).length).toBe(1);

    const updated = fx.service.updateEdge({
      personaId: PERSONA_A,
      id: EDGE_1,
      expectedStateVersion: 0 as StateVersion,
      changes: { weight: 0.9, directional: true, originGroup: 'grp:edge-2' },
    });
    expect(updated?.stateVersion).toBe(1);
    expect(updated?.directional).toBe(true);
    expect(updated?.originGroup).toBe('grp:edge-2');
    expect(
      fx.service.updateEdge({
        personaId: PERSONA_A,
        id: EDGE_1,
        expectedStateVersion: 0 as StateVersion,
        changes: { weight: 0.1 },
      }),
    ).toBeNull();

    expect(
      errorOf(() =>
        fx.service.createEdge({
          id: EDGE_2,
          personaId: PERSONA_A,
          srcId: NODE_1,
          dstId: NODE_3,
          relation: 'Causal',
          weight: 0.5,
          gain: 0.2,
          decay: 0.1,
        }),
      ).code,
    ).toBe('memory_invalid_edge_endpoint');
    expect(
      errorOf(() =>
        fx.service.createEdge({
          id: EDGE_2,
          personaId: PERSONA_A,
          srcId: NODE_1,
          dstId: 'mem_01JQ8Z3K5M7P9R2T4V6X8Z0AB9' as MemoryNodeId,
          relation: 'Causal',
          weight: 0.5,
          gain: 0.2,
          decay: 0.1,
        }),
      ).code,
    ).toBe('memory_invalid_edge_endpoint');
    expect(
      errorOf(() =>
        fx.service.createEdge({
          id: EDGE_2,
          personaId: PERSONA_A,
          srcId: NODE_1,
          dstId: NODE_2,
          relation: 'Causal',
          weight: 0.5,
          gain: 0.2,
          decay: 0.1,
          originGroup: 'bad group!',
        }),
      ).code,
    ).toBe('memory_invalid_group_token');
    expect(
      errorOf(() =>
        fx.service.updateEdge({
          personaId: PERSONA_A,
          id: EDGE_1,
          expectedStateVersion: 1 as StateVersion,
          changes: { originGroup: 'bad group!' },
        }),
      ).code,
    ).toBe('memory_invalid_group_token');

    expect(fx.service.deleteEdge(PERSONA_A, EDGE_1)).toBe(true);
    expect(fx.service.deleteEdge(PERSONA_A, EDGE_1)).toBe(false);
    expect(fx.service.getEdge(PERSONA_A, EDGE_1)).toBeNull();
  });

  it('AAD binding rejects cross-persona and cross-row ciphertext swaps', () => {
    const canaryB = 'CANARY_SWAP_PERSONA_B_7e2f';
    const canaryB2 = 'CANARY_SWAP_ROW_B2_8d3a';
    fx.service.createNode(
      baseNodeInput({
        id: NODE_1,
        personaId: PERSONA_A,
        payload: { text: 'a-node', keyPointer: KEY_1 },
      }),
    );
    fx.service.createNode(
      baseNodeInput({
        id: NODE_2,
        personaId: PERSONA_B,
        payload: { text: canaryB, keyPointer: KEY_1 },
      }),
    );
    fx.service.createNode(
      baseNodeInput({
        id: NODE_3,
        personaId: PERSONA_A,
        payload: { text: canaryB2, keyPointer: KEY_2 },
      }),
    );
    const rowB = fx.repos.memoryNodes.getById(PERSONA_B, NODE_2);
    const rowB2 = fx.repos.memoryNodes.getById(PERSONA_A, NODE_3);
    expect(rowB?.payloadEnc).not.toBeNull();
    expect(rowB2?.payloadEnc).not.toBeNull();

    // Move PERSONA_B's ciphertext into a PERSONA_A row that has the same key
    // pointer and (in this fixture) the same key bytes: only persona AAD differs.
    withWrite(fx.store, (tx) => {
      tx.prepare('UPDATE memory_nodes SET payload_enc = ?, key_id = ? WHERE id = ?').run(
        rowB?.payloadEnc ?? null,
        KEY_1,
        NODE_1,
      );
    });
    const swapPersona = errorOf(() => fx.service.getNode(PERSONA_A, NODE_1));
    expect(swapPersona.code).toBe('memory_decrypt_failed');
    expect(JSON.stringify(swapPersona)).not.toContain(canaryB);

    // Restore NODE_1 with a fresh pointer (B2: content replacement always
    // rotates to a new key), then swap a same-persona sibling row's ciphertext
    // in: only entityId AAD differs.
    const original = fx.repos.memoryNodes.getById(PERSONA_B, NODE_2);
    expect(original).not.toBeNull();
    fx.service.updateNode({
      personaId: PERSONA_A,
      id: NODE_1,
      expectedStateVersion: 0 as StateVersion,
      changes: { payload: { text: 'a-node-restored', keyPointer: KEY_4 } },
    });
    // After the restore NODE_1's own pointer is KEY_4 (KEY_1 was retired and
    // invalidated by the replacement). Swap a same-persona sibling row's
    // ciphertext in under the row's current pointer: only entityId AAD differs.
    withWrite(fx.store, (tx) => {
      tx.prepare('UPDATE memory_nodes SET payload_enc = ?, key_id = ? WHERE id = ?').run(
        rowB2?.payloadEnc ?? null,
        KEY_4,
        NODE_1,
      );
    });
    const swapRow = errorOf(() => fx.service.getNode(PERSONA_A, NODE_1));
    expect(swapRow.code).toBe('memory_decrypt_failed');
    expect(JSON.stringify(swapRow)).not.toContain(canaryB2);
  });

  it('rejects an unpaired ciphertext/pointer row on read', () => {
    fx.service.createNode(baseNodeInput({ payload: { text: 'paired', keyPointer: KEY_1 } }));
    withWrite(fx.store, (tx) => {
      tx.prepare('UPDATE memory_nodes SET payload_enc = NULL WHERE id = ?').run(NODE_1);
    });
    expect(errorOf(() => fx.service.getNode(PERSONA_A, NODE_1)).code).toBe(
      'memory_invalid_ciphertext_pointer_pair',
    );
  });

  it('rejects invalid key pointers, missing keys and invalidated keys on the write path', () => {
    const canary = 'CANARY_KEYERR_3b5d7f9a';
    const badPointer = errorOf(() =>
      fx.service.createNode(
        baseNodeInput({
          payload: { text: canary, keyPointer: 'factual:key-00000001' },
        }),
      ),
    );
    expect(badPointer.code).toBe('memory_key_pointer_invalid');
    expect(badPointer.message).not.toContain(canary);

    const missing = errorOf(() =>
      fx.service.createNode(
        baseNodeInput({
          payload: { text: canary, keyPointer: 'subjective:key-missing01' },
        }),
      ),
    );
    expect(missing.code).toBe('memory_key_not_found');
    expect(JSON.stringify(missing)).not.toContain(canary);

    // A pointer owned only by persona B is a scope mismatch for persona A.
    const crossPersona = errorOf(() =>
      fx.service.createNode(baseNodeInput({ payload: { text: canary, keyPointer: KEY_B1 } })),
    );
    expect(crossPersona.code).toBe('memory_key_scope_mismatch');
    expect(JSON.stringify(crossPersona)).not.toContain(canary);
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)).toBeNull();

    // KEY_3 is valid but will be invalidated: read path fails structurally.
    fx.service.createNode(
      baseNodeInput({ id: NODE_1, payload: { text: canary, keyPointer: KEY_3 } }),
    );
    fx.keyProvider.invalidate({
      personaId: PERSONA_A,
      domain: 'subjective',
      keyPointer: KEY_3,
    });
    const invalidated = errorOf(() => fx.service.getNode(PERSONA_A, NODE_1));
    expect(invalidated.code).toBe('memory_key_invalidated');
    expect(invalidated.message).not.toContain(canary);
    expect(JSON.stringify(invalidated)).not.toContain(canary);
  });

  it('rejects invalid emotionJson through E2 codec on create and update', () => {
    const invalidEmotion = {
      schema: 'not.soul.memory.emotion.v1',
      vector: 'not-an-array',
      labels: ['x'],
    } as unknown as typeof EMOTION;
    const createError = errorOf(() =>
      fx.service.createNode(baseNodeInput({ emotionJson: invalidEmotion })),
    );
    expect(createError.code).toBe('memory_invalid_argument');

    fx.service.createNode(baseNodeInput({ id: NODE_1 }));
    const updateError = errorOf(() =>
      fx.service.updateNode({
        personaId: PERSONA_A,
        id: NODE_1,
        expectedStateVersion: 0 as StateVersion,
        changes: { emotionJson: invalidEmotion },
      }),
    );
    expect(updateError.code).toBe('memory_invalid_argument');
    expect(fx.repos.memoryNodes.getById(PERSONA_A, NODE_1)?.emotionJson).toBeNull();
  });

  it('validates service construction options and malformed arguments', () => {
    expect(errorOf(() => createMemoryGraphService(null as never)).code).toBe(
      'memory_invalid_argument',
    );
    expect(errorOf(() => createMemoryGraphService({ store: fx.store } as never)).code).toBe(
      'memory_invalid_argument',
    );
    expect(
      errorOf(() => createMemoryGraphService({ store: fx.store, keyProvider: null } as never)).code,
    ).toBe('memory_invalid_argument');
    expect(
      errorOf(() =>
        createMemoryGraphService({
          store: fx.store,
          keyProvider: fx.keyProvider,
          now: 1 as unknown as () => number,
        }),
      ).code,
    ).toBe('memory_invalid_argument');
    expect(
      errorOf(() =>
        createMemoryGraphService({
          store: fx.store,
          keyProvider: fx.keyProvider,
          randomBytes: 1 as unknown as (size: number) => Uint8Array,
        }),
      ).code,
    ).toBe('memory_invalid_argument');
    expect(errorOf(() => fx.service.listNodes({ personaId: 'bad' as typeof PERSONA_A })).code).toBe(
      'memory_invalid_argument',
    );
    expect(errorOf(() => fx.service.getNode('bad' as typeof PERSONA_A, NODE_1)).code).toBe(
      'memory_invalid_argument',
    );
  });
});
