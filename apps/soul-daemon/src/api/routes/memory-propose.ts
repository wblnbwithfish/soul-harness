/**
 * SH-013 E5 external memory proposal transport (D6, DP5 = A, S8).
 *
 * Transport only: per-adapter capability authentication, `memory:propose`
 * scope with a single-persona binding, an independent per-capability token
 * bucket, then the runtime submitter. The response is the daemon-local interim
 * shape `{ status, sourceEventId, nodeIds, edgeIds, fragmentIds }` and never
 * includes proposal text, ciphertext, keys, exception text, or stacks.
 * Error bodies follow the contracts fixed `ErrorResponse` codes/messages.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  ERROR_HTTP_STATUS,
  ERROR_MESSAGES,
  isPersonaId,
  type ErrorCode,
  type PersonaId,
} from '@soul-harness/contracts';
import { isMemorySubmitError, type MemoryEncodeSubmitter } from '@soul-harness/runtime';

import type { AdapterAuthentication, AdapterRegistryService } from '../../adapters/registry.js';
import type { AdapterRateLimiter } from '../../adapters/rate-limit.js';

export interface MemoryProposeRouteServices {
  readonly registry: AdapterRegistryService;
  readonly submitter: MemoryEncodeSubmitter;
  readonly rateLimiter: AdapterRateLimiter;
}

type ProposalErrorCode = Extract<
  ErrorCode,
  | 'auth_failed'
  | 'untrusted_source'
  | 'rate_limited'
  | 'schema_invalid'
  | 'memory_kind_unregistered'
  | 'memory_relation_unregistered'
  | 'memory_proposal_stale'
  | 'internal_error'
>;

function sendProposalError(reply: FastifyReply, code: ProposalErrorCode): FastifyReply {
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
  if (!entry.scopes.includes('memory:propose')) return null;
  if (entry.personaIds.length !== 1) return null;
  const personaId = entry.personaIds[0];
  return personaId !== undefined && isPersonaId(personaId) ? personaId : null;
}

export function registerMemoryProposeRoutes(
  app: FastifyInstance,
  services: MemoryProposeRouteServices,
): void {
  app.post('/v1/memory/propose', async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
    try {
      const capability = bearer(request.headers.authorization);
      if (capability === undefined) {
        return sendProposalError(reply, 'auth_failed');
      }

      let entry: AdapterAuthentication;
      try {
        entry = services.registry.authenticate(capability);
      } catch {
        return sendProposalError(reply, 'auth_failed');
      }

      const boundPersonaId = binderPersona(entry.entry);
      if (boundPersonaId === null) {
        return sendProposalError(reply, 'untrusted_source');
      }

      if (!services.rateLimiter.take(entry.entry.capabilityId)) {
        return sendProposalError(reply, 'rate_limited');
      }

      let result: ReturnType<MemoryEncodeSubmitter['submitProposal']>;
      try {
        result = services.submitter.submitProposal({
          proposal: request.body,
          boundPersonaId,
        });
      } catch (error) {
        if (isMemorySubmitError(error)) {
          return sendProposalError(reply, error.code as ProposalErrorCode);
        }
        return sendProposalError(reply, 'internal_error');
      }

      return reply.code(200).header('cache-control', 'no-store').send({
        status: result.status,
        sourceEventId: result.sourceEventId,
        nodeIds: result.nodeIds,
        edgeIds: result.edgeIds,
        fragmentIds: result.fragmentIds,
      });
    } catch {
      return sendProposalError(reply, 'internal_error');
    }
  });
}
