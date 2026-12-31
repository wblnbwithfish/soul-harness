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

describe('SH-015 event-bound emotion', () => {
  const mood = [0.8, -0.4, 0.2] as const;
  const frame = (...ids: number[]) => ({
    now: 0,
    emotion: mood,
    bindEmotionToEvent: true,
    semantic: {
      personaId,
      baseEpoch,
      query: new Float32Array([1, 0]),
      candidates: ids.map((n) => ({
        nodeId: id(n),
        contentEpoch,
        vector: new Float32Array([1, 0]),
      })),
    },
  });
  const run = (g: AssociationGraph, tick: ReturnType<typeof frame>) => {
    const session = createAssociationSession(g);
    try {
      return session.step(tick);
    } finally {
      session.dispose();
    }
  };

  it('keeps a distinct event and feeling ahead of the event detail, without giving the mood branch priority', () => {
    // The strongest mood memory is in a different episode with a lower id.
    const s = createAssociationSession(
      graph(
        [
          node(1, { emotion: [...mood] }),
          node(2, { emotion: [...mood] }),
          node(3),
          node(4),
          node(5),
        ],
        [edge(1, 1, 4), edge(2, 3, 5)],
      ),
    );
    const cue = frame(3);
    cue.semantic.candidates[0]!.vector.set([4, 3]);
    const initial = s.step(cue);
    expect(initial.foci).toEqual({ semantic: [id(3)], emotion: [id(1)], context: [] });
    expect(initial.truncatedCues).toBe(true);
    expect(initial.nodes.map((n) => n.nodeId)).toEqual([id(3), id(1)]);
    expect(initial.nodes[0]!.activation).toBeCloseTo(0.8);
    const next = s.step({ now: 200 });
    expect(next.nodes.slice(0, 3).map((n) => n.nodeId)).toEqual([id(3), id(1), id(5)]);
    expect(next.edges[0]?.srcId).toBe(id(3));
    expect(s.step({ now: 10000 }).idle).toBe(true);
  });

  it('finds joint evidence before either channel is cut to its two strongest matches', () => {
    const list = [
      node(1),
      node(2),
      node(3, { emotion: [...mood] }),
      node(4, { emotion: [...mood] }),
      node(5, { emotion: [0.6, -0.4, 0.2] }),
      node(6, { sourceImpression: 'heard' }),
    ];
    const cue = frame(1, 2, 5);
    cue.semantic.candidates[2]!.vector.set([4, 3]);
    const bound = { ...cue, context: { sourceImpression: 'heard' as const } };
    const result = run(graph(list), bound);
    expect(result.foci).toEqual({ semantic: [id(5)], emotion: [id(5)], context: [id(6)] });
    expect(result.nodes).toHaveLength(2);
    expect(result.nodes.find((n) => n.nodeId === id(5))?.activation).toBeCloseTo(
      Math.sqrt(0.8 * (1 - 0.2 / Math.sqrt(3))),
    );
    expect(result.truncatedCues).toBe(true);
    cue.semantic.candidates.reverse();
    expect(run(graph(list.reverse()), bound)).toEqual(result);
    expect(JSON.stringify(result)).not.toMatch(/vector|emotionJson|heard|query|candidates/);
  });

  it('does not guess between an ambiguous pair, or promote a contradictory feeling', () => {
    const g = graph([
      node(1, { emotion: [...mood] }),
      node(2),
      node(3),
      node(4, { emotion: [-0.8, 0.5, -0.4] }),
    ]);
    for (const cue of [frame(2, 3), frame(4), frame()]) {
      const result = run(g, cue);
      expect(result.foci).toEqual({ semantic: [], emotion: [id(1)], context: [] });
      expect(result.nodes).toEqual([{ nodeId: id(1), activation: 1 }]);
    }
    expect(run(g, frame(2)).foci.semantic).toEqual([id(2)]);
    expect(run(g, frame(3)).foci.semantic).toEqual([id(3)]);
  });

  it('keeps unbound inputs independent and rejects invalid bindings or stale candidates atomically', () => {
    const g = graph([node(1, { emotion: [...mood] }), node(2), node(3)]);
    const s = createAssociationSession(g);
    expect(() => s.step({ now: 0, bindEmotionToEvent: true })).toThrow(ActivationError);
    expect(() => s.step({ ...frame(2), bindEmotionToEvent: 1 as unknown as boolean })).toThrow(
      ActivationError,
    );
    const stale = frame(1, 2);
    stale.semantic.candidates[1]!.contentEpoch = 2 as ContentEpoch;
    expect(() => s.step(stale)).toThrow(ActivationError);
    expect(() =>
      s.step({ ...frame(1), semantic: { ...frame(1).semantic, personaId: other } }),
    ).toThrow(ActivationError);
    const unbound = { ...frame(2, 3), bindEmotionToEvent: false };
    const original = s.step(unbound);
    expect(original.foci).toEqual({ semantic: [id(2), id(3)], emotion: [id(1)], context: [] });
    expect(run(g, frame(1)).foci).toEqual({ semantic: [id(1)], emotion: [id(1)], context: [] });
    s.dispose();
  });

  it('holds out a near-tie until the semantic input separates the episodes', () => {
    const g = graph([node(1, { emotion: [...mood] }), node(2), node(3)]);
    const x = frame(2, 3);
    x.semantic.candidates[1]!.vector.set([0.98, 0.2]);
    expect(run(g, x)).toMatchObject({
      foci: { semantic: [], emotion: [id(1)] },
      truncatedCues: true,
    });
    x.semantic.candidates[1]!.vector.set([0.8, 0.6]);
    expect(run(g, x)).toMatchObject({
      foci: { semantic: [id(2)], emotion: [id(1)] },
      truncatedCues: true,
    });
    x.semantic.candidates[0]!.vector.set([-1, 0]);
    x.semantic.candidates[1]!.vector.set([0, 1]);
    expect(run(g, x)).toMatchObject({
      foci: { semantic: [], emotion: [id(1)] },
      truncatedCues: false,
    });
  });

  it('caps multiple joint hits, deduplicates pulses and does not bind the next tick implicitly', () => {
    const g = graph(
      [
        node(1, { emotion: [...mood] }),
        node(2, { emotion: [...mood] }),
        node(3, { emotion: [...mood] }),
        node(4),
        node(5),
      ],
      [edge(1, 1, 5)],
    );
    const s = createAssociationSession(g);
    const f = s.step(frame(3, 2, 1));
    expect(f.nodes.map((n) => n.nodeId)).toEqual([id(1), id(2)]);
    expect(f.truncatedCues).toBe(true);
    expect(f.foci.semantic).toEqual(f.foci.emotion);
    const second = s.step({ now: 200, semantic: meaning(4), emotion: mood });
    expect(second.expansions).toBe(1);
    expect(second.foci).toEqual({ semantic: [id(4)], emotion: [id(1), id(2)], context: [] });
    expect(second.nodes.every((n) => n.activation <= 1)).toBe(true);
    s.dispose();
  });

  it('keeps the strongest event paths while discounting competing weak branches for one wave', () => {
    const nodes = [node(1, { emotion: [...mood] }), node(2), node(3), node(4), node(5)];
    const edges = [
      edge(1, 1, 2, { weight: 0.55 }),
      edge(2, 1, 3, { weight: 0.95 }),
      edge(3, 3, 4, { weight: 0.85 }),
      edge(4, 3, 5, { weight: 0.55 }),
    ];
    const trace = (bound: boolean, links = edges) => {
      const s = createAssociationSession(graph(nodes, links));
      try {
        const cue = s.step({ ...frame(1), bindEmotionToEvent: bound });
        // Returned foci must not be session state.
        (cue.foci.semantic as MemoryNodeId[]).length = 0;
        const first = s.step({ now: 200 });
        const second = s.step({ now: 400 });
        return [first, second] as const;
      } finally {
        s.dispose();
      }
    };
    const [before] = trace(false);
    const [after, later] = trace(true);
    expect(after.expansions).toBe(2);
    expect(after.edges[0]).toEqual(before.edges[0]);
    const weak = after.edges[1]!.activation;
    expect(weak).toBeCloseTo(before.edges[1]!.activation * (0.55 / 0.95));
    expect(after.nodes.find((n) => n.nodeId === id(2))!.activation).toBe(weak);
    expect(later.edges[0]!.activation).toBeGreaterThan(weak);
    expect(later.edges[0]!.activation).toBeLessThan(before.edges[1]!.activation);
    expect(later.edges[1]!.activation / later.edges[0]!.activation).toBeCloseTo(0.55 / 0.85);
    for (const links of [edges.slice(0, 1), [edges[0]!, edge(2, 1, 3, { weight: 0.55 })]]) {
      expect(trace(true, links)).toEqual(trace(false, links));
    }
  });

  it('compares competing sources after event attenuation and never promotes a sub-threshold edge', () => {
    const s = createAssociationSession(
      graph(
        [
          node(1, { emotion: [...mood] }),
          node(2),
          node(3),
          node(4, { sourceImpression: 'heard' }),
          node(5),
        ],
        [
          edge(1, 1, 2, { weight: 0.6 }),
          edge(2, 1, 3),
          edge(3, 4, 2, { weight: 0.5 }),
          edge(4, 1, 5, { weight: 0.15 }),
        ],
      ),
      { explorationSeed: 3 },
    );
    s.step({ ...frame(1), context: { sourceImpression: 'heard' } });
    const next = s.step({ now: 200 });
    expect(next.expansions).toBe(4);
    expect(next.edges.find((e) => e.dstId === id(2))?.srcId).toBe(id(4));
    expect(next.nodes.map((n) => n.nodeId)).not.toContain(id(5));
    expect(next.exploredNodeId).toBeNull();
    s.dispose();
  });

  it('keeps a clear event when no mood is known and rejects incomplete binding', () => {
    const g = graph([node(2)]);
    expect(run(g, frame(2))).toMatchObject({
      foci: { semantic: [id(2)], emotion: [] },
      truncatedCues: false,
    });
    const s = createAssociationSession(g);
    expect(() => s.step({ now: 1, bindEmotionToEvent: true, emotion: mood })).toThrow(
      ActivationError,
    );
    expect(() => s.step({ now: 1, bindEmotionToEvent: true, semantic: meaning(2) })).toThrow(
      ActivationError,
    );
    expect(s.step({ now: 1, emotion: mood }).idle).toBe(true);
    s.dispose();
  });
});

describe('SH-015 external semantic scores', () => {
  const g = graph([node(1), node(2, { emotion: [0.8, -0.3, 0.2] }), node(3)], [edge(1, 1, 3)]);
  const scores = (...ids: number[]) => ({
    personaId,
    baseEpoch,
    candidates: ids.map((n) => ({ nodeId: id(n), contentEpoch, score: 1 })),
  });
  it('uses scored and vector inputs identically, including event binding and spread', () => {
    const a = createAssociationSession(g),
      b = createAssociationSession(g);
    const tick = { now: 0, emotion: [0.8, -0.3, 0.2] as const, bindEmotionToEvent: true };
    try {
      expect(a.step({ ...tick, semanticScores: scores(1) })).toEqual(
        b.step({ ...tick, semantic: { ...meaning(1), query: new Float32Array([3, 4]) } }),
      );
      expect(a.step({ now: 200 })).toEqual(b.step({ now: 200 }));
    } finally {
      a.dispose();
      b.dispose();
    }
  });

  it('validates the entire score list before changing state, even rejected or excess matches', () => {
    const s = createAssociationSession(g);
    const bad = scores(1, 2, 3);
    bad.candidates[2]!.contentEpoch = 2 as ContentEpoch;
    bad.candidates[2]!.score = 0;
    for (const invalid of [
      bad,
      { ...scores(1), personaId: other },
      { ...scores(1), baseEpoch: 4 as PersonaEpoch },
      scores(1, 1),
      scores(4),
      ...[NaN, Infinity, -0.1, 1.1].map((score) => ({
        ...scores(1),
        candidates: [{ nodeId: id(1), contentEpoch, score }],
      })),
    ]) {
      expect(() => s.step({ now: 0, semanticScores: invalid })).toThrow(ActivationError);
    }
    expect(() => s.step({ ...first, semanticScores: scores(1) })).toThrow(ActivationError);
    const valid = scores(3, 1, 2);
    valid.candidates[0]!.score = 0.69;
    valid.candidates[2]!.score = 0.7;
    expect(s.step({ now: 0, semanticScores: valid }).foci.semantic).toEqual([id(1), id(2)]);
    expect(s.step({ now: 200, semanticScores: scores(3, 2, 1) }).truncatedCues).toBe(true);
    s.dispose();
  });
});
