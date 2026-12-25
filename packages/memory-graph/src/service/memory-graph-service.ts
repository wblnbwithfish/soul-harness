/**
 * Memory graph encrypt/decrypt service (SH-013 E3 D4).
 *
 * Sits on top of the E2 repositories: writes encrypt plaintext with AES-256-GCM
 * and persist ciphertext + key pointer; reads resolve the pointer, decrypt with
 * the rebuilt AAD context, and return a one-shot EphemeralText handle. There
 * is no plaintext cache: every read decrypts again. Keys and temporary
 * plaintext buffers are zeroed in `finally` blocks.
 *
 * Not implemented here: daemon cognition, gates, submitter/idempotency,
 * forgetting transactions (epoch bump, tombstones, checkpoint), or persistent
 * indexes.
 */

import type {
  ContentEpoch,
  EmotionJson,
  EventId,
  MemoryEdgeId,
  MemoryFragmentId,
  MemoryKind,
  MemoryLifecycle,
  MemoryNodeId,
  MemoryRelation,
  PersonaId,
  SourceImpression,
  StateVersion,
  SubjectiveTime,
} from '@soul-harness/contracts';
import { randomUUID } from 'node:crypto';
import {
  MAX_LIST_LIMIT,
  createMemoryEdgeRepository,
  createMemoryFragmentRepository,
  createMemoryKeyLedgerRepository,
  createMemoryNodeRepository,
  isPersistenceError,
} from '@soul-harness/persistence';
import type {
  KeyPointer,
  MemoryEdgePatch,
  MemoryEdgeRow,
  MemoryFragmentRow,
  MemoryNodePatch,
  MemoryNodeRow,
  Store,
} from '@soul-harness/persistence';

import { AEAD_KEY_BYTES, decrypt, encrypt } from '../crypto/aead.js';
import type { AeadContext, AeadEntity, AeadField, AeadOptions } from '../crypto/aead.js';
import type { KeyProvider } from '../crypto/key-provider.js';
import { MemoryGraphError } from '../errors.js';
import { EphemeralText } from './ephemeral.js';
import {
  assertBoolean,
  assertCausalRootFormat,
  assertMemoryEdgeId,
  assertMemoryLifecycleValue,
  assertMemoryKindValue,
  assertMemoryFragmentId,
  assertMemoryNodeId,
  assertMemoryRelationValue,
  assertNonNegativeInt,
  assertNonNegativeNumber,
  assertPersonaId,
  assertPlainObject,
  assertPositiveInt,
  assertSourceImpressionValue,
  assertSubjectiveKeyPointer,
  assertSubjectiveTimeValue,
  assertUnitInterval,
  invalidArgument,
  translatePersistenceFailure,
  validateGroupToken,
} from './validators.js';

export interface MemoryPayloadInput {
  readonly text: string;
  readonly keyPointer: KeyPointer;
}

export interface MemoryNodeView {
  readonly nodeId: MemoryNodeId;
  readonly personaId: PersonaId;
  readonly sourceEventId: EventId | null;
  readonly kind: MemoryKind;
  readonly vividness: number;
  readonly accessibility: number;
  readonly stability: number;
  readonly salience: number;
  readonly subjectiveConfidence: number;
  readonly sourceImpression: SourceImpression | null;
  readonly sourceGroup: string | null;
  readonly causalRootId: MemoryNodeId | null;
  readonly emotionJson: EmotionJson | null;
  readonly subjectiveTime: SubjectiveTime | null;
  readonly contentEpoch: ContentEpoch;
  readonly stateVersion: StateVersion;
  readonly lifecycle: MemoryLifecycle;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface MemoryFragmentView {
  readonly fragmentId: MemoryFragmentId;
  readonly personaId: PersonaId;
  readonly nodeId: MemoryNodeId;
  readonly ordinal: number;
}

export interface MemoryEdgeView {
  readonly edgeId: MemoryEdgeId;
  readonly personaId: PersonaId;
  readonly srcId: MemoryNodeId;
  readonly dstId: MemoryNodeId;
  readonly relation: MemoryRelation;
  readonly weight: number;
  readonly gain: number;
  readonly decay: number;
  readonly directional: boolean;
  readonly originGroup: string | null;
  readonly confidence: number;
  readonly lastCoactivatedAt: number | null;
  readonly stateVersion: StateVersion;
}

export interface CreateMemoryNodeInput {
  readonly id: MemoryNodeId;
  readonly personaId: PersonaId;
  readonly sourceEventId?: EventId | null;
  readonly kind: MemoryKind;
  readonly vividness: number;
  readonly accessibility: number;
  readonly stability: number;
  readonly salience: number;
  readonly subjectiveConfidence: number;
  readonly payload?: MemoryPayloadInput | null;
  readonly sourceImpression?: SourceImpression | null;
  readonly sourceGroup?: string | null;
  readonly causalRootId?: MemoryNodeId | null;
  readonly emotionJson?: EmotionJson | null;
  readonly subjectiveTime?: SubjectiveTime | null;
  readonly contentEpoch?: ContentEpoch;
  readonly stateVersion?: StateVersion;
  readonly lifecycle?: MemoryLifecycle;
}

export interface MemoryNodeMetadataChanges {
  readonly vividness?: number;
  readonly accessibility?: number;
  readonly stability?: number;
  readonly salience?: number;
  readonly subjectiveConfidence?: number;
  readonly sourceImpression?: SourceImpression | null;
  readonly sourceGroup?: string | null;
  readonly causalRootId?: MemoryNodeId | null;
  readonly emotionJson?: EmotionJson | null;
  readonly subjectiveTime?: SubjectiveTime | null;
  readonly lifecycle?: MemoryLifecycle;
  readonly contentEpoch?: ContentEpoch;
}

/**
 * `payload: null` clears stored text (ciphertext and pointer both null). A
 * payload replacement re-encrypts with a fresh nonce and does NOT bump
 * contentEpoch: per Owner E3 R1 instruction, callers change `contentEpoch` only
 * by explicitly including it (E2 CAS then requires expectedContentEpoch + 1).
 * `content_epoch` itself is the node content/index generation defined by
 * DATA-MODEL §6 (the persona-level epoch is the forgetting generation); E3
 * does not redefine its semantics, and when payload replacement must bump the
 * generation is owned by the E5 submitter.
 */
export interface UpdateMemoryNodeInput {
  readonly personaId: PersonaId;
  readonly id: MemoryNodeId;
  readonly expectedStateVersion: StateVersion;
  readonly expectedContentEpoch?: ContentEpoch;
  readonly changes: MemoryNodeMetadataChanges & { readonly payload?: MemoryPayloadInput | null };
}

/**
 * E7 (DP3-A / OPEN-SH013-E3-01): content replacement must bump contentEpoch
 * by exactly one under the expectedContentEpoch CAS fence. Metadata-only
 * updates keep using updateNode and do not bump.
 */
export interface ReplaceNodeContentInput {
  readonly personaId: PersonaId;
  readonly id: MemoryNodeId;
  readonly expectedStateVersion: StateVersion;
  readonly expectedContentEpoch: ContentEpoch;
  readonly payload: MemoryPayloadInput;
}

export interface GetMemoryNodeResult {
  readonly node: MemoryNodeView;
  readonly payload: EphemeralText | null;
}

export interface ListMemoryNodesInput {
  readonly personaId: PersonaId;
  readonly lifecycle?: MemoryLifecycle;
  readonly afterId?: MemoryNodeId;
  readonly limit?: number;
}

export interface CreateMemoryFragmentInput {
  readonly id: MemoryFragmentId;
  readonly personaId: PersonaId;
  readonly nodeId: MemoryNodeId;
  readonly ordinal: number;
  readonly content?: MemoryPayloadInput | null;
}

export interface GetMemoryFragmentResult {
  readonly fragment: MemoryFragmentView;
  readonly text: EphemeralText | null;
}

export interface CreateMemoryEdgeInput {
  readonly id: MemoryEdgeId;
  readonly personaId: PersonaId;
  readonly srcId: MemoryNodeId;
  readonly dstId: MemoryNodeId;
  readonly relation: MemoryRelation;
  readonly weight: number;
  readonly gain: number;
  readonly decay: number;
  readonly directional?: boolean;
  readonly originGroup?: string | null;
  readonly confidence?: number;
  readonly lastCoactivatedAt?: number | null;
  readonly stateVersion?: StateVersion;
}

export interface MemoryEdgeChanges {
  readonly relation?: MemoryRelation;
  readonly weight?: number;
  readonly gain?: number;
  readonly decay?: number;
  readonly directional?: boolean;
  readonly originGroup?: string | null;
  readonly confidence?: number;
  readonly lastCoactivatedAt?: number | null;
}

export interface UpdateMemoryEdgeInput {
  readonly personaId: PersonaId;
  readonly id: MemoryEdgeId;
  readonly expectedStateVersion: StateVersion;
  readonly changes: MemoryEdgeChanges;
}

export interface ListMemoryEdgesInput {
  readonly personaId: PersonaId;
  readonly afterId?: MemoryEdgeId;
  readonly limit?: number;
}

export interface ForgetFragmentResult {
  readonly deleted: boolean;
  readonly invalidatedKeyPointers: readonly string[];
}

export interface ForgetNodeFragmentsResult {
  readonly deletedFragments: number;
  readonly invalidatedKeyPointers: readonly string[];
}

export interface MemoryGraphServiceOptions {
  readonly store: Store;
  readonly keyProvider: KeyProvider;
  readonly now?: () => number;
  readonly randomBytes?: (size: number) => Uint8Array;
}

export interface MemoryGraphService {
  createNode(input: CreateMemoryNodeInput): MemoryNodeView;
  getNode(personaId: PersonaId, nodeId: MemoryNodeId): GetMemoryNodeResult | null;
  listNodes(input: ListMemoryNodesInput): readonly MemoryNodeView[];
  updateNode(input: UpdateMemoryNodeInput): MemoryNodeView | null;
  replaceNodeContent(input: ReplaceNodeContentInput): MemoryNodeView | null;
  deleteNode(personaId: PersonaId, nodeId: MemoryNodeId): boolean;

  createFragment(input: CreateMemoryFragmentInput): MemoryFragmentView;
  getFragment(personaId: PersonaId, fragmentId: MemoryFragmentId): GetMemoryFragmentResult | null;
  listFragmentsByNode(
    personaId: PersonaId,
    nodeId: MemoryNodeId,
    limit?: number,
  ): readonly MemoryFragmentView[];
  forgetFragment(personaId: PersonaId, fragmentId: MemoryFragmentId): ForgetFragmentResult;
  forgetNodeFragments(personaId: PersonaId, nodeId: MemoryNodeId): ForgetNodeFragmentsResult;

  createEdge(input: CreateMemoryEdgeInput): MemoryEdgeView;
  getEdge(personaId: PersonaId, edgeId: MemoryEdgeId): MemoryEdgeView | null;
  updateEdge(input: UpdateMemoryEdgeInput): MemoryEdgeView | null;
  deleteEdge(personaId: PersonaId, edgeId: MemoryEdgeId): boolean;
  listEdges(input: ListMemoryEdgesInput): readonly MemoryEdgeView[];
}

/** Internal hooks for the in-package lexical index; never exported from entry. */
export interface MemoryGraphServiceInternals {
  listFragmentRows(
    personaId: PersonaId,
    nodeId: MemoryNodeId,
    limit: number,
  ): readonly MemoryFragmentRow[];
  decryptFragmentRow(personaId: PersonaId, row: MemoryFragmentRow): EphemeralText | null;
}

const internalsByService = new WeakMap<MemoryGraphService, MemoryGraphServiceInternals>();

export function serviceInternals(service: MemoryGraphService): MemoryGraphServiceInternals {
  if (typeof service !== 'object' || service === null) {
    invalidArgument('service');
  }
  const internals = internalsByService.get(service);
  if (internals === undefined) {
    invalidArgument('service');
  }
  return internals;
}

type MutableNodePatch = { -readonly [K in keyof MemoryNodePatch]: MemoryNodePatch[K] };
type MutableEdgePatch = { -readonly [K in keyof MemoryEdgePatch]: MemoryEdgePatch[K] };

function toNodeView(row: MemoryNodeRow): MemoryNodeView {
  return {
    nodeId: row.id,
    personaId: row.personaId,
    sourceEventId: row.sourceEventId,
    kind: row.kind,
    vividness: row.vividness,
    accessibility: row.accessibility,
    stability: row.stability,
    salience: row.salience,
    subjectiveConfidence: row.subjectiveConfidence,
    sourceImpression: row.sourceImpression,
    sourceGroup: row.sourceGroup,
    causalRootId: row.causalRootId,
    emotionJson: row.emotionJson,
    subjectiveTime: row.subjectiveTime,
    contentEpoch: row.contentEpoch,
    stateVersion: row.stateVersion,
    lifecycle: row.lifecycle,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toFragmentView(row: MemoryFragmentRow): MemoryFragmentView {
  return {
    fragmentId: row.id,
    personaId: row.personaId,
    nodeId: row.nodeId,
    ordinal: row.ordinal,
  };
}

function toEdgeView(row: MemoryEdgeRow): MemoryEdgeView {
  return {
    edgeId: row.id,
    personaId: row.personaId,
    srcId: row.srcId,
    dstId: row.dstId,
    relation: row.relation,
    weight: row.weight,
    gain: row.gain,
    decay: row.decay,
    directional: row.directional,
    originGroup: row.originGroup,
    confidence: row.confidence,
    lastCoactivatedAt: row.lastCoactivatedAt,
    stateVersion: row.stateVersion,
  };
}

function assertCipherPointerPair(
  ciphertext: Uint8Array | null,
  keyId: string | null,
  field: string,
): void {
  if ((ciphertext === null) !== (keyId === null)) {
    throw new MemoryGraphError('memory_invalid_ciphertext_pointer_pair', { details: { field } });
  }
}

export function createMemoryGraphService(options: MemoryGraphServiceOptions): MemoryGraphService {
  if (typeof options !== 'object' || options === null) {
    invalidArgument('options');
  }
  if (options.store === undefined || options.store === null) {
    invalidArgument('store');
  }
  if (
    typeof options.keyProvider !== 'object' ||
    options.keyProvider === null ||
    typeof options.keyProvider.resolveKey !== 'function' ||
    typeof options.keyProvider.invalidate !== 'function'
  ) {
    invalidArgument('keyProvider');
  }
  if (options.now !== undefined && typeof options.now !== 'function') {
    invalidArgument('now');
  }
  if (options.randomBytes !== undefined && typeof options.randomBytes !== 'function') {
    invalidArgument('randomBytes');
  }

  const keyProvider = options.keyProvider;
  const now = options.now ?? Date.now;
  const aeadOptions: AeadOptions =
    options.randomBytes === undefined ? {} : { randomBytes: options.randomBytes };

  function readNow(): number {
    const value = now();
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      invalidArgument('now');
    }
    return value;
  }

  const ledgerOptions = { now: () => readNow() };
  const memoryNodes = createMemoryNodeRepository(options.store, ledgerOptions);
  const memoryFragments = createMemoryFragmentRepository(options.store, ledgerOptions);
  const memoryEdges = createMemoryEdgeRepository(options.store);
  const keyLedger = createMemoryKeyLedgerRepository(options.store, ledgerOptions);

  function newReservationOwner(): string {
    return `e3:${randomUUID()}`;
  }

  function stageKeyReservation(
    personaId: PersonaId,
    keyPointer: string,
    reservationOwner: string,
  ): void {
    try {
      keyLedger.stage({ personaId, keyPointer, reservationOwner });
    } catch (error) {
      if (isPersistenceError(error)) {
        if (error.code === 'key_pointer_occupied') {
          throw new MemoryGraphError('memory_key_already_owned', {
            details: { field: 'keyPointer' },
          });
        }
        translatePersistenceFailure(() => {
          throw error;
        });
      }
      throw error;
    }
  }

  function abandonKeyReservation(
    personaId: PersonaId,
    keyPointer: string,
    reservationOwner: string,
  ): void {
    try {
      keyLedger.abandon({ personaId, keyPointer, reservationOwner });
    } catch {
      // Best-effort release: the staged row is reclaimable after lease expiry.
    }
  }

  function withResolvedKey<T>(
    keyPointer: unknown,
    personaId: PersonaId,
    use: (key: Uint8Array) => T,
  ): T {
    const pointer = assertSubjectiveKeyPointer(keyPointer);
    const key = keyProvider.resolveKey({ personaId, domain: 'subjective', keyPointer: pointer });
    if (!(key instanceof Uint8Array) || key.byteLength !== AEAD_KEY_BYTES) {
      if (key instanceof Uint8Array) {
        key.fill(0);
      }
      throw new MemoryGraphError('memory_key_invalid');
    }
    try {
      return use(key);
    } finally {
      key.fill(0);
    }
  }

  function makeContext(
    personaId: PersonaId,
    entity: AeadEntity,
    entityId: string,
    field: AeadField,
  ): AeadContext {
    return { domain: 'subjective', personaId, entity, entityId, field };
  }

  function encryptPayload(
    personaId: PersonaId,
    entity: AeadEntity,
    entityId: string,
    field: AeadField,
    payload: MemoryPayloadInput,
  ): { readonly payloadEnc: Uint8Array; readonly keyId: string } {
    if (typeof payload !== 'object' || payload === null) {
      invalidArgument('payload');
    }
    if (typeof payload.text !== 'string') {
      invalidArgument('payload.text');
    }
    const keyPointer = payload.keyPointer;
    return withResolvedKey(keyPointer, personaId, (key) => {
      const blob = encrypt(
        payload.text,
        key,
        makeContext(personaId, entity, entityId, field),
        aeadOptions,
      );
      return { payloadEnc: blob, keyId: keyPointer };
    });
  }

  function decryptPayload(
    personaId: PersonaId,
    entity: AeadEntity,
    entityId: string,
    field: AeadField,
    ciphertext: Uint8Array,
    keyId: string | null,
  ): EphemeralText {
    return withResolvedKey(keyId, personaId, (key) => {
      const plaintext = decrypt(ciphertext, key, makeContext(personaId, entity, entityId, field));
      try {
        return new EphemeralText(plaintext);
      } finally {
        plaintext.fill(0);
      }
    });
  }

  function validateCausalRoot(personaId: PersonaId, value: unknown): MemoryNodeId | null {
    if (value === undefined || value === null) {
      return null;
    }
    assertCausalRootFormat(value);
    const root = translatePersistenceFailure(() => memoryNodes.getById(personaId, value));
    if (root === null) {
      throw new MemoryGraphError('memory_invalid_causal_root', {
        details: { field: 'causalRootId' },
      });
    }
    return value;
  }

  function validateNodeMetadataFields(input: {
    readonly vividness?: unknown;
    readonly accessibility?: unknown;
    readonly stability?: unknown;
    readonly salience?: unknown;
    readonly subjectiveConfidence?: unknown;
  }): void {
    if (input.vividness !== undefined) assertUnitInterval(input.vividness, 'vividness');
    if (input.accessibility !== undefined) assertUnitInterval(input.accessibility, 'accessibility');
    if (input.stability !== undefined) assertUnitInterval(input.stability, 'stability');
    if (input.salience !== undefined) assertUnitInterval(input.salience, 'salience');
    if (input.subjectiveConfidence !== undefined) {
      assertUnitInterval(input.subjectiveConfidence, 'subjectiveConfidence');
    }
  }

  function decryptFragmentOrNull(
    personaId: PersonaId,
    row: MemoryFragmentRow,
  ): EphemeralText | null {
    assertCipherPointerPair(row.contentEnc, row.keyId, 'content_enc');
    if (row.contentEnc === null) {
      return null;
    }
    return decryptPayload(personaId, 'fragment', row.id, 'content_enc', row.contentEnc, row.keyId);
  }

  const service: MemoryGraphService = {
    createNode(input: CreateMemoryNodeInput): MemoryNodeView {
      assertPlainObject(input, 'input');
      assertPersonaId(input.personaId);
      assertMemoryNodeId(input.id);
      assertMemoryKindValue(input.kind, 'kind');
      validateNodeMetadataFields(input);
      if (input.vividness === undefined) invalidArgument('vividness');
      if (input.accessibility === undefined) invalidArgument('accessibility');
      if (input.stability === undefined) invalidArgument('stability');
      if (input.salience === undefined) invalidArgument('salience');
      if (input.subjectiveConfidence === undefined) invalidArgument('subjectiveConfidence');
      assertMemoryLifecycleValue(input.lifecycle ?? 'ACTIVE', 'lifecycle');
      if (input.sourceImpression !== undefined && input.sourceImpression !== null) {
        assertSourceImpressionValue(input.sourceImpression, 'sourceImpression');
      }
      if (input.subjectiveTime !== undefined && input.subjectiveTime !== null) {
        assertSubjectiveTimeValue(input.subjectiveTime, 'subjectiveTime');
      }
      const sourceGroup = validateGroupToken(input.sourceGroup, 'sourceGroup');
      const causalRootId = validateCausalRoot(input.personaId, input.causalRootId);
      const contentEpoch = input.contentEpoch ?? (1 as ContentEpoch);
      assertPositiveInt(contentEpoch, 'contentEpoch');
      const stateVersion = input.stateVersion ?? (0 as StateVersion);
      assertNonNegativeInt(stateVersion, 'stateVersion');

      let payloadEnc: Uint8Array | null = null;
      let keyId: string | null = null;
      let reservationOwner: string | null = null;
      if (input.payload !== undefined && input.payload !== null) {
        const payload = input.payload;
        if (typeof payload !== 'object' || typeof payload.text !== 'string') {
          invalidArgument('payload');
        }
        assertSubjectiveKeyPointer(payload.keyPointer);
        reservationOwner = newReservationOwner();
        stageKeyReservation(input.personaId, payload.keyPointer, reservationOwner);
        try {
          const encrypted = encryptPayload(
            input.personaId,
            'node',
            input.id,
            'payload_enc',
            payload,
          );
          payloadEnc = encrypted.payloadEnc;
          keyId = encrypted.keyId;
        } catch (error) {
          abandonKeyReservation(input.personaId, payload.keyPointer, reservationOwner);
          reservationOwner = null;
          throw error;
        }
      }

      const timestamp = readNow();
      try {
        const row = translatePersistenceFailure(() =>
          memoryNodes.insert({
            id: input.id,
            personaId: input.personaId,
            sourceEventId: input.sourceEventId ?? null,
            kind: input.kind,
            payloadEnc,
            keyId,
            ...(keyId !== null && reservationOwner !== null
              ? { keyReservationOwner: reservationOwner }
              : {}),
            vividness: input.vividness,
            accessibility: input.accessibility,
            stability: input.stability,
            salience: input.salience,
            subjectiveConfidence: input.subjectiveConfidence,
            sourceImpression: input.sourceImpression ?? null,
            sourceGroup,
            causalRootId,
            emotionJson: input.emotionJson ?? null,
            subjectiveTime: input.subjectiveTime ?? null,
            contentEpoch,
            stateVersion,
            lifecycle: input.lifecycle ?? 'ACTIVE',
            createdAt: timestamp,
            updatedAt: timestamp,
          }),
        );
        reservationOwner = null;
        return toNodeView(row);
      } catch (error) {
        if (keyId !== null && reservationOwner !== null) {
          abandonKeyReservation(input.personaId, keyId, reservationOwner);
        }
        throw error;
      }
    },

    getNode(personaId: PersonaId, nodeId: MemoryNodeId): GetMemoryNodeResult | null {
      assertPersonaId(personaId);
      assertMemoryNodeId(nodeId);
      const row = translatePersistenceFailure(() => memoryNodes.getById(personaId, nodeId));
      if (row === null) {
        return null;
      }
      assertCipherPointerPair(row.payloadEnc, row.keyId, 'payload_enc');
      let payload: EphemeralText | null = null;
      if (row.payloadEnc !== null) {
        payload = decryptPayload(
          personaId,
          'node',
          row.id,
          'payload_enc',
          row.payloadEnc,
          row.keyId,
        );
      }
      return { node: toNodeView(row), payload };
    },

    listNodes(input: ListMemoryNodesInput): readonly MemoryNodeView[] {
      assertPlainObject(input, 'input');
      assertPersonaId(input.personaId);
      if (input.lifecycle !== undefined) {
        assertMemoryLifecycleValue(input.lifecycle, 'lifecycle');
      }
      if (input.afterId !== undefined) {
        assertMemoryNodeId(input.afterId, 'afterId');
      }
      if (input.limit !== undefined) {
        assertPositiveInt(input.limit, 'limit');
        if (input.limit > MAX_LIST_LIMIT) invalidArgument('limit');
      }
      const rows = translatePersistenceFailure(() =>
        memoryNodes.listPageByPersona({
          personaId: input.personaId,
          ...(input.lifecycle === undefined ? {} : { lifecycle: input.lifecycle }),
          ...(input.afterId === undefined ? {} : { afterId: input.afterId }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        }),
      );
      return rows.map(toNodeView);
    },

    updateNode(input: UpdateMemoryNodeInput): MemoryNodeView | null {
      assertPlainObject(input, 'input');
      assertPersonaId(input.personaId);
      assertMemoryNodeId(input.id);
      assertNonNegativeInt(input.expectedStateVersion, 'expectedStateVersion');
      if (input.expectedContentEpoch !== undefined) {
        assertPositiveInt(input.expectedContentEpoch, 'expectedContentEpoch');
      }
      assertPlainObject(input.changes, 'changes');
      const changes = input.changes as Record<string, unknown>;
      const patch: MutableNodePatch = {};

      const allowed = new Set([
        'payload',
        'vividness',
        'accessibility',
        'stability',
        'salience',
        'subjectiveConfidence',
        'sourceImpression',
        'sourceGroup',
        'causalRootId',
        'emotionJson',
        'subjectiveTime',
        'lifecycle',
        'contentEpoch',
      ]);
      for (const key of Object.keys(changes)) {
        if (!allowed.has(key)) {
          invalidArgument('changes');
        }
      }

      let reservationOwner: string | null = null;
      let reservationPointer: string | null = null;
      // R1-B2.R2: the pre-read below is for request validation only (missing
      // row, same-pointer rejection). The Provider invalidation target comes
      // from the repository's CAS transaction (`retiredKeyPointer`), never
      // from this snapshot.
      if (Object.hasOwn(changes, 'payload') && changes['payload'] !== undefined) {
        const payload = changes['payload'];
        const existing = translatePersistenceFailure(() =>
          memoryNodes.getById(input.personaId, input.id),
        );
        if (existing === null) {
          return null;
        }
        if (payload === null) {
          patch.payloadEnc = null;
          patch.keyId = null;
        } else {
          if (typeof payload !== 'object') invalidArgument('changes.payload');
          const payloadInput = payload as MemoryPayloadInput;
          if (typeof payloadInput.text !== 'string') invalidArgument('changes.payload');
          assertSubjectiveKeyPointer(payloadInput.keyPointer);
          // B2 (OD-4/OD-9=A): replacing content must use a new, exclusive
          // pointer. Re-encrypting changed content under the row's current
          // pointer would bypass the old key's lifecycle transition.
          if (payloadInput.keyPointer === existing.keyId) {
            invalidArgument('changes.payload.keyPointer');
          }
          reservationOwner = newReservationOwner();
          reservationPointer = payloadInput.keyPointer;
          stageKeyReservation(input.personaId, reservationPointer, reservationOwner);
          patch.payloadEnc = null;
          patch.keyId = null;
          // Encryption runs after the staged reservation exists.
          try {
            const encrypted = encryptPayload(
              input.personaId,
              'node',
              input.id,
              'payload_enc',
              payloadInput,
            );
            patch.payloadEnc = encrypted.payloadEnc;
            patch.keyId = encrypted.keyId;
          } catch (error) {
            if (reservationOwner !== null && reservationPointer !== null) {
              abandonKeyReservation(input.personaId, reservationPointer, reservationOwner);
            }
            throw error;
          }
        }
      }

      validateNodeMetadataFields({
        ...(changes['vividness'] === undefined ? {} : { vividness: changes['vividness'] }),
        ...(changes['accessibility'] === undefined
          ? {}
          : { accessibility: changes['accessibility'] }),
        ...(changes['stability'] === undefined ? {} : { stability: changes['stability'] }),
        ...(changes['salience'] === undefined ? {} : { salience: changes['salience'] }),
        ...(changes['subjectiveConfidence'] === undefined
          ? {}
          : { subjectiveConfidence: changes['subjectiveConfidence'] }),
      });
      if (changes['vividness'] !== undefined) patch.vividness = changes['vividness'] as number;
      if (changes['accessibility'] !== undefined) {
        patch.accessibility = changes['accessibility'] as number;
      }
      if (changes['stability'] !== undefined) patch.stability = changes['stability'] as number;
      if (changes['salience'] !== undefined) patch.salience = changes['salience'] as number;
      if (changes['subjectiveConfidence'] !== undefined) {
        patch.subjectiveConfidence = changes['subjectiveConfidence'] as number;
      }

      if (Object.hasOwn(changes, 'sourceImpression') && changes['sourceImpression'] !== undefined) {
        const value = changes['sourceImpression'];
        if (value !== null) assertSourceImpressionValue(value, 'sourceImpression');
        patch.sourceImpression = value as SourceImpression | null;
      }
      if (Object.hasOwn(changes, 'sourceGroup') && changes['sourceGroup'] !== undefined) {
        patch.sourceGroup = validateGroupToken(changes['sourceGroup'], 'sourceGroup');
      }
      if (Object.hasOwn(changes, 'causalRootId') && changes['causalRootId'] !== undefined) {
        patch.causalRootId = validateCausalRoot(input.personaId, changes['causalRootId']);
      }
      if (Object.hasOwn(changes, 'emotionJson') && changes['emotionJson'] !== undefined) {
        patch.emotionJson = changes['emotionJson'] as EmotionJson | null;
      }
      if (Object.hasOwn(changes, 'subjectiveTime') && changes['subjectiveTime'] !== undefined) {
        const value = changes['subjectiveTime'];
        if (value !== null) assertSubjectiveTimeValue(value, 'subjectiveTime');
        patch.subjectiveTime = value as SubjectiveTime | null;
      }
      if (Object.hasOwn(changes, 'lifecycle') && changes['lifecycle'] !== undefined) {
        assertMemoryLifecycleValue(changes['lifecycle'], 'lifecycle');
        patch.lifecycle = changes['lifecycle'] as MemoryLifecycle;
      }
      if (Object.hasOwn(changes, 'contentEpoch') && changes['contentEpoch'] !== undefined) {
        assertPositiveInt(changes['contentEpoch'], 'contentEpoch');
        patch.contentEpoch = changes['contentEpoch'] as ContentEpoch;
      }

      if (Object.keys(patch).length === 0) {
        invalidArgument('changes');
      }

      const updatedAt = readNow();
      try {
        const result = translatePersistenceFailure(() =>
          memoryNodes.updateCas({
            personaId: input.personaId,
            id: input.id,
            expectedStateVersion: input.expectedStateVersion,
            ...(input.expectedContentEpoch === undefined
              ? {}
              : { expectedContentEpoch: input.expectedContentEpoch }),
            changes: patch,
            ...(reservationOwner !== null ? { keyReservationOwner: reservationOwner } : {}),
            updatedAt,
          }),
        );
        if (result === null && reservationOwner !== null && reservationPointer !== null) {
          abandonKeyReservation(input.personaId, reservationPointer, reservationOwner);
        }
        if (result !== null && result.retiredKeyPointer !== null) {
          // B2 (OD-6=A): the ledger transition to `pending_destroy` already
          // committed inside the content transaction (repository CAS); the
          // provider invalidation is immediate hygiene, never a substitute.
          // R1-B2.R2: the target is the key identity the CAS transaction
          // actually retired — never the pre-read snapshot.
          keyProvider.invalidate({
            personaId: input.personaId,
            domain: 'subjective',
            keyPointer: result.retiredKeyPointer,
          });
        }
        return result === null ? null : toNodeView(result.updated);
      } catch (error) {
        if (reservationOwner !== null && reservationPointer !== null) {
          abandonKeyReservation(input.personaId, reservationPointer, reservationOwner);
        }
        throw error;
      }
    },

    replaceNodeContent(input: ReplaceNodeContentInput): MemoryNodeView | null {
      assertPlainObject(input, 'input');
      assertPersonaId(input.personaId);
      assertMemoryNodeId(input.id);
      assertNonNegativeInt(input.expectedStateVersion, 'expectedStateVersion');
      assertPositiveInt(input.expectedContentEpoch, 'expectedContentEpoch');
      assertPlainObject(input.payload, 'payload');
      const nextContentEpoch = (input.expectedContentEpoch + 1) as ContentEpoch;
      if (!Number.isSafeInteger(nextContentEpoch)) {
        invalidArgument('expectedContentEpoch');
      }

      if (typeof input.payload.text !== 'string') {
        invalidArgument('payload');
      }
      assertSubjectiveKeyPointer(input.payload.keyPointer);
      const existing = translatePersistenceFailure(() =>
        memoryNodes.getById(input.personaId, input.id),
      );
      if (existing === null) {
        return null;
      }
      // B2 (OD-4/OD-9=A): content replacement always rotates to a new,
      // exclusive pointer; reusing the row's current pointer would bypass the
      // old key's `pending_destroy` transition.
      if (existing.keyId === input.payload.keyPointer) {
        invalidArgument('payload.keyPointer');
      }
      let encrypted: { readonly payloadEnc: Uint8Array; readonly keyId: string };
      const reservationOwner = newReservationOwner();
      stageKeyReservation(input.personaId, input.payload.keyPointer, reservationOwner);
      try {
        encrypted = encryptPayload(input.personaId, 'node', input.id, 'payload_enc', input.payload);
      } catch (error) {
        abandonKeyReservation(input.personaId, input.payload.keyPointer, reservationOwner);
        throw error;
      }
      const updatedAt = readNow();
      let result: {
        readonly updated: MemoryNodeRow;
        readonly retiredKeyPointer: string | null;
      } | null;
      try {
        result = translatePersistenceFailure(() =>
          memoryNodes.updateCas({
            personaId: input.personaId,
            id: input.id,
            expectedStateVersion: input.expectedStateVersion,
            expectedContentEpoch: input.expectedContentEpoch,
            changes: {
              payloadEnc: encrypted.payloadEnc,
              keyId: encrypted.keyId,
              contentEpoch: nextContentEpoch,
            },
            keyReservationOwner: reservationOwner,
            updatedAt,
          }),
        );
      } catch (error) {
        abandonKeyReservation(input.personaId, input.payload.keyPointer, reservationOwner);
        throw error;
      }
      if (result === null) {
        abandonKeyReservation(input.personaId, input.payload.keyPointer, reservationOwner);
        return null;
      }
      if (result.retiredKeyPointer !== null) {
        // R1-B2.R2: the invalidation target is the key identity the CAS
        // transaction actually retired — never the pre-read `existing.keyId`
        // snapshot, which a concurrent replacement may have made stale.
        keyProvider.invalidate({
          personaId: input.personaId,
          domain: 'subjective',
          keyPointer: result.retiredKeyPointer,
        });
      }
      return toNodeView(result.updated);
    },

    deleteNode(personaId: PersonaId, nodeId: MemoryNodeId): boolean {
      assertPersonaId(personaId);
      assertMemoryNodeId(nodeId);
      // R1-B2.R1 fix B: no pre-read snapshot. The repository delete retires
      // the key (active -> pending_destroy) inside its transaction and reports
      // the key identity it actually retired; the immediate Provider
      // invalidation targets exactly that identity, so a concurrent
      // replacement between any earlier read and this delete can no longer
      // leave the replacement key valid in the Provider. Fragments or edges
      // referencing the node reject the delete via the existing foreign keys
      // (mapped to memory_invalid_argument) before any ledger transition.
      const result = translatePersistenceFailure(() => memoryNodes.deleteById(personaId, nodeId));
      if (!result.deleted) {
        return false;
      }
      if (result.retiredKeyPointer !== null) {
        assertSubjectiveKeyPointer(result.retiredKeyPointer, 'keyId');
        keyProvider.invalidate({
          personaId,
          domain: 'subjective',
          keyPointer: result.retiredKeyPointer,
        });
      }
      return true;
    },

    createFragment(input: CreateMemoryFragmentInput): MemoryFragmentView {
      assertPlainObject(input, 'input');
      assertPersonaId(input.personaId);
      assertMemoryFragmentId(input.id);
      assertMemoryNodeId(input.nodeId, 'nodeId');
      assertNonNegativeInt(input.ordinal, 'ordinal');
      const node = translatePersistenceFailure(() =>
        memoryNodes.getById(input.personaId, input.nodeId),
      );
      if (node === null) {
        invalidArgument('nodeId');
      }

      let contentEnc: Uint8Array | null = null;
      let keyId: string | null = null;
      let reservationOwner: string | null = null;
      if (input.content !== undefined && input.content !== null) {
        const content = input.content;
        if (typeof content !== 'object' || typeof content.text !== 'string') {
          invalidArgument('content');
        }
        assertSubjectiveKeyPointer(content.keyPointer);
        reservationOwner = newReservationOwner();
        stageKeyReservation(input.personaId, content.keyPointer, reservationOwner);
        try {
          const encrypted = encryptPayload(
            input.personaId,
            'fragment',
            input.id,
            'content_enc',
            content,
          );
          contentEnc = encrypted.payloadEnc;
          keyId = encrypted.keyId;
        } catch (error) {
          abandonKeyReservation(input.personaId, content.keyPointer, reservationOwner);
          reservationOwner = null;
          throw error;
        }
      }

      try {
        const row = translatePersistenceFailure(() =>
          memoryFragments.insert({
            id: input.id,
            personaId: input.personaId,
            nodeId: input.nodeId,
            ordinal: input.ordinal,
            contentEnc,
            keyId,
            ...(keyId !== null && reservationOwner !== null
              ? { keyReservationOwner: reservationOwner }
              : {}),
          }),
        );
        reservationOwner = null;
        return toFragmentView(row);
      } catch (error) {
        if (keyId !== null && reservationOwner !== null) {
          abandonKeyReservation(input.personaId, keyId, reservationOwner);
        }
        throw error;
      }
    },

    getFragment(
      personaId: PersonaId,
      fragmentId: MemoryFragmentId,
    ): GetMemoryFragmentResult | null {
      assertPersonaId(personaId);
      assertMemoryFragmentId(fragmentId);
      const row = translatePersistenceFailure(() => memoryFragments.getById(personaId, fragmentId));
      if (row === null) {
        return null;
      }
      return { fragment: toFragmentView(row), text: decryptFragmentOrNull(personaId, row) };
    },

    listFragmentsByNode(
      personaId: PersonaId,
      nodeId: MemoryNodeId,
      limit?: number,
    ): readonly MemoryFragmentView[] {
      assertPersonaId(personaId);
      assertMemoryNodeId(nodeId, 'nodeId');
      if (limit !== undefined) {
        assertPositiveInt(limit, 'limit');
        if (limit > MAX_LIST_LIMIT) invalidArgument('limit');
      }
      const rows = translatePersistenceFailure(() =>
        memoryFragments.listByNode(personaId, nodeId, limit),
      );
      return rows.map(toFragmentView);
    },

    forgetFragment(personaId: PersonaId, fragmentId: MemoryFragmentId): ForgetFragmentResult {
      assertPersonaId(personaId);
      assertMemoryFragmentId(fragmentId);
      const row = translatePersistenceFailure(() => memoryFragments.getById(personaId, fragmentId));
      if (row === null) {
        return { deleted: false, invalidatedKeyPointers: [] };
      }
      assertCipherPointerPair(row.contentEnc, row.keyId, 'content_enc');
      const deleted = translatePersistenceFailure(() =>
        memoryFragments.deleteById(personaId, fragmentId),
      );
      if (!deleted) {
        return { deleted: false, invalidatedKeyPointers: [] };
      }
      const invalidated: string[] = [];
      if (row.keyId !== null) {
        assertSubjectiveKeyPointer(row.keyId, 'keyId');
        keyProvider.invalidate({ personaId, domain: 'subjective', keyPointer: row.keyId });
        invalidated.push(row.keyId);
      }
      return { deleted: true, invalidatedKeyPointers: invalidated };
    },

    forgetNodeFragments(personaId: PersonaId, nodeId: MemoryNodeId): ForgetNodeFragmentsResult {
      assertPersonaId(personaId);
      assertMemoryNodeId(nodeId, 'nodeId');
      // B2 (OD-6=A): one atomic transaction deletes every fragment of the node
      // and retires all of their ledger rows (active -> pending_destroy). Any
      // ledger inconsistency rolls the whole batch back — no partial deletion,
      // no partially retired keys, no TOCTOU window between read and delete.
      const result = translatePersistenceFailure(() =>
        memoryFragments.forgetByNodeId(personaId, nodeId),
      );
      const invalidatedKeyPointers = [...result.retiredKeyPointers];
      for (const keyPointer of invalidatedKeyPointers) {
        assertSubjectiveKeyPointer(keyPointer, 'keyId');
        keyProvider.invalidate({ personaId, domain: 'subjective', keyPointer });
      }
      return { deletedFragments: result.deletedFragments, invalidatedKeyPointers };
    },

    createEdge(input: CreateMemoryEdgeInput): MemoryEdgeView {
      assertPlainObject(input, 'input');
      assertPersonaId(input.personaId);
      assertMemoryEdgeId(input.id);
      assertMemoryNodeId(input.srcId, 'srcId');
      assertMemoryNodeId(input.dstId, 'dstId');
      assertMemoryRelationValue(input.relation, 'relation');
      assertUnitInterval(input.weight, 'weight');
      assertNonNegativeNumber(input.gain, 'gain');
      assertUnitInterval(input.decay, 'decay');
      if (input.directional !== undefined) assertBoolean(input.directional, 'directional');
      const originGroup = validateGroupToken(input.originGroup, 'originGroup');
      if (input.confidence !== undefined) assertUnitInterval(input.confidence, 'confidence');
      if (input.lastCoactivatedAt !== undefined && input.lastCoactivatedAt !== null) {
        assertNonNegativeInt(input.lastCoactivatedAt, 'lastCoactivatedAt');
      }
      const stateVersion = input.stateVersion ?? (0 as StateVersion);
      assertNonNegativeInt(stateVersion, 'stateVersion');

      const src = translatePersistenceFailure(() =>
        memoryNodes.getById(input.personaId, input.srcId),
      );
      if (src === null) {
        throw new MemoryGraphError('memory_invalid_edge_endpoint', { details: { field: 'srcId' } });
      }
      const dst = translatePersistenceFailure(() =>
        memoryNodes.getById(input.personaId, input.dstId),
      );
      if (dst === null) {
        throw new MemoryGraphError('memory_invalid_edge_endpoint', { details: { field: 'dstId' } });
      }

      const row = translatePersistenceFailure(() =>
        memoryEdges.insert({
          id: input.id,
          personaId: input.personaId,
          srcId: input.srcId,
          dstId: input.dstId,
          relation: input.relation,
          weight: input.weight,
          gain: input.gain,
          decay: input.decay,
          ...(input.directional === undefined ? {} : { directional: input.directional }),
          originGroup,
          ...(input.confidence === undefined ? {} : { confidence: input.confidence }),
          ...(input.lastCoactivatedAt === undefined
            ? {}
            : { lastCoactivatedAt: input.lastCoactivatedAt }),
          stateVersion,
        }),
      );
      return toEdgeView(row);
    },

    getEdge(personaId: PersonaId, edgeId: MemoryEdgeId): MemoryEdgeView | null {
      assertPersonaId(personaId);
      assertMemoryEdgeId(edgeId);
      const row = translatePersistenceFailure(() => memoryEdges.getById(personaId, edgeId));
      return row === null ? null : toEdgeView(row);
    },

    updateEdge(input: UpdateMemoryEdgeInput): MemoryEdgeView | null {
      assertPlainObject(input, 'input');
      assertPersonaId(input.personaId);
      assertMemoryEdgeId(input.id);
      assertNonNegativeInt(input.expectedStateVersion, 'expectedStateVersion');
      assertPlainObject(input.changes, 'changes');
      const changes = input.changes as Record<string, unknown>;
      const patch: MutableEdgePatch = {};
      const allowed = new Set([
        'relation',
        'weight',
        'gain',
        'decay',
        'directional',
        'originGroup',
        'confidence',
        'lastCoactivatedAt',
      ]);
      for (const key of Object.keys(changes)) {
        if (!allowed.has(key)) {
          invalidArgument('changes');
        }
      }
      if (changes['relation'] !== undefined) {
        assertMemoryRelationValue(changes['relation'], 'relation');
        patch.relation = changes['relation'] as MemoryRelation;
      }
      if (changes['weight'] !== undefined) {
        assertUnitInterval(changes['weight'], 'weight');
        patch.weight = changes['weight'] as number;
      }
      if (changes['gain'] !== undefined) {
        assertNonNegativeNumber(changes['gain'], 'gain');
        patch.gain = changes['gain'] as number;
      }
      if (changes['decay'] !== undefined) {
        assertUnitInterval(changes['decay'], 'decay');
        patch.decay = changes['decay'] as number;
      }
      if (changes['directional'] !== undefined) {
        assertBoolean(changes['directional'], 'directional');
        patch.directional = changes['directional'] as boolean;
      }
      if (Object.hasOwn(changes, 'originGroup') && changes['originGroup'] !== undefined) {
        patch.originGroup = validateGroupToken(changes['originGroup'], 'originGroup');
      }
      if (changes['confidence'] !== undefined) {
        assertUnitInterval(changes['confidence'], 'confidence');
        patch.confidence = changes['confidence'] as number;
      }
      if (
        Object.hasOwn(changes, 'lastCoactivatedAt') &&
        changes['lastCoactivatedAt'] !== undefined
      ) {
        const value = changes['lastCoactivatedAt'];
        if (value !== null) assertNonNegativeInt(value, 'lastCoactivatedAt');
        patch.lastCoactivatedAt = value as number | null;
      }
      if (Object.keys(patch).length === 0) {
        invalidArgument('changes');
      }
      const row = translatePersistenceFailure(() =>
        memoryEdges.updateCas({
          personaId: input.personaId,
          id: input.id,
          expectedStateVersion: input.expectedStateVersion,
          changes: patch,
        }),
      );
      return row === null ? null : toEdgeView(row);
    },

    deleteEdge(personaId: PersonaId, edgeId: MemoryEdgeId): boolean {
      assertPersonaId(personaId);
      assertMemoryEdgeId(edgeId);
      return translatePersistenceFailure(() => memoryEdges.deleteById(personaId, edgeId));
    },

    listEdges(input: ListMemoryEdgesInput): readonly MemoryEdgeView[] {
      assertPlainObject(input, 'input');
      assertPersonaId(input.personaId);
      if (input.afterId !== undefined) {
        assertMemoryEdgeId(input.afterId, 'afterId');
      }
      if (input.limit !== undefined) {
        assertPositiveInt(input.limit, 'limit');
        if (input.limit > MAX_LIST_LIMIT) invalidArgument('limit');
      }
      const rows = translatePersistenceFailure(() =>
        memoryEdges.listPageByPersona({
          personaId: input.personaId,
          ...(input.afterId === undefined ? {} : { afterId: input.afterId }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        }),
      );
      return rows.map(toEdgeView);
    },
  };

  internalsByService.set(service, {
    listFragmentRows(personaId, nodeId, limit) {
      return translatePersistenceFailure(() =>
        memoryFragments.listByNode(personaId, nodeId, limit),
      );
    },
    decryptFragmentRow(personaId, row) {
      return decryptFragmentOrNull(personaId, row);
    },
  });

  return service;
}
