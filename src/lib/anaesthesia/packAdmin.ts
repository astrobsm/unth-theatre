// ============================================================
// Who may keep the anaesthesia packs, and who may name a chief resident
// ------------------------------------------------------------
// The anaesthesia packs are the drugs each technique (General, Spinal, …) is
// prescribed from. They were seeded once and then only an admin could touch
// them, which is wrong: the people who know a drug is missing, or that one on
// the list is never used, are the anaesthetists. So editing is opened to the
// department's own senior cover — the head, and a chief resident the head or an
// admin names on the board — on top of the theatre-complex oversight roles.
//
// Pure: it takes the actor and returns a yes/no, so the rule can be proved and
// the same answer gates the API and hides the controls on the screen.
// ============================================================

import { ANAESTHESIA_OVERSIGHT_ROLES } from './caseAccess';

/**
 * The head of the department sits above the chief resident, and both an admin
 * and the head may NAME a chief resident. The theatre-complex oversight roles
 * are included because this is housekeeping, not a clinical act on a case.
 */
export const ANAESTHESIA_PACK_ADMIN_ROLES = [
  ...ANAESTHESIA_OVERSIGHT_ROLES,
  'HEAD_OF_ANAESTHESIA',
];

export interface PackActor {
  role: string | null | undefined;
  /** The Chief Resident (Anaesthesia) board designation. */
  anaesthesiaChiefResident?: boolean | null;
}

/**
 * May this person EDIT the anaesthesia packs?
 *
 * An admin, the theatre managers/chairman, the head of anaesthesia — or a
 * chief resident the head named. Nobody else: a packing list the whole
 * department could rewrite is a list nobody can trust.
 */
export function canEditAnaesthesiaPacks(actor: PackActor): boolean {
  if (ANAESTHESIA_PACK_ADMIN_ROLES.indexOf(actor.role ?? '') !== -1) return true;
  return actor.anaesthesiaChiefResident === true;
}

/**
 * May this person NAME (or un-name) a chief resident?
 *
 * Only the roles above — a chief resident cannot appoint another chief
 * resident, because the designation is the head's to give. The owner assigns it
 * on the board.
 */
export function canAssignAnaesthesiaChiefResident(actor: PackActor): boolean {
  return ANAESTHESIA_PACK_ADMIN_ROLES.indexOf(actor.role ?? '') !== -1;
}
