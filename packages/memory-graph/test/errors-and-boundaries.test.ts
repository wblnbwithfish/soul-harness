import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StateVersion } from '@soul-harness/contracts';
import { withWrite } from '@soul-harness/persistence';

import * as api from '../src/index.js';
import {
  EphemeralText,
  MEMORY_GRAPH_ERROR_CODES,
  MEMORY_GRAPH_ERROR_MESSAGES,
  MemoryGraphError,
  createMemoryGraphService,
  isMemoryGraphError,
  openLexicalIndexSession,
} from '../src/index.js';
import {
  FRAG_1,
  FRAG_2,
  KEY_1,
  KEY_2,
  KEY_3,
  NODE_1,
  PERSONA_A,
  baseNodeInput,
  createFixture,
} from './helpers/fixture.js';
import type { Fixture } from './helpers/fixture.js';

const SRC_DIR = fileURLToPath(new URL('../src/', import.meta.url));
const CANARY = 'CANARY_ERROR_5c1e9a7f';

let fx: Fixture;

beforeEach(() => {
  fx = createFixture();
});

afterEach(() => {
  vi.restoreAllMocks();
  fx.close();
});

function listTypeScript(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      out.push(...listTypeScript(path));
    } else if (name.endsWith('.ts')) {
      out.push(path);
    }
  }
  return out;
}

function captureError(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected the call to throw');
}

describe('package surface and boundary', () => {
  it('exports no internal helpers, repositories, plaintext cache or Archive surface', () => {
    const exported = new Set(Object.keys(api));
    expect(exported.has('createMemoryGraphService')).toBe(true);
    expect(exported.has('createMemoryKeyProvider')).toBe(true);
    expect(exported.has('EphemeralText')).toBe(true);
    expect(exported.has('openLexicalIndexSession')).toBe(true);
    expect(exported.has('encrypt')).toBe(true);
    expect(exported.has('decrypt')).toBe(true);

    for (const forbidden of [
      'serviceInternals',
      'tokenize',
      'createMemoryNodeRepository',
      'createMemoryEdgeRepository',
      'createMemoryFragmentRepository',
      'createRepositories',
      'openStore',
      'databaseOf',
      'isKeyPointerFor',
      'createMemoryKeyStore',
      'plaintextCache',
    ]) {
      expect(exported.has(forbidden)).toBe(false);
    }
    for (const name of exported) {
      expect(name.toLowerCase()).not.toContain('archive');
      if (name.toLowerCase().includes('cache')) {
        // SH-013 E6 DP3-A deliberately ships only this volatile, non-persistent cache surface.
        expect(name).toBe('createVolatileVectorIndexCache');
      }
    }
    expect((api.MEMORY_KEY_DOMAINS as readonly string[]).includes('archive')).toBe(false);
    expect(exported.has('openVectorIndexSession')).toBe(true);
  });

  it('publishes only the root entry point and only workspace dependencies', () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as {
      exports: Record<string, unknown>;
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(Object.keys(manifest.exports)).toEqual(['.']);
    expect(Object.keys(manifest.dependencies).sort()).toEqual([
      '@soul-harness/contracts',
      '@soul-harness/persistence',
    ]);
    expect(Object.keys(manifest.devDependencies)).toEqual(['@types/node']);

    const require = createRequire(import.meta.url);
    expect(() => require.resolve('@soul-harness/memory-graph/src/index.ts')).toThrow();
    expect(() => require.resolve('@soul-harness/memory-graph/src/crypto/aead.js')).toThrow();
  });

  it('never reads files, environment or logs from src and imports only allowed modules', () => {
    const files = listTypeScript(SRC_DIR);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      for (const forbidden of [
        'process.env',
        'node:fs',
        'node:sqlite',
        'node:http',
        'node:net',
        'node:child_process',
        'console.',
        "from 'fs'",
        'readFileSync',
        'writeFileSync',
      ]) {
        expect(source.includes(forbidden), `${file} contains ${forbidden}`).toBe(false);
      }
      const withoutComments = source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/\/\/.*$/gmu, '');
      for (const match of withoutComments.matchAll(/\bfrom\s+['"]([^'"]+)['"]/gu)) {
        const specifier = match[1] ?? '';
        const allowed =
          specifier.startsWith('.') ||
          specifier === 'node:crypto' ||
          specifier === '@soul-harness/contracts' ||
          specifier === '@soul-harness/persistence';
        expect(allowed, `${file} imports ${specifier}`).toBe(true);
      }
    }
  });
});

describe('error model', () => {
  it('gives every code a fixed, content-free message', () => {
    expect(MEMORY_GRAPH_ERROR_CODES.length).toBe(17);
    for (const code of MEMORY_GRAPH_ERROR_CODES) {
      const error = new MemoryGraphError(code, { details: { field: 'x' } });
      expect(error.name).toBe('MemoryGraphError');
      expect(error.code).toBe(code);
      expect(error.message).toBe(MEMORY_GRAPH_ERROR_MESSAGES[code]);
      expect(error.cause).toBeUndefined();
      expect(isMemoryGraphError(error)).toBe(true);
      expect(isMemoryGraphError(new Error('nope'))).toBe(false);
      expect(isMemoryGraphError(null)).toBe(false);
    }
  });

  it('keeps the canary out of every failure path and emits nothing to console', () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    fx.service.createNode(
      baseNodeInput({ id: NODE_1, payload: { text: CANARY, keyPointer: KEY_1 } }),
    );
    fx.service.createFragment({
      id: FRAG_1,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 0,
      content: { text: CANARY, keyPointer: KEY_2 },
    });
    fx.service.createFragment({
      id: FRAG_2,
      personaId: PERSONA_A,
      nodeId: NODE_1,
      ordinal: 1,
      content: { text: 'other', keyPointer: KEY_3 },
    });

    // Tamper a ciphertext byte directly so decryption fails with the canary inside.
    const row = fx.repos.memoryNodes.getById(PERSONA_A, NODE_1);
    const tampered = Buffer.from(row?.payloadEnc ?? new Uint8Array());
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0xff;
    withWrite(fx.store, (tx) => {
      tx.prepare('UPDATE memory_nodes SET payload_enc = ? WHERE id = ?').run(tampered, NODE_1);
    });

    const failures: (() => unknown)[] = [
      () => fx.service.createNode(baseNodeInput({ id: NODE_1, sourceGroup: `${CANARY}!` })),
      () => fx.service.createNode(baseNodeInput({ id: NODE_1, kind: `${CANARY} bad` })),
      () =>
        fx.service.createNode(
          baseNodeInput({
            id: NODE_1,
            payload: { text: CANARY, keyPointer: 'factual:key-00000001' },
          }),
        ),
      () =>
        fx.service.createNode(
          baseNodeInput({
            id: NODE_1,
            payload: { text: CANARY, keyPointer: 'subjective:key-missing01' },
          }),
        ),
      () => fx.service.getNode(PERSONA_A, NODE_1),
      () =>
        fx.service.updateNode({
          personaId: PERSONA_A,
          id: NODE_1,
          expectedStateVersion: 0 as StateVersion,
          changes: { sourceGroup: `${CANARY}!` },
        }),
      () => openLexicalIndexSession(fx.service, { personaId: PERSONA_A, budget: { maxNodes: 0 } }),
    ];

    const errors = failures.map((run) => captureError(run));
    for (const error of errors) {
      expect(isMemoryGraphError(error)).toBe(true);
      const memoryError = error as MemoryGraphError;
      expect(memoryError.message).toBe(MEMORY_GRAPH_ERROR_MESSAGES[memoryError.code]);
      expect(memoryError.message).not.toContain(CANARY);
      expect(JSON.stringify(memoryError)).not.toContain(CANARY);
      expect(String(memoryError)).not.toContain(CANARY);
      expect(memoryError.cause).toBeUndefined();
    }
    expect(errors.map((error) => (error as MemoryGraphError).code)).toContain(
      'memory_decrypt_failed',
    );
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it('maps closed-store storage failures to memory_storage_failed without raw details', () => {
    fx.store.close();
    const error = captureError(() => fx.service.listNodes({ personaId: PERSONA_A }));
    expect(isMemoryGraphError(error)).toBe(true);
    expect((error as MemoryGraphError).code).toBe('memory_storage_failed');
    expect(error.message).toBe(MEMORY_GRAPH_ERROR_MESSAGES.memory_storage_failed);
    expect(error.cause).toBeUndefined();
    expect(JSON.stringify(error)).not.toContain('closed');
  });

  it('EphemeralText rejects non-string/non-bytes input without echoing it', () => {
    const error = captureError(() => new EphemeralText(123 as unknown as string));
    expect(isMemoryGraphError(error)).toBe(true);
    expect((error as MemoryGraphError).code).toBe('memory_invalid_argument');
    expect(error.message).not.toContain('123');
  });

  it('service is not constructed with foreign values', () => {
    expect(captureError(() => createMemoryGraphService(undefined as never))).toBeInstanceOf(
      MemoryGraphError,
    );
  });
});
