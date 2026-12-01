-- =============================================================================
-- The senior registrar on the case may approve, having spoken to the consultant
-- -----------------------------------------------------------------------------
-- Approval was a consultant word. On 1 December the approvals screen showed
-- 52 prescriptions pending, every one of them waiting on one person -- while
-- the senior registrar anaesthetist who had assessed the patient, written the
-- pre-operative review and written the prescription could do nothing with it.
-- Pharmacy cannot pack an unapproved prescription, so a list waits on a
-- signature rather than on a decision.
--
-- The access rule already allowed it: lib/anaesthesia/caseAccess.ts has said
-- for some time that an anaesthetist ATTACHED to a case -- named on it,
-- reviewer of it, or its prescriber -- may approve it, and the bulk endpoint
-- and the dashboard card both honoured that. Two things stopped it in
-- practice: the approvals SCREEN was granted to consultants only, so the
-- registrar could not open the page; and nothing recorded on what authority a
-- registrar had signed.
--
-- The second is the one that matters clinically. The signature is delegated
-- not because the grade is sufficient but because the conversation happened,
-- so the conversation is what gets recorded. A registrar-grade approval now
-- carries an attestation that the unit consultant was consulted, and
-- optionally which consultant -- a name is what makes it checkable.
--
-- Defaults are the truth about history: every prescription approved before
-- today was approved by a consultant with no attestation, which is exactly
-- false and NULL.
-- =============================================================================

ALTER TABLE "anesthetic_prescriptions"
  -- Recorded rather than inferred from a name. Pharmacy, the audit and the
  -- consultant are each entitled to see at a glance which grade signed.
  ADD COLUMN IF NOT EXISTS "approvedByRole"          TEXT,
  ADD COLUMN IF NOT EXISTS "consultantDiscussed"     BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "consultantDiscussedName" TEXT;

-- anesthetic_prescriptions is already captured; new columns on a captured
-- table need no further registration, because the trigger serialises the whole
-- row with to_jsonb.
