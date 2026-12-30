/** SH-015 numeric entry channels. No content or embedding provider crosses this port. */
import {
  isSourceImpression,
  isSubjectiveTime,
  type ContentEpoch,
  type EmotionJson,
  type MemoryNodeId,
  type PersonaEpoch,
  type PersonaId,
  type SourceImpression,
  type SubjectiveTime,
} from '@soul-harness/contracts';
import { compareNodes, invalid } from './engine.js';
import type { ActivatedNode, ActivationGraphNode } from './types.js';

export const ASSOCIATION_LIMITS = Object.freeze({
  maxNodes: 5000,
  maxEdges: 10000,
  maxActive: 20,
  maxExpansions: 128,
  maxSemanticCandidates: 128,
  maxDimension: 1024,
  perCue: 2,
  perSource: 2,
  maxHops: 8,
  threshold: 0.05,
  cueThreshold: 0.7,
  halfLifeMs: 1000,
  damping: 0.72,
});

export interface AssociationNode extends ActivationGraphNode {
  readonly contentEpoch: ContentEpoch;
  readonly emotion?: EmotionJson['vector'] | null;
  readonly subjectiveTime?: SubjectiveTime | null;
  readonly sourceImpression?: SourceImpression | null;
}

export interface SemanticCue {
  readonly personaId: PersonaId;
  readonly baseEpoch: PersonaEpoch;
  readonly query: Float32Array;
  readonly candidates: readonly {
    readonly nodeId: MemoryNodeId;
    readonly contentEpoch: ContentEpoch;
    readonly vector: Float32Array;
  }[];
}

export interface AssociationTick {
  /** Strictly increasing logical milliseconds. No timer or wall clock is read. */
  readonly now: number;
  readonly semantic?: SemanticCue;
  readonly emotion?: EmotionJson['vector'];
  readonly context?: {
    readonly sourceImpression?: SourceImpression;
    readonly subjectiveTime?: SubjectiveTime;
  };
}

function checkEmotion(vector: EmotionJson['vector']): void {
  if (!Array.isArray(vector) || vector.length !== 3) invalid('emotion');
  for (const x of vector) if (!Number.isFinite(x) || Math.abs(x) > 1) invalid('emotion');
}

export function copyNode(node: AssociationNode): AssociationNode {
  if (!node || typeof node !== 'object') invalid('graph.nodes');
  const { nodeId, personaId, lifecycle, contentEpoch, emotion, sourceImpression, subjectiveTime } =
    node;
  if (!Number.isSafeInteger(contentEpoch) || contentEpoch < 1) invalid('graph.nodes.contentEpoch');
  if (emotion != null) checkEmotion(emotion);
  if (sourceImpression != null && !isSourceImpression(sourceImpression))
    invalid('graph.nodes.sourceImpression');
  if (subjectiveTime != null && !isSubjectiveTime(subjectiveTime))
    invalid('graph.nodes.subjectiveTime');
  return {
    nodeId,
    personaId,
    lifecycle,
    contentEpoch,
    emotion: emotion ? [...emotion] : null,
    sourceImpression: sourceImpression ?? null,
    subjectiveTime: subjectiveTime ?? null,
  };
}

function norm(vector: Float32Array): number {
  if (
    !(vector instanceof Float32Array) ||
    !vector.length ||
    vector.length > ASSOCIATION_LIMITS.maxDimension
  )
    invalid('semantic.vector');
  let sum = 0;
  for (const x of vector) sum += x * x;
  if (!Number.isFinite(sum) || sum === 0) invalid('semantic.vector');
  return Math.sqrt(sum);
}

function matchSemantic(
  nodes: ReadonlyMap<MemoryNodeId, AssociationNode>,
  cue: SemanticCue,
  personaId: PersonaId,
  baseEpoch: PersonaEpoch,
): ActivatedNode[] {
  if (!cue || cue.personaId !== personaId || cue.baseEpoch !== baseEpoch) invalid('semantic.scope');
  const { query, candidates } = cue;
  const length = norm(query);
  if (!Array.isArray(candidates) || candidates.length > ASSOCIATION_LIMITS.maxSemanticCandidates)
    invalid('semantic.candidates');
  const seen = new Set<MemoryNodeId>();
  const hits: ActivatedNode[] = [];
  for (const entry of candidates) {
    if (!entry || typeof entry !== 'object') invalid('semantic.candidates');
    const { nodeId, contentEpoch, vector } = entry;
    const node = nodes.get(nodeId);
    if (!node || node.contentEpoch !== contentEpoch || seen.has(nodeId))
      invalid('semantic.candidates');
    seen.add(nodeId);
    const divisor = length * norm(vector);
    if (vector.length !== query.length) invalid('semantic.dimension');
    let dot = 0;
    for (let i = 0; i < query.length; i++) dot += query[i]! * vector[i]!;
    const activation = Math.min(1, dot / divisor);
    if (activation >= ASSOCIATION_LIMITS.cueThreshold) hits.push({ nodeId, activation });
  }
  return hits;
}

// The emotion and context channels can match the entire graph. Retain only
// the winners while scanning, and report when a viable match was omitted.
function offer(winners: ActivatedNode[], nodeId: MemoryNodeId, activation: number): boolean {
  const hit = { nodeId, activation };
  if (winners.length < ASSOCIATION_LIMITS.perCue) {
    winners.push(hit);
    winners.sort(compareNodes);
    return false;
  }
  const last = winners.length - 1;
  if (compareNodes(hit, winners[last]!) < 0) {
    winners[last] = hit;
    winners.sort(compareNodes);
  }
  return true;
}

/** Independent top-k per channel avoids a dense channel starving a rarer cue. */
export function matchCues(
  nodes: ReadonlyMap<MemoryNodeId, AssociationNode>,
  tick: AssociationTick,
  personaId: PersonaId,
  baseEpoch: PersonaEpoch,
) {
  const { semantic, emotion, context } = tick;
  const hits = semantic === undefined ? [] : matchSemantic(nodes, semantic, personaId, baseEpoch);
  let truncatedCues = hits.length > ASSOCIATION_LIMITS.perCue;
  const moods: ActivatedNode[] = [];
  const contexts: ActivatedNode[] = [];
  if (emotion !== undefined) checkEmotion(emotion);
  if (context !== undefined) {
    if (
      !context ||
      typeof context !== 'object' ||
      (context.sourceImpression === undefined && context.subjectiveTime === undefined) ||
      (context.sourceImpression !== undefined && !isSourceImpression(context.sourceImpression)) ||
      (context.subjectiveTime !== undefined && !isSubjectiveTime(context.subjectiveTime))
    )
      invalid('context');
  }
  if (emotion || context)
    for (const [nodeId, node] of nodes) {
      if (emotion && node.emotion) {
        const [x, y, z] = node.emotion;
        const activation =
          1 - Math.hypot(x - emotion[0], y - emotion[1], z - emotion[2]) / Math.sqrt(3);
        if (activation >= ASSOCIATION_LIMITS.cueThreshold && offer(moods, nodeId, activation))
          truncatedCues = true;
      }
      if (
        context &&
        (context.sourceImpression === undefined ||
          context.sourceImpression === node.sourceImpression) &&
        (context.subjectiveTime === undefined || context.subjectiveTime === node.subjectiveTime)
      ) {
        if (offer(contexts, nodeId, 1)) truncatedCues = true;
      }
    }
  const seeds = new Map<MemoryNodeId, number>();
  function choose(list: ActivatedNode[]) {
    return list
      .sort(compareNodes)
      .slice(0, ASSOCIATION_LIMITS.perCue)
      .map(({ nodeId, activation }) => {
        seeds.set(nodeId, Math.max(activation, seeds.get(nodeId) ?? 0));
        return nodeId;
      });
  }
  const foci = { semantic: choose(hits), emotion: choose(moods), context: choose(contexts) };
  return {
    seeds,
    foci,
    truncatedCues,
  };
}
