-- The "Chief Resident (Anaesthesia)" board designation.
--
-- A per-user flag, NOT a UserRole. The committee's own experience is that a
-- role per committee is how the enum grew eleven seats nobody filled, and the
-- four drifting role lists each have to be touched when one is added. This is
-- assigned on the anaesthetist board by an admin or the head of anaesthesia,
-- and it grants exactly one thing: the right to edit the anaesthesia packs
-- (the drugs each technique is prescribed from) in Housekeeping.
--
-- Default false, no backfill: nobody is a chief resident until named one.
ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "anaesthesiaChiefResident" BOOLEAN NOT NULL DEFAULT false;
