/**
 * Client-side capability transport (SH-010 E1 only).
 *
 * This is an HTTP client for one logical delivery. It does not issue or verify
 * capabilities, does not retry automatically, and does not know about Daemon
 * routes beyond the E0 endpoint shape. Real HTTP integration belongs to E3.
 */

import {
  isEventId,
  isEventStatus,
  type AckResponse,
  type StimulusInputV1,
} from '@soul-harness/contracts';

import { AdapterSdkError } from './errors.js';
import { validateStimulusInput } from './stimulus.js';

export interface AdapterFetchResponse {
  readonly status: number;
  json(): Promise<unknown>;
}

export type AdapterFetch = (
  url: string,
  init: {
    readonly method: 'POST';
    readonly redirect: 'error';
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string;
  },
) => Promise<AdapterFetchResponse>;

export interface AdapterClientOptions {
  /** Loopback endpoint, e.g. `http://127.0.0.1:18700/v1/stimuli`. */
  readonly endpoint: string;
  /** Per-adapter capability; never a management Bearer. */
  readonly capability: string;
  /** Injectable for tests. Defaults to global fetch. */
  readonly fetch?: AdapterFetch;
  /** Observable send time; injectable for tests. */
  readonly clock?: () => number;
}

export interface AdapterSendResult {
  readonly status: 200 | 202;
  readonly ack: AckResponse;
  readonly sentAt: number;
}

const CAPABILITY_MIN_LENGTH = 8;
// The CLI may override the port, but never the loopback host or ingress route.
const LOCAL_INGRESS = /^https?:\/\/127\.0\.0\.1(?::([1-9][0-9]{0,4}))?\/v1\/stimuli$/u;

export function createAdapterClient(options: AdapterClientOptions): {
  send(stimulus: StimulusInputV1): Promise<AdapterSendResult>;
} {
  if (options === null || typeof options !== 'object') {
    throw new AdapterSdkError('invalid_endpoint', 'client options are required');
  }
  let capability: string;
  let url: string;
  let fetchImpl: AdapterFetch;
  let clock: () => number;
  try {
    ({
      capability,
      endpoint: url,
      fetch: fetchImpl = globalThis.fetch,
      clock = Date.now,
    } = options);
  } catch {
    throw new AdapterSdkError('invalid_endpoint', 'client options are unavailable');
  }
  if (typeof capability !== 'string' || capability.length < CAPABILITY_MIN_LENGTH) {
    throw new AdapterSdkError('invalid_capability', 'capability must be a non-empty token');
  }
  for (let index = 0; index < capability.length; index += 1) {
    const code = capability.charCodeAt(index);
    if (code <= 32 || code === 127) {
      throw new AdapterSdkError('invalid_capability', 'capability must not contain whitespace');
    }
  }
  const endpoint = typeof url === 'string' ? LOCAL_INGRESS.exec(url) : null;
  if (!endpoint || Number(endpoint[1] ?? 0) > 65535) {
    throw new AdapterSdkError('invalid_endpoint', 'endpoint must be the loopback stimulus route');
  }
  if (typeof fetchImpl !== 'function') {
    throw new AdapterSdkError('network', 'fetch is not available');
  }

  return {
    async send(stimulus: StimulusInputV1): Promise<AdapterSendResult> {
      const validated = validateStimulusInput(stimulus);
      let sentAt: number;
      try {
        sentAt = clock();
        if (!Number.isSafeInteger(sentAt) || sentAt < 0) throw new Error();
      } catch {
        throw new AdapterSdkError('network', 'clock failed');
      }
      let response: AdapterFetchResponse;
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          redirect: 'error',
          headers: {
            authorization: `Bearer ${capability}`,
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify(validated),
        });
      } catch {
        throw new AdapterSdkError('network', 'stimulus request failed');
      }
      let status: number;
      try {
        status = response.status;
        if (!Number.isInteger(status) || status < 100 || status > 599) throw new Error();
      } catch {
        throw new AdapterSdkError('invalid_response', 'invalid HTTP status');
      }
      if (status !== 200 && status !== 202) {
        throw new AdapterSdkError('http', 'stimulus request was rejected', { status });
      }
      try {
        const body: unknown = await response.json();
        if (typeof body === 'object' && body !== null) {
          const { eventId, status: eventStatus } = body as Partial<AckResponse>;
          if (isEventId(eventId) && isEventStatus(eventStatus)) {
            return Object.freeze({
              status,
              ack: Object.freeze({ eventId, status: eventStatus }),
              sentAt,
            });
          }
        }
      } catch {
        // JSON parser errors can contain a slice of private response text.
      }
      throw new AdapterSdkError('invalid_response', 'response was not an ACK', { status });
    },
  };
}
