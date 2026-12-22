/**
 * E4 factual reading gate transport.
 *
 * This route never accepts the management Bearer; the server hook exempts only
 * `POST /v1/factual/gate` from management authentication and this handler owns
 * per-adapter capability authentication, scope binding, per-capability rate
 * limiting and the one-shot plaintext response. Error bodies follow the
 * contracts `ErrorResponse` fixed codes/messages, unlike the daemon-local
 * management envelope. No request/response content or capability is logged.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  ERROR_HTTP_STATUS,
  ERROR_MESSAGES,
  isFactualRecordId,
  isPersonaId,
  type ErrorCode,
} from '@soul-harness/contracts';
import { isFactualRecordError, type FactualRecordService } from '@soul-harness/factual-record';

import type { AdapterAuthentication, AdapterRegistryService } from '../../adapters/registry.js';
import type { AdapterRateLimiter } from '../../adapters/rate-limit.js';

export interface FactualGateRouteServices {
  readonly registry: AdapterRegistryService;
  readonly gate: Pick<FactualRecordService, 'readViaGate'>;
  readonly rateLimiter: AdapterRateLimiter;
  readonly now: () => number;
}

type GateErrorCode = Extract<
  ErrorCode,
  'auth_failed' | 'schema_invalid' | 'factual_gate_denied' | 'rate_limited' | 'internal_error'
>;

function sendGateError(reply: FastifyReply, code: GateErrorCode): FastifyReply {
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

type GateInput = Parameters<FactualRecordService['readViaGate']>[0];

function parseGateRequest(body: unknown): {
  readonly personaId: GateInput['personaId'];
  readonly recordId: GateInput['recordId'];
} | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 2 || !keys.includes('personaId') || !keys.includes('recordId')) {
    return null;
  }
  const personaId = record['personaId'];
  const recordId = record['recordId'];
  if (!isPersonaId(personaId) || !isFactualRecordId(recordId)) return null;
  return { personaId, recordId };
}

function scopeAllows(entry: AdapterAuthentication['entry'], personaId: string): boolean {
  if (!entry.scopes.includes('factual:gate')) return false;
  if (entry.personaIds.length !== 1) return false;
  return entry.personaIds[0] === personaId;
}

export function registerFactualGateRoutes(
  app: FastifyInstance,
  services: FactualGateRouteServices,
): void {
  app.post('/v1/factual/gate', async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
    try {
      const capability = bearer(request.headers.authorization);
      if (capability === undefined) {
        return sendGateError(reply, 'auth_failed');
      }

      let entry: AdapterAuthentication;
      try {
        entry = services.registry.authenticate(capability);
      } catch {
        return sendGateError(reply, 'auth_failed');
      }

      if (!services.rateLimiter.take(entry.entry.capabilityId)) {
        return sendGateError(reply, 'rate_limited');
      }

      const parsed = parseGateRequest(request.body);
      if (parsed === null) {
        return sendGateError(reply, 'schema_invalid');
      }

      if (!scopeAllows(entry.entry, parsed.personaId)) {
        return sendGateError(reply, 'factual_gate_denied');
      }

      let result: ReturnType<FactualGateRouteServices['gate']['readViaGate']>;
      try {
        result = services.gate.readViaGate({
          personaId: parsed.personaId,
          recordId: parsed.recordId,
          caller: entry.entry.adapterId,
        });
      } catch (error) {
        if (isFactualRecordError(error) && error.code === 'factual_gate_denied') {
          return sendGateError(reply, 'factual_gate_denied');
        }
        return sendGateError(reply, 'internal_error');
      }

      let content: string;
      try {
        content = result.content.take();
      } catch {
        result.content.dispose();
        return sendGateError(reply, 'internal_error');
      }

      return reply
        .code(200)
        .header('cache-control', 'no-store')
        .send({
          personaId: result.response.personaId,
          recordId: result.response.recordId,
          content,
          ...(result.response.sourceEventId === undefined
            ? {}
            : { sourceEventId: result.response.sourceEventId }),
          createdAt: result.response.createdAt,
        });
    } catch {
      return sendGateError(reply, 'internal_error');
    }
  });
}
