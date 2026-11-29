// ============================================================
// A unit's tentative case, and what it takes to turn it into a booking
// ------------------------------------------------------------
// Pure functions. No Prisma, no fetch, no React — so the rules about what a
// plan needs before it can become a case are testable on their own, and the
// page and the API cannot each have their own opinion about it.
//
// THE ONE DESIGN DECISION WORTH STATING. Publishing does NOT write a surgery
// here, and no route in this module writes one either. It builds the body for
// POST /api/surgeries and that endpoint creates the case, exactly as it does
// for a booking typed in by hand.
//
// The alternative — a publish route that calls prisma.surgery.create itself —
// was rejected deliberately. That route does far more than insert a row: it
// attaches the magnitude bundle, resolves special needs to rows, records the
// on-duty team, enforces the booking cut-off, quotes the deposit and audits
// the lot. A second creation path would have reproduced some of that and
// quietly diverged from the rest, and the half it got wrong would be invisible
// until a published case reached theatre with no pack.
// ============================================================

import { isClockTime } from '@/lib/theatreOps/clock';
import { admissionTypeChosen, isDayCaseFrom } from '@/lib/booking/admissionType';
import { BOOKABLE_PAYER_CATEGORIES, PAYER_REQUIRED_MESSAGE } from '@/lib/payer/categories';

export const DRAFT_STATUSES = ['DRAFT', 'PUBLISHED', 'WITHDRAWN'] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];

export const DRAFT_PRIORITIES = ['LOW', 'NORMAL', 'HIGH'] as const;
export type DraftPriority = (typeof DRAFT_PRIORITIES)[number];

export interface ScheduleDraft {
  id: string;
  unit: string;
  subspecialty: string;
  patientId?: string | null;
  patientName?: string | null;
  patientFolderNumber?: string | null;
  surgeonId?: string | null;
  surgeonName?: string | null;
  procedureName: string;
  additionalProcedures?: string | null;
  indication?: string | null;
  magnitude?: string | null;
  surgeryType?: string | null;
  anesthesiaType?: string | null;
  estimatedDuration?: number | null;
  targetDate?: string | Date | null;
  preferredTime?: string | null;

  /**
   * WHO PAYS. The field whose absence made every publish fail.
   *
   * POST /api/surgeries requires it and has no default, deliberately: the
   * answer decides which counter the drug and consumable lists are sent to.
   * The plan did not carry it, so publishing refused with a validation error
   * naming a field that exists on no screen the planner was looking at — and
   * the dialog's "Go to it" had nowhere to go.
   *
   * Null means nobody has answered. The plan is still held; it cannot be
   * published until somebody does, which is the same bargain the booking form
   * strikes.
   */
  payerCategory?: string | null;
  payerSchemeId?: string | null;
  payerIsNyscCorps?: boolean | null;

  /**
   * INPATIENT or DAY_CASE. Null means unanswered — never a default.
   *
   * The plan asked this as a tick-box, which is exactly the shape
   * lib/booking/admissionType.ts was written to abolish: an untouched box
   * cannot be told from a considered "no", so every plan published as an
   * inpatient on equal authority. The boolean below is still what the case is
   * stored with; this is the answer it was derived from.
   */
  admissionType?: string | null;

  /** What the unit says the case will need. Requests, not findings. */
  needBloodTransfusion?: boolean | null;
  /** Units expected. Null means the unit did not say, not nought. */
  bloodUnits?: number | null;
  needDiathermy?: boolean | null;
  needStereo?: boolean | null;
  needMontrellMattress?: boolean | null;
  otherSpecialNeeds?: string | null;
  isDayCase?: boolean | null;
  postOpDestination?: string | null;
  location?: string | null;
  priority?: string | null;
  notes?: string | null;
  status: string;

  /** The first date ever promised, set the first time the date moves. */
  originalTargetDate?: string | Date | null;
  rescheduleCount?: number | null;
  /** RESCHEDULED | WITHDRAWN */
  lastChangeKind?: string | null;
  lastChangeReason?: string | null;
  lastChangeAt?: string | Date | null;
  lastChangeByName?: string | null;
  publishedSurgeryId?: string | null;
  publishedAt?: string | Date | null;
  publishedForDate?: string | Date | null;
  createdByName?: string | null;
  createdAt?: string | Date | null;
}

/** What the person still has to supply, in the words they would use. */
export interface Missing {
  field: string;
  say: string;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * Everything POST /api/surgeries insists on that a draft is allowed to omit.
 *
 * Deliberately NOT a copy of that endpoint's whole schema. These are the
 * fields a plan may legitimately not have yet; the rest (procedure, unit,
 * subspecialty) cannot be missing because a draft cannot be saved without
 * them. Anything this list misses is caught by the endpoint itself, which is
 * the authority — this exists to say so BEFORE the person presses the button,
 * not instead of the check.
 */
export function missingForPublish(draft: ScheduleDraft): Missing[] {
  const out: Missing[] = [];
  if (!text(draft.patientId)) {
    out.push({
      field: 'patientId',
      say: text(draft.patientName)
        ? `${text(draft.patientName)} is written here as a name. Find them in Patients, or register them, so the case attaches to the right folder.`
        : 'No patient yet. A case cannot be booked against a name alone.',
    });
  }
  if (!text(draft.surgeonName)) {
    out.push({ field: 'surgeonName', say: 'No surgeon named.' });
  }
  if (!text(draft.indication)) {
    out.push({ field: 'indication', say: 'No indication given — the clinical reason for operating.' });
  }
  if (!text(draft.procedureName)) {
    out.push({ field: 'procedureName', say: 'No procedure named.' });
  }
  /**
   * WHO PAYS, and WHETHER THEY SLEEP HERE.
   *
   * Both are required by POST /api/surgeries with no default, and neither was
   * on the plan. The result was a publish that got all the way to the server
   * and came back with a field error for a box that exists on no screen the
   * planner could see — so the dialog offered "Go to payer category" and
   * nothing happened when it was pressed.
   *
   * Named here, which is the only place that matters: Publish opens the
   * completion panel on exactly what is missing, so the question is asked
   * where it can be answered instead of refused where it cannot.
   */
  if (!(BOOKABLE_PAYER_CATEGORIES as string[]).includes(text(draft.payerCategory))) {
    out.push({ field: 'payerCategory', say: PAYER_REQUIRED_MESSAGE });
  }
  if (!admissionTypeOfPlan(draft)) {
    out.push({
      field: 'admissionType',
      // A plan ticked "day case" HAS answered, and is carried over below
      // rather than asked again. Only an untouched box reaches this.
      say: 'Say whether the patient is admitted beforehand or comes in on the morning. '
        + 'An unanswered plan becomes an inpatient booking nobody decided on.',
    });
  }
  return out;
}

/**
 * The admission answer a plan holds, as the dropdown should show it.
 *
 * A plan ticked "going home the same day" before this field existed answered
 * the question, so that carries over. A plan with the box untouched did not,
 * and `isDayCase: false` is restored as unanswered rather than as "inpatient"
 * — the same asymmetry, and for the same reason, as
 * admissionTypeFromDraft() in lib/booking/admissionType.ts.
 */
export function admissionTypeOfPlan(draft: ScheduleDraft): 'INPATIENT' | 'DAY_CASE' | '' {
  if (admissionTypeChosen(draft.admissionType)) {
    return draft.admissionType as 'INPATIENT' | 'DAY_CASE';
  }
  return draft.isDayCase === true ? 'DAY_CASE' : '';
}

export function canPublish(draft: ScheduleDraft): boolean {
  return draft.status === 'DRAFT' && missingForPublish(draft).length === 0;
}

/** A date as the date input wants it, in local terms rather than UTC. */
export function asDateInput(value: string | Date | null | undefined): string {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * The date and time the Publish box opens on.
 *
 * The tentative date is the answer most of the time — a unit that wrote
 * "Thursday" meant Thursday — so it is filled in and the person confirms it.
 * Offering an empty box instead would make them type what they already said.
 */
export function publishDefaults(draft: ScheduleDraft): { date: string; time: string } {
  return {
    date: asDateInput(draft.targetDate),
    time: isClockTime(draft.preferredTime) ? text(draft.preferredTime) : '',
  };
}

export interface PublishChoice {
  scheduledDate: string;
  scheduledTime: string;
}

/**
 * Publishing is idempotent, keyed on the draft.
 *
 * Two presses, a double tap, or a retry after the network dropped between the
 * surgery being created and the draft being marked, must not put the same
 * patient on the list twice. POST /api/surgeries honours X-Idempotency-Key
 * (lib/idempotency), so keying on the draft id makes the second attempt replay
 * the first response instead of booking a second case.
 *
 * The date is part of the key on purpose: republishing a withdrawn draft to a
 * DIFFERENT date is a new booking and should be allowed to make one.
 */
export function publishIdempotencyKey(draftId: string, scheduledDate: string): string {
  return `draft-publish:${draftId}:${scheduledDate}`;
}

/**
 * The body for POST /api/surgeries.
 *
 * Only the fields a draft actually carries. Everything else — the labs, the
 * consent, the on-duty team, the pack — is left to the booking route and the
 * screens that own it. A draft that invented values for those would be
 * recording as fact things nobody checked.
 */
export function publishPayload(draft: ScheduleDraft, choice: PublishChoice): Record<string, unknown> {
  return {
    /**
     * THE PLAN THIS CASE CAME FROM, so the booking route can close the
     * plan in the same request that opens the case.
     *
     * Publishing used to be two calls from the browser: book the case,
     * then PATCH the plan to PUBLISHED. The second call was sent without
     * its answer ever being read, so anything that stopped it -- a dropped
     * network between the two, a refusal, a 500 -- left a case on the
     * theatre list and the plan still sitting in Planned cases with a
     * Publish button on it. That is what was reported: cases booked for
     * 23 November still listed as 'ready to publish'.
     *
     * The PATCH is still sent as a fallback, because an idempotent replay
     * returns the stored response without reaching the marking code. But
     * the ordinary path is now one request that cannot half-finish.
     */
    fromDraftId: draft.id,
    patientId: text(draft.patientId),
    surgeonId: text(draft.surgeonId) || null,
    surgeonName: text(draft.surgeonName),
    unit: draft.unit,
    subspecialty: draft.subspecialty,
    indication: text(draft.indication),
    procedureName: text(draft.procedureName),
    additionalProcedures: text(draft.additionalProcedures) || null,
    scheduledDate: choice.scheduledDate,
    scheduledTime: choice.scheduledTime,
    estimatedDuration: draft.estimatedDuration && draft.estimatedDuration > 0 ? draft.estimatedDuration : 60,
    surgeryType: text(draft.surgeryType) || 'ELECTIVE',
    magnitude: text(draft.magnitude) || null,
    anesthesiaType: text(draft.anesthesiaType) || null,
    // The unit's own planning note travels with the case. It is the one piece
    // of the draft that would otherwise be lost, and it is usually the reason
    // the case was planned the way it was.
    remarks: text(draft.notes) || null,

    // WHAT THE CASE NEEDS, CARRIED RATHER THAN RE-ASKED.
    //
    // These used to be absent from the plan, so publishing left them for
    // somebody to enter afterwards in the booking screens — at the moment
    // they are trying to get a case onto a list, which is the moment they are
    // least likely to stop and fill in a pack request. The unit stated them a
    // fortnight ago; the booking route is told what the unit said.
    //
    // Still NOT sent: the labs, the consent, the risk scores and the team.
    // The plan does not hold those, and inventing them here would be
    // recording as fact things nobody has checked.
    location: text(draft.location) || null,
    needBloodTransfusion: Boolean(draft.needBloodTransfusion),
    // Carried through so the unit is not asked the same question twice, and
    // so the pack the plan implied is the pack the booking raises.
    bloodUnits:
      draft.needBloodTransfusion && typeof draft.bloodUnits === 'number'
        ? draft.bloodUnits
        : null,
    needDiathermy: Boolean(draft.needDiathermy),
    needStereo: Boolean(draft.needStereo),
    needMontrellMattress: Boolean(draft.needMontrellMattress),
    otherSpecialNeeds: text(draft.otherSpecialNeeds) || null,

    // WHO PAYS. Required by the booking route, with no default, and the one
    // field whose absence made every publish fail. missingForPublish refuses
    // the plan before it gets here, so by this point it has been answered.
    payerCategory: text(draft.payerCategory),
    payerSchemeId: text(draft.payerSchemeId) || null,
    payerIsNyscCorps: Boolean(draft.payerIsNyscCorps),

    // Derived, never set twice. The column the case is stored with is the
    // boolean; the answer it came from is on the plan. Taking it from the
    // answer rather than from the plan's own boolean is what stops an
    // untouched tick-box being published as a decision.
    isDayCase: isDayCaseFrom(admissionTypeOfPlan(draft)),
    postOpDestination: text(draft.postOpDestination) || null,
  };
}

/** Is this choice of date and time usable at all? */
export function validatePublishChoice(choice: PublishChoice): string | null {
  if (!choice.scheduledDate) return 'Choose the date the case is to be done.';
  const d = new Date(`${choice.scheduledDate}T00:00:00`);
  if (Number.isNaN(d.getTime())) return 'That date cannot be read.';
  if (!isClockTime(choice.scheduledTime)) {
    return 'Give the start time as HH:MM on a 24-hour clock, for example 09:00.';
  }
  return null;
}

// ============================================================
// When the planned date has gone past
// ------------------------------------------------------------
// A plan whose date is behind us looks exactly like one that is still true.
// So it aged on the list: not operated, not withdrawn, not moved, and counted
// as "planned" the whole time by the unit card and by the pharmacy reading
// ahead. The unit that wrote it knew it had slipped. Nobody else did.
//
// Overdue is a question, not a verdict. The case may have been done and not
// yet published, it may be moving to next week, or it may be off. All three
// are ordinary; what is not ordinary is leaving it unanswered.
// ============================================================

/**
 * Today, at midnight, in LOCAL terms.
 *
 * A plan for today is not overdue at nine in the morning, and comparing a
 * date-only target against `new Date()` would make it so for every case after
 * the first minute of the day. This machine and the theatre server run on WAT,
 * so building the boundary in UTC would move it by an hour and make a case
 * overdue an hour before midnight.
 */
function startOfToday(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
}

export interface OverdueState {
  overdue: boolean;
  /** Whole days the date is behind. 0 when not overdue. */
  daysPast: number;
}

/**
 * Has this plan's date gone past?
 *
 * Only a plan can be overdue. A published one is a booked case and lives on
 * the theatre list; a withdrawn one was answered already. A plan with no date
 * is not late for anything -- it is an intention without a day, which is a
 * legitimate state this module has always allowed.
 */
export function overdueState(
  draft: Pick<ScheduleDraft, 'status' | 'targetDate'>,
  now: Date = new Date(),
): OverdueState {
  if (draft.status !== 'DRAFT' || !draft.targetDate) return { overdue: false, daysPast: 0 };
  const target = draft.targetDate instanceof Date ? draft.targetDate : new Date(draft.targetDate);
  if (Number.isNaN(target.getTime())) return { overdue: false, daysPast: 0 };

  const today = startOfToday(now);
  const day = new Date(target.getFullYear(), target.getMonth(), target.getDate(), 0, 0, 0, 0);
  if (day.getTime() >= today.getTime()) return { overdue: false, daysPast: 0 };

  return {
    overdue: true,
    daysPast: Math.round((today.getTime() - day.getTime()) / 86_400_000),
  };
}

/** The shortest reason worth recording. */
export const PLAN_CHANGE_REASON_MIN = 5;

/**
 * The reason a plan moved or came off, or null when it will do.
 *
 * Required, because the whole value of asking is the answer. A date that
 * moves with no reason recorded is the state this feature exists to end: the
 * list says next Thursday and nobody can tell whether that is a decision or a
 * drift.
 */
export function planChangeReasonProblem(reason: string | null | undefined): string | null {
  const t = (reason ?? '').trim();
  if (!t) return 'Say why. A date that moves with no reason recorded is a date nobody can rely on.';
  if (t.length < PLAN_CHANGE_REASON_MIN) {
    return `Give a fuller reason (at least ${PLAN_CHANGE_REASON_MIN} characters).`;
  }
  return null;
}

/**
 * "moved 3 times · first promised 10 Nov", or null for a plan that has not
 * slipped.
 *
 * A case moved once is an ordinary reschedule. A case moved four times is a
 * different thing entirely, and the only place that showed was in somebody's
 * memory.
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function slippageNote(draft: ScheduleDraft): string | null {
  const moves = draft.rescheduleCount ?? 0;
  if (moves <= 0) return null;
  const parts = [`moved ${moves} time${moves === 1 ? '' : 's'}`];
  const first = draft.originalTargetDate
    ? (draft.originalTargetDate instanceof Date
        ? draft.originalTargetDate
        : new Date(draft.originalTargetDate))
    : null;
  if (first && !Number.isNaN(first.getTime())) {
    // Formatted here rather than by toLocaleDateString, which follows the
    // RUNTIME locale: this machine prints "Nov 10" and the theatre server
    // prints "10 Nov" for the same plan. A card whose date order depends on
    // which box rendered it is a card two people read differently.
    parts.push(`first promised ${first.getDate()} ${MONTHS[first.getMonth()]}`);
  }
  return parts.join(' · ');
}

/**
 * What the new date must satisfy.
 *
 * Not in the past, because the fault being fixed is a plan with a date behind
 * it, and answering "when?" with another date behind it answers nothing.
 */
export function newPlanDateProblem(date: string, now: Date = new Date()): string | null {
  if (!date) return 'Choose the new date.';
  const d = new Date(`${date}T00:00:00`);
  if (Number.isNaN(d.getTime())) return 'That date cannot be read.';
  if (d.getTime() < startOfToday(now).getTime()) {
    return 'That date has already passed. Choose today or later.';
  }
  return null;
}
