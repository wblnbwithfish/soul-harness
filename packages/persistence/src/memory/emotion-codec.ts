/**
 * Emotion JSON codec for `memory_nodes.emotion_json` (SH-013 E2 R2).
 *
 * contracts `EmotionJson` already carries its own `schema` marker, so the
 * generic `encodeJsonColumn` (which reserves `schema`) cannot be used here.
 * Keeping the codec in its own module makes the persisted shape explicit and
 * keeps the repository free of inline JSON handling.
 */

import { EMOTION_SCHEMA_ID, isEmotionLabel } from '@soul-harness/contracts';
import type { EmotionJson } from '@soul-harness/contracts';

import { PersistenceError } from '../errors.js';

const MAX_LABELS = 4;

function invalid(column: string, rule: string): never {
  throw new PersistenceError('invalid_json_column', `emotion_json ${rule}`, {
    details: { column },
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertEmotionShape(column: string, value: unknown): asserts value is EmotionJson {
  if (!isPlainObject(value)) {
    invalid(column, 'must be a JSON object');
  }

  const keys = Object.keys(value);
  if (
    keys.length !== 3 ||
    !keys.includes('schema') ||
    !keys.includes('vector') ||
    !keys.includes('labels')
  ) {
    invalid(column, 'must contain exactly schema, vector and labels');
  }
  if (value['schema'] !== EMOTION_SCHEMA_ID) {
    invalid(column, 'has an unexpected schema id');
  }

  const vector = value['vector'];
  if (!Array.isArray(vector) || vector.length !== 3) {
    invalid(column, 'vector must contain exactly 3 numbers');
  }
  for (const entry of vector) {
    if (typeof entry !== 'number' || !Number.isFinite(entry) || entry < -1 || entry > 1) {
      invalid(column, 'vector entries must be finite numbers between -1 and 1');
    }
  }

  const labels = value['labels'];
  if (!Array.isArray(labels) || labels.length > MAX_LABELS) {
    invalid(column, 'labels must be an array of at most 4 values');
  }
  const seen = new Set<string>();
  for (const label of labels) {
    if (!isEmotionLabel(label)) {
      invalid(column, 'labels must contain only known emotion labels');
    }
    if (seen.has(label)) {
      invalid(column, 'labels must not contain duplicates');
    }
    seen.add(label);
  }
}

/** Serializes an emotion value; null stays null. */
export function encodeEmotionJson(value: EmotionJson | null): string | null {
  if (value === null) {
    return null;
  }
  assertEmotionShape('emotion_json', value);
  return JSON.stringify(value);
}

/** Parses and validates a stored emotion value; null stays null. */
export function decodeEmotionJson(column: string, text: unknown): EmotionJson | null {
  if (text === null) {
    return null;
  }
  if (typeof text !== 'string') {
    invalid(column, 'column is not text');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new PersistenceError('invalid_json_column', 'emotion_json is not valid JSON', {
      cause: error,
      details: { column },
    });
  }

  assertEmotionShape(column, parsed);
  return parsed;
}
