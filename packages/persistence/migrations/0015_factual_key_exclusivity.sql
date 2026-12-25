-- 0015_factual_key_exclusivity.sql — SH-013 E7.R1-B2 (OD-9=A)
--
-- Every encrypted content row exclusively owns its key pointer. The subjective
-- domain has been protected by ux_nodes_persona_key / ux_fragments_persona_key
-- since 0014; this closes the same per-row exclusivity gap for factual_records.
--
-- The pre-migration audit (auditFactualKeyPointers, migrator hook before any
-- pending migration runs) fails closed on legacy same-persona duplicate
-- pointers or malformed pointers with `migration_legacy_key_audit_failed`.
-- Shared legacy pointers are never auto-split, re-encrypted or deleted; they
-- require an explicit Owner decision per case. The migration runs inside its
-- own transaction: a failure leaves neither the index nor a tracking row.

CREATE UNIQUE INDEX ux_factual_persona_key
  ON factual_records (persona_id, enc_key_id);
