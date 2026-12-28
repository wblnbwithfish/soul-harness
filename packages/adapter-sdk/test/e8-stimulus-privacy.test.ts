import { inspect } from 'node:util';
import type { AdapterEventRef, AdapterId, PersonaId, SourceId } from '@soul-harness/contracts';
import { describe, expect, it } from 'vitest';

import {
  AdapterSdkError,
  createAdapterClient,
  createDelivery,
  validateStimulusInput,
} from '../src/index.js';

const CANARY = 'E8-private-exception-秘密';
const endpoint = 'http://127.0.0.1:18700/v1/stimuli';
const capability = 'soul_apt_' + 'X'.repeat(43);
const draft = {
  personaId: 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId,
  adapterId: 'cli' as AdapterId,
  source: 'cli.chat' as SourceId,
  adapterEventRef: 'e8-1' as AdapterEventRef,
  payload: { kind: 'text.plain', version: 1, text: CANARY },
};
const { stimulus } = createDelivery(draft);

function fail(): never {
  throw new Error(CANARY + capability);
}

async function checkError(call: () => unknown, code: string) {
  const error: unknown = await Promise.resolve()
    .then(call)
    .catch((reason: unknown) => reason);
  expect(error instanceof AdapterSdkError).toBe(true);
  expect((error as AdapterSdkError).code).toBe(code);
  const output = inspect(error, { showHidden: true, depth: 8 });
  expect(output.includes(CANARY) || output.includes(capability)).toBe(false);
}

describe('E8 stimulus boundary', () => {
  it('does not keep a transport exception or private response parser error', async () => {
    const network = createAdapterClient({ endpoint, capability, fetch: async () => fail() });
    await checkError(() => network.send(stimulus), 'network');
    const parser = createAdapterClient({
      endpoint,
      capability,
      fetch: async () => ({ status: 200, json: async () => fail() }),
    });
    await checkError(() => parser.send(stimulus), 'invalid_response');
  });

  it('drops exceptions from injected time and entropy sources', async () => {
    const client = createAdapterClient({ endpoint, capability, clock: fail });
    await checkError(() => client.send(stimulus), 'network');
    await checkError(() => createDelivery(draft, { randomBytes: fail }), 'invalid_nonce');
  });

  it('validates the sent snapshot and isolates throwing accessors', async () => {
    await checkError(
      () =>
        validateStimulusInput({
          ...stimulus,
          get payload() {
            return fail();
          },
        }),
      'invalid_stimulus',
    );
    await checkError(
      () =>
        createDelivery({
          ...draft,
          get payload() {
            return fail();
          },
        }),
      'invalid_stimulus',
    );
    let reads = 0;
    const envelope = {
      ...stimulus,
      get personaId() {
        return ++reads === 1 ? draft.personaId : CANARY;
      },
    };
    const snapshot = validateStimulusInput(envelope);
    expect(snapshot.personaId === draft.personaId).toBe(true);
    expect(reads).toBe(1);
  });

  it.each([
    'http://127.0.0.1:18700@elsewhere.invalid/v1/stimuli',
    'http://127.0.0.1:18700/v1/stimuli?token=private',
    'http://127.0.0.1:18700/v1/other',
    'http://127.0.0.1:65536/v1/stimuli',
  ])('refuses non-ingress URLs before transport (%#)', (target) => {
    expect(() => createAdapterClient({ endpoint: target, capability })).toThrow(AdapterSdkError);
  });

  it('rejects a credential-bearing upload outside the local ingress and forbids redirect replay', async () => {
    expect(() =>
      createAdapterClient({ endpoint: 'https://example.invalid/v1/stimuli', capability }),
    ).toThrow(AdapterSdkError);
    const client = createAdapterClient({
      endpoint,
      capability,
      fetch: async (_url, init) => {
        expect(Reflect.get(init, 'redirect')).toBe('error');
        return {
          status: 202,
          json: async () => ({ status: 'accepted', eventId: 'evt_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' }),
        };
      },
    });
    await expect(client.send(stimulus)).resolves.toMatchObject({ status: 202 });
  });
});
