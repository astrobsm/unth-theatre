-- ============================================================
-- The plan now says who pays, and whether the patient sleeps here
-- ------------------------------------------------------------
-- A planned case was published through POST /api/surgeries, which requires
-- payerCategory and has no default for it. The plan did not carry the field,
-- so EVERY publish was refused by the server with a validation error naming
-- a box that exists on no screen the planner was looking at -- and the
-- refusal dialog offered "Go to payer category", which could do nothing.
--
-- admissionType is the same fault one step quieter. The plan asked it as a
-- tick-box, and an untouched tick-box cannot be told from a considered "no",
-- so a plan published as an inpatient on nobody's authority. The boolean
-- isDayCase is unchanged and still what every reader reads; this records the
-- answer it is derived from. NULL means unanswered, which is why it is
-- nullable and has no default.
--
-- Existing rows take NULL for both. They are then short of something
-- publishing insists on, which is correct: nobody ever answered.
-- ============================================================

ALTER TABLE "surgery_schedule_drafts"
  ADD COLUMN IF NOT EXISTS "payerCategory"    TEXT,
  ADD COLUMN IF NOT EXISTS "payerSchemeId"    TEXT,
  ADD COLUMN IF NOT EXISTS "payerIsNyscCorps" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "admissionType"    TEXT;

-- Capture is already on for this table (20261117140000_surgery_schedule_draft
-- enabled it) and the trigger serialises the whole row with to_jsonb, so the
-- new columns replicate without further work -- ONCE BOTH NODES HAVE THEM.
-- This migration must be applied to the theatre server and the cloud in the
-- same deployment, which is the standing rule for this repository anyway.
