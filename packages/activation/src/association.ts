/** SH-015. One bounded wave per tick over a private numeric snapshot. */
import {
  isMemoryRelation,
  isPersonaId,
  type MemoryNodeId,
  type PersonaEpoch,
} from '@soul-harness/contracts';
import {
  ASSOCIATION_LIMITS as limits,
  copyNode,
  matchCues,
  type AssociationNode,
  type AssociationTick,
} from './cues.js';
import { compareNodes, edgeFactor, hubFactor, invalid, prepareGraph } from './engine.js';
import { ActivationError } from './errors.js';
import {
  ACTIVATION_DEFAULTS,
  type ActivatedEdge,
  type ActivatedNode,
  type ActivationGraphEdge,
  type ActivationGraphSnapshot,
} from './types.js';

export interface AssociationGraph extends ActivationGraphSnapshot {
  readonly baseEpoch: PersonaEpoch;
  readonly nodes: readonly AssociationNode[];
}

export interface AssociationOptions {
  /** Absent disables exploration. Nonzero uint32 selects a reproducible sequence. */
  readonly explorationSeed?: number;
}

export interface AssociationFrame {
  readonly personaId: AssociationGraph['personaId'];
  readonly baseEpoch: PersonaEpoch;
  readonly now: number;
  readonly foci: Readonly<Record<'semantic' | 'emotion' | 'context', readonly MemoryNodeId[]>>;
  readonly nodes: readonly ActivatedNode[];
  /** Only transmissions accepted this tick, oriented in the direction of travel. */
  readonly edges: readonly ActivatedEdge[];
  readonly exploredNodeId: MemoryNodeId | null;
  readonly expansions: number;
  readonly budgetHit: boolean;
  readonly truncatedNodes: boolean;
  readonly truncatedCues: boolean;
  readonly idle: boolean;
}

export interface AssociationSession {
  readonly closed: boolean;
  step(tick: AssociationTick): AssociationFrame;
  dispose(): void;
}

interface Signal extends ActivatedNode {
  readonly depth: number;
  readonly edge: ActivatedEdge;
}

function copyEdge(input: ActivationGraphEdge): ActivationGraphEdge {
  if (!input || typeof input !== 'object') invalid('graph.edges');
  const {
    edgeId,
    personaId,
    srcId,
    dstId,
    relation,
    weight,
    gain,
    decay,
    confidence,
    directional,
  } = input;
  if (!isMemoryRelation(relation)) invalid('graph.edges.relation');
  if (
    weight < 0 ||
    weight > 1 ||
    gain < 0 ||
    decay < 0 ||
    decay > 1 ||
    confidence < 0 ||
    confidence > 1
  )
    invalid('graph.edges.factor');
  return {
    edgeId,
    personaId,
    srcId,
    dstId,
    relation,
    weight,
    gain,
    decay,
    confidence,
    directional,
  };
}

function compile(input: AssociationGraph) {
  if (
    !input ||
    !isPersonaId(input.personaId) ||
    !Number.isSafeInteger(input.baseEpoch) ||
    input.baseEpoch < 1
  )
    invalid('graph');
  if (!Array.isArray(input.nodes) || input.nodes.length > limits.maxNodes) invalid('graph.nodes');
  if (!Array.isArray(input.edges) || input.edges.length > limits.maxEdges) invalid('graph.edges');
  const nodes = input.nodes.map(copyNode);
  const graph = prepareGraph(input.personaId, nodes, input.edges.map(copyEdge));
  const profiles = new Map<MemoryNodeId, AssociationNode>();
  for (const node of nodes) if (graph.nodes.has(node.nodeId)) profiles.set(node.nodeId, node);
  return {
    personaId: input.personaId,
    baseEpoch: input.baseEpoch,
    profiles,
    outgoing: graph.outgoing,
    degree: graph.degree,
  };
}

type Graph = ReturnType<typeof compile>;

function spread(
  graph: Graph,
  active: ReadonlyMap<MemoryNodeId, number>,
  frontier: ReadonlyMap<MemoryNodeId, number>,
  seeds: ReadonlyMap<MemoryNodeId, number>,
  random: number | undefined,
  previousEvents: ReadonlySet<MemoryNodeId> | undefined,
) {
  const sources = [];
  for (const [nodeId, depth] of frontier) {
    const activation = active.get(nodeId);
    const outgoing = graph.outgoing.get(nodeId);
    if (activation === undefined || !outgoing?.length) continue;
    const hub = hubFactor(graph.degree.get(nodeId) ?? 0, ACTIVATION_DEFAULTS.hubDegreeThreshold);
    sources.push({ nodeId, depth, activation, outgoing, hub });
  }
  sources.sort(compareNodes);
  let expansions = 0;
  let budgetHit = false;
  const peak = previousEvents && new Map<MemoryNodeId, number>();
  const candidates: {
    src: MemoryNodeId;
    dst: MemoryNodeId;
    edge: ActivationGraphEdge;
    activation: number;
    depth: number;
  }[] = [];
  // Round-robin by edge position. A hub cannot exhaust the entire allowance
  // before another focus has examined even its first edge.
  rounds: for (let i = 0; ; i++) {
    let pending = false;
    for (const source of sources) {
      const arc = source.outgoing[i];
      if (!arc) continue;
      if (expansions === limits.maxExpansions) {
        budgetHit = true;
        break rounds;
      }
      pending = true;
      expansions++;
      // Inhibition of return: no feedback into a still-active node.
      if (active.has(arc.to) || seeds.has(arc.to)) continue;
      const activation =
        source.activation * source.hub * limits.damping * Math.min(1, edgeFactor(arc.edge));
      if (activation < limits.threshold) continue;
      const src = source.nodeId;
      if (previousEvents?.has(src)) peak?.set(src, Math.max(peak.get(src) ?? 0, activation));
      candidates.push({ src, dst: arc.to, edge: arc.edge, activation, depth: source.depth + 1 });
    }
    if (!pending) break;
  }

  // Only a bound event's first hop competes with its own strongest path.
  // Compare adjusted transmissions across sources, without rescanning edges.
  const best = new Map<MemoryNodeId, Signal>();
  for (const { src, dst, edge, activation: raw, depth } of candidates) {
    const max = peak?.get(src);
    const activation = max === undefined ? raw : raw * (raw / max);
    if (activation < limits.threshold || activation <= (best.get(dst)?.activation ?? 0)) continue;
    best.set(dst, {
      nodeId: dst,
      activation,
      depth,
      edge: { edgeId: edge.edgeId, srcId: src, dstId: dst, relation: edge.relation, activation },
    });
  }

  const chosen: Signal[] = [];
  const alternatives: Signal[] = [];
  const counts = new Map<MemoryNodeId, number>();
  for (const signal of [...best.values()].sort(compareNodes)) {
    const src = signal.edge.srcId;
    const count = counts.get(src) ?? 0;
    (count < limits.perSource ? chosen : alternatives).push(signal);
    counts.set(src, count + 1);
  }
  let explored: Signal | undefined;
  if (random !== undefined && alternatives.length) {
    // xorshift32 is used only for repeatable route selection.
    random ^= random << 13;
    random ^= random >>> 17;
    random ^= random << 5;
    random >>>= 0;
    explored = alternatives[Math.floor((random / 0x1_0000_0000) * alternatives.length)]!;
    chosen.push(explored);
  }
  return { chosen, explored, random, expansions, budgetHit };
}

export function createAssociationSession(
  input: AssociationGraph,
  options: AssociationOptions = {},
): AssociationSession {
  if (!options || typeof options !== 'object') invalid('options');
  let random = options.explorationSeed;
  if (random !== undefined && (!Number.isSafeInteger(random) || random < 1 || random > 0xffffffff))
    invalid('explorationSeed');
  let graph: Graph | undefined = compile(input);
  let last: number | undefined;
  let active = new Map<MemoryNodeId, number>();
  let frontier = new Map<MemoryNodeId, number>();
  let previousEvents: ReadonlySet<MemoryNodeId> | undefined;
  let busy = false;

  function step(tick: AssociationTick): AssociationFrame {
    if (!graph || busy) throw new ActivationError('activation_state_closed');
    busy = true;
    try {
      const { personaId, baseEpoch, profiles } = graph;
      const now = tick?.now;
      if (!Number.isSafeInteger(now) || now < 0 || (last !== undefined && now <= last))
        invalid('now');
      const { seeds, foci, truncatedCues, boundEvents } = matchCues(
        profiles,
        tick,
        personaId,
        baseEpoch,
      );
      if (!graph) throw new ActivationError('activation_state_closed');
      const decay = 0.5 ** ((now - (last ?? now)) / limits.halfLifeMs);
      const current = new Map<MemoryNodeId, number>();
      for (const [nodeId, value] of active) {
        const strength = value * decay;
        if (strength >= limits.threshold) current.set(nodeId, strength);
      }
      // Propagate only the surviving energy from the previous tick. A repeated
      // cue neither cancels that pulse nor resurrects one after a long pause.
      const wave = spread(graph, current, frontier, seeds, random, previousEvents);
      for (const [nodeId, value] of seeds) {
        current.set(nodeId, Math.max(current.get(nodeId) ?? 0, value));
      }
      for (const signal of wave.chosen) current.set(signal.nodeId, signal.activation);
      const ordered = [...current].map(([nodeId, activation]) => ({ nodeId, activation }));
      ordered.sort(
        (a, b) => Number(seeds.has(b.nodeId)) - Number(seeds.has(a.nodeId)) || compareNodes(a, b),
      );
      const nodes = ordered.slice(0, limits.maxActive).sort(compareNodes);
      const retained = new Map(nodes.map((n) => [n.nodeId, n.activation]));
      const next = new Map<MemoryNodeId, number>();
      for (const nodeId of seeds.keys()) next.set(nodeId, 0);
      const edges: ActivatedEdge[] = [];
      for (const signal of wave.chosen) {
        if (!retained.has(signal.nodeId)) continue;
        if (signal.depth < limits.maxHops) next.set(signal.nodeId, signal.depth);
        if (retained.has(signal.edge.srcId)) edges.push(signal.edge);
      }
      const explored = wave.explored?.nodeId;
      last = now;
      random = wave.random;
      active = retained;
      frontier = next;
      previousEvents = boundEvents;
      return {
        personaId,
        baseEpoch,
        now,
        nodes,
        edges,
        foci,
        exploredNodeId: explored && retained.has(explored) ? explored : null,
        expansions: wave.expansions,
        budgetHit: wave.budgetHit,
        truncatedNodes: ordered.length > nodes.length,
        truncatedCues,
        idle: nodes.length === 0,
      };
    } finally {
      busy = false;
    }
  }
  return {
    step,
    get closed() {
      return !graph;
    },
    dispose() {
      graph = undefined;
      active.clear();
      frontier.clear();
      previousEvents = undefined;
    },
  };
}
