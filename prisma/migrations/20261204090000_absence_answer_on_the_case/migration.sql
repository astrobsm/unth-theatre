-- The surgical team's answer to "where is this patient?", recorded against
-- the case instead of living in one person's WhatsApp.
--
-- Nullable with no default and no backfill: a case nobody has answered is
-- genuinely unanswered, and inventing a value for every row already on file
-- would put an answer against hundreds of cases nobody was ever asked about.
ALTER TABLE "preop_review_assignments"
  ADD COLUMN IF NOT EXISTS "absenceAnswer"         TEXT,
  ADD COLUMN IF NOT EXISTS "absenceAnswerDetail"   TEXT,
  ADD COLUMN IF NOT EXISTS "absenceAnsweredAt"     TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "absenceAnsweredById"   TEXT,
  ADD COLUMN IF NOT EXISTS "absenceAnsweredByName" TEXT;

-- The three answers, and nothing else. Written as a constraint rather than
-- left to the application because this column is read to decide whether a
-- patient will be on a ward at all, and a typo that reaches it would send
-- somebody on a journey that cannot succeed.
--
-- NOT VALID is deliberate: every existing row is NULL, so there is nothing to
-- validate, and a full table scan on a live theatre node buys nothing.
ALTER TABLE "preop_review_assignments"
  DROP CONSTRAINT IF EXISTS "preop_review_assignments_absence_answer_check";

ALTER TABLE "preop_review_assignments"
  ADD CONSTRAINT "preop_review_assignments_absence_answer_check"
  CHECK ("absenceAnswer" IS NULL OR "absenceAnswer" IN
    ('ADMITTED_ELSEWHERE', 'NOT_ADMITTED', 'DAY_CASE')) NOT VALID;
