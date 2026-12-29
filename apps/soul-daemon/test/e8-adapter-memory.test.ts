/** E8. Drive the published adapter SDK against a real daemon without adapter-side DB access. */
import { createAdapterMemoryClient, type SubjectivePayload } from '@soul-harness/adapter-sdk';
import { createMemoryKeyProvider } from '@soul-harness/memory-graph';
import { expect, it, onTestFinished } from 'vitest';

import { localReceiver, memoryApi } from './helpers/adapter-memory.js';
import { loadConfig } from '../src/config.js';
import { SoulDaemon } from '../src/daemon.js';
import {
  createRecordingLogger,
  makeTempDir,
  removeTempDir,
  TEST_POLICY_ENV,
} from './helpers/harness.js';

const NOW = 'E8-此刻-咨询内容';
const SAFE = 'E8-允许进入上下文的故事';
const OMITTED = 'E8-未点选的主观记忆';
const SENSITIVE = 'E8-敏感-密码=不应出境';
const HISTORY = 'E8-载荷中的历史';
const SECOND = 'E8-另一个人格';
const RECALL = [
  '试样甲：清晨的雨伞',
  '试样乙：一壶热茶',
  '试样丙：雨伞补丁',
  '试样丁：安静的书架',
  '试样戊：清晨的雨伞',
] as const;
const secrets = [NOW, SAFE, OMITTED, SENSITIVE, HISTORY, SECOND, ...RECALL];

// Each independent scenario stays within the default global HTTP burst.
async function fixture() {
  const dir = makeTempDir('sh-e8-');
  const config = loadConfig({ SOUL_DATA_DIR: dir, ...TEST_POLICY_ENV }, process.cwd());
  const provider = createMemoryKeyProvider([]);
  const { logger, records } = createRecordingLogger();
  const daemon = new SoulDaemon({ config, keyProvider: provider, logger });
  onTestFinished(async () => {
    try {
      await daemon.stop('e8-cleanup');
    } finally {
      provider.destroyAll();
      removeTempDir(dir);
    }
  });
  expect((await daemon.start()).phase).toBe('RUNNING');

  const { admin, issue, admit, verifyDisk, verifyDiagnostics } = memoryApi(
    dir,
    NOW,
    HISTORY,
    secrets,
  );
  async function verify(...diagnostics: unknown[]) {
    verifyDisk();
    await daemon.stop('e8-finished');
    verifyDisk();
    const logs = JSON.stringify(records);
    expect(logs).toContain('memory_read_completed');
    verifyDiagnostics(logs, ...diagnostics);
  }
  return { admit, issue, admin, verify, verifyDisk };
}

it('E8 admits, encodes, recalls and filters over loopback, then honors forgetting and revocation', async () => {
  const { admit, issue, admin, verify, verifyDisk } = await fixture();
  const a = await admit(
    'e8-a',
    [SAFE, SENSITIVE, OMITTED],
    [{ tempId: 'e1', fromTempId: 'n0', toTempId: 'n1', relation: 'Causal' }],
  );
  const retry = await a.client.propose(a.proposal);
  expect(retry.status).toBe('duplicate');
  expect([...retry.nodeIds].sort()).toEqual([...a.request.seedNodeIds].sort());
  const reader = await issue(a.personaId, 'e8-reader', ['memory:read']);
  await expect(reader.client.propose(a.proposal)).rejects.toMatchObject({
    code: 'http',
    status: 403,
  });
  const select = (text: string) => a.graph.fragments.find((f) => f.text === text)!.fragmentId;
  const input = {
    stimulus: a.stimulus,
    request: a.request,
    fragmentIds: [select(SAFE), select(SENSITIVE)],
  };
  const { received, auth, sink } = await localReceiver();
  const counts = await a.client.sendSubjective(input, sink);
  expect(counts).toStrictEqual({ redactedFields: 1 });
  expect(auth).toStrictEqual([undefined]);
  expect(received).toStrictEqual([{ stimulus: NOW, fragments: [SAFE, '[REDACTED]'] }]);
  verifyDisk();

  const held = await reader.client.read(a.request);
  await admin(
    'adapters/' + reader.adapterId,
    { actor: 'operator', reason: 'revoke E8' },
    200,
    'DELETE',
  );
  await expect(reader.client.sendSubjective(input, sink)).rejects.toMatchObject({
    code: 'http',
    status: 403,
  });
  held.dispose();
  expect(received).toHaveLength(1);

  expect(await admin('memory/forget', { personaId: a.personaId })).toMatchObject({
    epoch: 2,
    deletedNodes: 3,
    deletedFragments: 3,
  });
  await expect(a.client.sendSubjective(input, sink)).rejects.toMatchObject({
    code: 'invalid_egress',
  });
  const empty = (await a.client.read(a.request)).take();
  expect(empty.activeSet).toStrictEqual({
    personaId: a.personaId,
    baseEpoch: 2,
    nodes: [],
    edges: [],
    fragments: [],
  });
  const failure: unknown = await a.client.propose(a.proposal).catch((error: unknown) => error);
  expect(failure).toMatchObject({ code: 'http', status: 409 });
  expect(received).toHaveLength(1);
  await verify(failure, counts);
}, 30_000);

it('E8 rejects other personas, preserves their graph on forget and never sends foreign fragments', async () => {
  const { admit, admin, verify } = await fixture();
  const a = await admit('e8-a', [SAFE]);
  const b = await admit('e8-b', [SECOND]);
  const wrong = createAdapterMemoryClient({ personaId: a.personaId, capability: b.capability });
  await expect(wrong.read(a.request)).rejects.toMatchObject({ code: 'http', status: 403 });
  const input = {
    stimulus: a.stimulus,
    request: a.request,
    fragmentIds: [a.graph.fragments[0]!.fragmentId],
  };
  const received: SubjectivePayload[] = [];
  const sink = (item: SubjectivePayload) => {
    received.push(item);
  };
  await expect(
    a.client.sendSubjective({ ...input, fragmentIds: [b.graph.fragments[0]!.fragmentId] }, sink),
  ).rejects.toMatchObject({ code: 'invalid_egress' });
  await expect(
    a.client.sendSubjective({ ...input, stimulus: b.stimulus }, sink),
  ).rejects.toMatchObject({ code: 'invalid_egress' });
  expect(received).toHaveLength(0);
  expect(await admin('memory/forget', { personaId: a.personaId })).toMatchObject({
    epoch: 2,
    deletedFragments: 1,
  });
  const other = (await b.client.read(b.request)).take();
  expect(other.activeSet.fragments.map((f) => f.text)).toEqual([SECOND]);
  await verify();
}, 30_000);

it('SH-013 ranks a strong two-step association ahead of a weak direct match and excludes unrelated text', async () => {
  const { admit, admin, verify } = await fixture();
  const { client, personaId, stimulus, graph } = await admit('association', RECALL, [
    {
      tempId: 'cause',
      fromTempId: 'n0',
      toTempId: 'n1',
      relation: 'Causal',
      weight: 1,
      confidence: 1,
    },
    {
      tempId: 'meaning',
      fromTempId: 'n0',
      toTempId: 'n2',
      relation: 'Semantic',
      weight: 0.2,
      confidence: 1,
    },
    {
      tempId: 'sequence',
      fromTempId: 'n1',
      toTempId: 'n3',
      relation: 'Temporal',
      weight: 1,
      confidence: 1,
    },
  ]);
  // Identify the original nodes by their own fragments, independent of ID allocation order.
  function find(index: number) {
    const fragment = graph.fragments.find((f) => f.text === RECALL[index]);
    if (!fragment) throw new Error('test fragment is missing');
    return fragment;
  }
  const entry = find(0),
    via = find(1),
    direct = find(2),
    indirect = find(3),
    unrelated = find(4);
  const seed = { personaId, seedNodeIds: [entry.nodeId] };
  const all = (await client.read(seed)).take();
  expect(all.activeSet.nodes.map((n) => n.nodeId)).toStrictEqual([
    entry.nodeId,
    via.nodeId,
    indirect.nodeId,
    direct.nodeId,
  ]);
  // E5 gain=1 and decay=0.1. E6 applies 0.5 hop damping on each directed edge.
  const expected = [1, 0.45, 0.2025, 0.09];
  all.activeSet.nodes.forEach((node, i) => expect(node.activation).toBeCloseTo(expected[i]!, 10));
  expect(all.activeSet.edges.map((e) => e.relation)).toEqual(['Causal', 'Temporal', 'Semantic']);
  expect(all.activeSet.fragments.map((f) => f.fragmentId)).not.toContain(unrelated.fragmentId);
  expect(all.truncated).toBe(false);

  const request = { ...seed, limit: 3 };
  const limited = (await client.read(request)).take();
  expect(limited.truncated).toBe(true);
  expect(limited.activeSet.nodes).toEqual(all.activeSet.nodes.slice(0, 3));
  expect(limited.activeSet.edges).toEqual(all.activeSet.edges.slice(0, 2));
  expect(limited.activeSet.fragments.map((f) => f.text)).toEqual([RECALL[0], RECALL[1], RECALL[3]]);
  expect((await client.read(request)).take()).toEqual(limited);
  const reverse = (await client.read({ personaId, seedNodeIds: [indirect.nodeId] })).take();
  expect(reverse.activeSet.nodes.map((n) => n.nodeId)).toEqual([indirect.nodeId]);

  const sent: SubjectivePayload[] = [];
  const sink = (payload: SubjectivePayload) => {
    sent.push(payload);
  };
  await client.sendSubjective({ stimulus, request, fragmentIds: [indirect.fragmentId] }, sink);
  await expect(
    client.sendSubjective({ stimulus, request, fragmentIds: [direct.fragmentId] }, sink),
  ).rejects.toMatchObject({ code: 'invalid_egress' });
  expect(sent).toStrictEqual([{ stimulus: NOW, fragments: [RECALL[3]] }]);

  expect(await admin('memory/forget', { personaId })).toMatchObject({
    epoch: 2,
    deletedNodes: 5,
    deletedEdges: 3,
    deletedFragments: 5,
  });
  const forgotten = (await client.read(seed)).take();
  expect(forgotten.activeSet).toStrictEqual({
    personaId,
    baseEpoch: 2,
    nodes: [],
    edges: [],
    fragments: [],
  });
  await verify();
}, 30_000);
