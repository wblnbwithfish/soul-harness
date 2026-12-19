/** Factual gate wire types and audit metadata. No persistence or gate behavior. */

import type { EventId, FactualRecordId, PersonaId } from '../ids/types.js';

/** Audit caller token shape; metadata only, never content. */
export const FACTUAL_GATE_CALLER_PATTERN = '^[A-Za-z0-9._:-]{1,128}$' as const;

export interface FactualGateRequest {
  readonly personaId: PersonaId;
  readonly recordId: FactualRecordId;
}

export interface FactualGateResponse {
  readonly personaId: PersonaId;
  readonly recordId: FactualRecordId;
  readonly content: string;
  readonly sourceEventId?: EventId;
  readonly createdAt?: number;
}

export const FACTUAL_GATE_AUDIT_RESULTS = ['granted', 'denied'] as const;
export type FactualGateAuditResult = (typeof FACTUAL_GATE_AUDIT_RESULTS)[number];

/** Metadata-only audit shape; no content, hashes, keys or ciphertext. */
export interface FactualGateAudit {
  readonly personaId: PersonaId;
  readonly recordId: FactualRecordId;
  readonly at: number;
  /** Frozen shape: FACTUAL_GATE_CALLER_PATTERN. */
  readonly caller: string;
  readonly resultCode: FactualGateAuditResult;
}
