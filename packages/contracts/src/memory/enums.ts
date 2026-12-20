/** Memory-domain enums. They describe wire values only; no runtime behavior. */

export const SECURITY_MODES = ['subjective_forgetting', 'complete_record'] as const;
export type SecurityMode = (typeof SECURITY_MODES)[number];

export const MEMORY_LIFECYCLES = ['ACTIVE', 'FADING', 'ERASURE_PENDING', 'ERASED'] as const;
export type MemoryLifecycle = (typeof MEMORY_LIFECYCLES)[number];

export const SOURCE_IMPRESSIONS = ['direct', 'heard', 'inferred', 'dream', 'unknown'] as const;
export type SourceImpression = (typeof SOURCE_IMPRESSIONS)[number];

export const SUBJECTIVE_TIMES = ['today', 'recently', 'long_ago'] as const;
export type SubjectiveTime = (typeof SUBJECTIVE_TIMES)[number];

export const EMOTION_LABELS = ['positive', 'negative', 'neutral', 'mixed'] as const;
export type EmotionLabel = (typeof EMOTION_LABELS)[number];

export function isSecurityMode(value: unknown): value is SecurityMode {
  return typeof value === 'string' && (SECURITY_MODES as readonly string[]).includes(value);
}
export function isMemoryLifecycle(value: unknown): value is MemoryLifecycle {
  return typeof value === 'string' && (MEMORY_LIFECYCLES as readonly string[]).includes(value);
}
export function isSourceImpression(value: unknown): value is SourceImpression {
  return typeof value === 'string' && (SOURCE_IMPRESSIONS as readonly string[]).includes(value);
}
export function isSubjectiveTime(value: unknown): value is SubjectiveTime {
  return typeof value === 'string' && (SUBJECTIVE_TIMES as readonly string[]).includes(value);
}
export function isEmotionLabel(value: unknown): value is EmotionLabel {
  return typeof value === 'string' && (EMOTION_LABELS as readonly string[]).includes(value);
}
