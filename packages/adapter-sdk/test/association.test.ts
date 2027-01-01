import { inspect } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdapterSdkError, type LocalSemanticScorer } from '../src/index.js';
import {
  CANARY,
  CAP,
  MISSING,
  NODE,
  OTHER,
  PERSONA,
  fixture,
  fragment,
  json,
} from './helpers/e8.js';

const selection = { seedMode: 'baseline' } as const;
const query = { personaId: PERSONA, selection, text: '私密提示词-仅本地' };
const view = {
  personaId: PERSONA,
  receipt: 'a'.repeat(32),
  baseEpoch: 1,
  baseVersion: 7,
  truncated: false,
};
const candidate = { nodeId: NODE, fragmentId: fragment(1), text: CANARY };
const hit = { ...candidate, activation: 0.9, semantic: true, emotion: false };
const prepared = { ...view, phase: 'prepared', candidates: [candidate] };
const resolved = { ...view, phase: 'resolved', hits: [hit] };
const score: LocalSemanticScorer = async () => [0.87];
const invalid = { code: 'invalid_response' };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('local semantic adapter', () => {
  it('only sends selection, receipt, strengths and explicit emotion in two bounded reads', async () => {
    const { transport, client } = fixture();
    transport.mockResolvedValueOnce(json(prepared)).mockResolvedValueOnce(json(resolved));
    const local = vi.fn(score);
    const emotion: [number, number, number] = [0.5, 0.1, -0.3];
    const input = { ...query, emotion };
    const pending = client.associate(input, local);
    input.text = 'modified';
    emotion[0] = 1;
    const handle = await pending;
    expect(local).toHaveBeenCalledExactlyOnceWith(query.text, [CANARY], expect.any(AbortSignal));
    expect(Object.isFrozen(local.mock.calls[0]![1])).toBe(true);
    expect(transport).toHaveBeenCalledTimes(2);
    for (const [url, options] of transport.mock.calls) {
      expect(url).toBe('http://127.0.0.1:18700/v1/memory/associate');
      expect(options).toMatchObject({
        method: 'POST',
        cache: 'no-store',
        redirect: 'error',
        credentials: 'omit',
        headers: { authorization: 'Bearer ' + CAP },
        signal: expect.any(AbortSignal),
      });
    }
    expect(
      transport.mock.calls.map(([, options]) => JSON.parse(String(options?.body))),
    ).toStrictEqual([
      { phase: 'prepare', personaId: PERSONA, selection },
      {
        phase: 'resolve',
        personaId: PERSONA,
        selection,
        receipt: view.receipt,
        scores: [0.87],
        emotion: [0.5, 0.1, -0.3],
      },
    ]);
    expect(JSON.stringify([client, handle])).toBe('[{},{}]');
    expect(inspect(handle, { showHidden: true })).not.toContain(CANARY);
    expect(handle.take()).toEqual(resolved);
    expect(() => handle.take()).toThrow(AdapterSdkError);
  });

  it('confirms an empty view without running the encoder', async () => {
    const { transport, client } = fixture();
    transport
      .mockResolvedValueOnce(json({ ...prepared, candidates: [] }))
      .mockResolvedValueOnce(json({ ...resolved, hits: [] }));
    const local = vi.fn(score);
    expect((await client.associate(query, local)).take().hits).toHaveLength(0);
    expect(local).not.toHaveBeenCalled();
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('does not request private fragments for invalid queries, selection or owner', async () => {
    const { transport, client } = fixture();
    for (const input of [
      { ...query, text: ' ' },
      { ...query, text: '雨'.repeat(342) },
      { ...query, personaId: OTHER },
      { ...query, selection: { seedMode: 'explicit' as const, seedNodeIds: [NODE, NODE] } },
      { ...query, model: CANARY },
    ]) {
      await expect(client.associate(input, score)).rejects.toMatchObject({
        code: 'invalid_memory_request',
      });
    }
    expect(transport).not.toHaveBeenCalled();
  });

  it('rejects unsafe or uncorrelated views before passing text to local code', async () => {
    const { transport, client } = fixture();
    const local = vi.fn(score);
    for (const response of [
      resolved,
      { ...prepared, personaId: OTHER },
      { ...prepared, candidates: [candidate, candidate] },
      { ...prepared, candidates: [{ ...candidate, text: '雨'.repeat(342) }] },
      {
        ...prepared,
        candidates: Array.from({ length: 17 }, (_, i) => ({
          ...candidate,
          text: 'x'.repeat(1024),
          fragmentId: fragment(i),
        })),
      },
      { ...prepared, receipt: 'bad' },
      { ...prepared, embedding: [1] },
    ]) {
      transport.mockResolvedValueOnce(json(response));
      await expect(client.associate(query, local)).rejects.toMatchObject(invalid);
    }
    transport.mockResolvedValueOnce(
      new Response(JSON.stringify(prepared), { headers: { 'content-type': 'application/json' } }),
    );
    await expect(client.associate(query, local)).rejects.toMatchObject(invalid);
    expect(local).not.toHaveBeenCalled();
  });

  it('never retries or exposes an encoder failure, credentials or malformed results', async () => {
    for (const local of [
      ...[[], [1, 1], [1.001], [-0.1], [NaN], [Infinity]].map((values) => async () => values),
      async () => {
        throw new Error([CAP, CANARY, query.text, view.receipt].join(' '));
      },
    ]) {
      const { transport, client } = fixture();
      transport.mockResolvedValueOnce(json(prepared));
      const error: unknown = await client.associate(query, local).catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'semantic_unavailable' });
      for (const secret of [CAP, CANARY, query.text, view.receipt])
        expect(inspect(error, { showHidden: true })).not.toContain(secret);
      expect(transport).toHaveBeenCalledTimes(1);
    }
  });

  it('aborts a hung scorer without a second request', async () => {
    vi.useFakeTimers();
    const { transport, client } = fixture();
    transport.mockResolvedValueOnce(json(prepared));
    let resolve!: (signal: AbortSignal) => void;
    const promise = new Promise<AbortSignal>((ready) => {
      resolve = ready;
    });
    const pending = client.associate(query, async (_q, _p, signal) => {
      resolve(signal);
      return new Promise<never>(() => {});
    });
    const rejection = expect(pending).rejects.toMatchObject({ code: 'semantic_unavailable' });
    const signal = await promise;
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(45000);
    await rejection;
    expect(signal.aborted).toBe(true);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('rejects unseeded neighbours, reused fragment identities and lower-scoring text from one node', async () => {
    const { transport, client } = fixture();
    const stronger = { ...candidate, fragmentId: fragment(2), text: 'different passage' };
    const secondary = { ...hit, semantic: false, nodeId: MISSING };
    for (const [response, scores, expected] of [
      [{ ...resolved, hits: [{ ...secondary, fragmentId: fragment(3) }] }, [0, 0], false],
      [{ ...resolved, hits: [secondary] }, [0.78, 0.92], false],
      [resolved, [0.78, 0.92], false],
      [{ ...resolved, hits: [{ ...hit, ...stronger }] }, [0.78, 0.92], true],
    ] as const) {
      transport
        .mockResolvedValueOnce(json({ ...prepared, candidates: [candidate, stronger] }))
        .mockResolvedValueOnce(json(response));
      const result = client.associate(query, async () => scores);
      if (expected) expect((await result).take()).toEqual(response);
      else await expect(result).rejects.toMatchObject(invalid);
    }
  });

  it('filters an already validated neighbour locally without rescoring or changing the wire', async () => {
    const { transport, client } = fixture();
    const neighbour = {
      ...hit,
      semantic: false,
      text: '逆向经历',
      nodeId: MISSING,
      fragmentId: fragment(2),
    };
    transport
      .mockResolvedValueOnce(json(prepared))
      .mockResolvedValueOnce(json({ ...resolved, hits: [hit, neighbour] }));
    const acceptAssociationHit = vi.fn((_text: string, body: string) => body === CANARY);
    const local = Object.assign(vi.fn(score), { acceptAssociationHit });
    const pending = client.associate(query, local);
    Object.defineProperty(local, 'acceptAssociationHit', { value: () => true });
    const handle = await pending;
    expect(handle.take()).toEqual({ ...resolved, truncated: true });
    expect(() => handle.take()).toThrow(AdapterSdkError);
    expect(acceptAssociationHit.mock.calls).toEqual([
      [query.text, CANARY],
      [query.text, neighbour.text],
    ]);
    expect(local).toHaveBeenCalledExactlyOnceWith(query.text, [CANARY], expect.any(AbortSignal));
    expect(transport).toHaveBeenCalledTimes(2);
    for (const [, options] of transport.mock.calls) {
      for (const secret of [CANARY, neighbour.text, query.text, 'acceptAssociationHit'])
        expect(String(options?.body)).not.toContain(secret);
    }
  });

  it('can suppress an emotional hit even without a scored candidate and never replace it', async () => {
    const { transport, client } = fixture();
    const echo = { ...hit, semantic: false, emotion: true };
    transport
      .mockResolvedValueOnce(json({ ...prepared, candidates: [] }))
      .mockResolvedValueOnce(json({ ...resolved, hits: [echo] }));
    const local = Object.assign(vi.fn(score), { acceptAssociationHit: () => false });
    const response = (await client.associate({ ...query, emotion: [0, 1, 0] }, local)).take();
    expect(response).toEqual({ ...resolved, hits: [], truncated: true });
    expect(local).not.toHaveBeenCalled();
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('ignores an inherited hook and keeps plain scoring callbacks compatible', async () => {
    const { transport, client } = fixture();
    const inherited = vi.fn(() => false);
    const local = vi.fn(score);
    const prototype = Object.create(Object.getPrototypeOf(local));
    Object.defineProperty(prototype, 'acceptAssociationHit', { value: inherited });
    Object.setPrototypeOf(local, prototype);
    transport.mockResolvedValueOnce(json(prepared)).mockResolvedValueOnce(json(resolved));
    const result = (await client.associate(query, local)).take();
    expect(result).toEqual(resolved);
    expect(inherited).not.toHaveBeenCalled();
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('never passes unverified plaintext to the final predicate or reads an accessor', async () => {
    const { transport, client } = fixture();
    const getter = vi.fn(() => {
      throw new Error(CANARY);
    });
    const malformed = Object.defineProperty(async () => [1], 'acceptAssociationHit', {
      get: getter,
    });
    await expect(client.associate(query, malformed)).rejects.toMatchObject({
      code: 'semantic_unavailable',
    });
    expect(getter).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
    const acceptAssociationHit = vi.fn(() => false);
    const local = Object.assign(vi.fn(score), { acceptAssociationHit });
    const invalidHit = { ...hit, nodeId: MISSING, fragmentId: fragment(2) };
    transport
      .mockResolvedValueOnce(json(prepared))
      .mockResolvedValueOnce(json({ ...resolved, hits: [hit, invalidHit] }));
    await expect(client.associate(query, local)).rejects.toMatchObject(invalid);
    expect(acceptAssociationHit).not.toHaveBeenCalled();
  });

  it('refuses failed and non-boolean decisions without leaking text or retrying', async () => {
    for (const bad of [
      () => {
        throw new Error(CANARY);
      },
      () => 1,
      () =>
        Object.defineProperty({}, 'then', {
          get() {
            throw new Error(CANARY);
          },
        }),
      async () => {
        throw new Error(CANARY);
      },
    ]) {
      const { transport, client } = fixture();
      const local = Object.defineProperty(vi.fn(score), 'acceptAssociationHit', { value: bad });
      transport.mockResolvedValueOnce(json(prepared)).mockResolvedValueOnce(json(resolved));
      const response = client.associate(query, local);
      await expect(response).rejects.toMatchObject({ code: 'semantic_unavailable' });
      await expect(response).rejects.not.toThrow(CANARY);
      expect(transport).toHaveBeenCalledTimes(2);
    }
  });

  it('validates the receipt, version, monotone hits and exact semantic root identity', async () => {
    const { transport, client } = fixture();
    const neighbour = { ...hit, nodeId: MISSING, fragmentId: fragment(2), semantic: false };
    for (const response of [
      prepared,
      { ...resolved, receipt: 'b'.repeat(32) },
      { ...resolved, baseEpoch: 2 },
      { ...resolved, baseVersion: 8 },
      { ...resolved, hits: [{ ...hit, emotion: true }] },
      { ...resolved, hits: [{ ...hit, text: 'changed' }] },
      { ...resolved, hits: [{ ...hit, fragmentId: fragment(3) }] },
      { ...resolved, hits: [{ ...hit, nodeId: MISSING }] },
      { ...resolved, hits: [hit, { ...neighbour, activation: 1 }] },
      { ...resolved, hits: [hit, { ...neighbour, nodeId: NODE }] },
    ]) {
      transport.mockResolvedValueOnce(json(prepared)).mockResolvedValueOnce(json(response));
      await expect(client.associate(query, score)).rejects.toMatchObject(invalid);
    }
    transport.mockResolvedValueOnce(json(prepared)).mockResolvedValueOnce(json(resolved));
    await expect(client.associate(query, async () => [0.69])).rejects.toMatchObject(invalid);
    const valid = { ...resolved, hits: [hit, { ...neighbour, activation: 0.2 }] };
    transport.mockResolvedValueOnce(json(prepared)).mockResolvedValueOnce(json(valid));
    expect((await client.associate(query, score)).take()).toEqual(valid);
  });
});
