/** SH-015. Only scores cross back from the local semantic encoder. */
import type { MemoryFragmentId, MemoryNodeId, PersonaId } from '../ids/types.js';
import type { EmotionJson, PersonaEpoch } from './types.js';

export const SEMANTIC_WINDOW = Object.freeze({
  nodes: 20,
  fragments: 32,
  fragmentBytes: 1024,
  totalBytes: 16 * 1024,
  hits: 3,
  minimumStrength: 0.7,
});

export type SemanticSelection =
  | { readonly seedMode: 'baseline' }
  | { readonly seedMode: 'explicit'; readonly seedNodeIds: readonly MemoryNodeId[] };

interface AssociationInput {
  readonly personaId: PersonaId;
  readonly selection: SemanticSelection;
}
export interface PrepareAssociation extends AssociationInput {
  readonly phase: 'prepare';
}
export interface ResolveAssociation extends AssociationInput {
  readonly phase: 'resolve';
  readonly receipt: string;
  /** Calibrated strengths, in the exact fragment order of the preparation. */
  readonly scores: readonly number[];
  readonly emotion?: EmotionJson['vector'];
}
export type AssociationReadRequest = PrepareAssociation | ResolveAssociation;

export interface SemanticFragment {
  readonly nodeId: MemoryNodeId;
  readonly fragmentId: MemoryFragmentId;
  /** One-shot subjective plaintext. */
  readonly text: string;
}

interface AssociationView {
  readonly personaId: PersonaId;
  readonly baseEpoch: PersonaEpoch;
  readonly baseVersion: number;
  readonly truncated: boolean;
  readonly receipt: string;
}
export interface PreparedAssociation extends AssociationView {
  readonly phase: 'prepared';
  readonly candidates: readonly SemanticFragment[];
}
export interface AssociationHit extends SemanticFragment {
  readonly activation: number;
  readonly semantic: boolean;
  readonly emotion: boolean;
}
export interface ResolvedAssociation extends AssociationView {
  readonly phase: 'resolved';
  readonly hits: readonly AssociationHit[];
}
export type AssociationReadResponse = PreparedAssociation | ResolvedAssociation;
