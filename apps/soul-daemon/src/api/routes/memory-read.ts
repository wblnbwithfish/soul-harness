/**
 * SH-013 E6 read-only subjective memory API transport (DP4/DP5 taskbook).
 *
 * Transport/authorization only: per-adapter capability authentication,
 * `memory:read` scope with single-persona binding, independent per-capability
 * rate-limit bucket, then the runtime read service. Per DP5 taskbook fixed
 * surface: missing/expired/wrong-scope capability -> 403 `untrusted_source`;
 * a management Bearer token presented to this capability route -> 401
 * `auth_failed`. Request body validation, persona binding cross-check,
 * graph/activation/fragment orchestration and fixed internal error mapping live
 * in runtime; no memory content is logged or cached here.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  ERROR_HTTP_STATUS,
  ERROR_MESSAGES,
  isPersonaId,
  type ErrorCode,
  type PersonaId,
} from '@soul-harness/contracts';
import {
  isMemoryReadError,
  type AssociationReadService,
  type MemoryReadService,
} from '@soul-harness/runtime';

import type { AdapterAuthentication, AdapterRegistryService } from '../../adapters/registry.js';
import type { AdapterRateLimiter } from '../../adapters/rate-limit.js';

export interface MemoryReadRouteServices {
  readonly registry: AdapterRegistryService;
  readonly readService: MemoryReadService;
  readonly association?: AssociationReadService;
  readonly rateLimiter: AdapterRateLimiter;
  readonly isManagementBearer: (candidate: string) => boolean;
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

// Rotation may leave two valid credentials in the same rate bucket.
// A receipt is bound to exactly the credential which prepared the window.
function owner(auth: AdapterAuthentication) {
  return auth.capabilitySlot === 'current'
    ? auth.entry.capabilityId
    : auth.entry.previousCapabilityId;
}

export function registerMemoryReadRoutes(
  app: FastifyInstance,
  services: MemoryReadRouteServices,
): void {
  app.post('/v1/memory/read', (request, reply) => handle(request, reply));
  const { association } = services;
  if (association) {
    app.post('/v1/memory/associate', (request, reply) => handle(request, reply, association));
    app.addHook('onClose', async () => {
      association.dispose();
    });
  }
  async function handle(
    request: FastifyRequest,
    reply: FastifyReply,
    bridge?: AssociationReadService,
  ) {
    reply.header('cache-control', 'no-store');
    try {
      const capability = bearer(request.headers.authorization);
      if (capability !== undefined && services.isManagementBearer(capability)) {
        return sendReadError(reply, 'auth_failed');
      }
      if (capability === undefined) {
        // DP5 taskbook: missing capability is a 403 fixed anti-probing refusal.
        return sendReadError(reply, 'untrusted_source');
      }

      let entry: AdapterAuthentication;
      try {
        entry = services.registry.authenticate(capability);
      } catch {
        // Expired/revoked/unknown capability is indistinguishable on the fixed surface.
        return sendReadError(reply, 'untrusted_source');
      }

      const boundPersonaId = binderPersona(entry.entry);
      if (boundPersonaId === null) {
        return sendReadError(reply, 'untrusted_source');
      }

      if (!services.rateLimiter.take(entry.entry.capabilityId)) {
        return sendReadError(reply, 'rate_limited');
      }

      try {
        const input = { body: request.body, boundPersonaId };
        const credential = owner(entry);
        if (!credential) return sendReadError(reply, 'untrusted_source');
        const result = bridge
          ? bridge.read({ ...input, capabilityId: credential })
          : services.readService.read(input);
        if (bridge) {
          // Expiry can fall inside projection, scoring or final decryption.
          try {
            const latest = services.registry.authenticate(capability);
            if (owner(latest) !== credential || binderPersona(latest.entry) !== boundPersonaId)
              return sendReadError(reply, 'untrusted_source');
          } catch {
            return sendReadError(reply, 'untrusted_source');
          }
        }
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
  }
}
