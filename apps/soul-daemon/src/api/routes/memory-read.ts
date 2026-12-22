/**
 * SH-013 E6 read-only subjective memory API transport (DP4-B/DP5 = A).
 *
 * Transport/authorization only: per-adapter capability authentication,
 * `memory:read` scope with single-persona binding, independent per-capability
 * rate-limit bucket, then the runtime read service. Request body validation,
 * persona binding cross-check, graph/activation/fragment orchestration and fixed
 * error mapping live in runtime; no memory content is logged or cached here.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  ERROR_HTTP_STATUS,
  ERROR_MESSAGES,
  isPersonaId,
  type ErrorCode,
  type PersonaId,
} from '@soul-harness/contracts';
import { isMemoryReadError, type MemoryReadService } from '@soul-harness/runtime';

import type { AdapterAuthentication, AdapterRegistryService } from '../../adapters/registry.js';
import type { AdapterRateLimiter } from '../../adapters/rate-limit.js';

export interface MemoryReadRouteServices {
  readonly registry: AdapterRegistryService;
  readonly readService: MemoryReadService;
  readonly rateLimiter: AdapterRateLimiter;
}

type ReadErrorCode = Extract<
  ErrorCode,
  'auth_failed' | 'untrusted_source' | 'rate_limited' | 'schema_invalid' | 'internal_error'
>;

function sendReadError(reply: FastifyReply, code: ReadErrorCode): FastifyReply {
  return reply
    .code(ERROR_HTTP_STATUS[code])
    .header('cache-control', 'no-store')
    .send({ error: { code, message: ERROR_MESSAGES[code] } });
}

function bearer(header: unknown): string | undefined {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return undefined;
  const token = header.slice('Bearer '.length);
  return token.length === 0 || token.includes(' ') ? undefined : token;
}

function binderPersona(entry: AdapterAuthentication['entry']): PersonaId | null {
  if (!entry.scopes.includes('memory:read')) return null;
  if (entry.personaIds.length !== 1) return null;
  const personaId = entry.personaIds[0];
  return personaId !== undefined && isPersonaId(personaId) ? personaId : null;
}

export function registerMemoryReadRoutes(
  app: FastifyInstance,
  services: MemoryReadRouteServices,
): void {
  app.post('/v1/memory/read', async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
    try {
      const capability = bearer(request.headers.authorization);
      if (capability === undefined) {
        return sendReadError(reply, 'auth_failed');
      }

      let entry: AdapterAuthentication;
      try {
        entry = services.registry.authenticate(capability);
      } catch {
        return sendReadError(reply, 'auth_failed');
      }

      const boundPersonaId = binderPersona(entry.entry);
      if (boundPersonaId === null) {
        return sendReadError(reply, 'untrusted_source');
      }

      if (!services.rateLimiter.take(entry.entry.capabilityId)) {
        return sendReadError(reply, 'rate_limited');
      }

      try {
        const result = services.readService.read({
          body: request.body,
          boundPersonaId,
        });
        return reply
          .code(200)
          .header('cache-control', 'no-store')
          .type('application/json; charset=utf-8')
          .send(result);
      } catch (error) {
        if (isMemoryReadError(error)) {
          return sendReadError(reply, error.code);
        }
        return sendReadError(reply, 'internal_error');
      }
    } catch {
      return sendReadError(reply, 'internal_error');
    }
  });
}
