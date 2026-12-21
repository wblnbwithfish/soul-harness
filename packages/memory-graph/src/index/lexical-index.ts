/**
 * Temporary lexical index session (SH-013 E3 D5, plan §5.1, Plan A).
 *
 * Built in process memory from decrypted fragments, discarded on close. It
 * never creates a table, never writes to SQLite/WAL, and never retains
 * plaintext: only token postings and hit metadata live in the session. Queries
 * return ids/ordinal/score, never text.
 */

import { MAX_LIST_LIMIT } from '@soul-harness/persistence';
import type { MemoryFragmentId, MemoryNodeId, PersonaId } from '@soul-harness/contracts';

import { MemoryGraphError } from '../errors.js';
import { serviceInternals } from '../service/memory-graph-service.js';
import type { MemoryGraphService } from '../service/memory-graph-service.js';
import {
  assertMemoryNodeId,
  assertPersonaId,
  assertPlainObject,
  assertPositiveInt,
  invalidArgument,
} from '../service/validators.js';

export interface LexicalIndexBudget {
  readonly maxNodes?: number;
  readonly maxFragments?: number;
  readonly maxTotalChars?: number;
  readonly maxQueryTerms?: number;
}

export interface LexicalIndexHit {
  readonly fragmentId: MemoryFragmentId;
  readonly nodeId: MemoryNodeId;
  readonly ordinal: number;
  readonly score: number;
}

export interface LexicalIndexSession {
  readonly closed: boolean;
  search(query: string, options?: { readonly limit?: number }): readonly LexicalIndexHit[];
  close(): void;
}

export interface OpenLexicalIndexInput {
  readonly personaId: PersonaId;
  readonly budget?: LexicalIndexBudget;
}

export const LEXICAL_INDEX_DEFAULT_BUDGET = {
  maxNodes: 500,
  maxFragments: 5_000,
  maxTotalChars: 2_000_000,
  maxQueryTerms: 32,
} as const;

export const LEXICAL_INDEX_DEFAULT_LIMIT = 20;
export const LEXICAL_INDEX_MAX_LIMIT = 100;

interface ResolvedBudget {
  readonly maxNodes: number;
  readonly maxFragments: number;
  readonly maxTotalChars: number;
  readonly maxQueryTerms: number;
}

interface FragmentMeta {
  readonly nodeId: MemoryNodeId;
  readonly ordinal: number;
}

function readBudgetValue(value: unknown, field: string, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  assertPositiveInt(value, field);
  return value;
}

function resolveBudget(budget: LexicalIndexBudget | undefined): ResolvedBudget {
  if (budget === undefined) {
    return { ...LEXICAL_INDEX_DEFAULT_BUDGET };
  }
  assertPlainObject(budget, 'budget');
  const raw = budget as Record<string, unknown>;
  return {
    maxNodes: readBudgetValue(
      raw['maxNodes'],
      'budget.maxNodes',
      LEXICAL_INDEX_DEFAULT_BUDGET.maxNodes,
    ),
    maxFragments: readBudgetValue(
      raw['maxFragments'],
      'budget.maxFragments',
      LEXICAL_INDEX_DEFAULT_BUDGET.maxFragments,
    ),
    maxTotalChars: readBudgetValue(
      raw['maxTotalChars'],
      'budget.maxTotalChars',
      LEXICAL_INDEX_DEFAULT_BUDGET.maxTotalChars,
    ),
    maxQueryTerms: readBudgetValue(
      raw['maxQueryTerms'],
      'budget.maxQueryTerms',
      LEXICAL_INDEX_DEFAULT_BUDGET.maxQueryTerms,
    ),
  };
}

const TOKEN_RE = /[\p{L}\p{N}]+/gu;

/** NFKC + lower-case; contiguous letter/digit runs. No third-party tokenizer. */
function tokenize(text: string): string[] {
  const normalized = text.normalize('NFKC').toLowerCase();
  const matches = normalized.match(TOKEN_RE);
  return matches ?? [];
}

function countTerms(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const term of tokenize(text)) {
    counts.set(term, (counts.get(term) ?? 0) + 1);
  }
  return counts;
}

class LexicalIndexSessionImpl implements LexicalIndexSession {
  #closed = false;
  readonly #postings: Map<string, Map<MemoryFragmentId, number>>;
  readonly #meta: Map<MemoryFragmentId, FragmentMeta>;
  readonly #maxQueryTerms: number;

  constructor(
    postings: Map<string, Map<MemoryFragmentId, number>>,
    meta: Map<MemoryFragmentId, FragmentMeta>,
    maxQueryTerms: number,
  ) {
    this.#postings = postings;
    this.#meta = meta;
    this.#maxQueryTerms = maxQueryTerms;
  }

  get closed(): boolean {
    return this.#closed;
  }

  search(query: string, options?: { readonly limit?: number }): readonly LexicalIndexHit[] {
    if (this.#closed) {
      throw new MemoryGraphError('memory_index_session_closed');
    }
    if (typeof query !== 'string') {
      invalidArgument('query');
    }
    let limit = LEXICAL_INDEX_DEFAULT_LIMIT;
    if (options !== undefined) {
      assertPlainObject(options, 'options');
      if (options.limit !== undefined) {
        assertPositiveInt(options.limit, 'limit');
        if (options.limit > LEXICAL_INDEX_MAX_LIMIT) {
          invalidArgument('limit');
        }
        limit = options.limit;
      }
    }

    const terms = [...new Set(tokenize(query))];
    if (terms.length === 0) {
      return [];
    }
    if (terms.length > this.#maxQueryTerms) {
      throw new MemoryGraphError('memory_index_query_too_large', {
        details: { field: 'query' },
      });
    }

    const lists: Map<MemoryFragmentId, number>[] = [];
    for (const term of terms) {
      const postings = this.#postings.get(term);
      if (postings === undefined) {
        return [];
      }
      lists.push(postings);
    }

    const [first, ...rest] = lists;
    if (first === undefined) {
      return [];
    }
    const hits: LexicalIndexHit[] = [];
    for (const [fragmentId, firstCount] of first) {
      let score = firstCount;
      let matched = true;
      for (const postings of rest) {
        const count = postings.get(fragmentId);
        if (count === undefined) {
          matched = false;
          break;
        }
        score += count;
      }
      if (!matched) {
        continue;
      }
      const meta = this.#meta.get(fragmentId);
      if (meta === undefined) {
        continue;
      }
      hits.push({
        fragmentId,
        nodeId: meta.nodeId,
        ordinal: meta.ordinal,
        score,
      });
    }
    hits.sort((left, right) => {
      if (right.score !== left.score) {
        return right.score - left.score;
      }
      if (left.fragmentId < right.fragmentId) return -1;
      if (left.fragmentId > right.fragmentId) return 1;
      return 0;
    });
    return hits.slice(0, limit);
  }

  close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#postings.clear();
    this.#meta.clear();
  }
}

export function openLexicalIndexSession(
  service: MemoryGraphService,
  input: OpenLexicalIndexInput,
): LexicalIndexSession {
  if (typeof service !== 'object' || service === null) {
    invalidArgument('service');
  }
  assertPlainObject(input, 'input');
  assertPersonaId(input.personaId);
  const budget = resolveBudget(input.budget);
  const personaId = input.personaId;
  const internals = serviceInternals(service);

  const postings = new Map<string, Map<MemoryFragmentId, number>>();
  const meta = new Map<MemoryFragmentId, FragmentMeta>();

  let afterId: MemoryNodeId | undefined;
  let nodeCount = 0;
  let fragmentCount = 0;
  let totalChars = 0;

  try {
    for (;;) {
      const nodes = service.listNodes({
        personaId,
        limit: MAX_LIST_LIMIT,
        ...(afterId === undefined ? {} : { afterId }),
      });
      if (nodes.length === 0) {
        break;
      }
      for (const node of nodes) {
        nodeCount += 1;
        if (nodeCount > budget.maxNodes) {
          throw new MemoryGraphError('memory_index_budget_exceeded', {
            details: { budget: 'maxNodes' },
          });
        }
        const rows = internals.listFragmentRows(personaId, node.nodeId, MAX_LIST_LIMIT);
        for (const row of rows) {
          if (row.contentEnc === null && row.keyId === null) {
            continue;
          }
          fragmentCount += 1;
          if (fragmentCount > budget.maxFragments) {
            throw new MemoryGraphError('memory_index_budget_exceeded', {
              details: { budget: 'maxFragments' },
            });
          }
          const handle = internals.decryptFragmentRow(personaId, row);
          if (handle === null) {
            continue;
          }
          let text: string;
          try {
            text = handle.take();
          } finally {
            handle.dispose();
          }
          totalChars += text.length;
          if (totalChars > budget.maxTotalChars) {
            throw new MemoryGraphError('memory_index_budget_exceeded', {
              details: { budget: 'maxTotalChars' },
            });
          }
          const counts = countTerms(text);
          for (const [term, count] of counts) {
            let list = postings.get(term);
            if (list === undefined) {
              list = new Map<MemoryFragmentId, number>();
              postings.set(term, list);
            }
            list.set(row.id, count);
          }
          meta.set(row.id, { nodeId: row.nodeId, ordinal: row.ordinal });
        }
      }
      const last = nodes[nodes.length - 1];
      if (last === undefined || nodes.length < MAX_LIST_LIMIT) {
        break;
      }
      afterId = last.nodeId;
      assertMemoryNodeId(afterId, 'afterId');
    }
  } catch (error) {
    postings.clear();
    meta.clear();
    throw error;
  }

  return new LexicalIndexSessionImpl(postings, meta, budget.maxQueryTerms);
}
