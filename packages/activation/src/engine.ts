import {
  isMemoryEdgeId,
  isMemoryLifecycle,
  isMemoryNodeId,
  isPersonaId,
  type ContentEpoch,
  type MemoryEdgeId,
  type MemoryNodeId,
  type PersonaEpoch,
  type PersonaId,
} from '@soul-harness/contracts';

import { ActivationError } from './errors.js';
import {
  ACTIVATION_DEFAULTS,
  ACTIVATION_LIMITS,
  type ActivationEngine,
  type ActivationGraphEdge,
  type ActivationGraphNode,
  type ActivationParams,
  type ActivationResult,
  type ActivationSeed,
  type ActivationStepInput,
  type ActivatedEdge,
  type ActivatedNode,
} from './types.js';

interface PersonaActivationState {
  baseEpoch: PersonaEpoch;
  updatedAt: number;
  readonly activations: Map<MemoryNodeId, number>;
  readonly contentEpochs: Map<MemoryNodeId, ContentEpoch>;
}

interface DirectedEdge {
  readonly to: MemoryNodeId;
  readonly edge: ActivationGraphEdge;
}

interface PreparedGraph {
  readonly nodes: ReadonlyMap<MemoryNodeId, ActivationGraphNode>;
  readonly edges: readonly ActivationGraphEdge[];
  readonly outgoing: ReadonlyMap<MemoryNodeId, readonly DirectedEdge[]>;
  readonly degree: ReadonlyMap<MemoryNodeId, number>;
}

export function invalid(field: string): never {
  throw new ActivationError('activation_invalid_input', { field });
}

function isSafeNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function assertPositiveEpoch(value: unknown, field: string): asserts value is PersonaEpoch {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) invalid(field);
}

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function resolveParams(input?: Partial<ActivationParams>): ActivationParams {
  if (input !== undefined && (typeof input !== 'object' || input === null)) invalid('params');
  const merged: ActivationParams = { ...ACTIVATION_DEFAULTS, ...(input ?? {}) };
  const definitions: readonly (readonly [keyof ActivationParams, number, number, boolean])[] = [
    ['maxHops', ACTIVATION_LIMITS.maxHops.min, ACTIVATION_LIMITS.maxHops.max, true],
    ['hopDamping', ACTIVATION_LIMITS.hopDamping.min, ACTIVATION_LIMITS.hopDamping.max, false],
    ['halfLifeMs', ACTIVATION_LIMITS.halfLifeMs.min, ACTIVATION_LIMITS.halfLifeMs.max, false],
    ['threshold', ACTIVATION_LIMITS.threshold.min, ACTIVATION_LIMITS.threshold.max, false],
    [
      'hubDegreeThreshold',
      ACTIVATION_LIMITS.hubDegreeThreshold.min,
      ACTIVATION_LIMITS.hubDegreeThreshold.max,
      true,
    ],
    [
      'propagationBudget',
      ACTIVATION_LIMITS.propagationBudget.min,
      ACTIVATION_LIMITS.propagationBudget.max,
      true,
    ],
    [
      'maxVisitedNodes',
      ACTIVATION_LIMITS.maxVisitedNodes.min,
      ACTIVATION_LIMITS.maxVisitedNodes.max,
      true,
    ],
    [
      'maxActiveNodes',
      ACTIVATION_LIMITS.maxActiveNodes.min,
      ACTIVATION_LIMITS.maxActiveNodes.max,
      true,
    ],
    [
      'maxActiveEdges',
      ACTIVATION_LIMITS.maxActiveEdges.min,
      ACTIVATION_LIMITS.maxActiveEdges.max,
      true,
    ],
    [
      'maxActiveFragments',
      ACTIVATION_LIMITS.maxActiveFragments.min,
      ACTIVATION_LIMITS.maxActiveFragments.max,
      true,
    ],
    ['maxSeeds', ACTIVATION_LIMITS.maxSeeds.min, ACTIVATION_LIMITS.maxSeeds.max, true],
    [
      'activationMax',
      ACTIVATION_LIMITS.activationMax.min,
      ACTIVATION_LIMITS.activationMax.max,
      false,
    ],
  ];
  for (const [key, min, max, integer] of definitions) {
    const value = merged[key];
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < min ||
      value > max ||
      (integer && !Number.isSafeInteger(value))
    ) {
      invalid(`params.${key}`);
    }
  }
  return merged;
}

function validateGraphEdge(edge: ActivationGraphEdge, personaId: PersonaId): void {
  if (typeof edge !== 'object' || edge === null) invalid('graph.edges');
  if (!isMemoryEdgeId(edge.edgeId)) invalid('graph.edges.edgeId');
  if (edge.personaId !== personaId) invalid('graph.edges.personaId');
  if (!isMemoryNodeId(edge.srcId) || !isMemoryNodeId(edge.dstId)) invalid('graph.edges.endpoint');
  if (edge.srcId === edge.dstId) invalid('graph.edges.selfLoop');
  if (typeof edge.relation !== 'string' || edge.relation.length === 0)
    invalid('graph.edges.relation');
  for (const field of ['weight', 'gain', 'decay', 'confidence'] as const) {
    const value = edge[field];
    if (typeof value !== 'number' || !Number.isFinite(value)) invalid(`graph.edges.${field}`);
  }
  if (typeof edge.directional !== 'boolean') invalid('graph.edges.directional');
}

export function prepareGraph(
  personaId: PersonaId,
  nodesInput: readonly ActivationGraphNode[],
  edgesInput: readonly ActivationGraphEdge[],
): PreparedGraph {
  if (!Array.isArray(nodesInput)) invalid('graph.nodes');
  if (!Array.isArray(edgesInput)) invalid('graph.edges');

  const allNodes = new Map<MemoryNodeId, ActivationGraphNode>();
  for (const node of nodesInput) {
    if (typeof node !== 'object' || node === null) invalid('graph.nodes');
    if (!isMemoryNodeId(node.nodeId)) invalid('graph.nodes.nodeId');
    if (node.personaId !== personaId) invalid('graph.nodes.personaId');
    if (!isMemoryLifecycle(node.lifecycle)) invalid('graph.nodes.lifecycle');
    if (
      node.contentEpoch !== undefined &&
      (typeof node.contentEpoch !== 'number' ||
        !Number.isSafeInteger(node.contentEpoch) ||
        node.contentEpoch < 1)
    ) {
      invalid('graph.nodes.contentEpoch');
    }
    if (allNodes.has(node.nodeId)) invalid('graph.nodes.duplicate');
    allNodes.set(node.nodeId, node);
  }

  const eligible = new Map<MemoryNodeId, ActivationGraphNode>();
  for (const [nodeId, node] of allNodes) {
    if (node.lifecycle === 'ACTIVE' || node.lifecycle === 'FADING') eligible.set(nodeId, node);
  }

  const edges: ActivationGraphEdge[] = [];
  const seenEdges = new Set<MemoryEdgeId>();
  for (const edge of edgesInput) {
    validateGraphEdge(edge, personaId);
    if (seenEdges.has(edge.edgeId)) invalid('graph.edges.duplicate');
    seenEdges.add(edge.edgeId);
    if (!eligible.has(edge.srcId) || !eligible.has(edge.dstId)) continue;
    edges.push(edge);
  }

  const outgoing = new Map<MemoryNodeId, DirectedEdge[]>();
  const degree = new Map<MemoryNodeId, number>();
  const addOut = (from: MemoryNodeId, to: MemoryNodeId, edge: ActivationGraphEdge): void => {
    const list = outgoing.get(from);
    if (list === undefined) {
      outgoing.set(from, [{ to, edge }]);
    } else {
      list.push({ to, edge });
    }
  };
  for (const edge of edges) {
    addOut(edge.srcId, edge.dstId, edge);
    if (!edge.directional) addOut(edge.dstId, edge.srcId, edge);
    degree.set(edge.srcId, (degree.get(edge.srcId) ?? 0) + 1);
    degree.set(edge.dstId, (degree.get(edge.dstId) ?? 0) + 1);
  }
  const outgoingSorted = new Map<MemoryNodeId, readonly DirectedEdge[]>();
  for (const [nodeId, list] of outgoing) {
    const sorted = [...list].sort((left, right) => {
      const byEdge = left.edge.edgeId.localeCompare(right.edge.edgeId);
      if (byEdge !== 0) return byEdge;
      return left.to.localeCompare(right.to);
    });
    outgoingSorted.set(nodeId, sorted);
  }
  return { nodes: eligible, edges, outgoing: outgoingSorted, degree };
}

export function edgeFactor(edge: ActivationGraphEdge): number {
  return (
    clamp01(edge.weight) *
    Math.max(0, edge.gain) *
    clamp01(edge.confidence) *
    clamp01(1 - edge.decay)
  );
}

export function hubFactor(degree: number, threshold: number): number {
  if (degree <= threshold) return 1;
  return Math.min(1, threshold / degree);
}

export function compareNodes(left: ActivatedNode, right: ActivatedNode): number {
  const byActivation = right.activation - left.activation;
  if (byActivation !== 0) return byActivation;
  return left.nodeId.localeCompare(right.nodeId);
}

function normalizeSeeds(
  seedsInput: readonly ActivationSeed[],
  graph: PreparedGraph,
  params: ActivationParams,
): { readonly seeds: ReadonlyMap<MemoryNodeId, number>; readonly truncated: boolean } {
  if (!Array.isArray(seedsInput)) invalid('seeds');
  const aggregated = new Map<MemoryNodeId, number>();
  for (const seed of seedsInput) {
    if (typeof seed !== 'object' || seed === null) invalid('seeds');
    if (!isMemoryNodeId(seed.nodeId)) invalid('seeds.nodeId');
    if (!isFiniteNonNegative(seed.activation)) invalid('seeds.activation');
    if (!graph.nodes.has(seed.nodeId)) invalid('seeds.nodeId');
    const value = Math.min(params.activationMax, seed.activation);
    const previous = aggregated.get(seed.nodeId);
    if (previous === undefined || value > previous) aggregated.set(seed.nodeId, value);
  }
  const ordered = [...aggregated.entries()].sort((left, right) => {
    const byValue = right[1] - left[1];
    if (byValue !== 0) return byValue;
    return left[0].localeCompare(right[0]);
  });
  if (ordered.length > params.maxSeeds) {
    return {
      seeds: new Map(ordered.slice(0, params.maxSeeds)),
      truncated: true,
    };
  }
  return { seeds: new Map(ordered), truncated: false };
}

function validateStepInput(input: ActivationStepInput): void {
  if (typeof input !== 'object' || input === null) invalid('input');
  if (!isPersonaId(input.personaId)) invalid('personaId');
  if (input.graph === null || typeof input.graph !== 'object') invalid('graph');
  if (input.graph.personaId !== input.personaId) invalid('graph.personaId');
  assertPositiveEpoch(input.baseEpoch, 'baseEpoch');
  if (!isSafeNonNegativeInteger(input.now)) invalid('now');
  if (!isFiniteNonNegative(input.dtMs)) invalid('dtMs');
}

function executeStep(
  input: ActivationStepInput,
  prior: PersonaActivationState | undefined,
): { readonly result: ActivationResult; readonly nextState: PersonaActivationState } {
  validateStepInput(input);
  const params = resolveParams(input.params);
  const graph = prepareGraph(input.personaId, input.graph.nodes, input.graph.edges);
  const normalizedSeeds = normalizeSeeds(input.seeds, graph, params);

  const decayFactor = Math.pow(0.5, input.dtMs / params.halfLifeMs);
  const current = new Map<MemoryNodeId, number>();
  const nextContentEpochs = new Map<MemoryNodeId, ContentEpoch>();

  if (prior !== undefined && prior.baseEpoch === input.baseEpoch) {
    for (const [nodeId, value] of prior.activations) {
      const node = graph.nodes.get(nodeId);
      if (node === undefined) continue;
      const priorEpoch = prior.contentEpochs.get(nodeId);
      if (
        node.contentEpoch !== undefined &&
        priorEpoch !== undefined &&
        node.contentEpoch !== priorEpoch
      ) {
        continue;
      }
      const decayed = value * decayFactor;
      if (Number.isFinite(decayed) && decayed > 0) current.set(nodeId, decayed);
    }
  }

  for (const [nodeId, activation] of normalizedSeeds.seeds) {
    const previous = current.get(nodeId);
    if (previous === undefined || activation > previous) current.set(nodeId, activation);
  }

  let budgetHit = false;
  let expansions = 0;
  const visited = new Set<MemoryNodeId>(current.keys());

  // Hop 1 propagates only entry seeds; each later hop propagates only nodes
  // that received fresh energy in the previous hop. Decayed prior state stays
  // visible in the active set but does not re-propagate by itself.
  let frontier: ActivatedNode[] = [];
  for (const [nodeId, activation] of normalizedSeeds.seeds) {
    if (activation >= params.threshold) frontier.push({ nodeId, activation });
  }
  frontier.sort(compareNodes);

  for (let hop = 1; hop <= params.maxHops && frontier.length > 0; hop += 1) {
    const next = new Map<MemoryNodeId, number>();
    for (const [nodeId, activation] of current) {
      if (activation >= params.threshold) next.set(nodeId, activation);
    }
    const received = new Set<MemoryNodeId>();
    let stop = false;

    for (const source of frontier) {
      const sourceEdges = graph.outgoing.get(source.nodeId) ?? [];
      for (const directed of sourceEdges) {
        if (expansions >= params.propagationBudget) {
          budgetHit = true;
          stop = true;
          break;
        }
        if (!visited.has(directed.to)) {
          if (visited.size >= params.maxVisitedNodes) {
            budgetHit = true;
            stop = true;
            break;
          }
          visited.add(directed.to);
        }
        expansions += 1;
        const contribution =
          source.activation *
          edgeFactor(directed.edge) *
          params.hopDamping *
          hubFactor(graph.degree.get(source.nodeId) ?? 0, params.hubDegreeThreshold);
        if (!(contribution > 0) || !Number.isFinite(contribution)) continue;
        const previous = next.get(directed.to) ?? 0;
        const updated = Math.min(params.activationMax, previous + contribution);
        if (updated > previous) {
          next.set(directed.to, updated);
          received.add(directed.to);
        }
      }
      if (stop) break;
    }

    current.clear();
    for (const [nodeId, activation] of next) {
      if (activation >= params.threshold) current.set(nodeId, activation);
    }
    frontier = [];
    for (const nodeId of received) {
      const activation = current.get(nodeId);
      if (activation !== undefined && activation >= params.threshold) {
        frontier.push({ nodeId, activation });
      }
    }
    frontier.sort(compareNodes);
    if (stop) break;
  }

  const candidates: ActivatedNode[] = [];
  for (const [nodeId, activation] of current) {
    if (activation >= params.threshold) candidates.push({ nodeId, activation });
  }
  candidates.sort(compareNodes);
  const truncatedNodes = candidates.length > params.maxActiveNodes;
  const activeNodes = candidates.slice(0, params.maxActiveNodes);
  const activeMap = new Map<MemoryNodeId, number>();
  for (const node of activeNodes) activeMap.set(node.nodeId, node.activation);

  const edgeCandidates: ActivatedEdge[] = [];
  for (const edge of graph.edges) {
    const srcActivation = activeMap.get(edge.srcId);
    const dstActivation = activeMap.get(edge.dstId);
    if (srcActivation === undefined || dstActivation === undefined) continue;
    const forward =
      srcActivation *
      edgeFactor(edge) *
      params.hopDamping *
      hubFactor(graph.degree.get(edge.srcId) ?? 0, params.hubDegreeThreshold);
    const reverse = edge.directional
      ? 0
      : dstActivation *
        edgeFactor(edge) *
        params.hopDamping *
        hubFactor(graph.degree.get(edge.dstId) ?? 0, params.hubDegreeThreshold);
    const activation = Math.min(params.activationMax, forward + reverse);
    if (!(activation > 0) || !Number.isFinite(activation)) continue;
    edgeCandidates.push({
      edgeId: edge.edgeId,
      srcId: edge.srcId,
      dstId: edge.dstId,
      relation: edge.relation,
      activation,
    });
  }
  edgeCandidates.sort((left, right) => {
    const byActivation = right.activation - left.activation;
    if (byActivation !== 0) return byActivation;
    return left.edgeId.localeCompare(right.edgeId);
  });
  const truncatedEdges = edgeCandidates.length > params.maxActiveEdges;
  const activeEdges = edgeCandidates.slice(0, params.maxActiveEdges);

  for (const node of activeNodes) {
    const nodeView = graph.nodes.get(node.nodeId);
    if (nodeView?.contentEpoch !== undefined) {
      nextContentEpochs.set(node.nodeId, nodeView.contentEpoch);
    }
  }

  return {
    result: {
      personaId: input.personaId,
      baseEpoch: input.baseEpoch,
      nodes: activeNodes,
      edges: activeEdges,
      budgetHit,
      truncatedNodes,
      truncatedEdges,
      truncatedSeeds: normalizedSeeds.truncated,
    },
    nextState: {
      baseEpoch: input.baseEpoch,
      updatedAt: input.now,
      activations: activeMap,
      contentEpochs: nextContentEpochs,
    },
  };
}

/** Pure one-shot activation step (no prior state). Never reads content or writes anything. */
export function stepActivation(input: ActivationStepInput): ActivationResult {
  return executeStep(input, undefined).result;
}

export interface CreateActivationEngineOptions {
  readonly defaults?: Partial<ActivationParams>;
}

export function createActivationEngine(
  options: CreateActivationEngineOptions = {},
): ActivationEngine {
  if (typeof options !== 'object' || options === null) invalid('options');
  const defaults = resolveParams(options.defaults);
  let closed = false;
  const states = new Map<PersonaId, PersonaActivationState>();

  const ensureOpen = (): void => {
    if (closed) throw new ActivationError('activation_state_closed');
  };

  const engine: ActivationEngine = {
    get closed(): boolean {
      return closed;
    },
    step(input: ActivationStepInput): ActivationResult {
      ensureOpen();
      const effective: ActivationStepInput =
        input.params === undefined
          ? { ...input, params: defaults }
          : { ...input, params: { ...defaults, ...input.params } };
      const prior = states.get(effective.personaId);
      const { result, nextState } = executeStep(effective, prior);
      states.set(effective.personaId, nextState);
      return result;
    },
    resetPersona(personaId: PersonaId): void {
      ensureOpen();
      if (!isPersonaId(personaId)) invalid('personaId');
      states.delete(personaId);
    },
    invalidateNode(personaId: PersonaId, nodeId: MemoryNodeId, contentEpoch?: ContentEpoch): void {
      ensureOpen();
      if (!isPersonaId(personaId)) invalid('personaId');
      if (!isMemoryNodeId(nodeId)) invalid('nodeId');
      if (
        contentEpoch !== undefined &&
        (typeof contentEpoch !== 'number' ||
          !Number.isSafeInteger(contentEpoch) ||
          contentEpoch < 1)
      ) {
        invalid('contentEpoch');
      }
      const state = states.get(personaId);
      if (state === undefined) return;
      state.activations.delete(nodeId);
      const known = state.contentEpochs.get(nodeId);
      if (contentEpoch === undefined || known === undefined || known === contentEpoch) {
        state.contentEpochs.delete(nodeId);
      }
    },
    dispose(): void {
      states.clear();
      closed = true;
    },
  };
  return engine;
}

/** Pure helpers exported for read-service/vector cache keying and tests. */
export function activationHubFactor(degree: number, hubDegreeThreshold: number): number {
  if (typeof degree !== 'number' || !Number.isFinite(degree) || degree < 0) invalid('degree');
  const params = resolveParams({ hubDegreeThreshold });
  return hubFactor(degree, params.hubDegreeThreshold);
}
