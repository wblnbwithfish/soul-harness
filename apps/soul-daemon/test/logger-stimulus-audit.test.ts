import { describe, expect, it } from 'vitest';

import { createLogger } from '../src/logger.js';

const PERSONA = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC';
const EVENT = 'evt_01JQ8Z3K5M7P9R2T4V6X8Z0ABD';
const ADAPTER = 'e3-audit';
const SOURCE = 'e3.audit';

function capture(): { logger: ReturnType<typeof createLogger>; lines: string[] } {
  const lines: string[] = [];
  const logger = createLogger({
    level: 'debug',
    sink: (line) => {
      lines.push(line);
    },
  });
  return { logger, lines };
}

function lastRecord(lines: readonly string[]): Record<string, unknown> {
  return JSON.parse(lines.at(-1) ?? '{}') as Record<string, unknown>;
}

describe('real logger stimulus audit sanitization', () => {
  it('records accepted/denied audit fields with controlled adapter/source values', () => {
    const { logger, lines } = capture();

    logger.info('adapter_stimulus_accepted', {
      adapterId: ADAPTER,
      source: SOURCE,
      personaId: PERSONA,
      eventId: EVENT,
      status: 'accepted',
      duplicate: true,
    });

    const accepted = lastRecord(lines);
    expect(accepted).toMatchObject({
      event: 'adapter_stimulus_accepted',
      adapterId: ADAPTER,
      source: SOURCE,
      personaId: PERSONA,
      eventId: EVENT,
      status: 'accepted',
      duplicate: true,
    });

    const reasons = [
      'unauthorized',
      'invalid_stimulus',
      'forbidden_scope',
      'ingress_rejected',
      'backpressure',
      'rate_limited',
    ];
    for (const reason of reasons) {
      logger.warn('adapter_stimulus_denied', {
        adapterId: ADAPTER,
        source: SOURCE,
        personaId: PERSONA,
        reason,
      });
      const denied = lastRecord(lines);
      expect(denied).toMatchObject({
        event: 'adapter_stimulus_denied',
        adapterId: ADAPTER,
        source: SOURCE,
        personaId: PERSONA,
        reason,
      });
    }
  });

  it('redacts invalid adapter/source shapes and never emits secrets, body, capability or stack', () => {
    const { logger, lines } = capture();
    const token = 'F02_TOKEN_SECRET_VALUE';
    const body = 'F02_BODY_SECRET_VALUE';
    const capability = 'F02_CAPABILITY_SECRET_VALUE';
    const marker = 'F02_ERROR_STACK_MARKER';
    const error = new Error(marker);

    logger.error('adapter_stimulus_accepted', {
      adapterId: 'BAD ADAPTER',
      source: 'BAD/SOURCE',
      personaId: PERSONA,
      eventId: EVENT,
      duplicate: false,
      token,
      content: body,
      payload: body,
      capability,
      secret: body,
      body,
      bodyVerified: body,
      reason: body,
      error,
    });

    const record = lastRecord(lines);
    expect(record['event']).toBe('adapter_stimulus_accepted');
    expect(record['adapterId']).toBe('[redacted]');
    expect(record['source']).toBe('[redacted]');
    expect(record['bodyVerified']).toBe('[redacted]');
    expect(record['reason']).toBe('[redacted]');
    expect(record['error']).toMatchObject({ name: 'Error', message: '[redacted]' });

    const line = lines.at(-1) ?? '';
    for (const secret of [token, body, capability, marker]) {
      expect(line.includes(secret)).toBe(false);
    }
    expect(line).not.toContain('"token"');
    expect(line).not.toContain('"capability"');
    expect(line).not.toContain('"secret"');
    expect(line).not.toContain('"body"');
    expect(line).not.toContain('"stack"');
    expect(line).not.toContain('BAD ADAPTER');
    expect(line).not.toContain('BAD/SOURCE');
  });
});
