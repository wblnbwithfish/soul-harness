/** Actual loopback, capability registry, E5 encryption, E6 projection and P4 propagation. */
import type { EmotionJson, PreparedAssociation } from '@soul-harness/contracts';
import { expect, it, vi } from 'vitest';
import { semanticFixture } from './helpers/semantic.js';

const query = '终点站熄灯前没赶上车';
const stories = [
  '语义试样-错过地铁',
  '后续试样-在门口躲雨',
  '同感试样-考试落榜',
  '反例试样-心愿达成',
];
const secrets = [query, ...stories];
const selection = { seedMode: 'baseline' } as const;
const sad: EmotionJson = {
  schema: 'soul.memory.emotion.v1',
  labels: [],
  vector: [-0.9, 0.1, -0.8],
};
const happy: EmotionJson = { ...sad, vector: [0.8, 0.5, 0.8] };
const refused = { code: 'http', status: 403 };

async function post(body: unknown, token?: string) {
  const r = await fetch('http://127.0.0.1:18700/v1/memory/associate', {
    method: 'POST',
    redirect: 'error',
    headers: {
      'content-type': 'application/json',
      connection: 'close',
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  expect(r.headers.get('cache-control')).toBe('no-store');
  const value: unknown = await r.json();
  if (r.status !== 200) {
    for (const secret of secrets) expect(JSON.stringify(value)).not.toContain(secret);
  }
  return { status: r.status, body: value };
}

it('passes only the selected texts to a scorer and binds the same event before spreading', async () => {
  const { admit, verify } = await semanticFixture(secrets);
  const { client, personaId, graph } = await admit(
    's1-joint',
    stories,
    [
      {
        tempId: 'rain',
        fromTempId: 'n0',
        toTempId: 'n1',
        relation: 'Causal',
        weight: 1,
        confidence: 1,
      },
    ],
    [sad, undefined, sad, happy],
  );
  const result = (
    await client.associate(
      { personaId, selection, text: query, emotion: sad.vector },
      async (text, passages) => {
        expect(text).toBe(query);
        expect([...passages].sort()).toEqual([...stories].sort());
        return passages.map((p) => (p === stories[0] ? 0.83 : p === stories[3] ? 0.99 : 0.2));
      },
    )
  ).take();
  expect(result.hits.map((h) => [h.text, h.semantic, h.emotion])).toEqual([
    [stories[0], true, true],
    [stories[1], false, false],
  ]);
  const nodeId = graph.fragments.find((f) => f.text === stories[3])!.nodeId;
  const isolated = (
    await client.associate(
      { personaId, text: query, selection: { seedMode: 'explicit', seedNodeIds: [nodeId] } },
      async (_q, passages) => {
        expect(passages).toEqual([stories[3]]);
        return [0.69];
      },
    )
  ).take();
  expect(isolated.hits).toEqual([]);
  await verify(result.receipt, isolated.receipt);
}, 30_000);

it('retains the event, its consequence and a separate emotional echo', async () => {
  const { admit, verify } = await semanticFixture(secrets);
  const { client, personaId } = await admit(
    's1-split',
    stories,
    [
      {
        tempId: 'rain',
        fromTempId: 'n0',
        toTempId: 'n1',
        relation: 'Causal',
        weight: 1,
        confidence: 1,
      },
    ],
    [undefined, undefined, sad, happy],
  );
  const result = (
    await client.associate(
      { personaId, selection, text: query, emotion: sad.vector },
      async (_q, passages) => passages.map((p) => (p === stories[0] ? 0.86 : 0)),
    )
  ).take();
  expect(result.hits[0]).toMatchObject({ text: stories[0], semantic: true, emotion: false });
  expect(result.hits).toHaveLength(3);
  expect(result.hits).toContainEqual(
    expect.objectContaining({ text: stories[2], semantic: false, emotion: true }),
  );
  expect(result.hits).toContainEqual(
    expect.objectContaining({ text: stories[1], semantic: false, emotion: false }),
  );
  await verify(result.receipt);
}, 30_000);

it('denies credentials from another scope or persona, binds to the exact token and consumes once', async () => {
  const { admit, admin, issue, verify } = await semanticFixture(secrets, { overlap: true });
  const a = await admit('s1-auth', stories.slice(0, 1));
  const { personaId } = a;
  const reader = await issue(personaId, 's1-reader', ['memory:read']);
  const noScope = await issue(personaId, 's1-write', ['memory:propose']);
  const prepare = { personaId, phase: 'prepare', selection };
  const fixed = {
    status: 403,
    body: {
      error: { code: 'untrusted_source', message: 'source is not trusted for this adapter' },
    },
  };
  expect(await post(prepare)).toStrictEqual(fixed);
  expect(await post(prepare, noScope.capability)).toStrictEqual(fixed);
  await admin('memory/associate', prepare, 401);
  const foreign = personaId.slice(0, -1) + (personaId.endsWith('A') ? 'B' : 'A');
  expect(await post({ ...prepare, personaId: foreign }, reader.capability)).toStrictEqual(fixed);
  const prepared = await post(prepare, a.capability);
  expect(prepared.status).toBe(200);
  const { receipt } = prepared.body as PreparedAssociation;
  const resolve = { ...prepare, phase: 'resolve', receipt, scores: [1] };
  const rotated = await admin<{ capability: string }>('adapters/' + a.adapterId + '/rotate', {
    actor: 'operator',
    reason: 's1-rotation',
  });
  expect(await post(resolve, rotated.capability)).toStrictEqual(fixed);
  expect(await post(resolve, reader.capability)).toStrictEqual(fixed);
  expect((await post(resolve, a.capability)).status).toBe(200);
  expect(await post(resolve, a.capability)).toStrictEqual(fixed);
  await verify(receipt, rotated.capability);
}, 30_000);

it('fails closed on immediate rotation under the default policy', async () => {
  const { admit, admin, verify } = await semanticFixture(secrets);
  const { client, personaId, adapterId } = await admit('s1-switch', stories);
  await expect(
    client.associate({ personaId, selection, text: query }, async (_q, rows) => {
      await admin('adapters/' + adapterId + '/rotate', { actor: 'operator', reason: 's1-switch' });
      return rows.map(() => 1);
    }),
  ).rejects.toMatchObject(refused);
  await verify();
}, 30_000);

it('refuses a result after revocation or forgetting during external scoring', async () => {
  const { admit, admin, issue, verify } = await semanticFixture(secrets);
  const { client, personaId } = await admit('s1-forget', stories);
  const reader = await issue(personaId, 's1-revoke', ['memory:read']);
  const input = { personaId, selection, text: query };
  await expect(
    reader.client.associate(input, async (_q, rows) => {
      await admin(
        'adapters/' + reader.adapterId,
        { actor: 'operator', reason: 's1-revoke' },
        200,
        'DELETE',
      );
      return rows.map(() => 1);
    }),
  ).rejects.toMatchObject(refused);
  await expect(
    client.associate(input, async (_q, rows) => {
      expect(await admin('memory/forget', { personaId })).toMatchObject({
        epoch: 2,
        deletedNodes: stories.length,
      });
      return rows.map(() => 1);
    }),
  ).rejects.toMatchObject(refused);
  const scorer = vi.fn(async () => []);
  const empty = (await client.associate(input, scorer)).take();
  expect(empty.hits).toEqual([]);
  expect(empty.baseEpoch).toBe(2);
  expect(scorer).not.toHaveBeenCalled();
  await verify(empty.receipt);
}, 30_000);

it('shares the read bucket, blocks model options and seals parser failures', async () => {
  const { admit, issue, verify } = await semanticFixture(secrets, { smallBucket: true });
  const { personaId } = await admit('s1-bounds', stories.slice(0, 1));
  const { client, capability } = await issue(personaId, 's1-bucket', ['memory:read']);
  const body = { personaId, phase: 'prepare', selection };
  for (const invalid of [
    '{',
    '"' + query.repeat(5000) + '"',
    { ...body, text: query },
    { ...body, model: 'network' },
  ]) {
    expect(await post(invalid, capability)).toMatchObject({
      status: 400,
      body: { error: { code: 'schema_invalid' } },
    });
  }
  (await client.read({ personaId })).dispose();
  expect(await post(body, capability)).toMatchObject({
    status: 429,
    body: { error: { code: 'rate_limited' } },
  });
  await verify();
}, 30_000);
