import { beforeEach, describe, expect, it } from 'vitest';

import {
  api,
  createPersona,
  issueCapability,
  sendStimulus,
  useRealDaemon,
} from './helpers/ws-v2-fault-fixtures.js';

const openDaemon = useRealDaemon();

async function rotate(adapterId: string): Promise<string> {
  const result = await api<{ capability: string }>(`/v1/adapters/${adapterId}/rotate`, {
    method: 'POST',
    body: { actor: 'sh012-overlap', reason: 'rotation overlap test' },
  });
  if (result.status !== 200) {
    throw new Error(`rotate failed: ${result.status} ${result.text}`);
  }
  return result.body.capability;
}

// Process startup and first-run SQLite migrations belong to fixture setup.
// Keep the protocol deadlines and the real overlap window independent of boot.
describe('Daemon adapter rotation overlap default', () => {
  beforeEach(async () => {
    await openDaemon();
  });

  it('invalidates the old capability immediately when overlap is not configured', async () => {
    const personaId = await createPersona('rotation default');
    const adapterId = 'rotation-default';
    const source = 'rotation.default';
    const oldCapability = await issueCapability({ adapterId, source, personaId });

    const before = await sendStimulus({
      personaId,
      adapterId,
      source,
      capability: oldCapability,
      ref: 'default-before-rotate',
    });
    expect(before.status).toBe(202);

    const newCapability = await rotate(adapterId);
    expect(newCapability).not.toBe(oldCapability);

    const oldRejected = await sendStimulus({
      personaId,
      adapterId,
      source,
      capability: oldCapability,
      ref: 'default-old-after-rotate',
    });
    expect(oldRejected.status).toBe(401);

    const newAccepted = await sendStimulus({
      personaId,
      adapterId,
      source,
      capability: newCapability,
      ref: 'default-new-after-rotate',
    });
    expect(newAccepted.status).toBe(202);
  });
});

describe('Daemon adapter rotation with explicit overlap', () => {
  beforeEach(async () => {
    await openDaemon({ SOUL_ADAPTER_ROTATION_OVERLAP_MS: '2000' });
  });

  it('keeps the old capability until retireAt when overlap is explicitly configured', async () => {
    const personaId = await createPersona('rotation overlap');
    const adapterId = 'rotation-overlap';
    const source = 'rotation.overlap';
    const oldCapability = await issueCapability({ adapterId, source, personaId });

    const before = await sendStimulus({
      personaId,
      adapterId,
      source,
      capability: oldCapability,
      ref: 'overlap-before-rotate',
    });
    expect(before.status).toBe(202);

    const newCapability = await rotate(adapterId);
    expect(newCapability).not.toBe(oldCapability);

    const duringOverlap = await sendStimulus({
      personaId,
      adapterId,
      source,
      capability: oldCapability,
      ref: 'overlap-old-during',
    });
    expect(duringOverlap.status).toBe(202);

    await new Promise((resolve) => setTimeout(resolve, 2300));

    const afterRetireAt = await sendStimulus({
      personaId,
      adapterId,
      source,
      capability: oldCapability,
      ref: 'overlap-old-after',
    });
    expect(afterRetireAt.status).toBe(401);

    const newAccepted = await sendStimulus({
      personaId,
      adapterId,
      source,
      capability: newCapability,
      ref: 'overlap-new-after',
    });
    expect(newAccepted.status).toBe(202);
  }, 20_000);
});
