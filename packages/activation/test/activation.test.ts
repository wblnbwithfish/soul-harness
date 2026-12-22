import type {
  ContentEpoch,
  MemoryEdgeId,
  MemoryNodeId,
  PersonaEpoch,
  PersonaId,
} from '@soul-harness/contracts';
import { describe, expect, it } from 'vitest';

import {
  ACTIVATION_DEFAULTS,
  ActivationError,
  activationHubFactor,
  createActivationEngine,
  stepActivation,
  type ActivationGraphEdge,
  type ActivationGraphNode,
  type ActivationGraphSnapshot,
  type ActivationSeed,
  type ActivationStepInput,
} from '../src/index.js';

const BODY = '01JQ8Z3K5M7P9R2T4V6X8Z';
const PERSONA = `psn_${BODY}P001` as PersonaId;
const OTHER_PERSONA = `psn_${BODY}P002` as PersonaId;
const EPOCH = 1 as PersonaEpoch;
const CONTENT_EPOCH = 1 as ContentEpoch;

function nodeId(index: number): MemoryNodeId {
  return `mem_${BODY}A${index.toString().padStart(3, '0')}` as MemoryNodeId;
}
function edgeId(index: number): MemoryEdgeId {
  return `edg_${BODY}E${index.toString().padStart(3, '0')}` as MemoryEdgeId;
}

function graphNode(
  index: number,
  overrides: Partial<ActivationGraphNode> = {},
): ActivationGraphNode {
  return {
    nodeId: nodeId(index),
    personaId: PERSONA,
    lifecycle: 'ACTIVE',
    contentEpoch: CONTENT_EPOCH,
    ...overrides,
  };
}

function graphEdge(
  index: number,
  from: number,
  to: number,
  overrides: Partial<ActivationGraphEdge> = {},
): ActivationGraphEdge {
  return {
    edgeId: edgeId(index),
    personaId: PERSONA,
    srcId: nodeId(from),
    dstId: nodeId(to),
    relation: 'Episodic',
    weight: 1,
    gain: 1,
    decay: 0,
    confidence: 1,
    directional: true,
    ...overrides,
  };
}

function graph(
  nodes: readonly ActivationGraphNode[],
  edges: readonly ActivationGraphEdge[],
): ActivationGraphSnapshot {
  return { personaId: PERSONA, nodes, edges };
}

function seed(index: number, activation = 1): ActivationSeed {
  return { nodeId: nodeId(index), activation };
}

function input(overrides: Partial<ActivationStepInput> = {}): ActivationStepInput {
  return {
    personaId: PERSONA,
    baseEpoch: EPOCH,
    now: 1_000,
    dtMs: 0,
    seeds: [],
    graph: graph([], []),
    ...overrides,
  };
}

describe('SH-013 E6 activation numeric engine', () => {
  it('propagates 1-2 hops deterministically with hop damping and edge factors', () => {
    const snapshot = graph(
      [graphNode(1), graphNode(2), graphNode(3)],
      [graphEdge(1, 1, 2), graphEdge(2, 2, 3)],
    );
    const step = input({ seeds: [seed(1, 1)], graph: snapshot });
    const first = stepActivation(step);
    expect(first.nodes.map((node) => [node.nodeId, node.activation])).toEqual([
      [nodeId(1), 1],
      [nodeId(2), 0.5],
      [nodeId(3), 0.25],
    ]);
    expect(first.edges.map((edge) => [edge.edgeId, edge.activation])).toEqual([
      [edgeId(1), 0.5],
      [edgeId(2), 0.25],
    ]);
    expect(first.budgetHit).toBe(false);
    expect(first.truncatedNodes).toBe(false);
    expect(first.truncatedEdges).toBe(false);
    expect(stepActivation(step)).toEqual(first);
  });

  it('honours directional=false, lifecycle filtering and content-free snapshot shape', () => {
    const snapshot = graph(
      [graphNode(1), graphNode(2), graphNode(3, { lifecycle: 'ERASED' })],
      [
        graphEdge(1, 2, 1, {
          directional: false,
          decay: 0.2,
          confidence: 0.7,
          gain: 1.5,
          weight: 0.8,
        }),
        graphEdge(2, 1, 3),
      ],
    );
    const result = stepActivation(
      input({ seeds: [seed(2, 1)], graph: snapshot, params: { maxHops: 1 } }),
    );
    expect(result.nodes.map((node) => node.nodeId)).toEqual([nodeId(2), nodeId(1)]);
    expect(result.nodes[0]?.activation).toBe(1);
    const factor = 0.8 * 1.5 * 0.7 * 0.8;
    expect(result.nodes[1]?.activation).toBeCloseTo(factor * 0.5, 12);
    expect(result.edges.map((edge) => edge.edgeId)).toEqual([edgeId(1)]);
  });

  it('applies lazy decay across engine steps and resets on epoch or contentEpoch changes', () => {
    const engine = createActivationEngine({ defaults: { threshold: 0.01 } });
    const snapshot = graph([graphNode(1), graphNode(2)], [graphEdge(1, 1, 2)]);
    const first = engine.step(input({ now: 1_000, seeds: [seed(1, 1)], graph: snapshot }));
    expect(first.nodes.find((node) => node.nodeId === nodeId(1))?.activation).toBe(1);

    const decayed = engine.step(input({ now: 61_000, dtMs: 60_000, seeds: [], graph: snapshot }));
    expect(decayed.nodes.find((node) => node.nodeId === nodeId(1))?.activation).toBeCloseTo(
      0.5,
      12,
    );
    expect(decayed.nodes.find((node) => node.nodeId === nodeId(2))?.activation).toBeCloseTo(
      0.25,
      12,
    );

    const bumpedEpoch = engine.step(
      input({
        baseEpoch: 2 as PersonaEpoch,
        now: 61_000,
        dtMs: 60_000,
        seeds: [],
        graph: snapshot,
      }),
    );
    expect(bumpedEpoch.nodes).toEqual([]);

    engine.step(input({ now: 62_000, seeds: [seed(1, 1)], graph: snapshot }));
    const replaced = graph(
      [graphNode(1, { contentEpoch: 2 as ContentEpoch }), graphNode(2)],
      [graphEdge(1, 1, 2)],
    );
    const afterReplace = engine.step(input({ now: 62_000, dtMs: 0, seeds: [], graph: replaced }));
    expect(afterReplace.nodes.find((node) => node.nodeId === nodeId(1))).toBeUndefined();
    engine.dispose();
    expect(engine.closed).toBe(true);
    expect(() => engine.step(input())).toThrowError(ActivationError);
  });

  it('filters thresholds, clips activation and keeps deterministic ordering', () => {
    const snapshot = graph(
      [graphNode(3), graphNode(1), graphNode(2)],
      [graphEdge(2, 1, 2), graphEdge(1, 1, 3)],
    );
    const result = stepActivation(
      input({
        seeds: [seed(1, 5)],
        graph: snapshot,
        params: { activationMax: 2, threshold: 0.4 },
      }),
    );
    expect(result.nodes.map((node) => [node.nodeId, node.activation])).toEqual([
      [nodeId(1), 2],
      [nodeId(2), 1],
      [nodeId(3), 1],
    ]);
    const low = stepActivation(
      input({ seeds: [seed(1, 1)], graph: snapshot, params: { threshold: 0.9 } }),
    );
    expect(low.nodes.map((node) => node.nodeId)).toEqual([nodeId(1)]);
  });

  it('suppresses hubs and enforces propagation budget / visited / subgraph caps', () => {
    expect(activationHubFactor(4, 8)).toBe(1);
    expect(activationHubFactor(16, 8)).toBe(0.5);

    // Hub with 12 leaves: all 12 edges exceed budget 5, so propagation stops early.
    const hubNodes = [graphNode(0), ...Array.from({ length: 12 }, (_, i) => graphNode(i + 1))];
    const hubEdges = Array.from({ length: 12 }, (_, i) => graphEdge(i + 1, 0, i + 1));
    const budgeted = stepActivation(
      input({
        seeds: [seed(0, 1)],
        graph: graph(hubNodes, hubEdges),
        params: { propagationBudget: 5, threshold: 0.01 },
      }),
    );
    expect(budgeted.budgetHit).toBe(true);
    expect(budgeted.edges).toHaveLength(5);

    // A hub's outgoing contribution is suppressed by hubDegreeThreshold/degree.
    const hubGraph = graph(
      [graphNode(0), ...Array.from({ length: 12 }, (_, i) => graphNode(i + 1))],
      hubEdges,
    );
    const suppressed = stepActivation(
      input({
        seeds: [seed(0, 1)],
        graph: hubGraph,
        params: { hubDegreeThreshold: 4, propagationBudget: 100, threshold: 0.01 },
      }),
    );
    const leaf = suppressed.nodes.find((node) => node.nodeId === nodeId(1));
    expect(leaf?.activation).toBeCloseTo(0.5 * (4 / 12), 12);

    // Equal activations cap deterministically by nodeId; extra edges/nodes are marked truncated.
    const many = graph(
      [graphNode(1), graphNode(2), graphNode(3), graphNode(4)],
      [graphEdge(1, 1, 2), graphEdge(2, 2, 3), graphEdge(3, 3, 4)],
    );
    const capped = stepActivation(
      input({
        seeds: [seed(1, 1), seed(2, 1), seed(3, 1), seed(4, 1)],
        graph: many,
        params: { maxActiveNodes: 2, maxActiveEdges: 1 },
      }),
    );
    expect(capped.nodes.map((node) => node.nodeId)).toEqual([nodeId(3), nodeId(4)]);
    expect(capped.truncatedNodes).toBe(true);
    expect(capped.edges).toHaveLength(1);
    expect(capped.truncatedEdges).toBe(false);
  });

  it('normalizes seeds (aggregate duplicates, truncate maxSeeds) and returns empty without seeds', () => {
    const snapshot = graph([graphNode(1), graphNode(2), graphNode(3)], []);
    const duplicate = stepActivation(
      input({ seeds: [seed(1, 0.4), seed(1, 0.9)], graph: snapshot }),
    );
    expect(duplicate.nodes).toEqual([{ nodeId: nodeId(1), activation: 0.9 }]);

    const truncated = stepActivation(
      input({
        seeds: [seed(1, 0.2), seed(2, 0.9), seed(3, 0.5)],
        graph: snapshot,
        params: { maxSeeds: 2 },
      }),
    );
    expect(truncated.truncatedSeeds).toBe(true);
    expect(truncated.nodes.map((node) => node.nodeId)).toEqual([nodeId(2), nodeId(3)]);

    expect(stepActivation(input({ graph: snapshot })).nodes).toEqual([]);
  });

  it('rejects malformed inputs and cross-persona/self-loop graphs with fixed errors', () => {
    const snapshot = graph([graphNode(1), graphNode(2)], [graphEdge(1, 1, 2)]);
    expect(() =>
      stepActivation(input({ graph: snapshot, baseEpoch: 0 as PersonaEpoch })),
    ).toThrowError(ActivationError);
    expect(() => stepActivation(input({ graph: snapshot, now: -1 }))).toThrowError(ActivationError);
    expect(() => stepActivation(input({ graph: snapshot, dtMs: Number.NaN }))).toThrowError(
      ActivationError,
    );
    expect(() =>
      stepActivation(
        input({
          graph: graph([graphNode(1), graphNode(2, { personaId: OTHER_PERSONA })], []),
        }),
      ),
    ).toThrowError(ActivationError);
    expect(() =>
      stepActivation(
        input({
          graph: graph([graphNode(1)], [graphEdge(1, 1, 1)]),
        }),
      ),
    ).toThrowError(ActivationError);
    expect(() => stepActivation(input({ graph: snapshot, seeds: [seed(99, 1)] }))).toThrowError(
      ActivationError,
    );
    expect(() =>
      stepActivation(input({ graph: snapshot, params: { maxActiveNodes: 129 } })),
    ).toThrowError(ActivationError);
    expect(() => stepActivation(input({ graph: snapshot, params: { maxHops: 3 } }))).toThrowError(
      ActivationError,
    );
    expect(() => stepActivation(input({ graph: snapshot, seeds: [seed(1, -1)] }))).toThrowError(
      ActivationError,
    );

    const engine = createActivationEngine();
    engine.resetPersona(PERSONA);
    engine.invalidateNode(PERSONA, nodeId(1), CONTENT_EPOCH);
    expect(ACTIVATION_DEFAULTS.maxActiveNodes).toBe(20);
  });
});
