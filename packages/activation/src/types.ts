import type {
  ContentEpoch,
  MemoryEdgeId,
  MemoryLifecycle,
  MemoryNodeId,
  MemoryRelation,
  PersonaEpoch,
  PersonaId,
} from '@soul-harness/contracts';

/** First-version numeric defaults (P4 calibration changes values, not ownership). */
export interface ActivationParams {
  readonly maxHops: number;
  readonly hopDamping: number;
  readonly halfLifeMs: number;
  readonly threshold: number;
  readonly hubDegreeThreshold: number;
  readonly propagationBudget: number;
  readonly maxVisitedNodes: number;
  readonly maxActiveNodes: number;
  readonly maxActiveEdges: number;
  readonly maxActiveFragments: number;
  readonly maxSeeds: number;
  readonly activationMax: number;
}

export const ACTIVATION_LIMITS = Object.freeze({
  maxHops: { min: 1, max: 2 },
  hopDamping: { min: 0, max: 1 },
  halfLifeMs: { min: 1, max: Number.MAX_SAFE_INTEGER },
  threshold: { min: 0, max: 1 },
  hubDegreeThreshold: { min: 1, max: 1_000_000 },
  propagationBudget: { min: 1, max: 1024 },
  maxVisitedNodes: { min: 1, max: 512 },
  maxActiveNodes: { min: 1, max: 128 },
  maxActiveEdges: { min: 1, max: 128 },
  maxActiveFragments: { min: 1, max: 256 },
  maxSeeds: { min: 1, max: 128 },
  activationMax: { min: 1, max: 1_000 },
} as const);

export const ACTIVATION_DEFAULTS: ActivationParams = Object.freeze({
  maxHops: 2,
  hopDamping: 0.5,
  halfLifeMs: 60_000,
  threshold: 0.05,
  hubDegreeThreshold: 8,
  propagationBudget: 256,
  maxVisitedNodes: 128,
  maxActiveNodes: 20,
  maxActiveEdges: 64,
  maxActiveFragments: 256,
  maxSeeds: 20,
  activationMax: 2.0,
});

export interface ActivationGraphNode {
  readonly nodeId: MemoryNodeId;
  readonly personaId: PersonaId;
  readonly lifecycle: MemoryLifecycle;
  readonly contentEpoch?: ContentEpoch;
}

export interface ActivationGraphEdge {
  readonly edgeId: MemoryEdgeId;
  readonly personaId: PersonaId;
  readonly srcId: MemoryNodeId;
  readonly dstId: MemoryNodeId;
  readonly relation: MemoryRelation;
  readonly weight: number;
  readonly gain: number;
  readonly decay: number;
  readonly confidence: number;
  readonly directional: boolean;
}

export interface ActivationGraphSnapshot {
  readonly personaId: PersonaId;
  readonly nodes: readonly ActivationGraphNode[];
  readonly edges: readonly ActivationGraphEdge[];
}

export interface ActivationSeed {
  readonly nodeId: MemoryNodeId;
  readonly activation: number;
}

export interface ActivationStepInput {
  readonly personaId: PersonaId;
  readonly baseEpoch: PersonaEpoch;
  readonly now: number;
  readonly dtMs: number;
  readonly seeds: readonly ActivationSeed[];
  readonly graph: ActivationGraphSnapshot;
  readonly params?: Partial<ActivationParams>;
}

export interface ActivatedNode {
  readonly nodeId: MemoryNodeId;
  readonly activation: number;
}

export interface ActivatedEdge {
  readonly edgeId: MemoryEdgeId;
  readonly srcId: MemoryNodeId;
  readonly dstId: MemoryNodeId;
  readonly relation: MemoryRelation;
  readonly activation: number;
}

export interface ActivationResult {
  readonly personaId: PersonaId;
  readonly baseEpoch: PersonaEpoch;
  readonly nodes: readonly ActivatedNode[];
  readonly edges: readonly ActivatedEdge[];
  readonly budgetHit: boolean;
  readonly truncatedNodes: boolean;
  readonly truncatedEdges: boolean;
  readonly truncatedSeeds: boolean;
}

export interface ActivationEngine {
  /** Advance the per-persona volatile activation state one step. Never writes anywhere. */
  step(input: ActivationStepInput): ActivationResult;
  /** Drop all volatile state for one persona (epoch change / forgetting hook). */
  resetPersona(personaId: PersonaId): void;
  /** Drop one node's volatile state (contentEpoch replacement hook). */
  invalidateNode(personaId: PersonaId, nodeId: MemoryNodeId, contentEpoch?: ContentEpoch): void;
  /** Drop all state; the engine is closed afterwards. */
  dispose(): void;
  readonly closed: boolean;
}
