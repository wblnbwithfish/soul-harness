/**
 * Type-level assertions for the append response union.
 *
 * These are checked by `tsc` (the test glob is part of the typecheck project),
 * not at runtime: a `@ts-expect-error` that stops being an error fails the
 * build, so the discriminations cannot silently loosen.
 *
 * Every negative case is kept on one short line on purpose: a wrapped object
 * literal moves the excess-property error onto a different line than the
 * directive, and the assertion then silently stops guarding anything.
 */

import { describe, expect, it } from 'vitest';

import type { ArchiveAppendResponse } from '../src/archive/ipc.js';
import type {
  ArchiveRef,
  EventId,
  FactualRecordId,
  MemoryNodeId,
  PersonaId,
} from '../src/ids/types.js';
import type { FactualGateResponse } from '../src/factual/types.js';
import type {
  ActiveMemorySet,
  ContentEpoch,
  MemoryEncodeProposal,
  MemoryReadFragmentBudget,
  MemoryReadRequest,
  MemoryReadResponse,
  MemoryReadSeedMode,
  PersonaEpoch,
  RenderedMemoryView,
  StateVersion,
} from '../src/memory/types.js';

type R = ArchiveAppendResponse;
const REF = 'arc-7f3a9c21' as ArchiveRef;
const CODE = 'internal_error';

// --- legal shapes -----------------------------------------------------------

const archived: R = { result: 'archived', archiveRef: REF };
const duplicate: R = { result: 'duplicate', archiveRef: REF };
const conflict: R = { result: 'conflict' };
const failed: R = { result: 'error', errorCode: CODE };

// --- illegal shapes must not compile ---------------------------------------

// @ts-expect-error archived requires an archiveRef
const noRef: R = { result: 'archived' };

// @ts-expect-error duplicate requires an archiveRef
const noRef2: R = { result: 'duplicate' };

// @ts-expect-error conflict must not carry an archiveRef
const conflictRef: R = { result: 'conflict', archiveRef: REF };

// @ts-expect-error error requires an errorCode
const noCode: R = { result: 'error' };

// @ts-expect-error error must not carry an archiveRef
const errorRef: R = { result: 'error', errorCode: CODE, archiveRef: REF };

// @ts-expect-error archived must not carry an errorCode
const archivedCode: R = { result: 'archived', archiveRef: REF, errorCode: CODE };

// @ts-expect-error duplicate must not carry an errorCode
const duplicateCode: R = { result: 'duplicate', archiveRef: REF, errorCode: CODE };

describe('memory/factual negative types', () => {
  it('the illegal values above are type errors, not runtime values', () => {
    for (const value of [systemFieldProposal, gateWithArchive, renderedWithExtra]) {
      expect(typeof value).toBe('object');
    }
  });
});

describe('append response union', () => {
  it('runtime values keep their discriminating field', () => {
    expect(archived.result).toBe('archived');
    expect(duplicate.result).toBe('duplicate');
    expect(conflict.result).toBe('conflict');
    expect(failed.result).toBe('error');
  });

  it('the illegal constructions above are type errors, not runtime values', () => {
    const illegal = [noRef, noRef2, conflictRef, noCode, errorRef, archivedCode, duplicateCode];
    // They exist only because TS objects; at runtime they are plain objects and
    // the schema is what rejects them. Asserting they are objects documents the
    // split of responsibilities: types stop the developer, schema stops the wire.
    for (const value of illegal) {
      expect(typeof value).toBe('object');
    }
  });
});

// --- SH-013 E1: memory/factual compile-time boundaries ----------------------

const MEMORY_PERSONA = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const MEMORY_EVENT = 'evt_01JQ8Z7D9R1T3V5X7Z9A1B3DFH' as EventId;
const FACTUAL_RECORD = 'fact-7f3a9c21' as FactualRecordId;

const legalProposal: MemoryEncodeProposal = {
  personaId: MEMORY_PERSONA,
  sourceEventId: MEMORY_EVENT,
  baseVersion: 0,
  baseEpoch: 1 as ContentEpoch,
  nodes: [{ tempId: 'n1', kind: 'Experience', text: 'hello' }],
  edges: [{ tempId: 'e1', fromTempId: 'n1', toTempId: 'n1', relation: 'Episodic' }],
};

const systemFieldProposal: MemoryEncodeProposal = {
  ...legalProposal,
  // @ts-expect-error proposal nodes must not carry system-owned lifecycle
  nodes: [{ tempId: 'n1', kind: 'Experience', lifecycle: 'ACTIVE' }],
};

const legalGate: FactualGateResponse = {
  personaId: MEMORY_PERSONA,
  recordId: FACTUAL_RECORD,
  content: 'complete fact',
};

const gateWithArchive: FactualGateResponse = {
  ...legalGate,
  // @ts-expect-error gate response must not carry Archive fields
  archiveRef: 'x',
};

const legalRendered: RenderedMemoryView = {
  text: 'hello',
  sourceNodeIds: [],
  truncated: false,
  personaId: MEMORY_PERSONA,
  baseEpoch: 1 as ContentEpoch,
};

// @ts-expect-error RenderedMemoryView is closed to extra fields
const renderedWithExtra: RenderedMemoryView = { ...legalRendered, extra: true };

// @ts-expect-error ContentEpoch and StateVersion are distinct brands
const crossVersion: ContentEpoch = 0 as StateVersion;
void crossVersion;

const legalReadRequest: MemoryReadRequest = {
  personaId: MEMORY_PERSONA,
  limit: 20,
  seedNodeIds: ['mem_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as MemoryNodeId],
};
void legalReadRequest;

const readSeedMode: MemoryReadSeedMode = 'baseline';
const legalBaselineReadRequest: MemoryReadRequest = {
  personaId: MEMORY_PERSONA,
  seedMode: readSeedMode,
};
void legalBaselineReadRequest;

const badSeedModeRequest: MemoryReadRequest = {
  personaId: MEMORY_PERSONA,
  // @ts-expect-error seedMode is only explicit | baseline
  seedMode: 'auto',
};
void badSeedModeRequest;

const badSeedRequest: MemoryReadRequest = {
  personaId: MEMORY_PERSONA,
  // @ts-expect-error seedNodeIds only accepts MemoryNodeId, not PersonaId
  seedNodeIds: [MEMORY_PERSONA],
};
void badSeedRequest;

const legalActiveSet: ActiveMemorySet = {
  personaId: MEMORY_PERSONA,
  baseEpoch: 1 as PersonaEpoch,
  nodes: [],
  edges: [],
  fragments: [],
};
void legalActiveSet;

// @ts-expect-error PersonaEpoch and ContentEpoch are distinct brands
const crossEpoch: ContentEpoch = 1 as PersonaEpoch;
void crossEpoch;

const legalFragmentBudget: MemoryReadFragmentBudget = {
  maxFragments: 256,
  maxBytes: 262_144,
  returnedFragments: 0,
  returnedBytes: 0,
  truncated: false,
};
const legalReadResponse: MemoryReadResponse = {
  baseVersion: 0,
  activeSet: legalActiveSet,
  truncated: false,
  fragmentBudget: legalFragmentBudget,
};
void legalReadResponse;
