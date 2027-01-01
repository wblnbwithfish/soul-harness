/** SH-015 numeric entry channels. No content or embedding provider crosses this port. */
import {
  SEMANTIC_WINDOW,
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
  cueThreshold: SEMANTIC_WINDOW.minimumStrength,
  eventMargin: 0.05,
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

/** Scored cues retain the same owner and content fences as direct vectors. */
export interface SemanticScores {
  readonly personaId: PersonaId;
  readonly baseEpoch: PersonaEpoch;
  readonly candidates: readonly {
    readonly nodeId: MemoryNodeId;
    readonly contentEpoch: ContentEpoch;
    readonly score: number;
  }[];
}

export interface AssociationTick {
  /** Strictly increasing logical milliseconds. No timer or wall clock is read. */
  readonly now: number;
  readonly semantic?: SemanticCue;
  readonly semanticScores?: SemanticScores;
  readonly emotion?: EmotionJson['vector'];
  /** Only for semantic and emotional evidence about the same event. */
  readonly bindEmotionToEvent?: boolean;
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

function matchSemantic<
  T extends { readonly nodeId: MemoryNodeId; readonly contentEpoch: ContentEpoch },
>(
  nodes: ReadonlyMap<MemoryNodeId, AssociationNode>,
  cue: {
    readonly personaId: PersonaId;
    readonly baseEpoch: PersonaEpoch;
    readonly candidates: readonly T[];
  },
  personaId: PersonaId,
  baseEpoch: PersonaEpoch,
  strength: (entry: T) => number,
): ActivatedNode[] {
  if (!cue || cue.personaId !== personaId || cue.baseEpoch !== baseEpoch) invalid('semantic.scope');
  if (
    !Array.isArray(cue.candidates) ||
    cue.candidates.length > ASSOCIATION_LIMITS.maxSemanticCandidates
  )
    invalid('semantic.candidates');
  const seen = new Set<MemoryNodeId>();
  const hits: ActivatedNode[] = [];
  for (const entry of cue.candidates) {
    if (!entry || typeof entry !== 'object') invalid('semantic.candidates');
    const { nodeId, contentEpoch } = entry;
    const node = nodes.get(nodeId);
    if (!node || node.contentEpoch !== contentEpoch || seen.has(nodeId))
      invalid('semantic.candidates');
    seen.add(nodeId);
    const activation = strength(entry);
    if (activation >= ASSOCIATION_LIMITS.cueThreshold) hits.push({ nodeId, activation });
  }
  return hits;
}

function cosineWith(query: Float32Array) {
  const length = norm(query);
  return ({ vector }: SemanticCue['candidates'][number]) => {
    const divisor = length * norm(vector);
    if (vector.length !== query.length) invalid('semantic.dimension');
    let dot = 0;
    for (let i = 0; i < query.length; i++) dot += query[i]! * vector[i]!;
    return Math.min(1, dot / divisor);
  };
}

function calibrated({ score }: SemanticScores['candidates'][number]): number {
  if (!Number.isFinite(score) || score < 0 || score > 1) invalid('semantic.score');
  return score;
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

function moodSimilarity(a: EmotionJson['vector'], b: EmotionJson['vector']): number {
  return 1 - Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / Math.sqrt(3);
}

// Only a caller that knows these cues describe one event should bind them.
// Inspect the bounded semantic pool before either independent top-k cutoff.
function bindEvent(
  profiles: ReadonlyMap<MemoryNodeId, AssociationNode>,
  hits: ActivatedNode[],
  emotion: EmotionJson['vector'],
  moods: ActivatedNode[],
) {
  const joint: ActivatedNode[] = [];
  const unlabelled: ActivatedNode[] = [];
  for (const hit of hits) {
    const vector = profiles.get(hit.nodeId)!.emotion;
    if (!vector) {
      unlabelled.push(hit);
      continue;
    }
    const mood = moodSimilarity(vector, emotion);
    if (mood >= ASSOCIATION_LIMITS.cueThreshold) {
      joint.push({ nodeId: hit.nodeId, activation: Math.sqrt(hit.activation * mood) });
    }
  }
  if (joint.length) {
    // The same node is reported in both channels but emits only one pulse.
    const ids = new Set(joint.map((hit) => hit.nodeId));
    return {
      events: joint,
      feelings: joint,
      omitted: joint.length < hits.length || moods.some((m) => !ids.has(m.nodeId)),
    };
  }

  // No joint memory. Don't guess between near ties or let an explicit
  // emotional mismatch replace a scene with no emotion annotation.
  unlabelled.sort(compareNodes);
  const [event, runnerUp] = unlabelled;
  if (
    !event ||
    (runnerUp && event.activation - runnerUp.activation < ASSOCIATION_LIMITS.eventMargin)
  ) {
    return { events: [], feelings: moods, omitted: hits.length > 0 };
  }
  const strongest = moods[0];
  // Give a separate mood one wave of attenuation. Keep it visible while
  // allowing the event's own neighbours to lead the next expansion.
  const feelings = strongest
    ? [
        {
          nodeId: strongest.nodeId,
          activation: Math.min(strongest.activation, event.activation * ASSOCIATION_LIMITS.damping),
        },
      ]
    : [];
  return { events: [event], feelings, omitted: hits.length > 1 || moods.length > 1 };
}

/** Cues are independent unless this tick explicitly describes one event. */
export function matchCues(
  nodes: ReadonlyMap<MemoryNodeId, AssociationNode>,
  tick: AssociationTick,
  personaId: PersonaId,
  baseEpoch: PersonaEpoch,
) {
  const { semantic, semanticScores, emotion, context, bindEmotionToEvent = false } = tick;
  if (semantic !== undefined && semanticScores !== undefined) invalid('semantic');
  const cue = semantic !== undefined ? semantic : semanticScores;
  if (
    typeof bindEmotionToEvent !== 'boolean' ||
    (bindEmotionToEvent && (emotion === undefined || cue === undefined))
  )
    invalid('bindEmotionToEvent');
  const hits =
    semantic !== undefined
      ? matchSemantic(nodes, semantic, personaId, baseEpoch, cosineWith(semantic?.query))
      : semanticScores !== undefined
        ? matchSemantic(nodes, semanticScores, personaId, baseEpoch, calibrated)
        : [];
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
        const activation = moodSimilarity(node.emotion, emotion);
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
  const bound = bindEmotionToEvent && emotion ? bindEvent(nodes, hits, emotion, moods) : undefined;
  if (bound?.omitted) truncatedCues = true;
  const foci = {
    semantic: choose(bound?.events ?? hits),
    emotion: choose(bound?.feelings ?? moods),
    context: choose(contexts),
  };
  return {
    seeds,
    foci,
    boundEvents: bound?.events.length ? new Set(foci.semantic) : undefined,
    truncatedCues,
  };
}
