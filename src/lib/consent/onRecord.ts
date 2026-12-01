// ============================================================
// One answer to "does the theatre have consent for this case?"
// ------------------------------------------------------------
// There were five opinions about this, and they did not agree.
//
//   holding-area/route.ts    file | e-signature | completed | nurse OBTAINED
//   preopVisitClearance.ts   nurse's status, answerable by the case
//   my-board, my-patients    file | e-signature | completed | nurse OBTAINED
//   caseChase/gaps.ts        file | e-signature | completed        <- no nurse
//   preopRequirements.ts     file | e-signature | confirmedAtPreopVisit,
//                            where nothing has ever SET confirmedAtPreopVisit
//
// So a nurse could open the folder at the pre-operative visit, see the signed
// form, and tick "consent obtained" — and the holding area would let the
// patient through while the chase still told the surgeon their consent was
// missing, and every board reading Surgery.preopOutstanding still showed the
// case blocked.
//
// That is the complaint the units sent: the nurse has confirmed it, and the
// patient is still held up by consent.
//
// MOST CONSENT IN THIS HOSPITAL IS A SIGNED PAPER FORM IN A FOLDER. The nurse
// who opens that folder the day before is not a weaker source than a
// photograph of the same page — she is a named clinician asserting it against
// a specific case, which is a stronger record than an unattributed upload.
// Treating her answer as evidence everywhere is the point of this module.
//
// WHAT IS DELIBERATELY NOT EVIDENCE: the booking-time paper DECLARATION. That
// is somebody saying they will have consent, before anyone has looked. It lets
// a case onto a list and nothing more — see paperDeclaration.ts, and the
// breach the pre-operative visit raises when the folder turns out to be empty.
// ============================================================

/** Everything any caller knows about consent for one case. */
export interface ConsentOnCase {
  /** A signed paper form photographed or scanned onto the case. */
  consentFileName?: string | null;
  consentUploadedAt?: Date | string | null;
  /** Set by lib/consentPresence.ts where the caller asked Postgres directly. */
  consentFileOnFile?: boolean | null;
  /** The structured UNTH form, signed in the app. */
  consentSignedElectronically?: boolean | null;
  consentCompletedAt?: Date | string | null;
  /**
   * The MOST RECENT pre-operative visit's answer, and only the most recent.
   *
   * An OBTAINED recorded before a later visit found the folder empty must not
   * outvote the later one, which is why every caller orders by createdAt desc
   * and takes one.
   */
  latestVisitConsentStatus?: string | null;
}

const present = (v: unknown): boolean =>
  v !== null && v !== undefined && v !== '' && v !== false;

/**
 * Has the patient REFUSED?
 *
 * Asked separately and answered first, because it is not the absence of a
 * document — it is a decision the patient has made, and no record filed
 * elsewhere may quietly overturn it. A consent uploaded last week does not
 * answer a refusal recorded this morning.
 */
export function consentRefused(c: ConsentOnCase | null | undefined): boolean {
  return String(c?.latestVisitConsentStatus ?? '').trim().toUpperCase() === 'REFUSED';
}

/** A nurse opened the folder and the signed form was in it. */
export function consentSeenByNurse(c: ConsentOnCase | null | undefined): boolean {
  return String(c?.latestVisitConsentStatus ?? '').trim().toUpperCase() === 'OBTAINED';
}

/** A document exists on the case itself. */
export function consentDocumentOnCase(c: ConsentOnCase | null | undefined): boolean {
  return Boolean(
    present(c?.consentFileName)
    || present(c?.consentUploadedAt)
    || c?.consentFileOnFile === true
    || c?.consentSignedElectronically === true
    || present(c?.consentCompletedAt),
  );
}

/**
 * THE ONE QUESTION. Does the theatre have consent for this case?
 *
 * A refusal is final and is checked first. Otherwise any of the three routes
 * answers it: a document on the case, or a named nurse who has seen the signed
 * form in the folder.
 */
export function consentOnRecord(c: ConsentOnCase | null | undefined): boolean {
  if (consentRefused(c)) return false;
  return consentDocumentOnCase(c) || consentSeenByNurse(c);
}

/**
 * Why the case is still held, in the words the person reading it needs.
 *
 * Null when it is not held. The refusal and the absence read very differently
 * and must never be collapsed into "no consent".
 */
export function consentHoldReason(c: ConsentOnCase | null | undefined): string | null {
  if (consentRefused(c)) {
    return 'The patient has refused consent. This is their decision and the case does not '
      + 'proceed on it — speak to the patient and the consultant, and record the outcome at '
      + 'a fresh pre-operative visit.';
  }
  if (consentOnRecord(c)) return null;
  return 'Nothing on the ORM shows this patient has consented. A photograph of the signed '
    + 'paper form is enough, or the nurse can confirm at the pre-operative visit that the '
    + 'signed form is in the folder.';
}

// ============================================================
// The stored outstanding list, and keeping it honest
// ------------------------------------------------------------
// Surgery.preopOutstanding is a comma-separated list written ONCE, at booking,
// and never recomputed. Every board that reads it — the call-for-patient
// screen, the holding area, the surgeries list — therefore went on showing
// CONSENT long after a nurse had confirmed it.
//
// The column is not abolished here. Four screens read it and it is the only
// cheap answer to "what was outstanding" without four more joins. What changes
// is that the one event which genuinely settles consent now writes back to it.
// ============================================================

/** The code the pre-operative requirement check stores for consent. */
export const CONSENT_CODE = 'CONSENT';

/**
 * Remove one code from a stored outstanding list.
 *
 * Returns null where nothing changed, so a caller can skip the write entirely
 * — a pre-operative visit that confirms a consent already recorded must not
 * touch the surgery row, and `updatedAt` is not a free field to churn.
 */
export function withoutOutstanding(
  stored: string | null | undefined,
  code: string,
): string | null {
  const codes = String(stored ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!codes.includes(code)) return null;
  return codes.filter((c) => c !== code).join(',');
}
