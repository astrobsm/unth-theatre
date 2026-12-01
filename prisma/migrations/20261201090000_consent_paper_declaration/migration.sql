-- =============================================================================
-- Consent that is on paper, in a folder, on a ward
-- -----------------------------------------------------------------------------
-- The booking form recognised two kinds of consent: a photograph of the signed
-- paper form, and a signature taken on the device. Neither is available to a
-- surgeon at an office computer who consented the patient an hour earlier and
-- left the folder on the ward, where it belongs. So the form refused the
-- booking -- which does not produce a photograph, it produces a case that goes
-- on no list.
--
-- That is the same reasoning that emptied BLOCKS_BOOKING in
-- src/lib/preopRequirements.ts on 21 August, and the server has not refused a
-- booking for consent since. Only the FORM was still refusing.
--
-- So there is a third route, and it is a DECLARATION rather than a document:
-- "I have taken this patient's consent, and the signed form is in their
-- folder." It buys one thing -- the case goes on the list. The holding area
-- still wants the form, and the pre-operative requirement is still discharged
-- by the nurse who looks, not by this.
--
-- WHO declared it is written from the session and never from the request body.
-- A client-supplied name is not an attribution, which is the rule already in
-- force for the emergency deferral a few columns above these.
-- =============================================================================

ALTER TABLE "surgeries"
  ADD COLUMN IF NOT EXISTS "consentOnPaperDeclared"     BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "consentPaperDeclaredById"   TEXT,
  ADD COLUMN IF NOT EXISTS "consentPaperDeclaredByName" TEXT,
  ADD COLUMN IF NOT EXISTS "consentPaperDeclaredAt"     TIMESTAMP(3);

-- surgeries is already captured; new columns on a captured table need no
-- further registration, because the trigger serialises the whole row.

-- =============================================================================
-- And what happens when the folder does not bear the declaration out
-- -----------------------------------------------------------------------------
-- A declaration that is never checked is a tick-box. This is the check: the
-- pre-operative visit opens the folder the day before, and a named nurse
-- records what is in it.
--
-- A row here needs all three of: a declaration was made, no consent has
-- reached the case by any other route since, and a nurse recorded NOT_OBTAINED
-- against that case. Facts, not an inference.
--
-- REFUSED IS NOT A BREACH and never writes a row here. A patient who signed
-- and then changed their mind had consent when it was declared; withdrawing it
-- is their right. Treating that as somebody's false declaration would teach
-- nurses not to record refusals, which is the last thing anybody should learn
-- from this.
--
-- ONE ROW PER CASE, like late_booking_offences and for the same reason: a
-- second visit finding the same empty folder is one failure looked at twice,
-- and nobody answers for it twice.
--
-- No foreign keys, matching the rest of this schema's soft references: a hard
-- FK turns a row that has not synced yet into a refused insert on the other
-- node, which is what stranded 267 surgery_special_needs rows.
-- =============================================================================

CREATE TABLE IF NOT EXISTS "consent_declaration_breaches" (
  "id"        TEXT NOT NULL,
  "surgeryId" TEXT NOT NULL,

  "declaredById"   TEXT,
  "declaredByName" TEXT NOT NULL,
  "declaredAt"     TIMESTAMP(3),

  "preopVisitId" TEXT,
  "foundById"    TEXT,
  "foundByName"  TEXT NOT NULL,
  "foundAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "foundStatus"  TEXT NOT NULL,
  "foundNotes"   TEXT,

  "patientLabel"  TEXT NOT NULL,
  "procedureName" TEXT NOT NULL,
  "unit"          TEXT NOT NULL,
  "scheduledDate" TIMESTAMP(3),

  "disciplinaryQueryId" TEXT,

  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  "sync_version" INTEGER NOT NULL DEFAULT 0,
  "sync_origin"  TEXT,
  "sync_hlc"     TEXT,

  CONSTRAINT "consent_declaration_breaches_pkey" PRIMARY KEY ("id")
);

-- One per case. The whole point: pressing nothing twice must be harmless, and
-- a second pre-operative visit must not make somebody answerable again.
CREATE UNIQUE INDEX IF NOT EXISTS "consent_declaration_breaches_surgeryId_key"
  ON "consent_declaration_breaches" ("surgeryId");

CREATE INDEX IF NOT EXISTS "consent_declaration_breaches_declaredById_idx"
  ON "consent_declaration_breaches" ("declaredById");

CREATE INDEX IF NOT EXISTS "consent_declaration_breaches_unit_idx"
  ON "consent_declaration_breaches" ("unit");

CREATE INDEX IF NOT EXISTS "consent_declaration_breaches_createdAt_idx"
  ON "consent_declaration_breaches" ("createdAt");

-- Replicated. The nurse records it on the theatre server; the person who has
-- to answer for it opens the application from wherever they are.
SELECT sync_enable_table('consent_declaration_breaches');

-- =============================================================================
-- And the third vacant post
-- -----------------------------------------------------------------------------
-- A unit could declare that it has no senior registrar and no registrar, but a
-- house officer had to be named on every case with no way to say the post was
-- vacant. So a unit without one could not book at all.
--
-- That is also half of what the units reported as "even when I clicked SR not
-- in the unit, it still rejects it": the refusal named three posts, two of
-- which could be declared empty and one of which could not, and its button
-- went to the senior registrar's box whichever was actually missing.
--
-- Defaults false, which is the absence of a declaration and the correct
-- reading of every case booked before this existed. A blank and "there is
-- nobody" stay different answers, and the unit card shows them differently.
-- =============================================================================

ALTER TABLE "surgeries"
  ADD COLUMN IF NOT EXISTS "noUnitHouseOfficer" BOOLEAN NOT NULL DEFAULT false;
