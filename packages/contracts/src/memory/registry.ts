/**
 * Open-registry seeds and pure membership checks for memory kinds/relations.
 *
 * The wire Schema checks only the identifier shape. Whether a kind or relation
 * is registered is a submission-time decision (E5); this module deliberately
 * carries no global registry state. Callers pass the registry explicitly.
 */

import { MEMORY_KIND_PATTERN, MEMORY_RELATION_PATTERN } from '../ids/patterns.js';

export type MemoryKind = string;
export type MemoryRelation = string;

export const MEMORY_KIND_SEEDS = [
  'Experience',
  'Person',
  'Concept',
  'Emotion',
  'Event',
] as const satisfies readonly MemoryKind[];

export const MEMORY_RELATION_SEEDS = [
  'Episodic',
  'Semantic',
  'Emotional',
  'Causal',
  'Temporal',
  'CoOccurrence',
] as const satisfies readonly MemoryRelation[];

const kindShape = new RegExp(MEMORY_KIND_PATTERN, 'u');
const relationShape = new RegExp(MEMORY_RELATION_PATTERN, 'u');

/** Shape-only checks; open-registry membership is a separate concern. */
export function isMemoryKind(value: unknown): value is MemoryKind {
  return typeof value === 'string' && kindShape.test(value);
}
export function isMemoryRelation(value: unknown): value is MemoryRelation {
  return typeof value === 'string' && relationShape.test(value);
}

/** Membership is evaluated only against the caller-supplied registry. */
export function isRegisteredMemoryKind(
  value: unknown,
  registry: readonly MemoryKind[],
): value is MemoryKind {
  return isMemoryKind(value) && registry.includes(value);
}
export function isRegisteredMemoryRelation(
  value: unknown,
  registry: readonly MemoryRelation[],
): value is MemoryRelation {
  return isMemoryRelation(value) && registry.includes(value);
}
