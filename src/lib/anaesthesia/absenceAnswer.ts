// ============================================================
// "Where is this patient?" — the surgical team's answer, on the case
// ------------------------------------------------------------
// An anaesthetist walked to the ward, found an empty bed, and asked a question
// that only the surgical team can answer. Until now that question was asked on
// WhatsApp and answered on WhatsApp, which means the answer reached one
// handset and the morning team read a case with nothing against it.
//
// THE THREE ANSWERS ARE THE THREE IN THE MESSAGE, word for word. They are
// generated from this file (see patientAbsentMessage.ts), so the options on
// the screen cannot drift away from the options in the message somebody is
// replying to. A fourth option typed into a text box would be a fourth thing
// for the morning team to interpret.
//
// ONLY ONE OF THEM CLOSES ANYTHING. "It is a day case" is a statement about
// how the case was listed and it changes what the theatre does: the patient
// is never going to be on a ward the evening before, so the review belongs in
// the holding area and no further ward visit should be asked for. The other
// two are undertakings -- somebody says they will produce the patient -- and
// the case stays outstanding until a review actually exists.
// ============================================================

export type AbsenceAnswerKey = 'ADMITTED_ELSEWHERE' | 'NOT_ADMITTED' | 'DAY_CASE';

export interface AbsenceAnswerOption {
  key: AbsenceAnswerKey;
  /** The option as the message puts it. */
  label: string;
  /**
   * The option exactly as the WhatsApp message puts it to the surgical team.
   *
   * THE MESSAGE IS BUILT FROM THESE, so the three buttons on the screen and
   * the three numbered lines on the phone cannot drift apart. Somebody is
   * replying to that message by pressing one of these buttons; if the wording
   * differed they would have to work out which option maps to which.
   */
  ask: string;
  /** What the person answering is being asked to type. */
  detailPrompt: string;
  /**
   * Whether the answer means nothing without the detail.
   *
   * "The patient is elsewhere" with no "where" is not an answer: the
   * anaesthetist still cannot find them. "Not admitted" and "day case" are
   * complete statements on their own.
   */
  detailRequired: boolean;
  /** What the theatre should now expect. Printed under the answer. */
  whatHappensNext: string;
}

export const ABSENCE_ANSWERS: AbsenceAnswerOption[] = [
  {
    key: 'ADMITTED_ELSEWHERE',
    label: 'The patient is admitted but was elsewhere',
    ask: 'The patient is admitted but was elsewhere — please say where and when they '
      + 'will be back on the ward.',
    detailPrompt: 'Where are they, and when will they be back on the ward?',
    detailRequired: true,
    whatHappensNext:
      'The review still has to happen before the list. The anaesthetist has been told '
      + 'where to find them.',
  },
  {
    key: 'NOT_ADMITTED',
    label: 'The patient has not been admitted',
    ask: 'The patient has not been admitted — please admit them this evening so the '
      + 'review can be done before the list.',
    detailPrompt: 'When will they be admitted? (optional)',
    detailRequired: false,
    whatHappensNext:
      'The patient is to be admitted this evening so the review can be done before the '
      + 'list. The case stays unreviewed until it is.',
  },
  {
    key: 'DAY_CASE',
    label: 'It is a day case',
    ask: 'It is a day case — please say so, and the review will be arranged in the '
      + 'holding area before the start.',
    detailPrompt: 'Anything the anaesthetist should know (optional)',
    detailRequired: false,
    whatHappensNext:
      'The case is now flagged as a day case, so nobody is sent to a ward for it again. '
      + 'The review will be done in the holding area before the start.',
  },
];

export function isAbsenceAnswer(v: unknown): v is AbsenceAnswerKey {
  return typeof v === 'string'
    && ABSENCE_ANSWERS.some((o) => o.key === v);
}

export function absenceAnswerOption(key: string | null | undefined): AbsenceAnswerOption | null {
  if (!key) return null;
  return ABSENCE_ANSWERS.find((o) => o.key === key) ?? null;
}

/**
 * Whether this answer means the case should be flagged as a day case.
 *
 * KEPT AS A FUNCTION RATHER THAN A COMPARISON AT EACH CALL SITE, because this
 * is the one answer that writes to the surgery itself. Three screens and one
 * route need to agree about when that happens, and three copies of
 * `=== 'DAY_CASE'` is how one of them ends up not doing it.
 */
export function answerFlagsDayCase(key: string | null | undefined): boolean {
  return key === 'DAY_CASE';
}

/**
 * Whether the answer, as given, is usable.
 *
 * Returns the complaint to show the person answering, or null when it is fine.
 * Pure, so the button can refuse before the round trip and the route can
 * refuse again without the two disagreeing.
 */
export function absenceAnswerProblem(
  key: string | null | undefined,
  detail: string | null | undefined,
): string | null {
  const option = absenceAnswerOption(key);
  if (!option) return 'Choose one of the three answers.';
  const text = (detail ?? '').trim();
  if (option.detailRequired && text.length < 3) {
    return `${option.detailPrompt} The anaesthetist cannot find the patient without it.`;
  }
  return null;
}

/**
 * The answer as one sentence, for a screen or a message.
 *
 * Names whoever answered. An undertaking that nobody's name is on is an
 * undertaking the morning team cannot follow up.
 */
export function describeAbsenceAnswer(
  key: string | null | undefined,
  detail: string | null | undefined,
  byName: string | null | undefined,
): string {
  const option = absenceAnswerOption(key);
  if (!option) return '';
  const who = (byName ?? '').trim();
  const text = (detail ?? '').trim();
  const head = who ? `${option.label} — ${who}` : option.label;
  return text ? `${head}: ${text}` : head;
}

/**
 * Whether a case with this answer should still be chased for a ward review.
 *
 * A day case is never going to be on a ward the evening before, so continuing
 * to ask for a ward visit is asking for a journey that cannot succeed. Every
 * other answer leaves the case outstanding, because the patient has still not
 * been seen by anybody.
 */
export function stillNeedsWardReview(key: string | null | undefined): boolean {
  return !answerFlagsDayCase(key);
}
