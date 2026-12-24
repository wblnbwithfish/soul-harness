/**
 * SH-013 E5 memory encode submitter (D1, DP1=A).
 *
 * Everything expensive or secret happens outside the write transaction:
 * strict ajv validation, registry/structural/byte checks, persona/event/TTL
 * guards, idempotency pre-check, id allocation, key generation, AEAD
 * encryption, and waiter bookkeeping. The single short persistence transaction
 * re-checks the guards and inserts nodes/fragments/edges atomically.
 *
 * Owner decisions implemented here:
 *   S1 = P-B  one additive batch write entry in persistence
 *   S3 = O-A  post-commit in-process callback/metadata log; no durable Outbox
 *   S4 = K-A  per-fragment random 32-byte key injected into the in-memory
 *             KeyProvider; restart cannot decrypt (E7 owns key persistence)
 *   S5        derived index refresh is an explicit no-op (no plaintext index)
 *   DP3 = A   logical idempotency key (persona_id, source_event_id), no index,
 *             no content hash/fingerprint
 *   DP6       fragment 8 KiB / batch 32 KiB UTF-8, checked before encryption
 *   DP7       baseVersion === persona.version && baseEpoch === persona.epoch
 *             before and inside the transaction; persona must be RUNNING
 *
 * No plaintext is logged, returned in errors, or placed in task payloads.
 */

import { randomBytes as cryptoRandomBytes, randomUUID } from 'node:crypto';

import {
  MEMORY_KIND_SEEDS,
  MEMORY_RELATION_SEEDS,
  isPersonaId,
  isRegisteredMemoryKind,
  isRegisteredMemoryRelation,
} from '@soul-harness/contracts';
import type {
  ContentEpoch,
  EventId,
  MemoryEdgeId,
  MemoryEncodeProposal,
  MemoryFragmentId,
  MemoryKind,
  MemoryNodeId,
  MemoryRelation,
  PersonaId,
  StateVersion,
} from '@soul-harness/contracts';
import { AEAD_KEY_BYTES, encrypt, type KeyProvider } from '@soul-harness/memory-graph';
import {
  createRepositories,
  isPersistenceError,
  type InsertMemoryEdgeInput,
  type InsertMemoryFragmentInput,
  type InsertMemoryNodeInput,
  type KeyPointer,
  type Repositories,
  type Store,
} from '@soul-harness/persistence';

import { readClock } from '../clock.js';
import {
  allocateMemoryEdgeId,
  allocateMemoryFragmentId,
  allocateMemoryNodeId,
} from '../ids/allocate.js';
import type { RuntimeLogger } from '../persona/lifecycle.js';
import {
  MEMORY_BATCH_MAX_BYTES,
  MEMORY_EDGE_DEFAULT_CONFIDENCE,
  MEMORY_EDGE_DEFAULT_DECAY,
  MEMORY_EDGE_DEFAULT_GAIN,
  MEMORY_EDGE_DEFAULT_WEIGHT,
  MEMORY_ENCODE_ATTENTION_OUTCOMES,
  MEMORY_FRAGMENT_MAX_BYTES,
  MEMORY_NODE_DEFAULT_METRIC,
} from './constants.js';
import { MemorySubmitError } from './errors.js';
import { findEncodedNodesForEvent } from './idempotency.js';
import { validateMemoryEncodeProposal } from './schema.js';

export interface MemoryEncodeSubmitResult {
  readonly status: 'committed' | 'duplicate' | 'noop_empty';
  readonly sourceEventId: EventId;
  readonly nodeIds: readonly MemoryNodeId[];
  readonly edgeIds: readonly MemoryEdgeId[];
  readonly fragmentIds: readonly MemoryFragmentId[];
}

export interface MemoryEncodeCommittedMetadata {
  readonly personaId: PersonaId;
  readonly sourceEventId: EventId;
  readonly nodeIds: readonly MemoryNodeId[];
  readonly edgeIds: readonly MemoryEdgeId[];
  readonly fragmentIds: readonly MemoryFragmentId[];
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly fragmentCount: number;
  readonly committedAt: number;
}

export type MemoryWaitOutcome = 'settled' | 'stale' | 'rejected' | 'cancelled' | 'timeout';

export interface MemoryWaiterTimers {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface MemorySubmitterOptions {
  readonly store: Store;
  readonly logger: RuntimeLogger;
  readonly keyProvider: KeyProvider;
  readonly bufferTtlMs: number;
  readonly now?: () => number;
  readonly idRandomBytes?: (size: number) => Uint8Array;
  /** Test seam for content keys / AEAD nonces; production uses crypto.randomBytes. */
  readonly keyRandomBytes?: (size: number) => Uint8Array;
  readonly registry?: {
    readonly kinds: readonly MemoryKind[];
    readonly relations: readonly MemoryRelation[];
  };
  /**
   * Optional liveness check for the ingress TTL buffer. Daemon wires this to
   * `ingress.hasBuffered`; direct callers may omit it and rely on row + TTL.
   */
  readonly isEventBuffered?: (personaId: PersonaId, eventId: EventId) => boolean;
  /** S3 = O-A: in-process post-commit callback, metadata only. */
  readonly onCommitted?: (metadata: MemoryEncodeCommittedMetadata) => void | Promise<void>;
  readonly waitTimers?: MemoryWaiterTimers;
}

export interface SubmitProposalInput {
  readonly proposal: unknown;
  readonly boundPersonaId: PersonaId;
}

export interface WaitForProposalInput {
  readonly personaId: PersonaId;
  readonly eventId: EventId;
  readonly timeoutMs: number;
}

export interface MemoryEncodeSubmitter {
  submitProposal(input: SubmitProposalInput): MemoryEncodeSubmitResult;
  waitForProposal(input: WaitForProposalInput): Promise<MemoryWaitOutcome>;
  cancelWaitersForEvent(personaId: PersonaId, eventId: EventId): number;
  cancelAllWaiters(): number;
}

interface WaiterEntry {
  readonly resolve: (outcome: MemoryWaitOutcome) => void;
  timer: unknown;
  timerSet: boolean;
}

function defaultTimers(): MemoryWaiterTimers {
  return {
    setTimeout: (callback, delayMs) => {
      const handle = setTimeout(callback, delayMs);
      if (typeof handle === 'object' && handle !== null && 'unref' in handle) {
        (handle as { unref(): void }).unref();
      }
      return handle;
    },
    clearTimeout: (handle) => {
      clearTimeout(handle as ReturnType<typeof setTimeout>);
    },
  };
}

function safeLog(
  logger: RuntimeLogger,
  level: 'debug' | 'info' | 'warn' | 'error',
  event: string,
  fields: Readonly<Record<string, string | number | boolean | null>>,
): void {
  try {
    logger[level](event, fields);
  } catch {
    // Diagnostics never alter a submission result.
  }
}

function isThenable(value: unknown): value is Promise<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'then' in value &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function isEncodeAttentionOutcome(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    (MEMORY_ENCODE_ATTENTION_OUTCOMES as readonly string[]).includes(value)
  );
}

function assertOptions(options: MemorySubmitterOptions): void {
  if (typeof options !== 'object' || options === null) {
    throw new Error('memory submitter options must be an object');
  }
  if (!Number.isSafeInteger(options.bufferTtlMs) || options.bufferTtlMs < 1) {
    throw new Error('bufferTtlMs must be a positive safe integer');
  }
  if (options.now !== undefined && typeof options.now !== 'function') {
    throw new Error('now must be a function');
  }
  if (options.idRandomBytes !== undefined && typeof options.idRandomBytes !== 'function') {
    throw new Error('idRandomBytes must be a function');
  }
  if (options.keyRandomBytes !== undefined && typeof options.keyRandomBytes !== 'function') {
    throw new Error('keyRandomBytes must be a function');
  }
  if (options.isEventBuffered !== undefined && typeof options.isEventBuffered !== 'function') {
    throw new Error('isEventBuffered must be a function');
  }
  if (options.onCommitted !== undefined && typeof options.onCommitted !== 'function') {
    throw new Error('onCommitted must be a function');
  }
}

function checkStructureAndBudgets(proposal: MemoryEncodeProposal): void {
  const nodeTempIds = new Set<string>();
  for (const node of proposal.nodes) {
    if (nodeTempIds.has(node.tempId)) {
      throw new MemorySubmitError('schema_invalid');
    }
    nodeTempIds.add(node.tempId);
  }

  const edgeTempIds = new Set<string>();
  for (const edge of proposal.edges) {
    if (edgeTempIds.has(edge.tempId) || nodeTempIds.has(edge.tempId)) {
      throw new MemorySubmitError('schema_invalid');
    }
    edgeTempIds.add(edge.tempId);
    if (!nodeTempIds.has(edge.fromTempId) || !nodeTempIds.has(edge.toTempId)) {
      throw new MemorySubmitError('schema_invalid');
    }
    if (edge.fromTempId === edge.toTempId) {
      throw new MemorySubmitError('schema_invalid');
    }
  }

  let batchBytes = 0;
  for (const node of proposal.nodes) {
    if (node.text === undefined) {
      continue;
    }
    const bytes = Buffer.byteLength(node.text, 'utf8');
    if (bytes > MEMORY_FRAGMENT_MAX_BYTES) {
      throw new MemorySubmitError('schema_invalid');
    }
    batchBytes += bytes;
    if (batchBytes > MEMORY_BATCH_MAX_BYTES) {
      throw new MemorySubmitError('schema_invalid');
    }
  }
}

export function createMemorySubmitter(options: MemorySubmitterOptions): MemoryEncodeSubmitter {
  assertOptions(options);
  const clock = options.now ?? Date.now;
  const repos: Repositories = createRepositories(
    options.store,
    {},
    { now: () => readClock(clock) },
  );
  const keyRandomBytes = options.keyRandomBytes ?? cryptoRandomBytes;
  const timers = options.waitTimers ?? defaultTimers();
  const kinds = options.registry?.kinds ?? MEMORY_KIND_SEEDS;
  const relations = options.registry?.relations ?? MEMORY_RELATION_SEEDS;

  const waiters = new Map<string, Set<WaiterEntry>>();

  const waiterKey = (personaId: PersonaId, eventId: EventId): string => `${personaId}\0${eventId}`;

  function settleWaiters(
    personaId: PersonaId,
    eventId: EventId,
    outcome: MemoryWaitOutcome,
  ): number {
    const key = waiterKey(personaId, eventId);
    const entries = waiters.get(key);
    if (entries === undefined) {
      return 0;
    }
    waiters.delete(key);
    for (const entry of [...entries]) {
      if (entry.timerSet) {
        entry.timerSet = false;
        try {
          timers.clearTimeout(entry.timer);
        } catch {
          // Timer cleanup must not block settlement.
        }
      }
      entries.delete(entry);
      entry.resolve(outcome);
    }
    return entries.size;
  }

  function cancelWaitersForEvent(personaId: PersonaId, eventId: EventId): number {
    const key = waiterKey(personaId, eventId);
    const entries = waiters.get(key);
    if (entries === undefined) {
      return 0;
    }
    const count = entries.size;
    settleWaiters(personaId, eventId, 'cancelled');
    return count;
  }

  function cancelAllWaiters(): number {
    let count = 0;
    for (const key of [...waiters.keys()]) {
      const entries = waiters.get(key);
      if (entries !== undefined) {
        count += entries.size;
      }
      waiters.delete(key);
      if (entries !== undefined) {
        for (const entry of entries) {
          if (entry.timerSet) {
            entry.timerSet = false;
            try {
              timers.clearTimeout(entry.timer);
            } catch {
              // ignore
            }
          }
          entry.resolve('cancelled');
        }
      }
    }
    return count;
  }

  function allocateWithRetry<T extends string>(
    allocate: (isOccupied: (candidate: string) => boolean) => T,
    isOccupied: (candidate: string) => boolean,
  ): T {
    return allocate((candidate) => isOccupied(candidate));
  }

  function assertFreshOutsideTx(
    proposal: MemoryEncodeProposal,
    now: number,
  ): { readonly contentEpoch: ContentEpoch } {
    const persona = repos.personas.getById(proposal.personaId);
    if (
      persona === null ||
      persona.state !== 'RUNNING' ||
      persona.version !== proposal.baseVersion ||
      persona.epoch !== proposal.baseEpoch
    ) {
      throw new MemorySubmitError('memory_proposal_stale');
    }
    const event = repos.events.getById({
      personaId: proposal.personaId,
      id: proposal.sourceEventId,
    });
    if (
      event === null ||
      event.status !== 'accepted' ||
      event.archiveState !== 'none' ||
      event.acceptedEpoch === null ||
      event.acceptedEpoch !== persona.epoch ||
      !isEncodeAttentionOutcome(event.attentionOutcome) ||
      now >= event.receivedAt + options.bufferTtlMs
    ) {
      throw new MemorySubmitError('memory_proposal_stale');
    }
    if (
      options.isEventBuffered !== undefined &&
      !options.isEventBuffered(proposal.personaId, proposal.sourceEventId)
    ) {
      throw new MemorySubmitError('memory_proposal_stale');
    }
    // SH-013 E6 DP1 C-Fix: a new node starts its own content/index generation at 1;
    // the persona epoch stays the separate forgetting generation (DATA-MODEL §6).
    return { contentEpoch: 1 as ContentEpoch };
  }

  function buildAndEncrypt(
    proposal: MemoryEncodeProposal,
    now: number,
    contentEpoch: ContentEpoch,
    reservationOwner: string,
    staged: KeyPointer[],
  ): {
    readonly nodes: readonly InsertMemoryNodeInput[];
    readonly fragments: readonly InsertMemoryFragmentInput[];
    readonly edges: readonly InsertMemoryEdgeInput[];
    readonly injected: readonly { readonly keyPointer: KeyPointer }[];
  } {
    const nodeIdByTemp = new Map<string, MemoryNodeId>();
    const nodes: InsertMemoryNodeInput[] = [];
    const fragments: InsertMemoryFragmentInput[] = [];
    const edges: InsertMemoryEdgeInput[] = [];
    const injected: Array<{ readonly keyPointer: KeyPointer }> = [];

    const allocNode = (): MemoryNodeId =>
      allocateWithRetry(
        (isOccupied) =>
          allocateMemoryNodeId({
            now: () => now,
            isOccupied,
            ...(options.idRandomBytes === undefined ? {} : { randomBytes: options.idRandomBytes }),
          }),
        (candidate) =>
          repos.memoryNodes.getById(proposal.personaId, candidate as MemoryNodeId) !== null,
      );
    const allocFragment = (): MemoryFragmentId =>
      allocateWithRetry(
        (isOccupied) =>
          allocateMemoryFragmentId({
            now: () => now,
            isOccupied,
            ...(options.idRandomBytes === undefined ? {} : { randomBytes: options.idRandomBytes }),
          }),
        (candidate) =>
          repos.memoryFragments.getById(proposal.personaId, candidate as MemoryFragmentId) !== null,
      );
    const allocEdge = (): MemoryEdgeId =>
      allocateWithRetry(
        (isOccupied) =>
          allocateMemoryEdgeId({
            now: () => now,
            isOccupied,
            ...(options.idRandomBytes === undefined ? {} : { randomBytes: options.idRandomBytes }),
          }),
        (candidate) =>
          repos.memoryEdges.getById(proposal.personaId, candidate as MemoryEdgeId) !== null,
      );

    for (const draft of proposal.nodes) {
      const nodeId = allocNode();
      nodeIdByTemp.set(draft.tempId, nodeId);

      if (draft.text !== undefined) {
        const fragmentId = allocFragment();
        const keyPointer = `subjective:frg.${fragmentId}` as KeyPointer;
        const produced = keyRandomBytes(AEAD_KEY_BYTES);
        if (!(produced instanceof Uint8Array) || produced.byteLength !== AEAD_KEY_BYTES) {
          throw new MemorySubmitError('internal_error');
        }
        const key = Buffer.from(produced);
        try {
          // I-K2: the staged reservation exists before key injection/encryption.
          repos.memoryKeyLedger.stage({
            personaId: proposal.personaId,
            keyPointer,
            reservationOwner,
          });
          staged.push(keyPointer);
          options.keyProvider.injectKey({
            personaId: proposal.personaId,
            domain: 'subjective',
            keyPointer,
            key,
          });
          injected.push({ keyPointer });
          const contentEnc = encrypt(draft.text, key, {
            domain: 'subjective',
            personaId: proposal.personaId,
            entity: 'fragment',
            entityId: fragmentId,
            field: 'content_enc',
          });
          fragments.push({
            id: fragmentId,
            personaId: proposal.personaId,
            nodeId,
            ordinal: 0,
            contentEnc,
            keyId: keyPointer,
            keyReservationOwner: reservationOwner,
          });
        } finally {
          key.fill(0);
        }
      }

      const node: InsertMemoryNodeInput = {
        id: nodeId,
        personaId: proposal.personaId,
        sourceEventId: proposal.sourceEventId,
        kind: draft.kind,
        payloadEnc: null,
        keyId: null,
        vividness: draft.vividness ?? MEMORY_NODE_DEFAULT_METRIC,
        accessibility: draft.accessibility ?? MEMORY_NODE_DEFAULT_METRIC,
        stability: draft.stability ?? MEMORY_NODE_DEFAULT_METRIC,
        salience: draft.salience ?? MEMORY_NODE_DEFAULT_METRIC,
        subjectiveConfidence: draft.subjectiveConfidence ?? MEMORY_NODE_DEFAULT_METRIC,
        sourceImpression: draft.sourceImpression ?? null,
        sourceGroup: null,
        causalRootId: null,
        emotionJson: draft.emotionJson ?? null,
        subjectiveTime: draft.subjectiveTime ?? null,
        contentEpoch,
        stateVersion: 0 as StateVersion,
        lifecycle: 'ACTIVE',
        createdAt: now,
        updatedAt: now,
      };
      nodes.push(node);
    }

    for (const draft of proposal.edges) {
      const srcId = nodeIdByTemp.get(draft.fromTempId);
      const dstId = nodeIdByTemp.get(draft.toTempId);
      if (srcId === undefined || dstId === undefined) {
        throw new MemorySubmitError('schema_invalid');
      }
      edges.push({
        id: allocEdge(),
        personaId: proposal.personaId,
        srcId,
        dstId,
        relation: draft.relation,
        weight: draft.weight ?? MEMORY_EDGE_DEFAULT_WEIGHT,
        gain: MEMORY_EDGE_DEFAULT_GAIN,
        decay: MEMORY_EDGE_DEFAULT_DECAY,
        directional: true,
        originGroup: null,
        confidence: draft.confidence ?? MEMORY_EDGE_DEFAULT_CONFIDENCE,
        lastCoactivatedAt: null,
        stateVersion: 0 as StateVersion,
      });
    }

    return { nodes, fragments, edges, injected };
  }

  function abandonStaged(
    personaId: PersonaId,
    staged: readonly KeyPointer[],
    reservationOwner: string,
  ): void {
    for (const keyPointer of staged) {
      try {
        repos.memoryKeyLedger.abandon({
          personaId,
          keyPointer,
          reservationOwner,
        });
      } catch {
        // Best-effort release; staged rows remain reclaimable after lease expiry.
      }
    }
  }

  function invalidateInjected(
    personaId: PersonaId,
    injected: readonly { readonly keyPointer: KeyPointer }[],
  ): void {
    for (const item of injected) {
      try {
        options.keyProvider.invalidate({
          personaId,
          domain: 'subjective',
          keyPointer: item.keyPointer,
        });
      } catch {
        // Best-effort cleanup after a rolled-back proposal.
      }
    }
  }

  function fireCommitted(metadata: MemoryEncodeCommittedMetadata): void {
    safeLog(options.logger, 'info', 'memory_encode_committed', {
      personaId: metadata.personaId,
      sourceEventId: metadata.sourceEventId,
      nodeCount: metadata.nodeCount,
      edgeCount: metadata.edgeCount,
      fragmentCount: metadata.fragmentCount,
    });
    if (options.onCommitted === undefined) {
      return;
    }
    try {
      const maybe = options.onCommitted(metadata);
      if (isThenable(maybe)) {
        void Promise.resolve(maybe).catch(() => {
          safeLog(options.logger, 'error', 'memory_encode_post_commit_failed', {
            personaId: metadata.personaId,
            sourceEventId: metadata.sourceEventId,
          });
        });
      }
    } catch {
      safeLog(options.logger, 'error', 'memory_encode_post_commit_failed', {
        personaId: metadata.personaId,
        sourceEventId: metadata.sourceEventId,
      });
    }
  }

  function submitProposal(input: SubmitProposalInput): MemoryEncodeSubmitResult {
    if (typeof input !== 'object' || input === null) {
      throw new MemorySubmitError('schema_invalid');
    }
    if (!isPersonaId(input.boundPersonaId)) {
      throw new MemorySubmitError('untrusted_source');
    }

    let personaId: PersonaId | null = null;
    let sourceEventId: EventId | null = null;
    let injected: readonly { readonly keyPointer: KeyPointer }[] = [];
    let staged: KeyPointer[] = [];
    let reservationOwner: string | null = null;

    try {
      const proposal = validateMemoryEncodeProposal(input.proposal);
      if (proposal.personaId !== input.boundPersonaId) {
        throw new MemorySubmitError('untrusted_source');
      }
      personaId = proposal.personaId;
      sourceEventId = proposal.sourceEventId;

      for (const node of proposal.nodes) {
        if (!isRegisteredMemoryKind(node.kind, kinds)) {
          throw new MemorySubmitError('memory_kind_unregistered');
        }
      }
      for (const edge of proposal.edges) {
        if (!isRegisteredMemoryRelation(edge.relation, relations)) {
          throw new MemorySubmitError('memory_relation_unregistered');
        }
      }
      checkStructureAndBudgets(proposal);

      const now = readClock(clock);
      const guard = assertFreshOutsideTx(proposal, now);

      if (proposal.nodes.length === 0 && proposal.edges.length === 0) {
        safeLog(options.logger, 'info', 'memory_encode_noop_empty', {
          personaId: proposal.personaId,
          sourceEventId: proposal.sourceEventId,
        });
        settleWaiters(proposal.personaId, proposal.sourceEventId, 'settled');
        return {
          status: 'noop_empty',
          sourceEventId: proposal.sourceEventId,
          nodeIds: [],
          edgeIds: [],
          fragmentIds: [],
        };
      }

      const existing = findEncodedNodesForEvent(repos, proposal.personaId, proposal.sourceEventId);
      if (existing.length > 0) {
        safeLog(options.logger, 'info', 'memory_encode_duplicate', {
          personaId: proposal.personaId,
          sourceEventId: proposal.sourceEventId,
          nodeCount: existing.length,
        });
        settleWaiters(proposal.personaId, proposal.sourceEventId, 'settled');
        return {
          status: 'duplicate',
          sourceEventId: proposal.sourceEventId,
          nodeIds: existing,
          edgeIds: [],
          fragmentIds: [],
        };
      }

      const owner = `e5:${randomUUID()}`;
      reservationOwner = owner;
      const built = buildAndEncrypt(proposal, now, guard.contentEpoch, owner, staged);
      injected = built.injected;

      const written = repos.memoryEncodes.write({
        personaId: proposal.personaId,
        sourceEventId: proposal.sourceEventId,
        expectedVersion: proposal.baseVersion,
        expectedEpoch: proposal.baseEpoch,
        now,
        ttlMs: options.bufferTtlMs,
        nodes: built.nodes,
        fragments: built.fragments,
        edges: built.edges,
      });

      if (written.status === 'stale') {
        abandonStaged(proposal.personaId, staged, owner);
        staged = [];
        invalidateInjected(proposal.personaId, injected);
        throw new MemorySubmitError('memory_proposal_stale');
      }
      if (written.status === 'duplicate') {
        abandonStaged(proposal.personaId, staged, owner);
        staged = [];
        invalidateInjected(proposal.personaId, injected);
        settleWaiters(proposal.personaId, proposal.sourceEventId, 'settled');
        return {
          status: 'duplicate',
          sourceEventId: proposal.sourceEventId,
          nodeIds: written.existingNodeIds,
          edgeIds: [],
          fragmentIds: [],
        };
      }

      const metadata: MemoryEncodeCommittedMetadata = {
        personaId: proposal.personaId,
        sourceEventId: proposal.sourceEventId,
        nodeIds: written.nodeIds,
        edgeIds: written.edgeIds,
        fragmentIds: written.fragmentIds,
        nodeCount: written.nodeIds.length,
        edgeCount: written.edgeIds.length,
        fragmentCount: written.fragmentIds.length,
        committedAt: now,
      };
      fireCommitted(metadata);
      settleWaiters(proposal.personaId, proposal.sourceEventId, 'settled');
      return {
        status: 'committed',
        sourceEventId: proposal.sourceEventId,
        nodeIds: written.nodeIds,
        edgeIds: written.edgeIds,
        fragmentIds: written.fragmentIds,
      };
    } catch (error) {
      if (staged.length > 0 && personaId !== null && reservationOwner !== null) {
        abandonStaged(personaId, staged, reservationOwner);
      }
      if (injected.length > 0 && personaId !== null) {
        invalidateInjected(personaId, injected);
      }
      if (error instanceof MemorySubmitError) {
        if (personaId !== null && sourceEventId !== null) {
          safeLog(options.logger, 'warn', 'memory_encode_rejected', {
            personaId,
            sourceEventId,
            code: error.code,
          });
          settleWaiters(
            personaId,
            sourceEventId,
            error.code === 'memory_proposal_stale' ? 'stale' : 'rejected',
          );
        }
        throw error;
      }
      const code = isPersistenceError(error) ? error.code : 'unknown';
      if (personaId !== null && sourceEventId !== null) {
        safeLog(options.logger, 'error', 'memory_encode_failed', {
          personaId,
          sourceEventId,
          code,
        });
        settleWaiters(personaId, sourceEventId, 'rejected');
      }
      throw new MemorySubmitError('internal_error', { cause: error });
    }
  }

  function waitForProposal(input: WaitForProposalInput): Promise<MemoryWaitOutcome> {
    if (typeof input !== 'object' || input === null) {
      throw new MemorySubmitError('schema_invalid');
    }
    if (!isPersonaId(input.personaId)) {
      throw new MemorySubmitError('untrusted_source');
    }
    if (
      typeof input.timeoutMs !== 'number' ||
      !Number.isSafeInteger(input.timeoutMs) ||
      input.timeoutMs < 0
    ) {
      throw new MemorySubmitError('schema_invalid');
    }

    // A proposal can commit before the encode task handler starts waiting.
    let alreadyEncoded: boolean;
    try {
      alreadyEncoded = findEncodedNodesForEvent(repos, input.personaId, input.eventId).length > 0;
    } catch (error) {
      throw new MemorySubmitError('internal_error', { cause: error });
    }
    if (alreadyEncoded) {
      return Promise.resolve('settled');
    }
    if (input.timeoutMs === 0) {
      return Promise.resolve('timeout');
    }

    return new Promise<MemoryWaitOutcome>((resolve) => {
      const key = waiterKey(input.personaId, input.eventId);
      let set = waiters.get(key);
      if (set === undefined) {
        set = new Set<WaiterEntry>();
        waiters.set(key, set);
      }
      const entry: WaiterEntry = { resolve, timer: undefined, timerSet: false };
      set.add(entry);
      try {
        entry.timer = timers.setTimeout(() => {
          entry.timerSet = false;
          const current = waiters.get(key);
          if (current !== undefined) {
            current.delete(entry);
            if (current.size === 0) {
              waiters.delete(key);
            }
          }
          resolve('timeout');
        }, input.timeoutMs);
        entry.timerSet = true;
      } catch {
        set.delete(entry);
        if (set.size === 0) {
          waiters.delete(key);
        }
        resolve('rejected');
      }
    });
  }

  return {
    submitProposal,
    waitForProposal,
    cancelWaitersForEvent,
    cancelAllWaiters,
  };
}
