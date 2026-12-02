// ============================================================
// One row per CASE, not one row per glove
// ------------------------------------------------------------
// The first version of this report listed duty EVENTS, which for packing
// means one row per line item. A single day came out as 470 consumable rows
// and 88 drug rows — "Examination gloves", "Disposable apron", "Syringe",
// "Syringe", "Syringe" — and the question it was built to answer disappeared
// into them.
//
// The question is: WHICH CASES ARE NOT READY, AND WHO IS RESPONSIBLE. That is
// one row per case, with counts.
//
// AND IT IS BUILT FROM THE SURGERY, which fixes a second fault. The duty
// collectors each filter on their own copy of the date — the assignment's
// surgeryDate, the request's surgery.scheduledDate — and a single query came
// back carrying two different operation days. Here there is one date, the
// one on the Surgery row, and it is both what the period filters on and what
// is shown. A report whose dates can be argued with is a report that gets
// argued with instead of acted on.
//
// WHO IS RESPONSIBLE, in the words the hospital uses:
//
//   the review   the anaesthetist assigned to it, by name
//   the packs    the department — an item never packed has no packer, and
//                there is no roster of who held the counter
//   the case     the consultant and the senior registrar on the booking,
//                because the unit answers for its own list
//
// The surgical team is named on every row whatever the gap, because the
// question the CMAC asks next is "whose case is this", and a report that
// cannot answer it sends somebody to look it up.
// ============================================================

export type TeamName = { name: string; role: string };

export interface CaseReadinessInput {
  id: string;
  scheduledDate: Date | string | null;
  scheduledTime: string | null;
  procedureName: string | null;
  unit: string | null;
  patientName: string | null;
  folderNumber: string | null;

  /** The operating surgeon on the booking. */
  surgeonName: string | null;
  /** The unit consultant(s) recorded on the booking. */
  consultantNames: string[];
  /** Senior registrars named on the booking. */
  seniorRegistrarNames: string[];

  /** Was a pre-operative anaesthetic review ever written for this case? */
  reviewed: boolean;
  /** Who was expected to do it, where an assignment names somebody. */
  expectedReviewerName: string | null;
  /** The anaesthetist who did it, where it was done. */
  reviewedByName: string | null;

  /** Pharmacy lines on this case, and how many are still unpacked. */
  drugsTotal: number;
  drugsUnpacked: number;
  /** Consumable lines on this case, and how many are still unpacked. */
  consumablesTotal: number;
  consumablesUnpacked: number;
}

export interface CaseReadinessRow extends CaseReadinessInput {
  /** YYYY-MM-DD in WAT — the day of the operation. */
  caseDay: string;
  /** The day the review and the packs were due: the day before. */
  dueDay: string;
  /** "A Patient (123456) — Right hemicolectomy" */
  label: string;
  /** True when anything at all is outstanding on this case. */
  anythingOutstanding: boolean;
  /** The gaps, in the order a reader meets them. */
  gaps: ('REVIEW' | 'DRUGS' | 'CONSUMABLES')[];
}

/** WAT day of an instant. The theatre's day, not the server's. */
export function watDayOf(d: Date | string | null): string {
  if (!d) return '';
  const at = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(at.getTime())) return '';
  return new Date(at.getTime() + 60 * 60_000).toISOString().slice(0, 10);
}

/** The day before, as a WAT day. */
export function dayBefore(iso: string): string {
  if (!iso) return '';
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

const label = (c: CaseReadinessInput): string => {
  const who = c.folderNumber
    ? `${c.patientName ?? 'Patient'} (${c.folderNumber})`
    : (c.patientName ?? 'Patient');
  return `${who} — ${c.procedureName ?? 'Procedure not recorded'}`;
};

export function toRow(c: CaseReadinessInput): CaseReadinessRow {
  const caseDay = watDayOf(c.scheduledDate);
  const gaps: CaseReadinessRow['gaps'] = [];
  if (!c.reviewed) gaps.push('REVIEW');
  if (c.drugsUnpacked > 0) gaps.push('DRUGS');
  if (c.consumablesUnpacked > 0) gaps.push('CONSUMABLES');
  return {
    ...c,
    caseDay,
    dueDay: dayBefore(caseDay),
    label: label(c),
    anythingOutstanding: gaps.length > 0,
    gaps,
  };
}

export interface CaseReadinessReport {
  from: string;
  to: string;
  /** Every case in the period that is short of something. */
  rows: CaseReadinessRow[];
  /** How many cases were on the list at all. */
  casesInPeriod: number;
  /** How many of them are short of something. */
  casesOutstanding: number;
  notReviewed: number;
  drugsNotPacked: number;
  consumablesNotPacked: number;
  /** Outstanding cases by unit, biggest first. */
  byUnit: { unit: string; cases: number }[];
  /** Unreviewed cases by the anaesthetist who owed the review. */
  byReviewer: { name: string; cases: number }[];
  /** Every operation day present, so the report can be checked against itself. */
  caseDays: string[];
}

export function buildCaseReadiness(
  from: string,
  to: string,
  cases: CaseReadinessInput[],
): CaseReadinessReport {
  const all = cases.map(toRow);
  // ONLY THE ONES SHORT OF SOMETHING. A list of everything that is in order
  // is a longer document nobody finishes, and the cases that are ready are
  // not what the CMAC is being asked to act on.
  const rows = all.filter((r) => r.anythingOutstanding)
    .sort((a, b) => (a.caseDay === b.caseDay
      ? (a.unit ?? '').localeCompare(b.unit ?? '')
      : a.caseDay.localeCompare(b.caseDay)));

  const unitTally = new Map<string, number>();
  for (const r of rows) {
    const u = (r.unit ?? '').trim() || 'Not recorded';
    unitTally.set(u, (unitTally.get(u) ?? 0) + 1);
  }

  const reviewerTally = new Map<string, number>();
  for (const r of rows) {
    if (r.reviewed) continue;
    const who = (r.expectedReviewerName ?? '').trim();
    if (!who) continue;
    reviewerTally.set(who, (reviewerTally.get(who) ?? 0) + 1);
  }

  return {
    from,
    to,
    rows,
    casesInPeriod: all.length,
    casesOutstanding: rows.length,
    notReviewed: all.filter((r) => !r.reviewed).length,
    drugsNotPacked: all.filter((r) => r.drugsUnpacked > 0).length,
    consumablesNotPacked: all.filter((r) => r.consumablesUnpacked > 0).length,
    byUnit: Array.from(unitTally, ([unit, n]) => ({ unit, cases: n }))
      .sort((a, b) => b.cases - a.cases),
    byReviewer: Array.from(reviewerTally, ([name, n]) => ({ name, cases: n }))
      .sort((a, b) => b.cases - a.cases),
    caseDays: Array.from(new Set(all.map((r) => r.caseDay).filter(Boolean))).sort(),
  };
}

/** The headline, in the terms the argument is made in. */
export function caseHeadline(r: CaseReadinessReport): string {
  if (r.casesInPeriod === 0) return 'No cases are booked in this period.';
  if (r.casesOutstanding === 0) {
    return `All ${r.casesInPeriod} case${r.casesInPeriod === 1 ? '' : 's'} in this period are `
      + 'reviewed and packed.';
  }
  return `${r.casesOutstanding} of ${r.casesInPeriod} booked case`
    + `${r.casesInPeriod === 1 ? '' : 's'} are not ready: `
    + `${r.notReviewed} never reviewed, ${r.drugsNotPacked} with drugs unpacked, `
    + `${r.consumablesNotPacked} with consumables unpacked.`;
}
