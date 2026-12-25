/**
 * Pre-0014 legacy key audit (SH-013 E7.R1-B1).
 *
 * Read-only metadata audit over memory_nodes/memory_fragments. It never reads
 * payload/ciphertext. Any same-persona duplicate, cross-table duplicate,
 * malformed pointer, or (when a KeyProvider probe is supplied) pointer absent
 * from KeyProvider stops the migration; the caller reports evidence and does
 * not clean or rewrite data.
 *
 * Cross-persona identical pointer strings are a legal isolated namespace
 * (OD-17) and are never reported as duplicates.
 */

import type { PersonaId } from '@soul-harness/contracts';

import { allRows, oneRow } from '../db/rows.js';
import { readDatabaseOf } from '../db/read.js';
import type { Store } from '../db/store.js';
import { isKeyPointerFor } from '../keys/pointer.js';
import { withRead } from '../tx/coordinator.js';

export interface LegacyMemoryKeyAuditOptions {
  /**
   * Optional KeyProvider existence probe. When supplied, every content key
   * pointer must exist in the provider or the audit fails as unattributable.
   */
  readonly keyExists?: (personaId: PersonaId, keyPointer: string) => boolean;
}

export interface DuplicateKeyEvidence {
  readonly personaId: PersonaId;
  readonly keyId: string;
  readonly count: number;
}

export interface CrossTableDuplicateEvidence {
  readonly personaId: PersonaId;
  readonly keyId: string;
}

export interface RowKeyEvidence {
  readonly table: 'memory_nodes' | 'memory_fragments' | 'factual_records';
  readonly rowId: string;
  readonly personaId: PersonaId;
  readonly keyId: string;
}

export interface LegacyMemoryKeyAuditReport {
  readonly ok: boolean;
  readonly providerProbePerformed: boolean;
  readonly duplicateNodeKeys: readonly DuplicateKeyEvidence[];
  readonly duplicateFragmentKeys: readonly DuplicateKeyEvidence[];
  readonly crossTableDuplicateKeys: readonly CrossTableDuplicateEvidence[];
  readonly malformedPointers: readonly RowKeyEvidence[];
  readonly unattributableKeys: readonly RowKeyEvidence[];
  readonly orphanRows: readonly RowKeyEvidence[];
}

function tableExists(store: Store, name: string): boolean {
  return (
    oneRow<{ present?: number }>(
      readDatabaseOf(store).prepare(
        "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?",
      ),
      name,
    ) !== undefined
  );
}

function duplicateRows(
  store: Store,
  table: 'memory_nodes' | 'memory_fragments',
): readonly DuplicateKeyEvidence[] {
  const rows = allRows<{ persona_id: string; key_id: string; count: number }>(
    readDatabaseOf(store).prepare(
      `SELECT persona_id, key_id, COUNT(*) AS count
         FROM ${table}
        WHERE key_id IS NOT NULL
        GROUP BY persona_id, key_id
       HAVING COUNT(*) > 1
        ORDER BY persona_id ASC, key_id ASC`,
    ),
  );
  return rows.map((row) => ({
    personaId: row.persona_id as PersonaId,
    keyId: row.key_id,
    count: Number(row.count),
  }));
}

export function auditLegacyMemoryKeys(
  store: Store,
  options: LegacyMemoryKeyAuditOptions = {},
): LegacyMemoryKeyAuditReport {
  if (options.keyExists !== undefined && typeof options.keyExists !== 'function') {
    throw new TypeError('keyExists must be a function');
  }
  const hasNodes = tableExists(store, 'memory_nodes');
  const hasFragments = tableExists(store, 'memory_fragments');
  if (!hasNodes && !hasFragments) {
    return {
      ok: true,
      providerProbePerformed: options.keyExists !== undefined,
      duplicateNodeKeys: [],
      duplicateFragmentKeys: [],
      crossTableDuplicateKeys: [],
      malformedPointers: [],
      unattributableKeys: [],
      orphanRows: [],
    };
  }

  return withRead(store, (tx) => {
    const duplicateNodeKeys = hasNodes ? duplicateRows(store, 'memory_nodes') : [];
    const duplicateFragmentKeys = hasFragments ? duplicateRows(store, 'memory_fragments') : [];

    const crossTableDuplicateKeys = allRows<{ persona_id: string; key_id: string }>(
      tx.prepare(
        `SELECT DISTINCT n.persona_id AS persona_id, n.key_id AS key_id
           FROM memory_nodes n
           JOIN memory_fragments f
             ON f.persona_id = n.persona_id AND f.key_id = n.key_id
          WHERE n.key_id IS NOT NULL
          ORDER BY n.persona_id ASC, n.key_id ASC`,
      ),
    ).map((row) => ({
      personaId: row.persona_id as PersonaId,
      keyId: row.key_id,
    }));

    const malformedPointers: RowKeyEvidence[] = [];
    const unattributableKeys: RowKeyEvidence[] = [];
    const orphanRows: RowKeyEvidence[] = [];
    const tables: Array<'memory_nodes' | 'memory_fragments'> = [];
    if (hasNodes) tables.push('memory_nodes');
    if (hasFragments) tables.push('memory_fragments');

    for (const table of tables) {
      const rows = allRows<Record<string, unknown>>(
        tx.prepare(
          `SELECT c.id AS id, c.persona_id AS persona_id, c.key_id AS key_id,
                  p.id AS persona_present
             FROM ${table} c
             LEFT JOIN personas p ON p.id = c.persona_id
            WHERE c.key_id IS NOT NULL
            ORDER BY c.persona_id ASC, c.id ASC`,
        ),
      );
      for (const row of rows) {
        const personaId = row['persona_id'] as PersonaId;
        const keyId = String(row['key_id']);
        const rowId = String(row['id']);
        if (row['persona_present'] === null || row['persona_present'] === undefined) {
          orphanRows.push({ table, rowId, personaId, keyId });
        }
        if (!isKeyPointerFor('subjective', keyId)) {
          malformedPointers.push({ table, rowId, personaId, keyId });
          continue;
        }
        if (options.keyExists !== undefined) {
          let exists: boolean;
          try {
            exists = options.keyExists(personaId, keyId) === true;
          } catch {
            exists = false;
          }
          if (!exists) {
            unattributableKeys.push({ table, rowId, personaId, keyId });
          }
        }
      }
    }

    const ok =
      duplicateNodeKeys.length === 0 &&
      duplicateFragmentKeys.length === 0 &&
      crossTableDuplicateKeys.length === 0 &&
      malformedPointers.length === 0 &&
      unattributableKeys.length === 0 &&
      orphanRows.length === 0;

    return {
      ok,
      providerProbePerformed: options.keyExists !== undefined,
      duplicateNodeKeys,
      duplicateFragmentKeys,
      crossTableDuplicateKeys,
      malformedPointers,
      unattributableKeys,
      orphanRows,
    };
  });
}

export function summarizeLegacyKeyAudit(report: LegacyMemoryKeyAuditReport): string {
  return [
    `duplicateNodeKeys=${report.duplicateNodeKeys.length}`,
    `duplicateFragmentKeys=${report.duplicateFragmentKeys.length}`,
    `crossTableDuplicateKeys=${report.crossTableDuplicateKeys.length}`,
    `malformedPointers=${report.malformedPointers.length}`,
    `unattributableKeys=${report.unattributableKeys.length}`,
    `orphanRows=${report.orphanRows.length}`,
  ].join(' ');
}

/**
 * Pre-0015 factual key audit (SH-013 E7.R1-B2 / OD-9=A).
 *
 * Read-only metadata audit over factual_records: a same-persona duplicate
 * `enc_key_id` means legacy rows share a key pointer and the per-row exclusive
 * unique index must not be created on top of them. The migration stops; the
 * caller reports evidence — never auto-split, re-encrypts or deletes.
 * Cross-persona identical pointer strings are a legal isolated namespace.
 */
export interface FactualKeyAuditReport {
  readonly ok: boolean;
  readonly duplicateKeys: readonly DuplicateKeyEvidence[];
  readonly malformedPointers: readonly RowKeyEvidence[];
}

export function auditFactualKeyPointers(store: Store): FactualKeyAuditReport {
  if (!tableExists(store, 'factual_records')) {
    return { ok: true, duplicateKeys: [], malformedPointers: [] };
  }
  return withRead(store, (tx) => {
    const duplicateKeys = allRows<{ persona_id: string; enc_key_id: string; count: number }>(
      tx.prepare(
        `SELECT persona_id, enc_key_id, COUNT(*) AS count
           FROM factual_records
          GROUP BY persona_id, enc_key_id
         HAVING COUNT(*) > 1
          ORDER BY persona_id ASC, enc_key_id ASC`,
      ),
    ).map((row) => ({
      personaId: row.persona_id as PersonaId,
      keyId: row.enc_key_id,
      count: Number(row.count),
    }));

    const malformedPointers: RowKeyEvidence[] = [];
    const rows = allRows<Record<string, unknown>>(
      tx.prepare(
        `SELECT id, persona_id, enc_key_id FROM factual_records ORDER BY persona_id ASC, id ASC`,
      ),
    );
    for (const row of rows) {
      const keyId = String(row['enc_key_id']);
      if (!isKeyPointerFor('factual', keyId)) {
        malformedPointers.push({
          table: 'factual_records',
          rowId: String(row['id']),
          personaId: row['persona_id'] as PersonaId,
          keyId,
        });
      }
    }

    return {
      ok: duplicateKeys.length === 0 && malformedPointers.length === 0,
      duplicateKeys,
      malformedPointers,
    };
  });
}

export function summarizeFactualKeyAudit(report: FactualKeyAuditReport): string {
  return [
    `duplicateFactualKeys=${report.duplicateKeys.length}`,
    `malformedFactualPointers=${report.malformedPointers.length}`,
  ].join(' ');
}
