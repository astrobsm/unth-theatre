// ============================================================
// What was never done, over a period, for the people who can act on it
// ------------------------------------------------------------
// Three duties, chosen because each one stops somebody else working:
//
//   PREOP_REVIEW        a case nobody reviewed cannot safely go on a list
//   PHARMACY_PACKING    drugs nobody packed stop the case at the door
//   CONSUMABLE_PACKING  a tray nobody picked stops it in the room
//
// When one team does not do its part the rest of the theatre carries it, and
// the cost lands on a patient who waited. That is the argument this report
// exists to make, in figures, to the CMAC and the CMD.
//
// BUILT ON THE DUTY ENGINE, NOT BESIDE IT. collectDutyEvents already knows
// what was due, what was done and who was responsible, for ten duties. A
// second query here would be a second opinion about what "outstanding" means,
// and the two would drift apart at exactly the moment somebody quoted one of
// them back.
//
// ── THE HONEST LIMIT, AND WHY IT IS ON THE DOCUMENT ─────────────────────────
//
// A review that nobody did still has an owner, because preop_review_assignments
// records the expected reviewer BEFORE it happens. A drug pack nobody packed
// has no packer: packedById is null precisely because the work was never done,
// and there is no roster of "who was on pharmacy that afternoon" to fall back
// on. See the header of lib/dutyPerformance/collect.ts, which states the same
// limit for the same reason.
//
// So this report names an individual ONLY where the record names one, and
// says plainly on the page why the rest are attributed to a team. A document
// that invented an owner would put a real person's name against work they
// were never given — in a paper going to the Chief Medical Director, from
// which it cannot be un-forwarded.
//
// Pure. The judgement about who may be named is provable rather than readable.
// ============================================================

import { DUTIES, type DutyEvent, type DutyKey } from '@/lib/dutyPerformance/types';

/** The three duties this report covers, in the order a reader meets them. */
export const ESCALATION_DUTIES: DutyKey[] = [
  'PREOP_REVIEW',
  'PHARMACY_PACKING',
  'CONSUMABLE_PACKING',
];

/**
 * Can outstanding work of this duty be laid at an individual's door?
 *
 * Not a property of the duty's importance — a property of what the database
 * can honestly say. The review has an assignment written before the fact; the
 * two packing duties record only the person who DID the work, so work never
 * done names nobody.
 */
export function canNameIndividual(duty: DutyKey): boolean {
  return duty === 'PREOP_REVIEW';
}

export type Attribution =
  /** The record names the person who owed it. */
  | 'NAMED'
  /** The duty was assignable but this instance has no name on it. */
  | 'UNASSIGNED'
  /** The duty cannot attribute undone work to anybody. See the header. */
  | 'TEAM';

export interface EscalationRow {
  duty: DutyKey;
  /** "Pre-operative anaesthetic review" */
  dutyLabel: string;
  /** Who owes it as a team: "Anaesthetists". */
  owner: string;
  /** The case, as a person would say it. */
  label: string;
  unit: string | null;
  /**
   * The day of the OPERATION. What a theatre means by "Tuesday's cases",
   * and what the period filters on.
   */
  caseDay: string | null;
  /**
   * The day the person had to ACT, which for a review or a pack is the
   * evening BEFORE the list. Shown beside the case day rather than
   * instead of it: a screen that showed only this answered a request for
   * Tuesday with Monday's dates and read as a broken filter.
   */
  dutyDay: string | null;
  dueAt: string | null;
  personName: string | null;
  attribution: Attribution;
}

const iso = (d: Date | string | null | undefined): string | null => {
  if (!d) return null;
  const x = d instanceof Date ? d : new Date(d);
  return Number.isNaN(x.getTime()) ? null : x.toISOString();
};

/**
 * The outstanding instances of one duty, as rows.
 *
 * `doneAt === null` is the whole filter. It means the work was never done —
 * a finding, not missing data.
 */
export function outstandingRows(duty: DutyKey, events: DutyEvent[]): EscalationRow[] {
  const def = DUTIES[duty];
  return events
    .filter((e) => !e.doneAt)
    .map((e) => {
      const named = !!(e.personName && e.personName.trim());
      const attribution: Attribution = canNameIndividual(duty)
        ? (named ? 'NAMED' : 'UNASSIGNED')
        : 'TEAM';
      return {
        duty,
        dutyLabel: def.label,
        owner: def.owner,
        label: e.label,
        unit: e.unit ?? null,
        caseDay: e.caseDay ?? null,
        dutyDay: e.dutyDay ?? null,
        dueAt: iso(e.dueAt),
        // Never carried for a duty that cannot attribute. A packer's name on
        // a row means "this person packed it", and on an UNPACKED row it
        // could only mislead.
        personName: attribution === 'NAMED' ? e.personName : null,
        attribution,
      };
    });
}

export interface DutySection {
  duty: DutyKey;
  label: string;
  owner: string;
  /** How many instances of this duty fell due in the period. */
  due: number;
  /** How many were never done. */
  outstanding: number;
  rows: EscalationRow[];
  /** True where an individual can be named for undone work. */
  attributable: boolean;
}

export interface EscalationReport {
  from: string;
  to: string;
  sections: DutySection[];
  /** Every outstanding row, for the totals. */
  totalDue: number;
  totalOutstanding: number;
  /** Outstanding counted by unit, biggest first. Units carry the consequence. */
  byUnit: { unit: string; outstanding: number }[];
  /** Named individuals with outstanding work, and how much. Review only. */
  byPerson: { name: string; outstanding: number }[];
}

export function buildEscalationReport(
  from: string,
  to: string,
  eventsByDuty: Partial<Record<DutyKey, DutyEvent[]>>,
): EscalationReport {
  const sections: DutySection[] = ESCALATION_DUTIES.map((duty) => {
    const events = eventsByDuty[duty] ?? [];
    const rows = outstandingRows(duty, events);
    return {
      duty,
      label: DUTIES[duty].label,
      owner: DUTIES[duty].owner,
      due: events.length,
      outstanding: rows.length,
      rows,
      attributable: canNameIndividual(duty),
    };
  });

  const all = sections.flatMap((s) => s.rows);

  const unitTally = new Map<string, number>();
  for (const r of all) {
    const u = (r.unit ?? '').trim() || 'Not recorded';
    unitTally.set(u, (unitTally.get(u) ?? 0) + 1);
  }

  const personTally = new Map<string, number>();
  for (const r of all) {
    if (r.attribution !== 'NAMED' || !r.personName) continue;
    personTally.set(r.personName, (personTally.get(r.personName) ?? 0) + 1);
  }

  const bySize = <T extends { outstanding: number }>(a: T, b: T) => b.outstanding - a.outstanding;

  return {
    from,
    to,
    sections,
    totalDue: sections.reduce((n, s) => n + s.due, 0),
    totalOutstanding: all.length,
    // Array.from rather than a spread: this project's tsconfig target does
    // not allow iterating a Map directly, and the spread fails the build
    // rather than the tests.
    byUnit: Array.from(unitTally, ([unit, outstanding]) => ({ unit, outstanding })).sort(bySize),
    byPerson: Array.from(personTally, ([name, outstanding]) => ({ name, outstanding })).sort(bySize),
  };
}

/**
 * The sentence that keeps the document honest about its own names.
 *
 * Printed whether or not a team-attributed row appears, because a reader who
 * sees names in one section and none in another will otherwise draw the wrong
 * conclusion about the second.
 */
export const ATTRIBUTION_NOTE =
  'Where a duty is shown against a team rather than a person, it is because the record '
  + 'names no individual: an item that was never packed has no packer, and this hospital '
  + 'publishes no roster of who held the counter at the time. Those entries are the '
  + 'department’s to answer, not any one member’s. Only the pre-operative review '
  + 'records an expected reviewer before the fact, and only there is a name shown.';

/**
 * THE DOCUMENT IS NOT SIGNED, and says so rather than leaving it to be noticed.
 *
 * Asked for directly: a person who compiles this must not be identifiable from
 * it, because the teams it names are their colleagues and the cost of being
 * known falls on them long after the report is read. What it contains is not
 * an allegation anybody typed — it is a count of records the system already
 * holds, which is why it can stand without an author.
 */
export const UNSIGNED_NOTE =
  'This report is generated from theatre records by the Operative Resource Manager. It is '
  + 'not written by, and does not identify, any member of staff. Every figure in it can be '
  + 'reproduced from the system by anyone with access to this report.';

/** "1 – 30 November 2026", or a single day where the range is one. */
export function rangeLabel(from: string, to: string): string {
  const f = new Date(`${from}T00:00:00Z`);
  const t = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime())) return `${from} to ${to}`;
  const month = (d: Date) => d.toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' });
  if (from === to) return `${f.getUTCDate()} ${month(f)} ${f.getUTCFullYear()}`;
  if (f.getUTCFullYear() === t.getUTCFullYear() && f.getUTCMonth() === t.getUTCMonth()) {
    return `${f.getUTCDate()} – ${t.getUTCDate()} ${month(t)} ${t.getUTCFullYear()}`;
  }
  if (f.getUTCFullYear() === t.getUTCFullYear()) {
    return `${f.getUTCDate()} ${month(f)} – ${t.getUTCDate()} ${month(t)} ${t.getUTCFullYear()}`;
  }
  return `${f.getUTCDate()} ${month(f)} ${f.getUTCFullYear()} – `
    + `${t.getUTCDate()} ${month(t)} ${t.getUTCFullYear()}`;
}

/** The headline, in the terms the argument is actually made in. */
export function headline(report: EscalationReport): string {
  if (report.totalOutstanding === 0) {
    return `Nothing outstanding across the three duties for ${rangeLabel(report.from, report.to)}.`;
  }
  const worst = report.sections
    .filter((s) => s.outstanding > 0)
    .sort((a, b) => b.outstanding - a.outstanding)[0];
  return `${report.totalOutstanding} of ${report.totalDue} required actions were never `
    + `completed in ${rangeLabel(report.from, report.to)}. The largest single gap is `
    + `${worst.label.toLowerCase()}, with ${worst.outstanding} outstanding.`;
}
