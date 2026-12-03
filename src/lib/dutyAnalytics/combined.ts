// ============================================================
// Every duty, over one period, against the work there was to do
// ------------------------------------------------------------
// The duty performance board answers one duty at a time. This answers the
// question a theatre board actually asks: across everything that has to
// happen for a case, where is the theatre losing, and who should be told.
//
// THREE THINGS IT ADDS TO THE PER-DUTY REPORTS.
//
//   A DENOMINATOR THAT MEANS SOMETHING. "88 outstanding" is unreadable until
//   you know whether the day had 9 cases or 900. Every duty is shown against
//   the cases in the period, so a big number on a big list and a big number
//   on a small one stop looking the same.
//
//   RECOMMENDATIONS DERIVED, NOT WRITTEN. Each one is produced from the
//   figures by a rule stated in code, so a reader can ask why it appeared and
//   get an answer. A recommendation somebody typed into a template is an
//   opinion wearing a report's clothes.
//
//   WHO TO CHASE, ALREADY SEPARATED from who to thank. Both come from the
//   per-duty reports, which already apply the volume floor: somebody with two
//   cases is not ranked against somebody with forty.
//
// ── THE LIMIT, AND IT IS ON THE PAGE ────────────────────────────────────
//
// Several duties can only see work that WAS done. An item nobody packed has
// no packer; a theatre nobody cleaned has no cleaning log. Those duties can
// report a department's completion rate honestly and cannot rank individuals
// on it, which is why they rank on punctuality instead and why the per-duty
// definitions carry an `owner`. See lib/dutyPerformance/collect.ts, which
// states the same limit at length.
// ============================================================

import { DUTIES, type DutyKey, type DutyReport } from '@/lib/dutyPerformance/types';

/** How a duty did, in the terms the board reads. */
export interface DutyLine {
  key: DutyKey;
  label: string;
  owner: string;
  /** Instances of this duty that fell due in the period. */
  due: number;
  done: number;
  outstanding: number;
  late: number;
  completionRate: number | null;
  punctualityRate: number | null;
  /** Named people worth thanking, and named people to chase. */
  commendable: { name: string; rate: number | null }[];
  chaseable: { name: string; rate: number | null; outstanding: number }[];
  /** True where undone work can be laid at an individual's door. */
  attributable: boolean;
}

export interface Recommendation {
  /** The duty it came from, or null for a whole-theatre observation. */
  duty: DutyKey | null;
  /** 'act' needs somebody to do something; 'watch' is a trend. */
  kind: 'act' | 'watch' | 'commend';
  /** The finding, in one sentence. */
  finding: string;
  /** What to do about it. */
  action: string;
}

export interface CombinedAnalytics {
  from: string;
  to: string;
  /** Cases on the theatre list in the period. The denominator. */
  casesInPeriod: number;
  /** Theatres that ran at least one case. */
  theatresUsed: number;
  lines: DutyLine[];
  recommendations: Recommendation[];
  /** Everyone worth a letter, across every duty, with the duties named. */
  commendations: { name: string; duties: string[] }[];
  /** Everyone to chase, across every duty, worst first. */
  chases: { name: string; duties: string[]; outstanding: number }[];
}

/**
 * A duty whose undone work has no owner on record.
 *
 * Kept here as a list rather than guessed from the data: a duty with one
 * attributable row and forty unattributable ones would otherwise read as
 * attributable, and somebody would be ranked on a denominator that is not
 * theirs.
 */
export const UNATTRIBUTABLE_DUTIES: DutyKey[] = [
  'PHARMACY_PACKING',
  'CONSUMABLE_PACKING',
  'EMERGENCY_ACK',
];

export function isAttributable(duty: DutyKey): boolean {
  return UNATTRIBUTABLE_DUTIES.indexOf(duty) === -1;
}

const pct = (r: number | null): string => (r === null ? '—' : `${Math.round(r * 100)}%`);

/** Below this, a duty is failing rather than slipping. */
export const POOR_COMPLETION = 0.6;
/** Above this, a duty is being done and done on time. */
export const GOOD_COMPLETION = 0.95;
/** Below this, the work is happening but late. */
export const POOR_PUNCTUALITY = 0.7;

export function toLine(report: DutyReport): DutyLine {
  const def = DUTIES[report.duty];
  return {
    key: report.duty,
    label: def.label,
    owner: def.owner,
    due: report.total,
    done: report.done,
    outstanding: report.outstanding,
    late: report.late,
    completionRate: report.completionRate,
    punctualityRate: report.punctualityRate,
    commendable: report.commendable.map((p) => ({ name: p.name, rate: p.completionRate })),
    chaseable: report.chaseable.map((p) => ({
      name: p.name, rate: p.completionRate, outstanding: p.outstanding,
    })),
    attributable: isAttributable(report.duty),
  };
}

/**
 * The recommendations, each one derived from a stated rule.
 *
 * Ordered by how much they cost a patient, not by how large the number is:
 * a review nobody did stops a case, and a late pack usually does not.
 */
export function recommend(lines: DutyLine[], casesInPeriod: number): Recommendation[] {
  const out: Recommendation[] = [];
  const by = (k: DutyKey) => lines.find((l) => l.key === k);

  // ── Nothing measured at all ─────────────────────────────────────────
  const measured = lines.filter((l) => l.due > 0);
  if (casesInPeriod > 0 && measured.length === 0) {
    out.push({
      duty: null,
      kind: 'watch',
      finding: `${casesInPeriod} cases ran in this period and no duty recorded a single `
        + 'instance.',
      action: 'That is a recording failure rather than a performance one. Check that the '
        + 'screens these duties are completed on are reaching the server before reading '
        + 'anything else here.',
    });
    return out;
  }

  // ── A duty where EVERYTHING is outstanding ──────────────────────────
  //
  // The most important rule here. A department that did none of its work all
  // period is possible; a step that is being done and not RECORDED looks
  // identical in these figures and is far more common. Saying which it is
  // from the outside is not possible, so the report says that plainly rather
  // than reporting a hundred failures that may be one broken button.
  for (const l of measured) {
    if (l.due >= 10 && l.done === 0) {
      out.push({
        duty: l.key,
        kind: 'act',
        finding: `${l.label}: not one of ${l.due} was recorded as done.`,
        // The roster is the one duty where a nil figure has a known, specific
        // and extremely common cause that is NEITHER a broken screen nor a
        // department that did no work: a roster typed in full and left in
        // DRAFT. Nothing downstream reads a draft, so the department is
        // certain it submitted and every other screen in the hospital is
        // certain it did not. Sending the generic "check the screen is
        // saving" here points management at the wrong thing entirely.
        action: l.key === 'ROSTER_SUBMISSION'
          ? 'Before treating this as rosters not being written, check whether they were '
            + 'written and left in DRAFT. Publishing is a separate button, nothing outside '
            + 'the roster screen reads a draft, and a department that typed a full roster is '
            + 'certain it submitted one. Note also that this figure is upstream of several '
            + 'others on this report: unnamed work elsewhere is often an unpublished roster '
            + 'rather than an unknown member of staff.'
          : `Before treating this as ${l.owner.toLowerCase()} not working, confirm the `
            + 'screen they complete it on is saving. A step that is done but never recorded is '
            + 'indistinguishable from one that never happened, and it is the commoner of the two.',
      });
    }
  }

  // ── The review, first, because it stops a case ──────────────────────
  const review = by('PREOP_REVIEW');
  if (review && review.due > 0 && review.outstanding > 0) {
    out.push({
      duty: 'PREOP_REVIEW',
      kind: 'act',
      finding: `${review.outstanding} of ${review.due} cases had no pre-operative anaesthetic `
        + `review (${pct(review.completionRate)} done).`,
      action: 'A review cannot be done on the morning: it needs the patient and the evening '
        + 'before. Chase tomorrow’s list tonight rather than today’s this morning — '
        + 'today’s is already past saving.',
    });
  }

  // ── Duties failing outright ─────────────────────────────────────────
  for (const l of measured) {
    if (l.done === 0) continue; // already covered above
    if (l.completionRate !== null && l.completionRate < POOR_COMPLETION) {
      out.push({
        duty: l.key,
        kind: 'act',
        finding: `${l.label} is at ${pct(l.completionRate)} completion `
          + `(${l.outstanding} of ${l.due} not done).`,
        action: l.attributable
          ? `${l.chaseable.length} named ${l.chaseable.length === 1 ? 'person is' : 'people are'} `
            + 'below the chase threshold and are listed overleaf. Ask the unit heads before the '
            + 'individuals: a rate this low across a department is usually a rota or a workload '
            + 'problem rather than several people independently deciding not to work.'
          : `Undone work in this duty has no individual on record, so this is `
            + `${l.owner.toLowerCase()} as a department. Ask them what is in the way before `
            + 'asking who.',
      });
    } else if (l.punctualityRate !== null && l.punctualityRate < POOR_PUNCTUALITY) {
      out.push({
        duty: l.key,
        kind: 'watch',
        finding: `${l.label} is being done but late: ${pct(l.punctualityRate)} on time.`,
        action: 'Work that is always late is usually work scheduled at the wrong hour rather '
          + 'than work done slowly. Check when the deadline falls against when the people who '
          + 'owe it are actually on the floor.',
      });
    }
  }

  // ── What is going right, said out loud ──────────────────────────────
  const strong = measured.filter(
    (l) => l.completionRate !== null && l.completionRate >= GOOD_COMPLETION && l.due >= 10,
  );
  for (const l of strong) {
    out.push({
      duty: l.key,
      kind: 'commend',
      finding: `${l.label} is at ${pct(l.completionRate)} across ${l.due} instances.`,
      action: `Worth saying to ${l.owner.toLowerCase()} in writing. A board that only ever `
        + 'arrives with complaints is a board people stop reading.',
    });
  }

  return out;
}

/** One person, every duty they are commended or chased on. */
function roll(
  lines: DutyLine[],
  pick: 'commendable' | 'chaseable',
): Map<string, { duties: string[]; outstanding: number }> {
  const m = new Map<string, { duties: string[]; outstanding: number }>();
  for (const l of lines) {
    for (const p of l[pick] as { name: string; outstanding?: number }[]) {
      const e = m.get(p.name) ?? { duties: [], outstanding: 0 };
      e.duties.push(l.label);
      e.outstanding += p.outstanding ?? 0;
      m.set(p.name, e);
    }
  }
  return m;
}

export function buildCombinedAnalytics(args: {
  from: string;
  to: string;
  reports: DutyReport[];
  casesInPeriod: number;
  theatresUsed: number;
}): CombinedAnalytics {
  const lines = args.reports.map(toLine);
  const commend = roll(lines, 'commendable');
  const chase = roll(lines, 'chaseable');

  return {
    from: args.from,
    to: args.to,
    casesInPeriod: args.casesInPeriod,
    theatresUsed: args.theatresUsed,
    lines,
    recommendations: recommend(lines, args.casesInPeriod),
    commendations: Array.from(commend, ([name, e]) => ({ name, duties: e.duties }))
      .sort((a, b) => b.duties.length - a.duties.length),
    chases: Array.from(chase, ([name, e]) => ({
      name, duties: e.duties, outstanding: e.outstanding,
    })).sort((a, b) => b.outstanding - a.outstanding),
  };
}

/** The headline, in the terms the argument is made in. */
export function combinedHeadline(a: CombinedAnalytics): string {
  const measured = a.lines.filter((l) => l.due > 0);
  if (a.casesInPeriod === 0) return 'No cases ran in this period.';
  if (measured.length === 0) {
    return `${a.casesInPeriod} cases ran and no duty recorded a single instance.`;
  }
  const worst = measured
    .filter((l) => l.completionRate !== null)
    .sort((x, y) => (x.completionRate ?? 1) - (y.completionRate ?? 1))[0];
  const totalOutstanding = measured.reduce((n, l) => n + l.outstanding, 0);
  return `${a.casesInPeriod} case${a.casesInPeriod === 1 ? '' : 's'} across `
    + `${a.theatresUsed} theatre${a.theatresUsed === 1 ? '' : 's'}, with ${totalOutstanding} `
    + `required action${totalOutstanding === 1 ? '' : 's'} never completed. `
    + (worst ? `The weakest is ${worst.label.toLowerCase()} at ${pct(worst.completionRate)}.` : '');
}
