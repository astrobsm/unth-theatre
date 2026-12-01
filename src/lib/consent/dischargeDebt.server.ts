// ============================================================
// The nurse confirmed it, so the case stops saying consent is missing
// ------------------------------------------------------------
// Surgery.preopOutstanding is a comma-separated list of what was missing AT
// BOOKING. It is written once and never recomputed, and four screens read it:
// the call-for-patient board, the holding area, the surgeries list and the
// booker chase. So a nurse could open the folder at the pre-operative visit,
// see the signed form, tick "consent obtained" — and every one of those
// screens went on showing the patient blocked by consent.
//
// That is what the units reported, and they were describing the column rather
// than the rule: the holding-area door had already been taught to accept her
// answer. Nothing else had.
//
// THIS IS THE WRITE-BACK, AND IT IS NARROW ON PURPOSE.
//
// It removes ONE code, CONSENT, and only when a named nurse has recorded
// OBTAINED against the case. It does not recompute the rest of the list — the
// labs, the prescription, the pack — because those are answered by their own
// events and a half-informed recomputation here would quietly clear debts
// nobody has paid.
//
// It never fails the visit. Her assessment is the clinical record; this is
// bookkeeping that follows it.
// ============================================================

import prisma from '@/lib/prisma';
import { CONSENT_CODE, consentSeenByNurse, withoutOutstanding } from './onRecord';

export interface DischargeOutcome {
  /** True only where a row was actually written. */
  cleared: boolean;
  /** For the log. Never shown to the nurse. */
  reason:
    | 'NOT_CONFIRMED'
    | 'ALREADY_CLEAR'
    | 'NO_SUCH_CASE'
    | 'CLEARED'
    | 'ERROR';
}

/**
 * @param surgeryId    the case the visit was against
 * @param consentStatus what the nurse recorded: OBTAINED | NOT_OBTAINED | …
 */
export async function dischargeConsentDebt(
  surgeryId: string,
  consentStatus: string | null | undefined,
): Promise<DischargeOutcome> {
  // Only OBTAINED discharges it. NOT_OBTAINED is the nurse saying the folder
  // was empty — that is the opposite of a discharge — and REFUSED is the
  // patient's decision, which this must never touch.
  if (!consentSeenByNurse({ latestVisitConsentStatus: consentStatus })) {
    return { cleared: false, reason: 'NOT_CONFIRMED' };
  }

  try {
    const surgery = await prisma.surgery.findUnique({
      where: { id: surgeryId },
      select: { id: true, preopOutstanding: true },
    });
    if (!surgery) return { cleared: false, reason: 'NO_SUCH_CASE' };

    const next = withoutOutstanding(surgery.preopOutstanding, CONSENT_CODE);
    // Null means the code was not there. Writing anyway would churn updatedAt
    // on every pre-operative visit for every case already in order, and
    // updatedAt is read by the sync journal.
    if (next === null) return { cleared: false, reason: 'ALREADY_CLEAR' };

    await prisma.surgery.update({
      where: { id: surgeryId },
      data: { preopOutstanding: next },
    });
    return { cleared: true, reason: 'CLEARED' };
  } catch (e) {
    // The visit is saved and stands. Said out loud rather than swallowed: a
    // case still reading "consent outstanding" after a nurse confirmed it is
    // the exact fault this exists to fix, and a silent failure here would
    // reproduce it with no trace.
    console.error('[consent] visit confirmed but the case still reads outstanding:', e);
    return { cleared: false, reason: 'ERROR' };
  }
}
