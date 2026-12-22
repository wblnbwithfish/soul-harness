/**
 * @soul-harness/factual-record — SH-013 E4 complete factual records capability.
 *
 * What this package IS:
 *   - mode-② factual record writing (service level; no adapter write endpoint)
 *   - the reading gate with mode ① rejection, persona scope, AEAD decryption
 *     into one-shot EphemeralText, and metadata-only gate audits
 *   - security_mode user-command switching with key destruction, optional row
 *     deletion, CAS on the shared personas.version and metadata-only switches
 *   - the mandatory three-statement complete_record notice
 *
 * What this package is NOT:
 *   - no HTTP transport, no capability/token validation (Daemon layer)
 *   - no file/env/disk key supply, no key wrapping/rotation (E7/Daemon)
 *   - no Archive access or Archive keys
 *   - no submitter/idempotency (E5), activation engine (E6), full forgetting
 *     transaction/tombstones/epoch bump/checkpoint (E7), adapter integration (E8)
 *   - the public entry never accepts randomBytes/nonce injection
 */

export {
  FACTUAL_RECORD_ERROR_CODES,
  FACTUAL_RECORD_ERROR_MESSAGES,
  FactualRecordError,
  isFactualRecordError,
} from './errors.js';
export type { FactualRecordErrorCode } from './errors.js';

export { COMPLETE_RECORD_NOTICE, COMPLETE_RECORD_NOTICE_VERSION } from './service/notice.js';
export type { CompleteRecordNotice } from './service/notice.js';

export { createEmptyKeyProvider } from './service/key-provider.js';
export type { KeyProvider } from './service/key-provider.js';

export { createFactualRecordService } from './service/factual-record-service.js';
export type {
  CreateFactualRecordInput,
  FactualGateReadResult,
  FactualGateResponseMeta,
  FactualRecordLogger,
  FactualRecordService,
  FactualRecordServiceOptions,
  FactualRecordView,
  ReadViaGateInput,
  SecurityModeSwitchResult,
  SecurityModeView,
  SwitchSecurityModeInput,
} from './service/factual-record-service.js';
