/**
 * SH-013 E7 forgetting management route (DP2-A).
 *
 * Management Bearer is enforced by the server-wide `/v1/*` hook; adapter
 * capability tokens are not accepted here. Wire shapes are the daemon-local
 * management protocol (DP6 6-① i), errors use the daemon-local fixed envelope.
 * No content, key, ciphertext or path is logged or returned.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isPersonaId, type PersonaId } from '@soul-harness/contracts';
import {
  isMemoryDynamicsError,
  type MemoryDynamicsService,
  type MemoryDynamicsError,
} from '@soul-harness/memory-dynamics';

import { ApiError } from '../errors.js';

export interface MemoryForgetRouteServices {
  readonly service: Pick<MemoryDynamicsService, 'forgetPersona'>;
}

const BODY_KEYS: ReadonlySet<string> = new Set(['personaId', 'reasonCode']);
const MAX_REASON_CODE_LENGTH = 200;

function bodyOf(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ApiError('invalid_request');
  }
  return value as Record<string, unknown>;
}

function parseBody(body: Record<string, unknown>): { personaId: PersonaId; reasonCode?: string } {
  for (const key of Object.keys(body)) {
    if (!BODY_KEYS.has(key)) throw new ApiError('invalid_request');
  }
  const personaId = body['personaId'];
  if (!isPersonaId(personaId)) throw new ApiError('invalid_request');
  const reasonCode = body['reasonCode'];
  if (reasonCode !== undefined) {
    if (typeof reasonCode !== 'string' || reasonCode.length > MAX_REASON_CODE_LENGTH) {
      throw new ApiError('invalid_request');
    }
  }
  return {
    personaId,
    ...(reasonCode === undefined ? {} : { reasonCode }),
  };
}

function mapDynamicsError(error: unknown): never {
  if (error instanceof ApiError) throw error;
  if (isMemoryDynamicsError(error)) {
    const typed = error as MemoryDynamicsError;
    switch (typed.code) {
      case 'memory_dynamics_persona_not_found':
        throw new ApiError('not_found', { cause: typed });
      case 'memory_dynamics_invalid_argument':
        throw new ApiError('invalid_request', { cause: typed });
      case 'memory_dynamics_checkpoint_failed':
        throw new ApiError('unavailable', { cause: typed });
      default:
        throw new ApiError('internal_error', { cause: typed });
    }
  }
  throw new ApiError('internal_error', { cause: error });
}

function sendForgetError(reply: FastifyReply, error: unknown): FastifyReply {
  try {
    mapDynamicsError(error);
  } catch (mapped) {
    if (mapped instanceof ApiError) {
      return reply
        .code(mapped.status)
        .header('cache-control', 'no-store')
        .send({ error: { code: mapped.code, message: mapped.message } });
    }
  }
  return reply
    .code(500)
    .header('cache-control', 'no-store')
    .send({ error: { code: 'internal_error', message: 'internal error' } });
}

export function registerMemoryForgetRoutes(
  app: FastifyInstance,
  services: MemoryForgetRouteServices,
): void {
  app.post('/v1/memory/forget', async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
    try {
      const parsed = parseBody(bodyOf(request.body));
      const result = services.service.forgetPersona(parsed);
      return reply
        .code(200)
        .header('cache-control', 'no-store')
        .type('application/json; charset=utf-8')
        .send(result);
    } catch (error) {
      return sendForgetError(reply, error);
    }
  });
}
