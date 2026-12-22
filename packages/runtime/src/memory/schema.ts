/**
 * SH-013 E5 strict proposal validation.
 *
 * Uses the frozen contracts schema `soul.memory.encode.proposal.v1` with ajv
 * strict mode. The validation error object is dropped immediately: it can
 * point at text and must never be logged or returned.
 */

import { Ajv, type ValidateFunction } from 'ajv';
import { EPHEMERAL_KEYWORD, memoryEncodeProposalSchema } from '@soul-harness/contracts';
import type { MemoryEncodeProposal } from '@soul-harness/contracts';

import { MemorySubmitError } from './errors.js';

const ajv = new Ajv({ allErrors: false, strict: true });
ajv.addKeyword(EPHEMERAL_KEYWORD as unknown as Parameters<Ajv['addKeyword']>[0]);

const validateProposal: ValidateFunction = ajv.compile(
  memoryEncodeProposalSchema as unknown as Record<string, unknown>,
);

export function validateMemoryEncodeProposal(value: unknown): MemoryEncodeProposal {
  const ok = validateProposal(value) === true;
  validateProposal.errors = null;
  if (!ok) {
    throw new MemorySubmitError('schema_invalid');
  }
  return value as MemoryEncodeProposal;
}
