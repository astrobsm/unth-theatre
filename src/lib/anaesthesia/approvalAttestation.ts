// ============================================================
// Who may sign an anaesthetic prescription, and on what authority
// ------------------------------------------------------------
// Pharmacy cannot pack a prescription that has not been approved. On
// 1 December the approvals screen showed 52 pending, every one of them
// waiting on one consultant — while the senior registrar who had assessed
// each patient, written each pre-operative review and written each
// prescription could do nothing with it. A list was waiting on a signature
// rather than on a decision.
//
// So the senior registrar on the case may sign. Note the two halves of that,
// because neither works without the other:
//
//   ON THE CASE. caseAccess.ts already decides this and is unchanged here.
//   An anaesthetist who is named on the booking, reviewed it, is recorded as
//   its approver, or prescribed for it, may act on it. Anybody else may not,
//   and a registrar may still not approve an UNCLAIMED case — a case nobody
//   is named on is exactly the one that needs a consultant to look.
//
//   HAVING SPOKEN TO THE CONSULTANT. The signature is delegated not because
//   the grade is sufficient but because the conversation happened. So the
//   conversation is the thing that gets recorded, by the person who had it,
//   at the moment they sign.
//
// That is an attestation, not a tick-box, and the wording below says so in
// the first person for the same reason the paper-consent declaration does:
// somebody has to read themselves saying it.
//
// Pure. The rule can be proved rather than read, and the screen, the bulk
// endpoint and the single-case route all ask the same function.
// ============================================================

/**
 * Grades that must attest to a consultant discussion before approving.
 *
 * Only the registrar grade. A consultant signing their own case attests to
 * nothing — they ARE the consultant — and an administrator or theatre manager
 * acting under oversight has not had a clinical conversation and must not be
 * made to claim one. A box that some people have to tick untruthfully to get
 * their work done is worse than no box.
 */
export const ATTESTATION_REQUIRED_ROLES = ['ANAESTHETIST'];

/** Does this approver have to attest? */
export function needsConsultantAttestation(role: string | null | undefined): boolean {
  return ATTESTATION_REQUIRED_ROLES.indexOf(String(role ?? '')) !== -1;
}

export interface AttestationInput {
  /** The approver's role, from the session. Never from the client. */
  role?: string | null;
  /** Did they tick it? */
  consultantDiscussed?: boolean | null;
}

export type AttestationVerdict =
  | { ok: true; attested: boolean }
  | { ok: false; problem: string };

/**
 * May this approval go through?
 *
 * Only ever consulted for an APPROVAL. A rejection needs no attestation: a
 * registrar sending a prescription back for correction is the system working,
 * and putting a declaration in front of it would discourage the safest thing
 * anybody does on this screen.
 */
export function checkAttestation(input: AttestationInput): AttestationVerdict {
  if (!needsConsultantAttestation(input.role)) {
    return { ok: true, attested: false };
  }
  if (input.consultantDiscussed !== true) {
    return {
      ok: false,
      problem:
        'Confirm that you have discussed this prescription with the unit consultant '
        + 'anaesthetist. A senior registrar may approve a case they are named on, on that '
        + 'basis, and the confirmation is recorded against your name.',
    };
  }
  return { ok: true, attested: true };
}

/** The words on the control. First person, because it is an undertaking. */
export const ATTESTATION_LABEL =
  'I have discussed this prescription with the unit consultant anaesthetist, and approve it';

export const ATTESTATION_DETAIL =
  'Recorded against your name and the time you ticked it, and shown to pharmacy and on the '
  + 'case record. Name the consultant if you can — it is what makes this checkable later.';

/**
 * The sentence written into the approval notes.
 *
 * On the record in words, not only as a boolean, because the notes are what a
 * person reads on the case months later and a column called
 * consentDiscussed is not something anybody goes looking for.
 */
export function attestationNote(consultantName?: string | null): string {
  const who = (consultantName ?? '').trim();
  return who
    ? `Approved by the senior registrar on this case, having discussed it with ${who}.`
    : 'Approved by the senior registrar on this case, having discussed it with the unit '
      + 'consultant anaesthetist.';
}

/** How the approval reads on a list, so every screen says it the same way. */
export function approvalByline(
  approvedByName: string | null | undefined,
  approvedByRole: string | null | undefined,
  consultantDiscussedName?: string | null,
): string {
  const name = (approvedByName ?? '').trim() || 'Not recorded';
  if (approvedByRole === 'CONSULTANT_ANAESTHETIST') return `${name} (consultant)`;
  if (approvedByRole === 'ANAESTHETIST') {
    const who = (consultantDiscussedName ?? '').trim();
    return who
      ? `${name} (senior registrar, discussed with ${who})`
      : `${name} (senior registrar, consultant discussed)`;
  }
  return name;
}
