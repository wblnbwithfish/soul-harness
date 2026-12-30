import { inspect } from 'node:util';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withRead } from '@soul-harness/persistence';

import {
  LEXICAL_INDEX_DEFAULT_BUDGET,
  LEXICAL_INDEX_MAX_LIMIT,
  isMemoryGraphError,
  openLexicalIndexSession,
} from '../src/index.js';
import type { MemoryGraphError } from '../src/index.js';
import {
  FRAG_1,
  FRAG_2,
  FRAG_3,
  KEY_1,
  KEY_2,
  KEY_3,
  NODE_1,
  NODE_2,
  PERSONA_A,
  baseNodeInput,
  createFixture,
} from './helpers/fixture.js';
import type { Fixture } from './helpers/fixture.js';

let fx: Fixture;

beforeEach(() => {
  fx = createFixture();
  fx.service.createNode(baseNodeInput({ id: NODE_1 }));
  fx.service.createNode(baseNodeInput({ id: NODE_2 }));
  fx.service.createFragment({
    id: FRAG_1,
    personaId: PERSONA_A,
    nodeId: NODE_1,
    ordinal: 0,
    content: { text: 'Alpha beta beta CANARYINDEXWORD', keyPointer: KEY_1 },
  });
  fx.service.createFragment({
    id: FRAG_2,
    personaId: PERSONA_A,
    nodeId: NODE_1,
    ordinal: 1,
    content: { text: 'beta Gamma', keyPointer: KEY_2 },
  });
  fx.service.createFragment({
    id: FRAG_3,
    personaId: PERSONA_A,
    nodeId: NODE_2,
    ordinal: 0,
    content: { text: 'delta Epsilon', keyPointer: KEY_3 },
  });
});

afterEach(() => {
  fx.close();
});

function errorOf(run: () => unknown): MemoryGraphError {
  try {
    run();
  } catch (error) {
    expect(isMemoryGraphError(error)).toBe(true);
    return error as MemoryGraphError;
  }
  throw new Error('expected the call to throw');
}

describe('temporary lexical index session (Plan A)', () => {
  it('searches decrypted fragments and returns ids/scores without text', () => {
    const session = openLexicalIndexSession(fx.service, { personaId: PERSONA_A });
    expect(session.closed).toBe(false);

    const alpha = session.search('alpha');
    expect(alpha.length).toBe(1);
    expect(alpha[0]?.fragmentId).toBe(FRAG_1);
    expect(alpha[0]?.nodeId).toBe(NODE_1);
    expect(alpha[0]?.ordinal).toBe(0);
    expect(alpha[0]?.score).toBe(1);
    expect(Object.keys(alpha[0] ?? {}).sort()).toEqual([
      'fragmentId',
      'nodeId',
      'ordinal',
      'score',
    ]);
    expect(JSON.stringify(alpha)).not.toContain('Alpha');
    expect(JSON.stringify(alpha)).not.toContain('CANARYINDEXWORD');

    // Case-insensitive and scored: beta appears twice in FRAG_1, once in FRAG_2.
    const beta = session.search('BETA');
    expect(beta.map((hit) => hit.fragmentId)).toEqual([FRAG_1, FRAG_2]);
    expect(beta[0]?.score).toBe(2);
    expect(beta[1]?.score).toBe(1);

    // AND semantics.
    expect(session.search('beta gamma').map((hit) => hit.fragmentId)).toEqual([FRAG_2]);
    expect(session.search('alpha gamma')).toEqual([]);
    expect(session.search('')).toEqual([]);
    expect(session.search('   ... !! ')).toEqual([]);
    expect(session.search('CANARYINDEXWORD').map((hit) => hit.fragmentId)).toEqual([FRAG_1]);
    expect(session.search('beta', { limit: 1 }).map((hit) => hit.fragmentId)).toEqual([FRAG_1]);
    expect(session.search('b').map((hit) => hit.fragmentId)).toEqual([]);

    session.close();
  });

  it('rejects queries after close and clears its internal index', () => {
    const session = openLexicalIndexSession(fx.service, { personaId: PERSONA_A });
    expect(session.search('alpha').length).toBe(1);
    session.close();
    session.close(); // idempotent
    expect(session.closed).toBe(true);
    expect(errorOf(() => session.search('alpha')).code).toBe('memory_index_session_closed');
    expect(JSON.stringify(session)).not.toContain('CANARYINDEXWORD');
    expect(inspect(session, { showHidden: false })).not.toContain('CANARYINDEXWORD');
    expect(Object.keys(session)).toEqual([]);
  });

  it('enforces node, fragment, character and query-term budgets', () => {
    expect(
      errorOf(() =>
        openLexicalIndexSession(fx.service, { personaId: PERSONA_A, budget: { maxNodes: 1 } }),
      ).code,
    ).toBe('memory_index_budget_exceeded');
    expect(
      errorOf(() =>
        openLexicalIndexSession(fx.service, { personaId: PERSONA_A, budget: { maxFragments: 2 } }),
      ).code,
    ).toBe('memory_index_budget_exceeded');
    expect(
      errorOf(() =>
        openLexicalIndexSession(fx.service, { personaId: PERSONA_A, budget: { maxTotalChars: 5 } }),
      ).code,
    ).toBe('memory_index_budget_exceeded');
    const session = openLexicalIndexSession(fx.service, {
      personaId: PERSONA_A,
      budget: { maxQueryTerms: 1 },
    });
    expect(errorOf(() => session.search('alpha beta')).code).toBe('memory_index_query_too_large');
    session.close();
    expect(LEXICAL_INDEX_DEFAULT_BUDGET.maxNodes).toBe(500);
    expect(LEXICAL_INDEX_DEFAULT_BUDGET.maxFragments).toBe(5_000);
  });

  it('validates budget, query, limit and constructor inputs', () => {
    expect(
      errorOf(() =>
        openLexicalIndexSession(fx.service, { personaId: PERSONA_A, budget: { maxNodes: 0 } }),
      ).code,
    ).toBe('memory_invalid_argument');
    expect(
      errorOf(() => openLexicalIndexSession(fx.service, { personaId: 'bad' as typeof PERSONA_A }))
        .code,
    ).toBe('memory_invalid_argument');
    expect(
      errorOf(() => openLexicalIndexSession(null as never, { personaId: PERSONA_A })).code,
    ).toBe('memory_invalid_argument');
    expect(errorOf(() => openLexicalIndexSession(fx.service, null as never)).code).toBe(
      'memory_invalid_argument',
    );
    const session = openLexicalIndexSession(fx.service, { personaId: PERSONA_A });
    expect(errorOf(() => session.search(1 as unknown as string)).code).toBe(
      'memory_invalid_argument',
    );
    expect(errorOf(() => session.search('alpha', { limit: 0 })).code).toBe(
      'memory_invalid_argument',
    );
    expect(
      errorOf(() => session.search('alpha', { limit: LEXICAL_INDEX_MAX_LIMIT + 1 })).code,
    ).toBe('memory_invalid_argument');
    expect(session.search('alpha', { limit: LEXICAL_INDEX_MAX_LIMIT }).length).toBe(1);
    session.close();
  });

  it('decrypts through the key provider: invalidating a key breaks session build', () => {
    fx.keyProvider.invalidate({
      personaId: PERSONA_A,
      domain: 'subjective',
      keyPointer: KEY_2,
    });
    expect(errorOf(() => openLexicalIndexSession(fx.service, { personaId: PERSONA_A })).code).toBe(
      'memory_key_invalidated',
    );
  });

  it('creates no FTS/virtual tables and no new migration', () => {
    const session = openLexicalIndexSession(fx.service, { personaId: PERSONA_A });
    expect(session.search('alpha').length).toBe(1);
    session.close();

    const tables = withRead(fx.store, (tx) =>
      tx.prepare("SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'view')").all(),
    ) as { name: string; sql: string | null }[];
    const fts = tables.filter(
      (row) =>
        row.name.startsWith('memory_fts') ||
        (row.sql ?? '').toUpperCase().includes('VIRTUAL TABLE'),
    );
    expect(fts).toEqual([]);
    expect(tables.some((row) => row.name.startsWith('memory_fts'))).toBe(false);

    const versions = withRead(fx.store, (tx) =>
      tx.prepare('SELECT version FROM schema_migrations ORDER BY version ASC').all(),
    ) as { version: number }[];
    expect(versions.map((row) => row.version)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17,
    ]);
  });
});
