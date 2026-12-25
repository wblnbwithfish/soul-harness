/**
 * Complete factual record service (SH-013 E4).
 *
 * Responsibilities:
 *   - mode-② record writing (service-level only; not an adapter HTTP endpoint)
 *   - the reading gate (mode check → persona scope → AEAD decrypt into an
 *     EphemeralText → metadata-only audit → never reads Archive)
 *   - security_mode switching orchestration (key destruction, optional row
 *     deletion, CAS on personas.version, metadata-only switch audit)
 *
 * Keys are injection-only (memory KeyProvider). There is no plaintext cache,
 * no file/env/disk key access, and no Archive domain. The public factory never
 * accepts randomness or storage hooks; deterministic seams exist only on the
 * internal factory used by package tests (not exported from the package entry).
 */

import { createHash, randomBytes as nodeRandomBytes } from 'node:crypto';

import {
  FACTUAL_GATE_CALLER_PATTERN,
  isEventId,
  isFactualRecordId,
  isPersonaId,
  isSecurityMode,
} from '@soul-harness/contracts';
import type { EventId, FactualRecordId, PersonaId, SecurityMode } from '@soul-harness/contracts';
import { EphemeralText, decrypt, encrypt } from '@soul-harness/memory-graph';
import type { AeadContext, KeyProvider } from '@soul-harness/memory-graph';
import {
  MAX_LIST_LIMIT,
  createRepositories,
  isKeyPointerFor,
  isPersistenceError,
} from '@soul-harness/persistence';
import type {
  AppendSecurityModeAuditInput,
  FactualRecordRow,
  SecurityModeSwitchDisposition,
  Store,
} from '@soul-harness/persistence';

import { FactualRecordError } from '../errors.js';
import {
  COMPLETE_RECORD_NOTICE,
  COMPLETE_RECORD_NOTICE_VERSION,
  type CompleteRecordNotice,
} from './notice.js';

const CALLER_RE = new RegExp(FACTUAL_GATE_CALLER_PATTERN, 'u');
const ID_PREFIX = 'fact_';
const ID_RANDOM_BYTES = 16;
const MAX_ID_ATTEMPTS = 3;
const MAX_AUDIT_ATTEMPTS = 3;

export interface FactualRecordLogger {
  warn(event: string, fields: Readonly<Record<string, string | number | boolean>>): void;
}

export interface FactualRecordServiceOptions {
  readonly store: Store;
  readonly keyProvider: KeyProvider;
  readonly now?: () => number;
  readonly logger?: FactualRecordLogger;
}

/** Internal-only test seams; never part of the public package export. */
export interface FactualRecordTestSeams {
  readonly nonceRandomBytes?: (size: number) => Uint8Array;
  readonly idRandomBytes?: (size: number) => Uint8Array;
  readonly beforeModeCompareAndSet?: (personaId: PersonaId) => void;
}

export interface CreateFactualRecordInput {
  readonly personaId: PersonaId;
  readonly content: string | Uint8Array;
  /** Must be a `factual:` key pointer already injected into the KeyProvider. */
  readonly keyPointer: string;
  readonly sourceEventId?: EventId | null;
}

export interface FactualRecordView {
  readonly recordId: FactualRecordId;
  readonly personaId: PersonaId;
  readonly sourceEventId: EventId | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ReadViaGateInput {
  readonly personaId: PersonaId;
  readonly recordId: FactualRecordId;
  /** Metadata-only caller token (FACTUAL_GATE_CALLER_PATTERN). */
  readonly caller: string;
}

export interface FactualGateResponseMeta {
  readonly personaId: PersonaId;
  readonly recordId: FactualRecordId;
  readonly sourceEventId?: EventId;
  readonly createdAt: number;
}

export interface FactualGateReadResult {
  readonly response: FactualGateResponseMeta;
  readonly content: EphemeralText;
}

export interface SecurityModeView {
  readonly personaId: PersonaId;
  readonly securityMode: SecurityMode;
  readonly completeRecordNotice: CompleteRecordNotice;
}

export interface SwitchSecurityModeInput {
  readonly personaId: PersonaId;
  readonly targetMode: SecurityMode;
  readonly actor?: string;
  readonly disposition?: SecurityModeSwitchDisposition;
  readonly noticeVersion?: string;
}

export interface SecurityModeSwitchResult {
  readonly personaId: PersonaId;
  readonly securityMode: SecurityMode;
  readonly changed: boolean;
  readonly disposition?: SecurityModeSwitchDisposition;
  readonly auditRecorded: boolean;
  readonly completeRecordNotice: CompleteRecordNotice;
}

export interface FactualRecordService {
  createRecord(input: CreateFactualRecordInput): FactualRecordView;
  readViaGate(input: ReadViaGateInput): FactualGateReadResult;
  getMode(personaId: PersonaId): SecurityModeView;
  getCompleteRecordNotice(): CompleteRecordNotice;
  switchMode(input: SwitchSecurityModeInput): SecurityModeSwitchResult;
}

function fail(code: ConstructorParameters<typeof FactualRecordError>[0]): never {
  throw new FactualRecordError(code);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function isActorText(value: string): boolean {
  if (value.length < 1 || value.length > 128) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return true;
}

function assertNow(now: () => number): number {
  let value: number;
  try {
    value = now();
  } catch {
    fail('factual_storage_failed');
  }
  if (!Number.isSafeInteger(value) || value < 0) {
    fail('factual_storage_failed');
  }
  return value;
}

function generateRecordId(randomBytes: (size: number) => Uint8Array): FactualRecordId {
  let raw: Uint8Array;
  try {
    raw = randomBytes(ID_RANDOM_BYTES);
  } catch {
    fail('factual_storage_failed');
  }
  if (!(raw instanceof Uint8Array) || raw.byteLength !== ID_RANDOM_BYTES) {
    fail('factual_storage_failed');
  }
  const id = `${ID_PREFIX}${Buffer.from(raw).toString('hex')}`;
  if (!isFactualRecordId(id)) {
    fail('factual_storage_failed');
  }
  return id;
}

function isSwitchDisposition(value: unknown): value is SecurityModeSwitchDisposition {
  return (
    value === 'delete_factual_records' ||
    value === 'retain_ciphertext_without_key' ||
    value === 'new_records_only'
  );
}

/**
 * Public factory: production randomness is fixed to crypto.randomBytes; no
 * randomBytes/storage hooks can be injected through this entry point.
 */
export function createFactualRecordService(
  options: FactualRecordServiceOptions,
): FactualRecordService {
  return createFactualRecordServiceInternal(options, {});
}

/** Internal factory for package tests only (not exported from src/index.ts). */
export function createFactualRecordServiceInternal(
  options: FactualRecordServiceOptions,
  seams: FactualRecordTestSeams,
): FactualRecordService {
  if (!isRecord(options)) {
    fail('factual_invalid_argument');
  }
  if (options.store === undefined || options.store === null) {
    fail('factual_invalid_argument');
  }
  const provider = options.keyProvider;
  if (
    !isRecord(provider) ||
    typeof provider.resolveKey !== 'function' ||
    typeof provider.invalidateDomain !== 'function'
  ) {
    fail('factual_invalid_argument');
  }
  if (options.now !== undefined && typeof options.now !== 'function') {
    fail('factual_invalid_argument');
  }
  if (options.logger !== undefined && typeof options.logger !== 'object') {
    fail('factual_invalid_argument');
  }

  const now = options.now ?? Date.now;
  const idRandomBytes = seams.idRandomBytes ?? nodeRandomBytes;
  const repos = createRepositories(options.store);

  function appendSwitchAudit(input: AppendSecurityModeAuditInput): boolean {
    for (let attempt = 1; attempt <= MAX_AUDIT_ATTEMPTS; attempt += 1) {
      try {
        repos.securityModeAudits.append(input);
        return true;
      } catch {
        // Bounded retry below; never leaks driver details.
      }
    }
    try {
      options.logger?.warn('factual_mode_switch_audit_gap', {
        metric: 'factual_mode_switch_audit_gap',
        personaId: input.personaId,
        fromMode: input.fromMode,
        toMode: input.toMode,
        disposition: input.disposition,
        attempts: MAX_AUDIT_ATTEMPTS,
      });
    } catch {
      // Logging must never break an already-effective switch.
    }
    return false;
  }

  function deleteAllRecords(personaId: PersonaId): void {
    let afterId: FactualRecordId | undefined;
    for (;;) {
      const page = repos.factualRecords.listPageByPersona({
        personaId,
        limit: MAX_LIST_LIMIT,
        ...(afterId === undefined ? {} : { afterId }),
      });
      if (page.length === 0) {
        return;
      }
      for (const row of page) {
        repos.factualRecords.deleteById(personaId, row.id);
      }
      const last = page[page.length - 1];
      if (last === undefined || page.length < MAX_LIST_LIMIT) {
        return;
      }
      afterId = last.id;
    }
  }

  return {
    createRecord(input: CreateFactualRecordInput): FactualRecordView {
      if (!isRecord(input)) {
        fail('factual_invalid_argument');
      }
      const personaId = input.personaId;
      if (!isPersonaId(personaId)) {
        fail('factual_invalid_argument');
      }
      const keyPointer = input.keyPointer;
      if (typeof keyPointer !== 'string' || !isKeyPointerFor('factual', keyPointer)) {
        fail('factual_invalid_argument');
      }
      let sourceEventId: EventId | null = null;
      if (input.sourceEventId !== undefined && input.sourceEventId !== null) {
        if (!isEventId(input.sourceEventId)) {
          fail('factual_invalid_argument');
        }
        sourceEventId = input.sourceEventId;
      }

      let plaintext: Buffer;
      if (typeof input.content === 'string') {
        plaintext = Buffer.from(input.content, 'utf8');
      } else if (input.content instanceof Uint8Array) {
        plaintext = Buffer.alloc(input.content.byteLength);
        plaintext.set(input.content);
      } else {
        fail('factual_invalid_argument');
      }

      try {
        let persona;
        try {
          persona = repos.personas.getById(personaId);
        } catch {
          fail('factual_storage_failed');
        }
        // P0 guard: mode ① can never write complete factual records.
        if (persona === null || persona.securityMode !== 'complete_record') {
          fail('factual_write_denied');
        }

        let key: Uint8Array | null = null;
        try {
          try {
            key = provider.resolveKey({ personaId, domain: 'factual', keyPointer });
          } catch {
            fail('factual_key_unavailable');
          }
          const activeKey = key;
          if (activeKey === null) {
            fail('factual_key_unavailable');
          }

          for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt += 1) {
            const recordId = generateRecordId(idRandomBytes);
            const context: AeadContext = {
              domain: 'factual',
              personaId,
              entity: 'factual_record',
              entityId: recordId,
              field: 'content_enc',
            };
            let blob: Uint8Array;
            try {
              blob =
                seams.nonceRandomBytes === undefined
                  ? encrypt(plaintext, activeKey, context)
                  : encrypt(plaintext, activeKey, context, {
                      randomBytes: seams.nonceRandomBytes,
                    });
            } catch {
              fail('factual_storage_failed');
            }
            const createdAt = assertNow(now);
            try {
              const row = repos.factualRecords.insert({
                id: recordId,
                personaId,
                contentEnc: blob,
                encKeyId: keyPointer,
                sourceEventId,
                ciphertextSha256: sha256Hex(blob),
                createdAt,
                updatedAt: createdAt,
              });
              return {
                recordId: row.id,
                personaId: row.personaId,
                sourceEventId: row.sourceEventId,
                createdAt: row.createdAt,
                updatedAt: row.updatedAt,
              };
            } catch (error) {
              // B2 (OD-9=A): a reused key pointer can never become a new row.
              // The repository pre-check (and the ux_factual_persona_key unique
              // index) rejects it before any other conflict is possible.
              if (isPersistenceError(error) && error.code === 'key_pointer_occupied') {
                fail('factual_invalid_argument');
              }
              if (isPersistenceError(error) && error.code === 'unique_conflict') {
                if (attempt === MAX_ID_ATTEMPTS - 1) {
                  fail('factual_id_collision');
                }
                continue;
              }
              fail('factual_storage_failed');
            }
          }
          fail('factual_id_collision');
        } finally {
          if (key !== null) {
            key.fill(0);
          }
        }
      } finally {
        plaintext.fill(0);
      }
    },

    readViaGate(input: ReadViaGateInput): FactualGateReadResult {
      if (!isRecord(input)) {
        fail('factual_invalid_argument');
      }
      const personaId = input.personaId;
      const recordId = input.recordId;
      const caller = input.caller;
      if (!isPersonaId(personaId) || !isFactualRecordId(recordId)) {
        fail('factual_invalid_argument');
      }
      if (typeof caller !== 'string' || !CALLER_RE.test(caller)) {
        fail('factual_invalid_argument');
      }

      let persona;
      try {
        persona = repos.personas.getById(personaId);
      } catch {
        fail('factual_storage_failed');
      }
      if (persona === null) {
        // No row to anchor the FK-scoped audit; keep the fixed denial shape.
        fail('factual_gate_denied');
      }

      function deny(): never {
        try {
          const at = assertNow(now);
          repos.factualGateAudits.append({
            personaId,
            recordId,
            at,
            caller,
            resultCode: 'denied',
          });
        } catch {
          // Best-effort metadata audit; denial is still fixed and fail-closed.
        }
        return fail('factual_gate_denied');
      }

      // Step 1: mode ① always rejects, even if a row and a key were injected.
      if (persona.securityMode !== 'complete_record') {
        return deny();
      }

      // Step 2: persona-scoped fetch only; never distinguishes missing/foreign.
      let row: FactualRecordRow | null;
      try {
        row = repos.factualRecords.getById(personaId, recordId);
      } catch {
        return deny();
      }
      if (row === null) {
        return deny();
      }
      const record = row;

      // Integrity and pointer-domain checks before touching key material.
      if (!isKeyPointerFor('factual', record.encKeyId)) {
        return deny();
      }
      if (record.ciphertextSha256 !== sha256Hex(record.contentEnc)) {
        return deny();
      }

      let key: Uint8Array | null = null;
      let plaintext: Uint8Array | null = null;
      let handle: EphemeralText | null;
      try {
        // Step 3: resolve key, decrypt with the fixed factual AAD, wrap one-shot.
        try {
          key = provider.resolveKey({
            personaId,
            domain: 'factual',
            keyPointer: record.encKeyId,
          });
        } catch {
          return deny();
        }
        const activeKey = key;
        if (activeKey === null) {
          return deny();
        }
        try {
          plaintext = decrypt(record.contentEnc, activeKey, {
            domain: 'factual',
            personaId,
            entity: 'factual_record',
            entityId: record.id,
            field: 'content_enc',
          });
        } catch {
          return deny();
        }
        const activePlaintext = plaintext;
        if (activePlaintext === null) {
          return deny();
        }
        handle = new EphemeralText(activePlaintext);
      } finally {
        if (key !== null) {
          key.fill(0);
        }
        if (plaintext !== null) {
          plaintext.fill(0);
        }
      }
      if (handle === null) {
        fail('factual_gate_denied');
      }

      // Step 4: metadata-only granted audit; failure withholds the plaintext.
      let grantedAt: number;
      try {
        grantedAt = assertNow(now);
      } catch {
        handle.dispose();
        fail('factual_storage_failed');
      }
      try {
        repos.factualGateAudits.append({
          personaId,
          recordId,
          at: grantedAt,
          caller,
          resultCode: 'granted',
        });
      } catch {
        handle.dispose();
        fail('factual_gate_denied');
      }

      const response: FactualGateResponseMeta = {
        personaId,
        recordId,
        createdAt: record.createdAt,
        ...(record.sourceEventId === null ? {} : { sourceEventId: record.sourceEventId }),
      };
      return { response, content: handle };
    },

    getMode(personaId: PersonaId): SecurityModeView {
      if (!isPersonaId(personaId)) {
        fail('factual_invalid_argument');
      }
      let persona;
      try {
        persona = repos.personas.getById(personaId);
      } catch {
        fail('factual_storage_failed');
      }
      if (persona === null) {
        fail('factual_not_found');
      }
      return {
        personaId,
        securityMode: persona.securityMode,
        completeRecordNotice: COMPLETE_RECORD_NOTICE,
      };
    },

    getCompleteRecordNotice(): CompleteRecordNotice {
      return COMPLETE_RECORD_NOTICE;
    },

    switchMode(input: SwitchSecurityModeInput): SecurityModeSwitchResult {
      if (!isRecord(input)) {
        fail('factual_invalid_argument');
      }
      const personaId = input.personaId;
      const targetMode = input.targetMode;
      if (!isPersonaId(personaId) || !isSecurityMode(targetMode)) {
        fail('factual_invalid_argument');
      }
      if (input.disposition !== undefined && !isSwitchDisposition(input.disposition)) {
        fail('factual_invalid_argument');
      }

      let persona;
      try {
        persona = repos.personas.getById(personaId);
      } catch {
        fail('factual_storage_failed');
      }
      if (persona === null) {
        fail('factual_not_found');
      }
      const currentMode = persona.securityMode;

      // Same-mode request: idempotent view, no audit, no destruction.
      if (currentMode === targetMode) {
        return {
          personaId,
          securityMode: currentMode,
          changed: false,
          auditRecorded: false,
          completeRecordNotice: COMPLETE_RECORD_NOTICE,
        };
      }

      if (typeof input.actor !== 'string') {
        fail('factual_invalid_argument');
      }
      const actor = input.actor.trim();
      if (!isActorText(actor)) {
        fail('factual_invalid_argument');
      }

      let disposition: SecurityModeSwitchDisposition;
      if (currentMode === 'complete_record' && targetMode === 'subjective_forgetting') {
        if (
          input.disposition !== 'delete_factual_records' &&
          input.disposition !== 'retain_ciphertext_without_key'
        ) {
          fail('factual_mode_transition_invalid');
        }
        disposition = input.disposition;

        // Fail-closed order: destroy keys first, then optionally delete rows,
        // then CAS the mode. A crash or CAS conflict leaves no readable data.
        try {
          provider.invalidateDomain({ personaId, domain: 'factual' });
        } catch {
          fail('factual_storage_failed');
        }
        if (disposition === 'delete_factual_records') {
          try {
            deleteAllRecords(personaId);
          } catch {
            fail('factual_storage_failed');
          }
        }
      } else if (currentMode === 'subjective_forgetting' && targetMode === 'complete_record') {
        if (input.disposition !== undefined && input.disposition !== 'new_records_only') {
          fail('factual_mode_transition_invalid');
        }
        if (input.noticeVersion !== COMPLETE_RECORD_NOTICE_VERSION) {
          fail('factual_notice_ack_required');
        }
        disposition = 'new_records_only';
      } else {
        fail('factual_mode_transition_invalid');
      }

      const at = assertNow(now);
      try {
        seams.beforeModeCompareAndSet?.(personaId);
      } catch {
        fail('factual_storage_failed');
      }

      let updated;
      try {
        updated = repos.personas.compareAndSetSecurityMode({
          id: personaId,
          expectedMode: currentMode,
          expectedVersion: persona.version,
          nextMode: targetMode,
          updatedAt: at,
        });
      } catch {
        fail('factual_storage_failed');
      }
      if (updated === null) {
        fail('factual_mode_conflict');
      }

      const auditRecorded = appendSwitchAudit({
        personaId,
        fromMode: currentMode,
        toMode: targetMode,
        at,
        actor,
        disposition,
      });

      return {
        personaId,
        securityMode: updated.securityMode,
        changed: true,
        disposition,
        auditRecorded,
        completeRecordNotice: COMPLETE_RECORD_NOTICE,
      };
    },
  };
}
