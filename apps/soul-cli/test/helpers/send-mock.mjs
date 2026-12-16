#!/usr/bin/env node
/**
 * E3 test-only runner for the adapter-sdk testing Mock. Capability comes from
 * SOUL_ADAPTER_CAPABILITY, never from argv.
 */
import { createMockAdapter } from '@soul-harness/adapter-sdk/testing';

const [endpoint, personaId, adapterId, source, adapterEventRef, markerArg] = process.argv.slice(2);
const marker = markerArg ?? process.env['E3_BODY_MARKER'];
const capability = process.env['SOUL_ADAPTER_CAPABILITY'];
if (
  endpoint === undefined ||
  personaId === undefined ||
  adapterId === undefined ||
  source === undefined ||
  adapterEventRef === undefined
) {
  throw new Error('usage: send-mock <endpoint> <personaId> <adapterId> <source> <ref> [marker]');
}
if (capability === undefined || capability.length === 0) {
  throw new Error('SOUL_ADAPTER_CAPABILITY is required');
}

const adapter = createMockAdapter({
  endpoint,
  capability,
  personaId,
  adapterId,
  source,
  adapterEventRef,
  payload: { kind: 'text.plain', version: 1, text: marker ?? adapterEventRef },
});
const result = await adapter.send();
process.stdout.write(
  `${JSON.stringify({
    httpStatus: result.status,
    eventId: result.ack.eventId,
    status: result.ack.status,
  })}\n`,
);
