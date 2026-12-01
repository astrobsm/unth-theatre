// ============================================================
// "I have taken it; the signed form is in the folder"
// ------------------------------------------------------------
// Consent in this hospital is mostly a signed paper form sitting in a
// patient's folder on a ward. The booking form recognised two things: a
// photograph of that form, and a signature taken on the device. Neither is
// available to a surgeon standing at a computer in the office having consented
// the patient an hour earlier, with the folder on the ward where it belongs.
//
// So the form refused the booking. That does not produce a photograph — it
// produces a case that goes on no list, which is the failure this whole module
// was built to stop. The same reasoning took consent out of BLOCKS_BOOKING in
// preopRequirements.ts on 21 August: refusing the booking until consent can be
// evidenced does not create consent, it creates an unbooked operation.
//
// THE THIRD ROUTE IS A DECLARATION, AND IS TREATED AS ONE.
//
// It is not evidence and this file never lets it be mistaken for evidence. It
// buys exactly one thing: the case goes on the list. It does not open the
// holding-area door, which still wants the form; it does not satisfy the
// pre-operative requirement, which is discharged by the nurse who looks.
//
// What makes it safe is that somebody checks. The pre-operative visit opens
// the folder the day before, and a nurse records what is in it. Where she
// finds the signed form, the declaration was true and nothing happens — that
// is the ordinary case and it must stay silent. Where she finds nothing, a
// named person said something about a patient that the folder does not bear
// out, and that is answered for.
//
// A DECLARATION THAT IS NEVER CHECKED IS A TICK-BOX. This file is the check.
// ============================================================

/** What the case has by way of consent, however it got there. */
export interface ConsentEvidence {
  /** A signed paper form photographed or scanned onto the case. */
  hasUploadedFile?: boolean | null;
  /** The structured UNTH form completed and signed in the app. */
  signedElectronically?: boolean | null;
  /** Somebody declared the signed paper is in the folder. */
  declaredOnPaper?: boolean | null;
}

/**
 * Is there anything at all to let this case onto a list?
 *
 * The booking gate, and the ONLY place the declaration counts as an answer.
 * Deliberately a separate function from `consentIsEvidenced` below so that
 * "may be booked" and "has consent on the record" cannot be confused by
 * reading one call site.
 */
export function consentSatisfiesBooking(e: ConsentEvidence | null | undefined): boolean {
  return Boolean(
    e?.hasUploadedFile || e?.signedElectronically || e?.declaredOnPaper,
  );
}

/**
 * Is consent actually ON the case, as a document?
 *
 * The declaration is excluded, on purpose. This is what the holding area and
 * the case record are entitled to ask for, and a sentence typed into a form by
 * the person who benefits from it is not a consent form.
 */
export function consentIsEvidenced(e: ConsentEvidence | null | undefined): boolean {
  return Boolean(e?.hasUploadedFile || e?.signedElectronically);
}

/**
 * A declaration is OUTSTANDING while it is the only thing holding the case up.
 *
 * Once a photograph or an on-screen signature arrives the declaration has been
 * made good and stops being anybody's debt — which matters, because the usual
 * way this ends is the surgeon photographing the form the next time they are
 * on the ward. Nobody should be queried for a promise they kept.
 */
export function declarationOutstanding(e: ConsentEvidence | null | undefined): boolean {
  return Boolean(e?.declaredOnPaper) && !consentIsEvidenced(e);
}

/**
 * What a nurse's finding means for an outstanding declaration.
 *
 * Three answers and they are genuinely different, which is why this returns a
 * verdict rather than a boolean:
 *
 *   OBTAINED      — she saw the form. The declaration was true. Discharged.
 *   NOT_OBTAINED  — she opened the folder and there was nothing in it. This is
 *                   the contradiction, and the only one.
 *   REFUSED       — the patient has withdrawn consent. They had consented when
 *                   the declaration was made; changing their mind is their
 *                   right and nobody's offence. Treating it as a breach would
 *                   teach nurses not to record refusals, which is the last
 *                   thing anybody should be taught.
 *   PENDING / anything else — she has not answered yet. Not a finding.
 */
export type DeclarationVerdict =
  | { kind: 'NOT_DECLARED' }
  | { kind: 'MADE_GOOD' }
  | { kind: 'UNANSWERED' }
  | { kind: 'CONFIRMED' }
  | { kind: 'WITHDRAWN' }
  | { kind: 'BREACHED'; foundStatus: 'NOT_OBTAINED' };

export function judgeDeclaration(
  evidence: ConsentEvidence | null | undefined,
  visitConsentStatus: string | null | undefined,
): DeclarationVerdict {
  if (!evidence?.declaredOnPaper) return { kind: 'NOT_DECLARED' };
  // Checked BEFORE the nurse's finding. A surgeon who photographed the form
  // after booking has done the thing they said they would do, and a visit that
  // has not caught up with that must not query them for it.
  if (consentIsEvidenced(evidence)) return { kind: 'MADE_GOOD' };

  const status = String(visitConsentStatus ?? '').trim().toUpperCase();
  if (status === 'OBTAINED') return { kind: 'CONFIRMED' };
  if (status === 'REFUSED') return { kind: 'WITHDRAWN' };
  if (status === 'NOT_OBTAINED') return { kind: 'BREACHED', foundStatus: 'NOT_OBTAINED' };
  return { kind: 'UNANSWERED' };
}

/** The one question the pre-operative visit route asks. */
export function declarationIsBreached(
  evidence: ConsentEvidence | null | undefined,
  visitConsentStatus: string | null | undefined,
): boolean {
  return judgeDeclaration(evidence, visitConsentStatus).kind === 'BREACHED';
}

/**
 * The words on the booking form, kept here so the form and the query agree.
 *
 * Written as an undertaking in the first person, because that is what it is.
 * A checkbox saying "consent obtained" would be a box; this is a sentence
 * somebody has to read themselves saying.
 */
export const PAPER_DECLARATION_LABEL =
  'I have taken this patient’s consent, and the signed form is in their folder';

export const PAPER_DECLARATION_DETAIL =
  'Recorded against your name and the time you ticked it. The nurse opens the folder at the '
  + 'pre-operative visit; if the signed form is not there you will be asked to account for it. '
  + 'The holding area still needs the form itself — photograph it here when you next have '
  + 'the folder and this is discharged.';

/** The subject line of the query, where it comes to that. */
export function breachQuerySubject(patientLabel: string): string {
  return `Consent declared at booking was not in the folder — ${patientLabel}`;
}

/**
 * The query itself.
 *
 * It states what was declared, who looked, what they found and when, because a
 * query that does not say those things cannot be answered — and the commonest
 * honest answer ("the folder was with the clerk, the form was signed, here it
 * is") is one the recipient can only give if they know which case and which
 * visit is meant.
 */
export function breachQueryBody(input: {
  declaredByName: string;
  declaredAt?: Date | string | null;
  patientLabel: string;
  procedureName: string;
  unit: string;
  scheduledLabel: string;
  foundByName: string;
  foundLabel: string;
  foundNotes?: string | null;
}): string {
  const declaredWhen = input.declaredAt
    ? new Date(input.declaredAt).toISOString().slice(0, 16).replace('T', ' ')
    : 'not recorded';
  return [
    `Dear ${input.declaredByName},`,
    '',
    'When this case was booked you declared that you had taken the patient’s consent and '
    + 'that the signed form was in their folder. The case was placed on the theatre list on '
    + 'the strength of that declaration.',
    '',
    'At the pre-operative visit the folder was opened and the signed consent form was not '
    + 'found in it.',
    '',
    `  Patient: ${input.patientLabel}`,
    `  Procedure: ${input.procedureName}`,
    `  Unit: ${input.unit}`,
    `  Scheduled for: ${input.scheduledLabel}`,
    `  Declared by: ${input.declaredByName} at ${declaredWhen}`,
    `  Folder checked by: ${input.foundByName} on ${input.foundLabel}`,
    ...(input.foundNotes ? [`  Nurse’s note: ${input.foundNotes}`] : []),
    '',
    'A patient who reaches the holding area without a signed consent is sent back, and the '
    + 'list slips for everybody behind them. Consent cannot be taken after premedication, so '
    + 'this is not a thing that can be put right at eight in the morning.',
    '',
    'You are required to provide a written explanation within 48 hours of receipt. If the '
    + 'form exists and was simply not in the folder when the nurse looked, say so and attach '
    + 'it to the case — that closes this.',
    '',
    'Signed,',
    'Theatre Management',
    'University of Nigeria Teaching Hospital, Ituku-Ozalla',
  ].join('\n');
}
