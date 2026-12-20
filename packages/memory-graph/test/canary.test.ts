import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  FRAG_1,
  KEY_1,
  KEY_2,
  NODE_1,
  PERSONA_A,
  baseNodeInput,
  createFixture,
} from './helpers/fixture.js';
import type { Fixture } from './helpers/fixture.js';

const CANARY = 'SH013_E3_CANARY_9f3a7c1e5b2d_明文标记_7f2e4a';
const CANARY_BYTES = Buffer.from(CANARY, 'utf8');

interface CanaryScan {
  readonly files: readonly string[];
  readonly hits: number;
  readonly perFile: Readonly<Record<string, number>>;
}

function countOccurrences(haystack: Buffer, needle: Buffer): number {
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + 1);
  }
  return count;
}

function scanDirectory(dir: string, marker: Buffer): CanaryScan {
  const files = readdirSync(dir).sort();
  const perFile: Record<string, number> = {};
  let hits = 0;
  for (const name of files) {
    const content = readFileSync(join(dir, name));
    const count = countOccurrences(content, marker);
    perFile[name] = count;
    hits += count;
  }
  return { files, hits, perFile };
}

let fx: Fixture;

beforeEach(() => {
  fx = createFixture();
});

afterEach(() => {
  fx.close();
});

describe('ciphertext-at-rest canary', () => {
  it('writes no plaintext canary to database files, WAL, BLOB columns or error messages', () => {
    fx.service.createNode(
      baseNodeInput({
        id: NODE_1,
        sourceGroup: 'opaque-group-1',
        payload: { text: `node body ${CANARY} tail`, keyPointer: KEY_1 },
      }),
    );
    fx.service.createFragment({
      id: FRAG_1,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 0,
      content: { text: `fragment body ${CANARY} tail`, keyPointer: KEY_2 },
    });

    // Direct row inspection: ciphertext columns do not contain the marker bytes.
    const nodeRow = fx.repos.memoryNodes.getById(PERSONA_A, NODE_1);
    const fragmentRow = fx.repos.memoryFragments.getById(PERSONA_A, FRAG_1);
    expect(nodeRow?.payloadEnc).not.toBeNull();
    expect(fragmentRow?.contentEnc).not.toBeNull();
    expect(
      countOccurrences(Buffer.from(nodeRow?.payloadEnc ?? new Uint8Array()), CANARY_BYTES),
    ).toBe(0);
    expect(
      countOccurrences(Buffer.from(fragmentRow?.contentEnc ?? new Uint8Array()), CANARY_BYTES),
    ).toBe(0);
    expect(JSON.stringify(nodeRow?.sourceGroup)).not.toContain(CANARY);
    expect(nodeRow?.sourceGroup).toBe('opaque-group-1');

    // Scan all SQLite files while the store is open (WAL still present if any).
    const beforeClose = scanDirectory(fx.dir, CANARY_BYTES);
    expect(beforeClose.hits).toBe(0);
    expect(beforeClose.files.length).toBeGreaterThan(0);

    // Read path decrypts correctly, so a zero-hit scan is not caused by data loss.
    expect(fx.service.getNode(PERSONA_A, NODE_1)?.payload?.take()).toContain(CANARY);
    expect(fx.service.getFragment(PERSONA_A, FRAG_1)?.text?.take()).toContain(CANARY);

    // Error path with a canary-shaped input must not echo content.
    const invalidGroup = (() => {
      try {
        fx.service.createNode(baseNodeInput({ id: NODE_1, sourceGroup: `${CANARY}!` }));
      } catch (error) {
        return error as Error;
      }
      throw new Error('expected invalid group error');
    })();
    expect(invalidGroup.message).not.toContain(CANARY);
    expect(JSON.stringify(invalidGroup)).not.toContain(CANARY);

    // Decrypt failure does not leak the marker either.
    fx.keyProvider.invalidate({
      personaId: PERSONA_A,
      domain: 'subjective',
      keyPointer: KEY_1,
    });
    const keyError = (() => {
      try {
        fx.service.getNode(PERSONA_A, NODE_1);
      } catch (error) {
        return error as Error;
      }
      throw new Error('expected invalidated key error');
    })();
    expect(keyError.message).not.toContain(CANARY);
    expect(JSON.stringify(keyError)).not.toContain(CANARY);

    // Close forces a checkpoint: scan the final on-disk files again.
    fx.store.close();
    const afterClose = scanDirectory(fx.dir, CANARY_BYTES);
    expect(afterClose.hits).toBe(0);
    expect(afterClose.files.length).toBeGreaterThan(0);
  });
});
