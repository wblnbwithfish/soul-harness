import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import * as pkg from '../src/index.js';
import {
  FACTUAL_RECORD_ERROR_CODES,
  FACTUAL_RECORD_ERROR_MESSAGES,
  FactualRecordError,
  isFactualRecordError,
} from '../src/index.js';
import type { FactualFixture } from './helpers/fixture.js';
import { createFixture } from './helpers/fixture.js';

const fixtures: FactualFixture[] = [];

function setup(): FactualFixture {
  const fixture = createFixture();
  fixtures.push(fixture);
  return fixture;
}

afterEach(() => {
  while (fixtures.length > 0) {
    fixtures.pop()?.close();
  }
});

describe('T13 — public surface and dependency boundaries', () => {
  it('exports exactly the public whitelist (no internal seams / randomBytes helper)', () => {
    expect(Object.keys(pkg).sort()).toStrictEqual([
      'COMPLETE_RECORD_NOTICE',
      'COMPLETE_RECORD_NOTICE_VERSION',
      'FACTUAL_RECORD_ERROR_CODES',
      'FACTUAL_RECORD_ERROR_MESSAGES',
      'FactualRecordError',
      'createEmptyKeyProvider',
      'createFactualRecordService',
      'isFactualRecordError',
    ]);
    expect('createFactualRecordServiceInternal' in pkg).toBe(false);
  });

  it('exports an empty fail-closed provider factory for assembly', () => {
    const provider = pkg.createEmptyKeyProvider();
    expect(typeof provider.injectKey).toBe('function');
    expect(typeof provider.invalidateDomain).toBe('function');
    provider.destroyAll?.();
  });

  it('declares only the approved workspace dependencies and single "." export', () => {
    const pkgJson = JSON.parse(
      readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
    ) as Record<string, unknown>;
    expect(pkgJson['name']).toBe('@soul-harness/factual-record');
    expect(Object.keys(pkgJson['dependencies'] as Record<string, string>).sort()).toStrictEqual([
      '@soul-harness/contracts',
      '@soul-harness/memory-graph',
      '@soul-harness/persistence',
    ]);
    expect(Object.keys(pkgJson['exports'] as Record<string, unknown>)).toStrictEqual(['.']);
    expect(pkgJson['sideEffects']).toBe(false);
  });

  it('uses a closed fixed error model with no cause/details leakage', () => {
    expect([...FACTUAL_RECORD_ERROR_CODES]).toStrictEqual([
      'factual_invalid_argument',
      'factual_not_found',
      'factual_write_denied',
      'factual_gate_denied',
      'factual_mode_transition_invalid',
      'factual_mode_conflict',
      'factual_notice_ack_required',
      'factual_id_collision',
      'factual_storage_failed',
      'factual_key_unavailable',
    ]);
    expect(Object.keys(FACTUAL_RECORD_ERROR_MESSAGES).sort()).toStrictEqual(
      [...FACTUAL_RECORD_ERROR_CODES].sort(),
    );
    for (const code of FACTUAL_RECORD_ERROR_CODES) {
      const error = new FactualRecordError(code);
      expect(error.name).toBe('FactualRecordError');
      expect(error.code).toBe(code);
      expect(error.message).toBe(FACTUAL_RECORD_ERROR_MESSAGES[code]);
      expect((error as { cause?: unknown }).cause).toBeUndefined();
      expect(isFactualRecordError(error)).toBe(true);
      expect(isFactualRecordError(new Error('x'))).toBe(false);
    }
  });

  it('works only against the expected tables: no archive tables, no memory_fts tables', () => {
    const fixture = setup();
    const db = new DatabaseSync(fixture.dbFile);
    try {
      const tables = (
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
          name: string;
        }>
      ).map((row) => row.name);
      expect(tables).toContain('factual_records');
      expect(tables).toContain('factual_gate_audits');
      expect(tables).toContain('persona_security_mode_audits');
      expect(tables.some((name) => /archive/i.test(name))).toBe(false);
      expect(tables.some((name) => /memory_fts/i.test(name))).toBe(false);
    } finally {
      db.close();
    }
  });
});
