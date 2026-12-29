import { describe, expect, it } from 'vitest';

import { ApiError, createApi, describeApiError } from '../src/api/client';

interface Call {
  readonly url: string;
  readonly init: RequestInit;
}

function apiWith(
  response: (url: string, init: RequestInit) => Response | Promise<Response>,
  token = 'secret-token-123',
): { readonly api: ReturnType<typeof createApi>; readonly calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const call: Call = { url, init: init ?? {} };
    calls.push(call);
    return response(url, call.init);
  };
  return {
    api: createApi(token, { baseUrl: 'http://127.0.0.1:18700', fetchImpl }),
    calls,
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('Studio API client', () => {
  it('sends the Bearer header, never puts the token in the URL, and returns typed data', async () => {
    const { api, calls } = apiWith(() =>
      json(200, {
        personas: [
          {
            id: 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC',
            displayName: 'A',
            state: 'RUNNING',
            version: 1,
            createdAt: 1,
            updatedAt: 2,
          },
        ],
      }),
    );
    const personas = await api.listPersonas();
    expect(personas).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://127.0.0.1:18700/v1/personas?limit=50');
    expect(calls[0]?.url).not.toContain('secret-token-123');
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get('authorization')).toBe('Bearer secret-token-123');
  });

  it('posts only the displayName body and uses the JSON content type', async () => {
    const { api, calls } = apiWith(() =>
      json(201, {
        persona: {
          id: 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC',
          displayName: 'New',
          state: 'CREATED',
          version: 0,
          createdAt: 1,
          updatedAt: 1,
        },
      }),
    );
    const persona = await api.createPersona('New');
    expect(persona.displayName).toBe('New');
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get('content-type')).toBe('application/json');
    expect(calls[0]?.url).not.toContain('secret-token-123');
    expect(calls[0]?.init.body).toBe(JSON.stringify({ displayName: 'New' }));
  });

  it('maps status codes to fixed messages without reading or echoing the error body', async () => {
    for (const [status, kind] of [
      [400, 'invalid'],
      [401, 'authentication'],
      [403, 'forbidden'],
      [404, 'not_found'],
      [413, 'too_large'],
      [429, 'rate_limited'],
      [503, 'unavailable'],
      [500, 'internal'],
    ] as const) {
      const { api } = apiWith(() => json(status, { error: { message: 'DO_NOT_SHOW_THIS' } }));
      let caught: unknown;
      try {
        await api.getStatus();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ApiError);
      expect((caught as ApiError).kind).toBe(kind);
      const message = describeApiError(caught);
      expect(message).not.toContain('secret-token-123');
      expect(message).not.toContain('DO_NOT_SHOW_THIS');
      expect(String(caught)).not.toContain('secret-token-123');
    }
  });

  it('omits credentials on both anonymous probes and refuses redirects on all requests', async () => {
    const { api, calls } = apiWith(() => json(200, { status: 'ok' }));
    await api.getLive();
    await api.getReadiness();
    await api.getStatus();
    expect(calls.map(({ init }) => new Headers(init.headers).has('authorization'))).toEqual([
      false,
      false,
      true,
    ]);
    expect(
      calls.every(({ init }) => init.redirect === 'error' && init.credentials === 'omit'),
    ).toBe(true);
  });

  it('maps an HTTP 503 readiness probe to not_ready', async () => {
    const { api } = apiWith(() => json(503, { status: 'not_ready', reason: 'draining' }));
    await expect(api.getReadiness()).resolves.toStrictEqual({
      ready: false,
      status: 'not_ready',
    });
  });

  it('maps a network failure to a fixed error', async () => {
    const { api } = apiWith(() => {
      throw new Error('socket closed');
    });
    await expect(api.getStatus()).rejects.toMatchObject({ kind: 'network' });
    let caught: unknown;
    try {
      await api.getStatus();
    } catch (error) {
      caught = error;
    }
    expect(describeApiError(caught)).toBe('无法连接 Daemon');
    expect(describeApiError(caught)).not.toContain('socket');
  });
});
