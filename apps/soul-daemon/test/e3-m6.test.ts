import { randomBytes } from 'node:crypto';

import { afterEach, describe, expect, it } from 'vitest';

import {
  api,
  createPersona,
  issueCapability,
  sendStimulus,
  startRealDaemon,
  type RealDaemon,
} from './helpers/ws-v2-fault-fixtures.js';

const daemons: RealDaemon[] = [];

afterEach(async () => {
  for (const daemon of daemons.splice(0)) await daemon.stop();
});

function marker(): string {
  return `e3-body-marker-${randomBytes(12).toString('hex')}`;
}

describe('SH-012 E3 M6 dedupe, rate limit and audit', () => {
  it('dedupes the same capability + adapterEventRef with the same eventId and no extra Event', async () => {
    const daemon = await startRealDaemon({ SOUL_LOG_LEVEL: 'debug' });
    daemons.push(daemon);
    const personaId = await createPersona('E3 M6 Dedupe');
    const adapterId = 'e3-m6-dedupe';
    const source = 'e3.m6.dedupe';
    const capability = await issueCapability({ adapterId, source, personaId });
    const bodyMarker = marker();
    const ref = 'e3-m6-same-ref';

    const first = await sendStimulus({
      personaId,
      adapterId,
      source,
      capability,
      ref,
      text: bodyMarker,
    });
    expect(first.status).toBe(202);
    const firstEventId = (first.body as { eventId?: string }).eventId;
    expect(firstEventId).toBeTruthy();

    const second = await sendStimulus({
      personaId,
      adapterId,
      source,
      capability,
      ref,
      text: bodyMarker,
    });
    expect(second.status).toBe(200);
    expect((second.body as { eventId?: string }).eventId).toBe(firstEventId);

    const events = await api<{ events: Array<{ id: string }> }>(
      `/v1/personas/${personaId}/events?limit=50`,
    );
    expect(events.status).toBe(200);
    expect(events.body.events.filter((event) => event.id === firstEventId)).toHaveLength(1);
    expect(events.text.includes(bodyMarker)).toBe(false);

    const records = daemon.spawned.records;
    const accepted = records.filter(
      (record) =>
        record['event'] === 'adapter_stimulus_accepted' && record['eventId'] === firstEventId,
    );
    expect(accepted.length).toBeGreaterThan(0);
    expect(accepted[0]).toMatchObject({
      adapterId,
      source,
      personaId,
      eventId: firstEventId,
      status: 'accepted',
      duplicate: false,
    });
    expect(accepted.some((record) => record['duplicate'] === true)).toBe(true);

    const logText = JSON.stringify(records) + '\n' + daemon.spawned.stderr.join('\n');
    expect(logText.includes(bodyMarker)).toBe(false);
    expect(logText.includes(capability)).toBe(false);
  }, 30_000);

  it('returns 429 over the existing per-capability limit and records fixed denied audit metadata', async () => {
    const daemon = await startRealDaemon({
      SOUL_LOG_LEVEL: 'debug',
      SOUL_ADAPTER_STIMULUS_RATE_PER_SECOND: '1',
      SOUL_ADAPTER_STIMULUS_RATE_BURST: '1',
    });
    daemons.push(daemon);
    const personaId = await createPersona('E3 M6 Rate');
    const adapterId = 'e3-m6-rate';
    const source = 'e3.m6.rate';
    const capability = await issueCapability({ adapterId, source, personaId });
    const bodyMarker = marker();

    const first = await sendStimulus({
      personaId,
      adapterId,
      source,
      capability,
      ref: 'e3-m6-rate-1',
      text: bodyMarker,
    });
    expect(first.status).toBe(202);

    const limited = await sendStimulus({
      personaId,
      adapterId,
      source,
      capability,
      ref: 'e3-m6-rate-2',
      text: bodyMarker,
    });
    expect(limited.status).toBe(429);

    const events = await api<{ events: Array<{ id: string }> }>(
      `/v1/personas/${personaId}/events?limit=50`,
    );
    expect(events.status).toBe(200);
    expect(events.body.events).toHaveLength(1);
    expect(events.text.includes(bodyMarker)).toBe(false);

    const records = daemon.spawned.records;
    const accepted = records.find((record) => record['event'] === 'adapter_stimulus_accepted');
    expect(accepted).toMatchObject({
      adapterId,
      source,
      personaId,
      status: 'accepted',
      duplicate: false,
    });
    const denied = records.find(
      (record) =>
        record['event'] === 'adapter_stimulus_denied' && record['reason'] === 'rate_limited',
    );
    expect(denied).toMatchObject({
      reason: 'rate_limited',
      adapterId,
      source,
      personaId,
    });

    const logText = JSON.stringify(records) + '\n' + daemon.spawned.stderr.join('\n');
    expect(logText.includes(bodyMarker)).toBe(false);
    expect(logText.includes(capability)).toBe(false);
  }, 30_000);
});
