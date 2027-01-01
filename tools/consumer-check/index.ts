/**
 * Cross-package consumer check — compile half.
 *
 * This file is deliberately NOT part of `packages/contracts`: it exists to prove
 * that another workspace package can consume `@soul-harness/contracts` and
 * `@soul-harness/persistence` through their published entry points (package name,
 * not a relative path), and that the emitted `.d.ts` carries the intended types —
 * including the negative ones.
 *
 * It is typechecked by `pnpm run check:consumer`; it is never shipped.
 */

import {
  CAPABILITY_SCOPES,
  EPHEMERAL_KEYWORD,
  ERROR_MESSAGES,
  MEMORY_KIND_SEEDS,
  SCHEMAS,
  STIMULUS_INPUT_VERSION,
  isMemoryNodeId,
  isPersonaId,
  type ActiveMemorySet,
  type AdapterId,
  type AdapterEventRef,
  type ArchiveAppendResponse,
  type BootId,
  type ContentEpoch,
  type EventId,
  type FactualGateResponse,
  type FactualRecordId,
  type MemoryEncodeProposal,
  type MemoryNodeId,
  type MemoryReadFragmentBudget,
  type AssociationReadRequest,
  type MemoryReadRequest,
  type MemoryReadResponse,
  type MemoryReadSeedMode,
  type PersonaEpoch,
  type RenderedMemoryView,
  type PersonaId,
  type RequestNonce,
  type SourceId,
  type StimulusInputV1,
} from '@soul-harness/contracts';
import {
  ACTIVATION_DEFAULTS,
  ACTIVATION_ERROR_CODES,
  ActivationError,
  activationHubFactor,
  createActivationEngine,
  stepActivation,
  type ActivationEngine,
  type ActivationGraphSnapshot,
  type ActivationParams,
  type ActivationResult,
  type ActivationStepInput,
} from '@soul-harness/activation';
import {
  CHECKPOINT_SCHEMA,
  CHECKPOINT_VERSION,
  KEY_DOMAINS,
  PersistenceError,
  createRepositories,
  isKeyPointerFor,
  isPersistenceError,
  openStore,
  walCheckpointTruncate,
  withRead,
  withWrite,
  type Checkpoint,
  type CheckpointLoadResult,
  type KeyDomain,
  type MemoryNodeRow,
  type ReadTx,
  type Repositories,
  type Store,
  type Tx,
  type WalCheckpointResult,
} from '@soul-harness/persistence';
import {
  EphemeralText,
  MEMORY_GRAPH_ERROR_CODES,
  MEMORY_KEY_DOMAINS,
  MemoryGraphError,
  buildAad,
  createDeterministicEmbeddingProvider,
  createInMemoryVectorIndexFactory,
  createMemoryGraphService,
  createMemoryKeyProvider,
  createVolatileVectorIndexCache,
  decrypt,
  encrypt,
  isMemoryGraphError,
  openLexicalIndexSession,
  openVectorIndexSession,
  type AeadContext,
  type EmbeddingProvider,
  type KeyProvider,
  type LexicalIndexSession,
  type MemoryGraphErrorCode,
  type MemoryGraphService,
  type MemoryKeyDomain,
  type VectorIndexFactory,
  type VectorIndexSession,
  type VolatileVectorIndexCache,
} from '@soul-harness/memory-graph';
import {
  MEMORY_DYNAMICS_ERROR_CODES,
  MemoryDynamicsError,
  createMemoryDynamics,
  isMemoryDynamicsError,
  type ConsolidationPolicy,
  type ForgetPersonaInput,
  type ForgetPersonaResult,
  type MemoryDynamicsOptions,
  type MemoryDynamicsService,
} from '@soul-harness/memory-dynamics';
import {
  COMPLETE_RECORD_NOTICE,
  COMPLETE_RECORD_NOTICE_VERSION,
  FACTUAL_RECORD_ERROR_CODES,
  FactualRecordError,
  createEmptyKeyProvider,
  createFactualRecordService,
  isFactualRecordError,
  type FactualRecordService,
  type SecurityModeSwitchResult,
  type SecurityModeView,
} from '@soul-harness/factual-record';
import {
  allocateMemoryEdgeId,
  allocateMemoryFragmentId,
  allocateMemoryNodeId,
  allocatePersonaId,
  allocateSessionId,
  beginObservedConsolidation,
  createMemoryReadService,
  createPersonaLifecycle,
  createScheduler,
  createStimulusIngress,
  recoverRuntime,
  type MemoryReadService,
  type MemoryReadServiceOptions,
  type PersonaLifecycle,
  type PersonaSnapshot,
  type BeginConsolidationResult,
  type ReadMemoryInput,
  type RecoverRuntimeOptions,
  type RecoveryPolicy,
  type RecoveryReport,
  type RuntimeLogger,
  type SchedulerOptions,
  type StimulusIngress,
  type TaskHandler,
  type TaskScheduler,
} from '@soul-harness/runtime';

export const personaId: PersonaId = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;

export const stimulus: StimulusInputV1 = {
  schema: STIMULUS_INPUT_VERSION,
  personaId,
  adapterId: 'minecraft' as AdapterId,
  source: 'minecraft.chat' as SourceId,
  adapterEventRef: 'mc-7f3a9c21' as AdapterEventRef,
  requestNonce: 'NQ7xK2mR9tVb4Wc8' as RequestNonce,
  payload: { kind: 'mc.world', version: 1 },
};

// @ts-expect-error receivedAt is not part of the adapter-submitted envelope
export const stimulusWithReceiptTime: StimulusInputV1 = { ...stimulus, receivedAt: 1 };

// @ts-expect-error archived requires an archiveRef
export const brokenAppendResponse: ArchiveAppendResponse = { result: 'archived' };

export const appendResponse: ArchiveAppendResponse = { result: 'conflict' };

export const schemaCount: number = Object.keys(SCHEMAS).length;
export const canonicalMessage: string = ERROR_MESSAGES.schema_invalid;
export const personaLooksValid: boolean = isPersonaId(personaId);

// --- persistence: the package must be usable from the outside -----------------

export const store: Store = openStore({ file: '.consumer-check.db' });
export const errorCode: string = new PersistenceError('store_closed', 'x').code;
export const isError: boolean = isPersistenceError(new PersistenceError('store_closed', 'x'));

export const checkpoint: Checkpoint = {
  schema: CHECKPOINT_SCHEMA,
  version: CHECKPOINT_VERSION,
  epoch: 1,
};

export const writeScope = <T>(fn: (tx: Tx) => T): T => withWrite(store, fn);
export const readScope = <T>(fn: (tx: ReadTx) => T): T => withRead(store, fn);

// @ts-expect-error a Tx handle exposes `prepare` only — there is no arbitrary exec
export const escapeAttempt = (tx: Tx): void => tx.exec('COMMIT');

// @ts-expect-error a ReadTx is not a write Tx (the `kind` discriminants differ)
export const readAsWrite = (tx: ReadTx): Tx => tx;

export const loadResult = (persona: PersonaId): CheckpointLoadResult =>
  createRepositories(store).checkpoints.load(persona);

// --- runtime: SH-008A publishes the allocator and nothing that pretends to run ---

const zeroEntropy = (): Uint8Array => new Uint8Array(10);

export const generatedPersona: PersonaId = allocatePersonaId({
  now: () => 0,
  randomBytes: zeroEntropy,
});

// @ts-expect-error a session id is not a persona id
export const sessionIsNotPersona: PersonaId = allocateSessionId({
  now: () => 0,
  randomBytes: zeroEntropy,
});

export const callerSuppliedId: PersonaId = allocatePersonaId({
  // @ts-expect-error callers cannot choose an internal identifier
  id: 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC',
});

// --- runtime: SH-008B publishes the in-process persona lifecycle -------------

const consumerLogger: RuntimeLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

export const personas: PersonaLifecycle = createPersonaLifecycle({
  store,
  logger: consumerLogger,
  bootId: 'consumer-boot' as BootId,
});

export const createdPersona: Promise<PersonaSnapshot> = personas.createPersona({
  displayName: 'Consumer',
});

export const chosenPersona: Promise<PersonaSnapshot> = personas.createPersona({
  displayName: 'Consumer',
  // @ts-expect-error callers cannot choose a persona id
  id: personaId,
});

export const badBoot: PersonaLifecycle = createPersonaLifecycle({
  store,
  logger: consumerLogger,
  // @ts-expect-error bootId is a BootId, not a number
  bootId: 1,
});

// --- runtime: SH-008C publishes the in-process ingress, not HTTP or the scheduler ---

export const ingress: StimulusIngress = createStimulusIngress({
  store,
  logger: consumerLogger,
  config: { queueCapacity: 4, bufferTtlMs: 60_000, personaAdmissionCapacity: 8 },
});

export const admitted = ingress.acceptStimulus({ stimulus });

export const unbounded: StimulusIngress = createStimulusIngress({
  store,
  logger: consumerLogger,
  // @ts-expect-error queue capacity and buffer TTL are required
  config: {},
});

// --- runtime: SH-008D D4 — Recovery and Scheduler through the public API -----

export const sharedPolicy: RecoveryPolicy = { maxAttempts: 3, retryBackoffMs: 0 };

export const consumerHandler: TaskHandler = (task, context) => {
  // A handler sees the claimed row and run identity; it cannot write task state.
  void task.id;
  void task.attempt;
  void context.runId;
  void context.signal.aborted;
  context.logger.info('consumer.handler', { taskId: task.id });
};

export const handlerMap: ReadonlyMap<string, TaskHandler> = new Map([
  ['thought.run', consumerHandler],
]);

export const recoveryOptions: RecoverRuntimeOptions = {
  store,
  logger: consumerLogger,
  policy: sharedPolicy,
  now: () => 0,
};

export const pendingRecovery: Promise<RecoveryReport> = recoverRuntime(recoveryOptions);

export const schedulerOptions: SchedulerOptions = {
  store,
  logger: consumerLogger,
  policy: sharedPolicy,
  handlers: handlerMap,
  now: () => 0,
  timers: { setTimeout: () => 0, clearTimeout: () => undefined },
};

export const scheduler: TaskScheduler = createScheduler(schedulerOptions);

export const policyIsShared: boolean = recoveryOptions.policy === schedulerOptions.policy;

// @ts-expect-error Recovery policy is required; there is no library default.
export const recoveryWithoutPolicy: RecoverRuntimeOptions = {
  store,
  logger: consumerLogger,
};

// @ts-expect-error Scheduler policy is required (D-RT2/D-RT3: no library default).
export const schedulerWithoutPolicy: SchedulerOptions = {
  store,
  logger: consumerLogger,
  handlers: handlerMap,
};

// @ts-expect-error handlers are required; P1 fixes the map at creation.
export const schedulerWithoutHandlers: SchedulerOptions = {
  store,
  logger: consumerLogger,
  policy: sharedPolicy,
};

// @ts-expect-error the shared policy must carry both approved fields.
export const incompletePolicy: RecoveryPolicy = { maxAttempts: 3 };

export const schedulerWithRegister: TaskScheduler = {
  ...scheduler,
  // @ts-expect-error there is no runtime registerHandler on the public Scheduler.
  registerHandler: () => () => undefined,
};

// --- SH-013 E1 package-name consumer boundary ------------------------------

export const consumerCapabilityScopes = CAPABILITY_SCOPES;
export const consumerMemoryKindSeeds = MEMORY_KIND_SEEDS;
export const consumerEphemeralKeyword = EPHEMERAL_KEYWORD;
export const consumerMemoryNodeIdCheck = isMemoryNodeId('mem_01JQ8Z6B7P9R1T3V5X7Z9A2BDF');

const CONSUMER_PERSONA = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC' as PersonaId;
const CONSUMER_EVENT = 'evt_01JQ8Z7D9R1T3V5X7Z9A1B3DFH' as EventId;

const consumerProposal: MemoryEncodeProposal = {
  personaId: CONSUMER_PERSONA,
  sourceEventId: CONSUMER_EVENT,
  baseVersion: 0,
  baseEpoch: 1 as ContentEpoch,
  nodes: [{ tempId: 'n1', kind: 'Experience', text: 'hello' }],
  edges: [{ tempId: 'e1', fromTempId: 'n1', toTempId: 'n1', relation: 'Episodic' }],
};

export const consumerBadProposal: MemoryEncodeProposal = {
  ...consumerProposal,
  // @ts-expect-error proposal must not carry system-owned lifecycle
  nodes: [{ tempId: 'n1', kind: 'Experience', lifecycle: 'ACTIVE' }],
};

const consumerGate: FactualGateResponse = {
  personaId: CONSUMER_PERSONA,
  recordId: 'fact-7f3a9c21' as FactualRecordId,
  content: 'complete fact',
};
// @ts-expect-error gate response must not carry Archive fields
export const consumerBadGate: FactualGateResponse = { ...consumerGate, archiveRef: 'x' };

const consumerRendered: RenderedMemoryView = {
  text: 'hello',
  sourceNodeIds: [],
  truncated: false,
  personaId: CONSUMER_PERSONA,
  baseEpoch: 1 as ContentEpoch,
};
// @ts-expect-error RenderedMemoryView is closed
export const consumerBadRendered: RenderedMemoryView = { ...consumerRendered, extra: true };

// --- SH-013 E2 package-name consumer boundary ------------------------------

export const consumerKeyDomains: readonly string[] = KEY_DOMAINS;
export const consumerSubjectivePointer: boolean = isKeyPointerFor(
  'subjective',
  'subjective:key-00000001',
);
export const consumerFactualPointer: boolean = isKeyPointerFor('factual', 'factual:key-00000001');
// @ts-expect-error Archive keys never enter persistence; only subjective/factual domains exist
export const consumerArchiveDomain: KeyDomain = 'archive';
export const consumerWalCheckpoint = (): WalCheckpointResult => walCheckpointTruncate(store);
export const consumerRepos: Repositories = createRepositories(store);
export const consumerMemoryNodeId = (row: MemoryNodeRow): unknown => row.id;
// @ts-expect-error storage rows keep the column name `id`, not the wire `nodeId`
export const consumerWireNameOnRow = (row: MemoryNodeRow): unknown => row.nodeId;

// --- SH-013 E3 package-name consumer boundary (memory-graph) -----------------

export const consumerMemoryErrorCodes: readonly string[] = MEMORY_GRAPH_ERROR_CODES;
export const consumerMemoryErrorCode: MemoryGraphErrorCode = 'memory_decrypt_failed';
export const consumerMemoryKeyDomains: readonly string[] = MEMORY_KEY_DOMAINS;
// @ts-expect-error Archive keys never enter memory-graph; only subjective/factual exist
export const consumerMemoryArchiveDomain: MemoryKeyDomain = 'archive';

export const consumerMemoryKeyProvider = createMemoryKeyProvider([]);
export const consumerMemoryKeyProviderShape: KeyProvider = consumerMemoryKeyProvider;

const CONSUMER_NODE = 'mem_01JQ8Z6B7P9R1T3V5X7Z9A2BDF' as const;
const CONSUMER_FRAGMENT = 'frg_01JQ8Z6B7P9R1T3V5X7Z9A2BDF' as const;

const consumerAeadContext: AeadContext = {
  domain: 'subjective',
  personaId,
  entity: 'node',
  entityId: CONSUMER_NODE,
  field: 'payload_enc',
};
export const consumerAadBytes: Uint8Array = buildAad(consumerAeadContext);
export const consumerEncrypted: Uint8Array = encrypt(
  'consumer',
  new Uint8Array(32),
  consumerAeadContext,
);
export const consumerDecrypted: Uint8Array = decrypt(
  consumerEncrypted,
  new Uint8Array(32),
  consumerAeadContext,
);

export const consumerMemoryService: MemoryGraphService = createMemoryGraphService({
  store,
  keyProvider: consumerMemoryKeyProvider,
  now: () => 0,
});
// @ts-expect-error memory graph service requires a keyProvider
export const consumerMemoryServiceWithoutProvider = createMemoryGraphService({ store });

export const consumerMemoryNodeView = (
  view: ReturnType<MemoryGraphService['createNode']>,
): unknown => {
  // @ts-expect-error service views never expose ciphertext bytes
  return view.payloadEnc;
};
export const consumerMemoryFragmentView = (
  view: ReturnType<MemoryGraphService['listFragmentsByNode']>[number],
): unknown => {
  // @ts-expect-error service fragment views never expose ciphertext bytes
  return view.contentEnc;
};

export const consumerEphemeralHandle: EphemeralText = new EphemeralText('one-shot');
export const consumerEphemeralConsumed: boolean = consumerEphemeralHandle.consumed;
export const consumerEphemeralTake: () => string = () => consumerEphemeralHandle.take();

export const consumerLexicalSession: LexicalIndexSession = openLexicalIndexSession(
  consumerMemoryService,
  { personaId },
);
export const consumerVectorFactory: VectorIndexFactory = createInMemoryVectorIndexFactory();
export const consumerEmbeddingProvider: EmbeddingProvider = createDeterministicEmbeddingProvider();
export const consumerVectorSession = (): VectorIndexSession =>
  openVectorIndexSession(consumerMemoryService, {
    personaId,
    embeddingProvider: consumerEmbeddingProvider,
    dimension: consumerEmbeddingProvider.dimension,
  });
export const consumerVectorCache: VolatileVectorIndexCache = createVolatileVectorIndexCache();
export const consumerMemoryErrorIsError: boolean = isMemoryGraphError(
  new MemoryGraphError('memory_decrypt_failed'),
);
export const consumerMemoryFragmentId: string = CONSUMER_FRAGMENT;

export const consumerAllocatedMemoryNode = allocateMemoryNodeId({
  now: () => 0,
  randomBytes: zeroEntropy,
});
export const consumerAllocatedMemoryEdge = allocateMemoryEdgeId({
  now: () => 0,
  randomBytes: zeroEntropy,
});
export const consumerAllocatedMemoryFragment = allocateMemoryFragmentId({
  now: () => 0,
  randomBytes: zeroEntropy,
});
// @ts-expect-error a memory node id is not a memory edge id
export const consumerMemoryNodeIsNotEdge: ReturnType<typeof allocateMemoryEdgeId> =
  allocateMemoryNodeId({ now: () => 0, randomBytes: zeroEntropy });

// --- SH-013 E4 package-name consumer boundary (factual-record) ---------------
export const consumerFactualError: FactualRecordError = new FactualRecordError(
  'factual_gate_denied',
);
export const consumerFactualErrorCodes: readonly string[] = FACTUAL_RECORD_ERROR_CODES;
export const consumerFactualErrorIsError: boolean = isFactualRecordError(consumerFactualError);
export const consumerFactualEmptyProvider: KeyProvider = createEmptyKeyProvider();
export const consumerFactualNoticeVersion: string = COMPLETE_RECORD_NOTICE_VERSION;
export const consumerFactualNoticeStatements: readonly string[] = COMPLETE_RECORD_NOTICE.statements;
export const consumerFactualService: FactualRecordService = createFactualRecordService({
  store,
  keyProvider: consumerMemoryKeyProvider,
  now: () => 0,
});
export const consumerFactualRandomBytes = createFactualRecordService({
  store,
  keyProvider: consumerMemoryKeyProvider,
  // @ts-expect-error the public factory never accepts randomBytes/nonce injection
  randomBytes: zeroEntropy,
});
// @ts-expect-error keyProvider is required (injection-only key supply)
export const consumerFactualNoProvider = createFactualRecordService({ store });
export const consumerFactualMode: SecurityModeView = consumerFactualService.getMode(personaId);
export const consumerFactualSwitch: SecurityModeSwitchResult = consumerFactualService.switchMode({
  personaId,
  targetMode: 'complete_record',
  actor: 'operator',
  disposition: 'new_records_only',
  noticeVersion: COMPLETE_RECORD_NOTICE_VERSION,
});

// --- SH-013 E6 contracts / activation / read-service consumer boundary ------

const consumerPersonaEpoch = 1 as PersonaEpoch;
export const consumerSeedNode: MemoryNodeId = 'mem_01JQ8Z3K5M7P9R2T4V6X8ZA001' as MemoryNodeId;
export const consumerReadRequest: MemoryReadRequest = {
  personaId: CONSUMER_PERSONA,
  limit: 20,
  seedNodeIds: [consumerSeedNode],
};
export const consumerReadRequestBare: MemoryReadRequest = { personaId: CONSUMER_PERSONA };
export const consumerReadSeedMode: MemoryReadSeedMode = 'baseline';
export const consumerReadRequestBaseline: MemoryReadRequest = {
  personaId: CONSUMER_PERSONA,
  seedMode: consumerReadSeedMode,
};
export const consumerBadReadSeedMode: MemoryReadRequest = {
  personaId: CONSUMER_PERSONA,
  // @ts-expect-error seedMode is only explicit | baseline
  seedMode: 'auto',
};
export const consumerBadReadSeed: MemoryReadRequest = {
  personaId: CONSUMER_PERSONA,
  // @ts-expect-error a PersonaId is not a MemoryNodeId seed
  seedNodeIds: [CONSUMER_PERSONA],
};
// The published association port only accepts opaque IDs and calibrated strengths.
export const semanticWindow: AssociationReadRequest = {
  personaId: CONSUMER_PERSONA,
  phase: 'prepare',
  selection: { seedMode: 'explicit', seedNodeIds: [consumerSeedNode] },
};
export const noSemanticText: AssociationReadRequest = {
  ...semanticWindow,
  // @ts-expect-error a raw query must stay in local adapter code
  text: 'outside the transport',
};
export const noSemanticVectors: AssociationReadRequest = {
  personaId: CONSUMER_PERSONA,
  phase: 'resolve',
  selection: { seedMode: 'baseline' },
  receipt: 'a'.repeat(32),
  // @ts-expect-error one number per passage, never a raw embedding
  scores: [new Float32Array([1])],
};
export const consumerActiveSet: ActiveMemorySet = {
  personaId: CONSUMER_PERSONA,
  baseEpoch: consumerPersonaEpoch,
  nodes: [],
  edges: [],
  fragments: [],
};
export const consumerBadActiveSetEpoch: ActiveMemorySet = {
  ...consumerActiveSet,
  // @ts-expect-error ActiveMemorySet.baseEpoch is PersonaEpoch, not node ContentEpoch
  baseEpoch: 1 as ContentEpoch,
};
export const consumerFragmentBudget: MemoryReadFragmentBudget = {
  maxFragments: 256,
  maxBytes: 262_144,
  returnedFragments: 0,
  returnedBytes: 0,
  truncated: false,
};
export const consumerReadResponse: MemoryReadResponse = {
  baseVersion: 0,
  activeSet: consumerActiveSet,
  truncated: false,
  fragmentBudget: consumerFragmentBudget,
};

export const consumerActivationDefaults: ActivationParams = ACTIVATION_DEFAULTS;
export const consumerActivationErrors: readonly string[] = ACTIVATION_ERROR_CODES;
export const consumerActivationHubFactor: number = activationHubFactor(16, 8);
export const consumerActivationSnapshot: ActivationGraphSnapshot = {
  personaId,
  nodes: [],
  edges: [],
};
export const consumerActivationInput: ActivationStepInput = {
  personaId,
  baseEpoch: consumerPersonaEpoch,
  now: 0,
  dtMs: 0,
  seeds: [],
  graph: consumerActivationSnapshot,
};
export const consumerActivationResult: ActivationResult = stepActivation(consumerActivationInput);
export const consumerActivationEngine: ActivationEngine = createActivationEngine();
export const consumerActivationClosedError: ActivationError = new ActivationError(
  'activation_state_closed',
);

// --- SH-013 E7 memory-dynamics consumer boundary -----------------------------
export const consumerDynamicsOptions: MemoryDynamicsOptions = {
  store,
  keyProvider: consumerMemoryKeyProvider,
  now: () => 0,
};
export const consumerDynamics: MemoryDynamicsService =
  createMemoryDynamics(consumerDynamicsOptions);
export const consumerDynamicsInput: ForgetPersonaInput = {
  personaId: CONSUMER_PERSONA,
  reasonCode: 'consumer_check',
};
export const consumerDynamicsResult: ForgetPersonaResult =
  consumerDynamics.forgetPersona(consumerDynamicsInput);
export const consumerDynamicsError: MemoryDynamicsError = new MemoryDynamicsError(
  'memory_dynamics_persona_not_found',
);
export const consumerDynamicsErrorCodes: readonly string[] = MEMORY_DYNAMICS_ERROR_CODES;
export const consumerDynamicsErrorIsError: boolean = isMemoryDynamicsError(consumerDynamicsError);
// @ts-expect-error keyProvider is required (fail-closed injection)
export const consumerDynamicsNoProvider = createMemoryDynamics({ store });

export const consumerReadServiceOptions: MemoryReadServiceOptions = {
  store,
  memoryGraph: consumerMemoryService,
  logger: consumerLogger,
  now: () => 0,
};
export const consumerReadService: MemoryReadService = createMemoryReadService(
  consumerReadServiceOptions,
);
export const consumerReadInput: ReadMemoryInput = {
  body: consumerReadRequest,
  boundPersonaId: CONSUMER_PERSONA,
};
export const consumerConsolidationPolicy: Partial<ConsolidationPolicy> = {
  recallTrigger: 'rendered',
};
export const consumerObservation: BeginConsolidationResult = beginObservedConsolidation({
  store,
  personaId: CONSUMER_PERSONA,
  reader: consumerReadService,
  policy: consumerConsolidationPolicy,
});
if (consumerObservation.status === 'ready') {
  const read = consumerObservation.read(consumerReadInput);
  read.rendered?.(read.response.activeSet.nodes.map((node) => node.nodeId));
  // @ts-expect-error observations must be explicitly complete for settlement
  consumerObservation.finish();
  consumerObservation.cancel();
}
// @ts-expect-error memoryGraph is required for the read service
export const consumerReadServiceWithoutGraph = createMemoryReadService({ store });
