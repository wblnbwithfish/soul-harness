import type { AdapterId, AttentionOutcome, SourceId } from '@soul-harness/contracts';
import { describe, expect, it } from 'vitest';

import {
  AttentionError,
  DEFAULT_ATTENTION_OUTCOME,
  createAttentionGate,
  isEncodingAttentionOutcome,
} from '../src/index.js';
import type { AttentionEnvelopeMeta } from '../src/index.js';

const ADAPTER = 'minecraft' as AdapterId;
const SOURCE = 'minecraft.chat' as SourceId;

function meta(overrides: Partial<AttentionEnvelopeMeta> = {}): AttentionEnvelopeMeta {
  return {
    adapterId: ADAPTER,
    source: SOURCE,
    salience: 0,
    receivedAt: 1_000,
    occurredAt: null,
    hasSession: true,
    ...overrides,
  };
}

describe('attention minimal gate', () => {
  it('defaults ordinary accepted stimuli to partially_aware so E5 can encode', () => {
    const gate = createAttentionGate();
    expect(gate.evaluate(meta())).toBe(DEFAULT_ATTENTION_OUTCOME);
    expect(isEncodingAttentionOutcome(gate.evaluate(meta()))).toBe(true);
  });

  it('matches configured source and adapter rules in order and allows forced_control only by config', () => {
    const gate = createAttentionGate({
      rules: [
        { source: SOURCE, outcome: 'ignored' },
        { adapterId: ADAPTER, outcome: 'forced_control' },
        { source: 'other.source' as SourceId, outcome: 'queued' },
      ],
    });
    expect(gate.evaluate(meta())).toBe('ignored');
    expect(
      gate.evaluate(meta({ source: 'other.source' as SourceId, adapterId: 'qq' as AdapterId })),
    ).toBe('queued');
    expect(gate.evaluate(meta({ source: 'other.source' as SourceId }))).toBe('forced_control');
    const forced = createAttentionGate({
      rules: [{ adapterId: ADAPTER, outcome: 'forced_control' }],
    });
    expect(forced.evaluate(meta())).toBe('forced_control');
  });

  it('never reads content fields even if a caller attaches them to the metadata object', () => {
    const hostile = {
      ...meta(),
      get text(): string {
        throw new Error('attention must not read stimulus text');
      },
      payload: { secret: 'must not be touched' },
    } as AttentionEnvelopeMeta;
    expect(createAttentionGate().evaluate(hostile)).toBe('partially_aware');
  });

  it('rejects not_evaluated and malformed configuration or metadata', () => {
    expect(() =>
      createAttentionGate({ defaultOutcome: 'not_evaluated' as AttentionOutcome }),
    ).toThrow(AttentionError);
    expect(() => createAttentionGate({ rules: [{ outcome: 'fully_aware' }] })).toThrow(
      AttentionError,
    );
    expect(() => createAttentionGate().evaluate(meta({ receivedAt: -1 }))).toThrow(AttentionError);
  });

  it('classifies the closed encoding gate set', () => {
    expect(isEncodingAttentionOutcome('partially_aware')).toBe(true);
    expect(isEncodingAttentionOutcome('fully_aware')).toBe(true);
    expect(isEncodingAttentionOutcome('forced_control')).toBe(true);
    expect(isEncodingAttentionOutcome('ignored')).toBe(false);
    expect(isEncodingAttentionOutcome('queued')).toBe(false);
    expect(isEncodingAttentionOutcome('not_evaluated')).toBe(false);
  });
});
