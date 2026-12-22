/** Wire-level memory types. No persistence mapping or runtime behavior lives here. */

import type {
  EventId,
  MemoryEdgeId,
  MemoryFragmentId,
  MemoryNodeId,
  PersonaId,
} from '../ids/types.js';
import type { EmotionLabel, MemoryLifecycle, SourceImpression, SubjectiveTime } from './enums.js';
import type { MemoryKind, MemoryRelation } from './registry.js';

declare const contentEpochBrand: unique symbol;
declare const personaEpochBrand: unique symbol;
declare const stateVersionBrand: unique symbol;

/** Content epoch; distinct from stateVersion so the two cannot be swapped. */
export type ContentEpoch = number & { readonly [contentEpochBrand]: 'ContentEpoch' };
/** Persona forgetting generation; distinct from node contentEpoch. */
export type PersonaEpoch = number & { readonly [personaEpochBrand]: 'PersonaEpoch' };
/** Node/edge state version; distinct from contentEpoch. */
export type StateVersion = number & { readonly [stateVersionBrand]: 'StateVersion' };

export interface EmotionJson {
  readonly schema: 'soul.memory.emotion.v1';
  readonly vector: readonly [number, number, number];
  readonly labels: readonly EmotionLabel[];
}

/** Full non-secret node view. Node正文 is exposed via fragments, never here. */
export interface MemoryNode {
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

export interface MemoryFragment {
  readonly fragmentId: MemoryFragmentId;
  readonly personaId: PersonaId;
  readonly nodeId: MemoryNodeId;
  readonly ordinal: number;
  readonly text: string | null;
}

/** Full non-secret edge view. F1: srcId/dstId are the mechanical wire names. */
export interface MemoryEdge {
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

/** Minimal active-set node view; no internal lifecycle/version fields. */
export interface ActiveMemoryNode {
  readonly nodeId: MemoryNodeId;
  readonly kind: MemoryKind;
  readonly activation: number;
  readonly sourceImpression: SourceImpression | null;
  readonly emotionJson: EmotionJson | null;
  readonly subjectiveTime: SubjectiveTime | null;
}

export interface ActiveMemoryEdge {
  readonly edgeId: MemoryEdgeId;
  readonly srcId: MemoryNodeId;
  readonly dstId: MemoryNodeId;
  readonly relation: MemoryRelation;
  /** Derived, non-authoritative activation value. */
  readonly activation: number;
}

export interface ActiveMemoryFragment {
  readonly fragmentId: MemoryFragmentId;
  readonly nodeId: MemoryNodeId;
  readonly ordinal: number;
  readonly text: string | null;
}

export interface ActiveMemorySet {
  readonly personaId: PersonaId;
  readonly baseEpoch: PersonaEpoch;
  readonly nodes: readonly ActiveMemoryNode[];
  readonly edges: readonly ActiveMemoryEdge[];
  readonly fragments: readonly ActiveMemoryFragment[];
}

export type MemoryReadSeedMode = 'explicit' | 'baseline';

export interface MemoryReadRequest {
  readonly personaId: PersonaId;
  readonly limit?: number;
  readonly seedNodeIds?: readonly MemoryNodeId[];
  /** Defaults to `explicit` when omitted (old requests remain explicit-only). */
  readonly seedMode?: MemoryReadSeedMode;
}

export interface MemoryReadFragmentBudget {
  readonly maxFragments: number;
  readonly maxBytes: number;
  readonly returnedFragments: number;
  readonly returnedBytes: number;
  readonly truncated: boolean;
}

export interface MemoryReadResponse {
  readonly baseVersion: number;
  readonly activeSet: ActiveMemorySet;
  /** SH-013 E6 additive: true when any node/edge/seed/fragment/graph output was truncated. */
  readonly truncated?: boolean;
  /** SH-013 E6 additive: fragment count/byte budget outcome for this read. */
  readonly fragmentBudget?: MemoryReadFragmentBudget;
}

/** One-shot encode proposal. Text is optional (B2); system fields are absent. */
export interface MemoryDraftNode {
  readonly tempId: string;
  readonly kind: MemoryKind;
  readonly text?: string;
  readonly sourceImpression?: SourceImpression;
  readonly emotionJson?: EmotionJson;
  readonly subjectiveTime?: SubjectiveTime;
  readonly vividness?: number;
  readonly accessibility?: number;
  readonly stability?: number;
  readonly salience?: number;
  readonly subjectiveConfidence?: number;
}

export interface MemoryDraftEdge {
  readonly tempId: string;
  readonly fromTempId: string;
  readonly toTempId: string;
  readonly relation: MemoryRelation;
  readonly weight?: number;
  readonly confidence?: number;
}

export interface MemoryEncodeProposal {
  readonly personaId: PersonaId;
  readonly sourceEventId: EventId;
  readonly baseVersion: number;
  readonly baseEpoch: ContentEpoch;
  readonly nodes: readonly MemoryDraftNode[];
  readonly edges: readonly MemoryDraftEdge[];
}

export interface RenderedMemoryView {
  readonly text: string;
  readonly sourceNodeIds: readonly MemoryNodeId[];
  readonly truncated: boolean;
  readonly personaId: PersonaId;
  readonly baseEpoch: ContentEpoch;
  readonly locale?: string;
}
