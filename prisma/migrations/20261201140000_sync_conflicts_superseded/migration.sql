-- =============================================================================
-- The earliest-wins rule could never record its own decision
-- -----------------------------------------------------------------------------
-- sync_conflicts.status has been CHECK-constrained to four values since the
-- journal was built:
--
--   OPEN, AUTO_RESOLVED, RESOLVED_KEEP_LOCAL, RESOLVED_TAKE_INCOMING
--
-- The earliest-wins rule, added later, writes a fifth. src/lib/sync/
-- applyEntry.ts records the losing version as 'SUPERSEDED' in two places --
-- once when the row already here is the earlier one, and once when an incoming
-- record displaces a rival and the displaced row is snapshotted before it goes.
--
-- Neither value was ever added to the constraint. So every time that rule
-- fired, the insert failed with 23514, the whole transaction rolled back, and
-- the row was not applied. The entry got no result, the sender correctly sent
-- it again, and it failed the same way forever.
--
-- WHAT THAT COST, MEASURED ON THE THEATRE SERVER ON 1 DECEMBER:
--
--   parked coming IN      2,079 policy_participations
--                         1,253 policy_section_responses
--                           676 surgery_special_needs
--                           217 policy_general_responses
--                           216 policy_decision_item_responses
--                            19 magnitude_bundle_items
--                         and the rest -- about 4,470 rows in all
--   stuck going OUT          14 entries, the oldest since 8 September
--
-- The push log read "pushed 0" on every cycle while the link itself was
-- healthy: last_push_ok_at seconds old, consecutive_errors 0. Nothing was
-- wrong with the connection. The cloud runs the same applyEntry, so an entry
-- that reached the earliest-wins branch there died on the same constraint and
-- came straight back.
--
-- This is the failure mode the conflict table exists to prevent, arriving
-- through the conflict table itself: NOTHING IS EVER DISCARDED, so a conflict
-- that cannot be WRITTEN DOWN cannot be resolved either.
--
-- The remedy is the constraint, not the code. 'SUPERSEDED' is the right word
-- for what it describes -- a version that lost to a rule rather than to a
-- person -- and the rest of this schema already uses it that way for
-- estimates and prescriptions.
-- =============================================================================

ALTER TABLE "sync_conflicts"
  DROP CONSTRAINT IF EXISTS "sync_conflicts_status_check";

ALTER TABLE "sync_conflicts"
  ADD CONSTRAINT "sync_conflicts_status_check"
  CHECK (status IN (
    'OPEN',
    'AUTO_RESOLVED',
    -- Lost to the earliest-wins rule and kept in full. See
    -- src/lib/sync/earliestWins.ts: deciding by clock is acceptable only
    -- while the losing version remains readable, which requires this row to
    -- be writable.
    'SUPERSEDED',
    'RESOLVED_KEEP_LOCAL',
    'RESOLVED_TAKE_INCOMING'
  ));

-- Nothing is backfilled and nothing is released by hand. The parked entries
-- carry their own retry schedule and the worker picks them up on its next
-- cycle now that the write they depend on can succeed.
