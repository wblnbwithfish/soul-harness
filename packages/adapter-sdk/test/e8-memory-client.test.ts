import { inspect } from 'node:util';
import type { MemoryReadRequest, PersonaId } from '@soul-harness/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AdapterSdkError, createAdapterMemoryClient } from '../src/index.js';
import {
  CANARY,
  CAP,
  EDGE,
  EVENT,
  FACT,
  HEADERS,
  MISSING,
  NODE,
  OTHER,
  PERSONA,
  PROPOSAL,
  READ,
  active,
  fixture,
  fragment,
  json,
} from './helpers/e8.js';

afterEach(() => vi.unstubAllGlobals());

const invalid = { code: 'invalid_response' };
const badInput = { code: 'invalid_memory_request' };
const data = active(CANARY);
const graph = data.activeSet;
const budget = data.fragmentBudget!;
const receipt = {
  status: 'committed',
  sourceEventId: EVENT,
  nodeIds: [NODE],
  edgeIds: [],
  fragmentIds: [fragment(0)],
};

async function privateFailure(promise: Promise<unknown>, code: string) {
  const error: unknown = await promise.catch((reason: unknown) => reason);
  expect(error instanceof AdapterSdkError).toBe(true);
  expect((error as AdapterSdkError).code).toBe(code);
  const output = inspect(error, { depth: 10, showHidden: true });
  expect([CAP, CANARY, PERSONA, EVENT, NODE].some((item) => output.includes(item))).toBe(false);
}

describe('E8 adapter memory transport', () => {
  it('pins capability, owner, route and time bound without mutating input', async () => {
    const { transport, client } = fixture();
    const input = structuredClone(READ);
    transport.mockResolvedValueOnce(json(data));
    const pending = client.read(input);
    input.personaId = OTHER;
    const handle = await pending;
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledWith('http://127.0.0.1:18700/v1/memory/read', {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      credentials: 'omit',
      signal: expect.any(AbortSignal),
      headers: {
        authorization: 'Bearer ' + CAP,
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify(READ),
    });
    expect(JSON.stringify([client, handle])).toBe('[{},{}]');
    expect(inspect(handle, { showHidden: true })).not.toContain(CANARY);
    expect(handle.take()).toEqual(data);
    expect(() => handle.take()).toThrow(AdapterSdkError);
    handle.dispose();
  });

  it.each(['x'.repeat(64), 'soul_apt_token', CAP + '\n', CAP + ' ', 'Bearer ' + CAP])(
    'blocks non-adapter credentials (%#)',
    (capability) => {
      expect(() => createAdapterMemoryClient({ personaId: PERSONA, capability })).toThrow(
        AdapterSdkError,
      );
    },
  );

  it('rejects foreign, malformed, unsafe and oversized documents before HTTP', async () => {
    const { transport, client } = fixture();
    expect(() =>
      createAdapterMemoryClient({ personaId: CANARY as PersonaId, capability: CAP }),
    ).toThrow(AdapterSdkError);
    const extra = { ...READ, history: CANARY };
    const attack = { ...READ, toJSON: () => ({ ...READ, personaId: OTHER }) };
    const throwing: MemoryReadRequest = {
      get personaId(): PersonaId {
        throw new Error(CANARY);
      },
    };
    for (const input of [
      { ...READ, personaId: OTHER },
      { ...READ, limit: 0 },
      { ...READ, seedNodeIds: [NODE, NODE] },
      extra,
      attack,
      throwing,
    ]) {
      await privateFailure(client.read(input), badInput.code);
    }
    await expect(client.propose({ ...PROPOSAL, personaId: OTHER })).rejects.toMatchObject(badInput);
    await expect(client.propose({ ...PROPOSAL, baseVersion: 2 ** 53 })).rejects.toMatchObject(
      badInput,
    );
    await expect(
      client.propose({ ...PROPOSAL, nodes: [{ ...PROPOSAL.nodes[0]!, text: '中'.repeat(24000) }] }),
    ).rejects.toMatchObject(badInput);
    await expect(client.readFact({ ...FACT, personaId: OTHER })).rejects.toMatchObject(badInput);
    expect(transport).not.toHaveBeenCalled();
  });

  it('snapshots accessors once before checking and sending the same owner', async () => {
    const { transport, client } = fixture();
    let visits = 0;
    transport.mockResolvedValueOnce(json(data));
    (
      await client.read({
        get personaId() {
          return ++visits === 1 ? PERSONA : OTHER;
        },
      })
    ).dispose();
    expect(visits).toBe(1);
    expect(transport.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ personaId: PERSONA }));
  });

  it('rejects owner, graph, budget, schema and numeric mismatches', async () => {
    const { transport, client } = fixture();
    const changedGraph = (fields: object) => ({ ...data, activeSet: { ...graph, ...fields } });
    for (const payload of [
      { ...data, content: CANARY },
      { ...data, baseVersion: 2 ** 53 },
      changedGraph({ personaId: OTHER }),
      changedGraph({ baseEpoch: 2 ** 53 }),
      changedGraph({ nodes: [...graph.nodes, ...graph.nodes] }),
      changedGraph({ nodes: [...graph.nodes, { ...graph.nodes[0], nodeId: MISSING }] }),
      changedGraph({ fragments: [...graph.fragments, ...graph.fragments] }),
      changedGraph({ fragments: [{ ...graph.fragments[0], nodeId: MISSING }] }),
      changedGraph({
        edges: [{ edgeId: EDGE, srcId: NODE, dstId: MISSING, relation: 'Causal', activation: 1 }],
      }),
      { ...data, fragmentBudget: { ...budget, returnedBytes: CANARY.length } },
      { ...data, fragmentBudget: { ...budget, returnedFragments: 0 } },
      { ...data, fragmentBudget: { ...budget, truncated: true } },
      { ...data, fragmentBudget: { ...budget, maxBytes: 1 } },
      active('x'.repeat(262145)),
    ]) {
      transport.mockResolvedValueOnce(json(payload));
      await expect(client.read({ ...READ, limit: 1 })).rejects.toMatchObject(invalid);
    }
  });
  it('accepts only closed event-bound receipts with consistent ID counts', async () => {
    const { transport, client } = fixture();
    const duplicate = { ...receipt, status: 'duplicate', fragmentIds: [] };
    const noop = { ...duplicate, status: 'noop_empty', nodeIds: [] };
    transport
      .mockResolvedValueOnce(json(receipt))
      .mockResolvedValueOnce(json(duplicate))
      .mockResolvedValueOnce(json(noop));
    await expect(client.propose(PROPOSAL)).resolves.toEqual(receipt);
    await expect(client.propose(PROPOSAL)).resolves.toEqual(duplicate);
    await expect(client.propose({ ...PROPOSAL, nodes: [] })).resolves.toEqual(noop);
    expect(transport.mock.calls[0]?.[0]).toBe('http://127.0.0.1:18700/v1/memory/propose');
    expect(transport.mock.calls[0]?.[1]?.body).toBe(JSON.stringify(PROPOSAL));
    for (const value of [
      noop,
      { ...receipt, sourceEventId: EVENT.slice(0, -1) + 'Z' },
      { ...receipt, content: CANARY },
      { ...receipt, nodeIds: [NODE, NODE] },
      { ...receipt, edgeIds: [EDGE] },
      { ...receipt, fragmentIds: [] },
      { ...receipt, status: 'duplicate' },
      { ...receipt, status: 'other' },
      { ...duplicate, nodeIds: [] },
      { ...duplicate, nodeIds: [NODE, NODE] },
      { ...duplicate, nodeIds: [EVENT] },
    ]) {
      transport.mockResolvedValueOnce(json(value));
      await expect(client.propose(PROPOSAL)).rejects.toMatchObject(invalid);
    }
  });

  it('disposes facts exactly once and never substitutes a subjective read', async () => {
    const { transport, client } = fixture();
    const item = { ...FACT, content: CANARY, createdAt: 7, sourceEventId: EVENT };
    transport.mockResolvedValueOnce(json(item)).mockResolvedValueOnce(json(item));
    const handle = await client.readFact(FACT);
    expect(JSON.stringify(handle)).toBe('{}');
    handle.dispose();
    handle.dispose();
    expect(() => handle.take()).toThrow(AdapterSdkError);
    const other = await client.readFact(FACT);
    expect(other.take()).toEqual(item);
    expect(() => other.take()).toThrow(AdapterSdkError);
    for (const value of [
      { ...item, personaId: OTHER },
      { ...item, recordId: 'unrelated' },
      { ...item, extra: CANARY },
      { ...item, createdAt: 2 ** 53 },
      data,
    ]) {
      transport.mockResolvedValueOnce(json(value));
      await expect(client.readFact(FACT)).rejects.toMatchObject(invalid);
    }
    transport.mockResolvedValueOnce(new Response(CANARY, { status: 403 }));
    await expect(client.readFact(FACT)).rejects.toMatchObject({ code: 'http', status: 403 });
    expect(transport).toHaveBeenCalledTimes(8);
    expect(
      transport.mock.calls.every(([url]) => url === 'http://127.0.0.1:18700/v1/factual/gate'),
    ).toBe(true);
  });

  it('rejects missing no-store, redirects, oversized streamed data, malformed JSON and invalid UTF-8', async () => {
    const { transport, client } = fixture();
    const body = JSON.stringify({ ...FACT, content: CANARY });
    const badHeaders = { ...HEADERS, 'cache-control': 'private, x-no-store' };
    const prefix = Buffer.from(body.slice(0, -2));
    for (const response of [
      new Response(body, { headers: badHeaders }),
      new Response(body, { headers: { ...HEADERS, 'content-type': 'text/plain' } }),
      new Response(body, { headers: { ...HEADERS, 'content-length': '2097153' } }),
      new Response('{"content":"' + CANARY, { headers: HEADERS }),
      new Response(Buffer.concat([prefix, Buffer.from([255]), Buffer.from('"}')]), {
        headers: HEADERS,
      }),
      new Response(null, { status: 307, headers: { location: 'https://example.invalid/' } }),
      json({ ...FACT, content: 'X'.repeat(2 * 1024 * 1024) }),
    ]) {
      transport.mockResolvedValueOnce(response);
      await privateFailure(client.readFact(FACT), 'invalid_response');
    }
    const canceled = vi.fn();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024));
        controller.enqueue(new Uint8Array(1024 * 1024 + 1));
      },
      cancel: canceled,
    });
    transport.mockResolvedValueOnce(new Response(stream, { headers: HEADERS }));
    await privateFailure(client.readFact(FACT), 'invalid_response');
    expect(canceled).toHaveBeenCalledOnce();
  });

  it('does not retry failed writes, retain causes or read private error bodies', async () => {
    const { transport, client } = fixture();
    const rejected = new Response(CANARY, { status: 429 });
    const read = vi.spyOn(rejected.body!, 'getReader');
    transport.mockResolvedValueOnce(rejected).mockRejectedValueOnce(new Error(CANARY + CAP));
    await privateFailure(client.propose(PROPOSAL), 'http');
    expect(read).not.toHaveBeenCalled();
    await privateFailure(client.propose(PROPOSAL), 'network');
    expect(transport).toHaveBeenCalledTimes(2);
  });
});
