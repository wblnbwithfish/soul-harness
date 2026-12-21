/**
 * E4 security_mode management routes (user command).
 *
 * Management Bearer is enforced by the server-wide `/v1/*` hook; adapter
 * capabilities are not accepted here. Wire shapes are the daemon-local
 * management protocol (DP6 6-① i), errors use the daemon-local fixed envelope.
 */

import type { FastifyInstance } from 'fastify';
import { isSecurityMode } from '@soul-harness/contracts';
import { SECURITY_MODE_SWITCH_DISPOSITIONS } from '@soul-harness/persistence';
import {
  isFactualRecordError,
  type FactualRecordService,
  type SwitchSecurityModeInput,
} from '@soul-harness/factual-record';

import { ApiError, type ApiErrorCode } from '../errors.js';
import { parsePersonaId } from '../http/limits.js';

export interface SecurityModeServices {
  readonly service: Pick<FactualRecordService, 'getMode' | 'switchMode'>;
}

function bodyOf(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ApiError('invalid_request');
  }
  return value as Record<string, unknown>;
}

const BODY_KEYS: ReadonlySet<string> = new Set([
  'targetMode',
  'actor',
  'disposition',
  'noticeVersion',
]);

function parseSwitchBody(
  body: Record<string, unknown>,
): Omit<SwitchSecurityModeInput, 'personaId'> {
  for (const key of Object.keys(body)) {
    if (!BODY_KEYS.has(key)) throw new ApiError('invalid_request');
  }
  const targetMode = body['targetMode'];
  const actor = body['actor'];
  const disposition = body['disposition'];
  const noticeVersion = body['noticeVersion'];
  if (!isSecurityMode(targetMode)) throw new ApiError('invalid_request');
  if (typeof actor !== 'string') throw new ApiError('invalid_request');
  let parsedDisposition: NonNullable<SwitchSecurityModeInput['disposition']> | undefined;
  if (disposition !== undefined) {
    if (
      typeof disposition !== 'string' ||
      !(SECURITY_MODE_SWITCH_DISPOSITIONS as readonly string[]).includes(disposition)
    ) {
      throw new ApiError('invalid_request');
    }
    parsedDisposition = disposition as NonNullable<SwitchSecurityModeInput['disposition']>;
  }
  if (noticeVersion !== undefined && typeof noticeVersion !== 'string') {
    throw new ApiError('invalid_request');
  }
  return {
    targetMode,
    actor,
    ...(parsedDisposition === undefined ? {} : { disposition: parsedDisposition }),
    ...(noticeVersion === undefined ? {} : { noticeVersion }),
  };
}

function mapFactualError(error: unknown): never {
  if (error instanceof ApiError) throw error;
  if (isFactualRecordError(error)) {
    const code: ApiErrorCode =
      error.code === 'factual_not_found'
        ? 'not_found'
        : error.code === 'factual_mode_conflict'
          ? 'conflict'
          : error.code === 'factual_write_denied' || error.code === 'factual_gate_denied'
            ? 'forbidden'
            : error.code === 'factual_invalid_argument' ||
                error.code === 'factual_mode_transition_invalid' ||
                error.code === 'factual_notice_ack_required'
              ? 'invalid_request'
              : 'internal_error';
    throw new ApiError(code, { cause: error });
  }
  throw new ApiError('internal_error', { cause: error });
}

export function registerSecurityModeRoutes(
  app: FastifyInstance,
  services: SecurityModeServices,
): void {
  app.get('/v1/personas/:personaId/security-mode', async (request, reply) => {
    const params = request.params as Record<string, unknown>;
    const personaId = parsePersonaId(params['personaId']);
    try {
      return reply.code(200).send(services.service.getMode(personaId));
    } catch (error) {
      mapFactualError(error);
    }
  });

  app.post('/v1/personas/:personaId/security-mode', async (request, reply) => {
    const params = request.params as Record<string, unknown>;
    const personaId = parsePersonaId(params['personaId']);
    const parsed = parseSwitchBody(bodyOf(request.body));
    try {
      const result = services.service.switchMode({ personaId, ...parsed });
      return reply.code(200).send(result);
    } catch (error) {
      mapFactualError(error);
    }
  });
}
