/**
 * Capability-scope wire constants. Issuance and enforcement are runtime work
 * (E4/E8); contracts only fixes the closed vocabulary.
 */

export const CAPABILITY_SCOPES = ['memory:read', 'memory:propose', 'factual:gate'] as const;
export type CapabilityScope = (typeof CAPABILITY_SCOPES)[number];

export function isCapabilityScope(value: unknown): value is CapabilityScope {
  return typeof value === 'string' && (CAPABILITY_SCOPES as readonly string[]).includes(value);
}
