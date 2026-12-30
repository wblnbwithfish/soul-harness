import type {
  ContentEpoch,
  MemoryEdgeId,
  MemoryNodeId,
  PersonaEpoch,
  PersonaId,
} from '@soul-harness/contracts';
import { describe, expect, it } from 'vitest';
import {
  ASSOCIATION_LIMITS,
  ActivationError,
  createAssociationSession,
  type AssociationGraph,
  type AssociationNode,
  type ActivationGraphEdge,
} from '../src/index.js';

const prefix = '01JQ8Z3K5M7P9R2T4V6X8Z';
const personaId = ('psn_' + prefix + 'P001') as PersonaId;
const other = ('psn_' + prefix + 'P002') as PersonaId;
const baseEpoch = 3 as PersonaEpoch;
const contentEpoch = 1 as ContentEpoch;
function id(n: number) {
  return ('mem_' + prefix + String(n).padStart(4, '0')) as MemoryNodeId;
}
function node(n: number, patch: Partial<AssociationNode> = {}): AssociationNode {
  return { nodeId: id(n), personaId, contentEpoch, lifecycle: 'ACTIVE', ...patch };
}
function edge(
  n: number,
  src: number,
  dst: number,
  patch: Partial<ActivationGraphEdge> = {},
): ActivationGraphEdge {
  return {
    edgeId: ('edg_' + prefix + String(n).padStart(4, '0')) as MemoryEdgeId,
    personaId,
    srcId: id(src),
    dstId: id(dst),
    relation: 'Semantic',
    weight: 1,
    gain: 1,
    decay: 0,
    confidence: 1,
    directional: true,
    ...patch,
  };
}
function graph(nodes: AssociationNode[], edges: ActivationGraphEdge[] = []): AssociationGraph {
  return { personaId, baseEpoch, nodes, edges };
}
function meaning(n: number) {
  return {
    personaId,
    baseEpoch,
    query: new Float32Array([0.6, 0.8]),
    candidates: [{ nodeId: id(n), contentEpoch, vector: new Float32Array([3, 4]) }],
  };
}
const first = { now: 0, semantic: meaning(1) };

describe('SH-015 bounded associative waves', () => {
  it('uses independent numeric cues and emits no vectors, labels or hidden fields', () => {
    const hidden = { privateText: 'not part of the projection' };
    const session = createAssociationSession(
      graph([
        { ...node(1), ...hidden },
        node(2, { emotion: [0.25, -0.5, 1] }),
        node(3, { subjectiveTime: 'recently', sourceImpression: 'heard', lifecycle: 'FADING' }),
        node(4, { emotion: [-0.25, 0.5, -1] }),
        node(5, { subjectiveTime: 'today', sourceImpression: 'heard' }),
      ]),
    );
    const result = session.step({
      ...first,
      semantic: {
        ...meaning(1),
        candidates: [
          ...meaning(1).candidates,
          { nodeId: id(5), contentEpoch, vector: new Float32Array([-3, -4]) },
        ],
      },
      emotion: [0.25, -0.5, 1],
      context: { sourceImpression: 'heard', subjectiveTime: 'recently' },
    });
    expect(result.nodes.map((n) => n.nodeId).sort()).toEqual([id(1), id(2), id(3)]);
    expect(result.foci).toEqual({ semantic: [id(1)], emotion: [id(2)], context: [id(3)] });
    for (const n of result.nodes) expect(Object.keys(n).sort()).toEqual(['activation', 'nodeId']);
    expect(JSON.stringify(result)).not.toMatch(/privateText|not part|vector|recently|heard/);
    expect(session.step({ now: 1000 }).nodes[0]!.activation).toBeCloseTo(0.5);
    expect(session.step({ now: 10_000 })).toMatchObject({ nodes: [], edges: [], idle: true });
  });

  it('spreads one hop per tick beyond two hops, suppresses return paths, and goes quiet', () => {
    const g = graph(
      [node(1), node(2), node(3), node(4), node(5, { lifecycle: 'ERASURE_PENDING' }), node(6)],
      [
        edge(1, 1, 2, { directional: false }),
        edge(2, 2, 3),
        edge(3, 3, 4),
        edge(4, 4, 1, { gain: 1e9 }),
        edge(5, 1, 5),
        edge(6, 6, 1),
      ],
    );
    const s = createAssociationSession(g);
    expect(s.step(first).nodes.map((n) => n.nodeId)).toEqual([id(1)]);
    for (let i = 1; i <= 3; i++) {
      const frame = s.step({ now: 100 * i });
      expect(frame.edges.map((e) => e.dstId)).toEqual([id(i + 1)]);
      expect(frame.nodes.map((n) => n.nodeId)).toEqual(
        Array.from({ length: i + 1 }, (_, j) => id(j + 1)),
      );
    }
    const end = s.step({ now: 400 });
    expect(end.edges).toHaveLength(0);
    expect(end.nodes[0]!.activation).toBeCloseTo(0.5 ** 0.4);
    expect(s.step({ now: 5000 })).toMatchObject({
      idle: true,
      nodes: [],
      edges: [],
      expansions: 0,
    });
    expect(s.step({ now: 5100 }).idle).toBe(true);
  });

  it('bounds dense work, gives a second focus a turn, and never amplifies extreme gains', () => {
    const nodes = Array.from({ length: 304 }, (_, i) => node(i + 1));
    const edges = Array.from({ length: 300 }, (_, i) =>
      edge(i + 1, 1, i + 3, { gain: Number.MAX_VALUE }),
    );
    edges.push(edge(301, 2, 304, { gain: Number.MAX_VALUE }));
    const s = createAssociationSession(graph(nodes, edges));
    s.step({
      ...first,
      semantic: { ...meaning(1), candidates: [...meaning(1).candidates, ...meaning(2).candidates] },
    });
    const frame = s.step({ now: 100 });
    expect(frame.budgetHit).toBe(true);
    expect(frame.expansions).toBe(ASSOCIATION_LIMITS.maxExpansions);
    expect(frame.nodes.some((n) => n.nodeId === id(304))).toBe(true);
    expect(frame.nodes.every((n) => n.activation > 0 && n.activation <= 1)).toBe(true);
    expect(frame.nodes).toHaveLength(3);
  });

  it('explores one extra connected route reproducibly without waking an idle graph', () => {
    const nodes = Array.from({ length: 8 }, (_, i) => node(i + 1));
    const edges = Array.from({ length: 6 }, (_, i) =>
      edge(i + 1, 1, i + 2, { weight: 1 - i * 0.1 }),
    );
    const run = (seed?: number, reverse = false) => {
      const s = createAssociationSession(
        graph(nodes, reverse ? [...edges].reverse() : edges),
        seed === undefined ? {} : { explorationSeed: seed },
      );
      expect(s.step({ now: 0 }).idle).toBe(true);
      s.step({ ...first, now: 100 });
      return s.step({ now: 200 });
    };
    expect(run().edges).toHaveLength(2);
    const frame = run(42);
    expect(frame).toStrictEqual(run(42, true));
    expect(frame.edges).toHaveLength(3);
    expect(frame.exploredNodeId).not.toBeNull();
    expect(frame.nodes.map((n) => n.nodeId)).not.toContain(id(8));
    expect(
      new Set([42, 91, 71, 123456, 564777].map((seed) => run(seed).exploredNodeId)).size,
    ).toBeGreaterThan(1);
  });

  it('rejects foreign or stale vectors, invalid numbers and backwards ticks atomically', () => {
    const s = createAssociationSession(graph([node(1), node(2, { lifecycle: 'ERASED' })]));
    s.step(first);
    for (const semantic of [
      { ...meaning(1), personaId: other },
      { ...meaning(1), baseEpoch: 2 as PersonaEpoch },
      { ...meaning(1), query: new Float32Array([1, NaN]) },
      { ...meaning(1), query: new Float32Array([0, 0]) },
      { ...meaning(1), query: new Float32Array([1]) },
      {
        ...meaning(1),
        candidates: [{ ...meaning(1).candidates[0]!, contentEpoch: 2 as ContentEpoch }],
      },
      meaning(2),
      meaning(99),
    ])
      expect(() => s.step({ now: 100, semantic })).toThrow(ActivationError);
    expect(() => s.step({ now: 100, emotion: [-1, 0, 2] })).toThrow(ActivationError);
    expect(() => s.step({ now: 100, context: {} })).toThrow(ActivationError);
    expect(s.step({ now: 100 }).nodes[0]!.activation).toBeCloseTo(0.5 ** 0.1);
    expect(() => s.step({ now: 50 })).toThrow(ActivationError);
    expect(() => s.step({ now: 100 })).toThrow(ActivationError);
    expect(s.step({ now: 1000 }).nodes[0]!.activation).toBeCloseTo(0.5);
    s.dispose();
    s.dispose();
    expect(s.closed).toBe(true);
    expect(() => s.step({ now: 2000 })).toThrow(ActivationError);
  });

  it('isolates sessions, owns its snapshot and rejects graphs beyond hard caps', () => {
    const nodes = [node(1), node(2)];
    const edges = [edge(1, 1, 2)];
    const g = graph(nodes, edges);
    const a = createAssociationSession(g);
    const b = createAssociationSession(g);
    a.step(first);
    Object.assign(edges[0]!, { weight: 0 });
    Object.assign(nodes[0]!, { lifecycle: 'ERASED' });
    expect(a.step({ now: 100 }).edges).toHaveLength(1);
    expect(b.step({ now: 100 }).idle).toBe(true);
    expect(() => createAssociationSession(graph([node(1, { personaId: other })]))).toThrow(
      ActivationError,
    );
    expect(() =>
      createAssociationSession(graph(new Array(ASSOCIATION_LIMITS.maxNodes + 1))),
    ).toThrow(ActivationError);
    expect(() =>
      createAssociationSession(graph([], new Array(ASSOCIATION_LIMITS.maxEdges + 1))),
    ).toThrow(ActivationError);
  });

  it('does not postpone an existing wave when a cue repeats or wake it after a long pause', () => {
    const session = createAssociationSession(
      graph([node(1), node(2), node(3)], [edge(1, 1, 2), edge(2, 2, 3)]),
    );
    session.step(first);
    expect(session.step({ ...first, now: 100 }).edges.map((e) => e.dstId)).toEqual([id(2)]);
    expect(session.step({ ...first, now: 200 }).edges.map((e) => e.dstId)).toEqual([id(3)]);
    expect(session.step({ ...first, now: 20000 }).edges).toHaveLength(0);
    expect(session.step({ now: 20100 }).edges.map((e) => e.dstId)).toEqual([id(2)]);
  });

  it('caps propagation depth and the sparse active set independently of graph size', () => {
    const nodes = Array.from({ length: 65 }, (_, i) => node(i + 1));
    const path = Array.from({ length: 64 }, (_, i) => edge(i + 1, i + 1, i + 2));
    const s = createAssociationSession(graph(nodes, path));
    s.step(first);
    for (let i = 1; i <= ASSOCIATION_LIMITS.maxHops; i++)
      expect(s.step({ now: i }).edges).toHaveLength(1);
    expect(s.step({ now: 10 }).edges).toHaveLength(0);
    const tree = Array.from({ length: 64 }, (_, i) => edge(i + 1, Math.floor((i + 2) / 2), i + 2));
    const dense = createAssociationSession(graph(nodes, tree));
    dense.step(first);
    let capped = false;
    for (let now = 50; now < 1000; now += 50) {
      const result = dense.step({ now });
      capped ||= result.truncatedNodes;
      expect(result.nodes.length).toBeLessThanOrEqual(ASSOCIATION_LIMITS.maxActive);
      const retained = new Set(result.nodes.map((n) => n.nodeId));
      for (const e of result.edges)
        expect(retained.has(e.srcId) && retained.has(e.dstId)).toBe(true);
    }
    expect(capped).toBe(true);
    expect(dense.step({ now: 6000 }).idle).toBe(true);
  });

  it('keeps tied cues stable under reordering and excludes disconnected or nonpositive links', () => {
    const nodes = [
      node(3, { subjectiveTime: 'today' }),
      node(2, { subjectiveTime: 'today' }),
      node(1, { subjectiveTime: 'today' }),
      node(4),
    ];
    const s = createAssociationSession(
      graph(nodes, [edge(1, 1, 3, { decay: 1 }), edge(2, 2, 4, { confidence: 0 })]),
      { explorationSeed: 1 },
    );
    const frame = s.step({ now: 0, context: { subjectiveTime: 'today' } });
    expect(frame.foci.context).toEqual([id(1), id(2)]);
    expect(frame.truncatedCues).toBe(true);
    Object.assign(frame.nodes[0]!, { activation: 999 });
    expect(s.step({ now: 100 })).toMatchObject({ edges: [], exploredNodeId: null });
    expect(s.step({ now: 1000 }).nodes.map((n) => n.activation)).toEqual([0.5, 0.5]);
  });
  it('keeps the two strongest matches per channel independently of insertion order', () => {
    const nodes = Array.from({ length: 256 }, (_, i) =>
      node(i + 1, {
        emotion: [i === 202 ? 0 : i === 138 ? 0.01 : 0.3, 0, 0],
        sourceImpression: 'heard',
      }),
    );
    function run(list: AssociationNode[]) {
      const session = createAssociationSession(graph(list));
      const result = session.step({
        now: 0,
        emotion: [0, 0, 0],
        context: { sourceImpression: 'heard' },
        semantic: meaning(203),
      });
      session.dispose();
      return result;
    }
    const frame = run(nodes);
    expect(frame).toEqual(run([...nodes].reverse()));
    expect(frame.foci).toEqual({
      semantic: [id(203)],
      emotion: [id(203), id(139)],
      context: [id(1), id(2)],
    });
    expect(frame.truncatedCues).toBe(true);
    expect(frame.nodes).toHaveLength(4);
    expect(frame.nodes.find((n) => n.nodeId === id(203))!.activation).toBe(1);
  });

  it('rejects oversized or duplicate semantic input without spending time or exploration state', () => {
    const g = graph(
      [node(1), node(2), node(3), node(4)],
      [edge(1, 1, 2), edge(2, 1, 3), edge(3, 1, 4)],
    );
    const s = createAssociationSession(g, { explorationSeed: 1 });
    const control = createAssociationSession(g, { explorationSeed: 1 });
    s.step(first);
    control.step(first);
    const cue = meaning(1);
    for (const semantic of [
      { ...cue, candidates: [...cue.candidates, ...cue.candidates] },
      {
        ...cue,
        candidates: Array(ASSOCIATION_LIMITS.maxSemanticCandidates + 1).fill(cue.candidates[0]),
      },
      { ...cue, query: new Float32Array(ASSOCIATION_LIMITS.maxDimension + 1).fill(1) },
      { ...cue, candidates: [{ ...cue.candidates[0]!, vector: new Float32Array([1, Infinity]) }] },
    ]) {
      expect(() => s.step({ now: 1, semantic })).toThrow(ActivationError);
    }
    expect(s.step({ now: 1 })).toEqual(control.step({ now: 1 }));
    for (const explorationSeed of [0, -1, 0.5, 2 ** 32])
      expect(() => createAssociationSession(g, { explorationSeed })).toThrow(ActivationError);
  });

  it('prevents reentrant stepping and releases a snapshot disposed during input sampling', () => {
    const s = createAssociationSession(graph([node(1)]));
    expect(() =>
      s.step({
        get now() {
          expect(() => s.step(first)).toThrow(ActivationError);
          s.dispose();
          return 100;
        },
      }),
    ).toThrow(ActivationError);
    expect(s.closed).toBe(true);
  });
});
