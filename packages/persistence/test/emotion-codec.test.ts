import { describe, expect, it } from 'vitest';

import { PersistenceError } from '../src/errors.js';
import { decodeEmotionJson, encodeEmotionJson } from '../src/memory/emotion-codec.js';
import type { EmotionJson } from '@soul-harness/contracts';

const VALID: EmotionJson = {
  schema: 'soul.memory.emotion.v1',
  vector: [0.25, -0.5, 1],
  labels: ['positive', 'mixed'],
};

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof PersistenceError ? error.code : 'unexpected';
  }
  return undefined;
}

describe('emotion-codec (Owner R2)', () => {
  it('encodes a valid EmotionJson and preserves its schema marker', () => {
    const encoded = encodeEmotionJson(VALID);
    expect(encoded).not.toBeNull();
    const parsed = JSON.parse(encoded as string) as Record<string, unknown>;
    expect(parsed['schema']).toBe('soul.memory.emotion.v1');
    expect(parsed['vector']).toStrictEqual([0.25, -0.5, 1]);
    expect(parsed['labels']).toStrictEqual(['positive', 'mixed']);
  });

  it('round-trips through decodeEmotionJson', () => {
    const encoded = encodeEmotionJson(VALID);
    expect(decodeEmotionJson('emotion_json', encoded)).toStrictEqual(VALID);
  });

  it('keeps null as null in both directions', () => {
    expect(encodeEmotionJson(null)).toBeNull();
    expect(decodeEmotionJson('emotion_json', null)).toBeNull();
  });

  it('rejects a payload with a wrong schema id', () => {
    const bad = { ...VALID, schema: 'soul.memory.emotion.v0' } as unknown as EmotionJson;
    expect(codeOf(() => encodeEmotionJson(bad))).toBe('invalid_json_column');
  });

  it('rejects unknown keys', () => {
    const bad = { ...VALID, extra: true } as unknown as EmotionJson;
    expect(codeOf(() => encodeEmotionJson(bad))).toBe('invalid_json_column');
  });

  it('rejects malformed vectors', () => {
    expect(
      codeOf(() => encodeEmotionJson({ ...VALID, vector: [0, 0] } as unknown as EmotionJson)),
    ).toBe('invalid_json_column');
    expect(
      codeOf(() => encodeEmotionJson({ ...VALID, vector: [0, 0, 2] } as unknown as EmotionJson)),
    ).toBe('invalid_json_column');
    expect(
      codeOf(() =>
        encodeEmotionJson({ ...VALID, vector: [0, 0, Number.NaN] } as unknown as EmotionJson),
      ),
    ).toBe('invalid_json_column');
  });

  it('rejects unknown or duplicate labels', () => {
    expect(
      codeOf(() => encodeEmotionJson({ ...VALID, labels: ['angry'] } as unknown as EmotionJson)),
    ).toBe('invalid_json_column');
    expect(
      codeOf(() =>
        encodeEmotionJson({ ...VALID, labels: ['positive', 'positive'] } as unknown as EmotionJson),
      ),
    ).toBe('invalid_json_column');
  });

  it('rejects malformed JSON and bad schema markers on decode', () => {
    expect(codeOf(() => decodeEmotionJson('emotion_json', '{not json'))).toBe(
      'invalid_json_column',
    );
    expect(
      codeOf(() =>
        decodeEmotionJson(
          'emotion_json',
          JSON.stringify({ schema: 'wrong', vector: [0, 0, 0], labels: [] }),
        ),
      ),
    ).toBe('invalid_json_column');
    expect(codeOf(() => decodeEmotionJson('emotion_json', 42))).toBe('invalid_json_column');
  });
});
