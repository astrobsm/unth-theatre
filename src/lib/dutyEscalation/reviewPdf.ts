// ============================================================
// The pre-operative review chase, as a document for the CMD
// ------------------------------------------------------------
// THE REVIEW IS THE SUBJECT. It is the duty this report exists to chase: a
// case nobody reviewed cannot safely go on a list, and unlike a pack it
// cannot be put right in the morning — it needs the patient, an anaesthetist,
// and the evening before.
//
// ONE ROW PER CASE, with the consultant and the senior registrar on it. The
// first version of this document listed duty events, which for packing meant
// one row per glove; the question "which cases, and whose" disappeared into
// 470 rows of gloves and syringes.
//
// IT HAS NO AUTHOR LINE, AND MUST NEVER GROW ONE. The people it names are the
// sender's colleagues and a name on a paper that reaches the Chief Medical
// Director cannot be un-forwarded. What it carries is not an allegation
// anybody typed: it is a count of records the system already holds, which is
// why it stands without a signature.
//
// AND IT NAMES ONLY WHAT THE RECORD NAMES. preop_review_assignments records
// the expected reviewer BEFORE the review happens, so an unreviewed case has
// a genuine owner. Where no assignment exists the row says so rather than
// reaching for the nearest name.
// ============================================================

import {
  newDocument, drawHeader, drawFooters, drawSectionHeading, drawNoticeBox,
  ensureSpace, getAutoTable, PAGE, CONTENT_WIDTH, INK,
} from '@/lib/institutionalPdf';
import { UNSIGNED_NOTE, rangeLabel } from './report';
import { caseHeadline, type CaseReadinessReport, type CaseReadinessRow } from './byCase';

const TABLE_STYLES = {
  styles: {
    font: 'times', fontSize: 8.5, cellPadding: 1.6,
    textColor: [...INK.body] as [number, number, number],
    lineColor: [200, 206, 214] as [number, number, number], lineWidth: 0.1,
  },
  headStyles: {
    font: 'times', fontStyle: 'bold' as const, fontSize: 8.5,
    fillColor: [238, 242, 247] as [number, number, number],
    textColor: [...INK.accent] as [number, number, number],
  },
  theme: 'grid' as const,
  margin: { left: PAGE.margin, right: PAGE.margin },
};

/**
 * Why this duty, stated before the table.
 *
 * A list of names with no argument attached is read as a complaint. The
 * consequence is the argument, and it is the same one every time: the theatre
 * carries what one team did not do, and the cost lands on a patient who waited.
 */
const WHY =
  'A case that has had no pre-operative anaesthetic review cannot safely be started. Unlike a '
  + 'drug or a consumable pack, it cannot be put right on the morning of surgery: it needs the '
  + 'patient, an anaesthetist and the evening before. A case that reaches the theatre door '
  + 'unreviewed is either cancelled on the day — after the patient has fasted, after the '
  + 'list has been planned around it and after everything else for it has been prepared — or '
  + 'it proceeds without the assessment that would have found the reason not to.';

const ATTRIBUTION =
  'The reviewer named on each line is the anaesthetist the roster recorded for that case '
  + 'BEFORE the review was due, not somebody inferred afterwards. Where no reviewer was '
  + 'assigned, the line says so: that is a rostering gap rather than an individual’s, and '
  + 'the two need different remedies. A count against one name may also be one person '
  + 'covering a unit’s whole list, which the roster can show and these records cannot.';

const names = (xs: string[]): string => (xs.length ? xs.join(', ') : 'none named');

/** One specialty's rostered anaesthetists for the day. */
export interface AnaesthetistOnList {
  unit: string;
  source: string;
  consultant: string | null;
  seniorRegistrar: string | null;
  registrar: string | null;
}

export interface ReviewChaseOptions {
  /** Include the packing gaps as an appendix. Off by default. */
  includePacking?: boolean;
  /**
   * The anaesthetists the roster had on each specialty that day.
   *
   * Printed because a list of unreviewed cases with no team beside it
   * invites the reader to guess who should have done them. With the roster
   * on the page the answer is one of two things -- the rostered team did
   * not review their list, or nobody was rostered to it -- and those need
   * different remedies from different people.
   */
  anaesthetistTeams?: AnaesthetistOnList[];
}

export async function buildReviewChasePdf(
  report: CaseReadinessReport,
  options: ReviewChaseOptions = {},
): Promise<Blob> {
  const doc = await newDocument();
  const autoTable = await getAutoTable();
  const period = rangeLabel(report.from, report.to);
  const unreviewed = report.rows.filter((r) => !r.reviewed);

  let y = drawHeader(doc, {
    department: 'Theatre Complex',
    documentTitle: 'CASES NOT REVIEWED BEFORE SURGERY',
    // The PERIOD, not an author. A page separated from its covering note must
    // still say what it covers.
    reference: period,
  });

  y = drawNoticeBox(doc, 'In summary', [
    `${unreviewed.length} of ${report.casesInPeriod} booked case`
    + `${report.casesInPeriod === 1 ? '' : 's'} in ${period} had no pre-operative `
    + 'anaesthetic review by the time it was due, 9pm the evening before surgery.',
  ], y);
  y += 2;

  y = ensureSpace(doc, y, 40);
  y = drawSectionHeading(doc, 'Why this matters', y);
  y = drawNoticeBox(doc, 'The consequence', [WHY], y);
  y += 2;

  // ── The cases ────────────────────────────────────────────────────────
  y = ensureSpace(doc, y, 44);
  y = drawSectionHeading(doc, `Cases not reviewed — ${unreviewed.length}`, y);

  if (unreviewed.length === 0) {
    y = drawNoticeBox(doc, 'Nothing outstanding', [
      'Every booked case in this period was reviewed before it was due.',
    ], y);
  } else {
    autoTable(doc, {
      ...TABLE_STYLES,
      startY: y,
      head: [[
        'Operation date', 'Review was due', 'Case', 'Unit',
        'Consultant', 'Senior registrar', 'Reviewer assigned',
      ]],
      body: unreviewed.map((r: CaseReadinessRow) => [
        r.caseDay + (r.scheduledTime ? ` ${r.scheduledTime}` : ''),
        r.dueDay,
        r.label,
        r.unit ?? 'Not recorded',
        names(r.consultantNames),
        names(r.seniorRegistrarNames),
        (r.expectedReviewerName ?? '').trim() || 'No reviewer was assigned',
      ]),
      columnStyles: { 2: { cellWidth: 46 } },
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6;
  }

  // ── Who it falls to ──────────────────────────────────────────────────
  if (report.byReviewer.length) {
    y = ensureSpace(doc, y, 40);
    y = drawSectionHeading(doc, 'Unreviewed cases by assigned anaesthetist', y);
    autoTable(doc, {
      ...TABLE_STYLES,
      startY: y,
      head: [['Anaesthetist', 'Cases not reviewed']],
      body: report.byReviewer.map((p) => [p.name, String(p.cases)]),
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6;
  }

  if (report.byUnit.length) {
    y = ensureSpace(doc, y, 36);
    y = drawSectionHeading(doc, 'By unit', y);
    autoTable(doc, {
      ...TABLE_STYLES,
      startY: y,
      head: [['Unit', 'Cases not ready']],
      body: report.byUnit.map((u) => [u.unit, String(u.cases)]),
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6;
  }

  // ── Who was on the list ──────────────────────────────────────────────
  const teams = options.anaesthetistTeams ?? [];
  if (teams.length) {
    y = ensureSpace(doc, y, 44);
    y = drawSectionHeading(doc, 'Anaesthetists on the list that day', y);
    autoTable(doc, {
      ...TABLE_STYLES,
      startY: y,
      head: [['Unit', 'Consultant', 'Senior registrar', 'Registrar', 'From']],
      body: teams.map((t) => [
        t.unit,
        t.consultant ?? 'none rostered',
        t.seniorRegistrar ?? 'none rostered',
        t.registrar ?? 'none rostered',
        // WHERE THE NAME CAME FROM. An on-call fallback is cover, not an
        // assignment, and a reader who cannot tell the two apart will hold
        // somebody to a list they were never given.
        t.source === 'subspecialty' ? 'rostered to this specialty'
          : t.source === 'allocated' ? 'allocated to this theatre'
            : t.source === 'on-call' ? 'on-call cover \u2014 nobody rostered to it'
              : 'nobody rostered',
      ]),
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 4;
    y = drawNoticeBox(doc, 'On the roster', [
      'A team shown as on-call cover was not rostered to that specialty: the list had no '
      + 'anaesthetist of its own, which is a rostering gap rather than an individual one. '
      + 'Where a specialty shows nobody at all, no published roster covered it that day.',
    ], y);
    y += 2;
  }

  // ── The packs, only if asked for ─────────────────────────────────────
  if (options.includePacking) {
    const packing = report.rows.filter((r) => r.drugsUnpacked > 0 || r.consumablesUnpacked > 0);
    if (packing.length) {
      y = ensureSpace(doc, y, 44);
      y = drawSectionHeading(doc, `Packs not prepared — ${packing.length} cases`, y);
      autoTable(doc, {
        ...TABLE_STYLES,
        startY: y,
        head: [['Operation date', 'Case', 'Unit', 'Drugs unpacked', 'Consumables unpacked']],
        body: packing.map((r) => [
          r.caseDay,
          r.label,
          r.unit ?? 'Not recorded',
          r.drugsUnpacked > 0 ? `${r.drugsUnpacked} of ${r.drugsTotal}` : '—',
          r.consumablesUnpacked > 0 ? `${r.consumablesUnpacked} of ${r.consumablesTotal}` : '—',
        ]),
        columnStyles: { 1: { cellWidth: 60 } },
      });
      y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 4;
      y = drawNoticeBox(doc, 'On the packs', [
        'An item that was never packed has no packer on record, and this hospital publishes no '
        + 'roster of who held the counter at the time. These counts are the department’s to '
        + 'answer, not any one member’s.',
      ], y);
      y += 2;
    }
  }

  // ── The two notes that keep it honest ────────────────────────────────
  y = ensureSpace(doc, y, 46);
  y = drawSectionHeading(doc, 'How to read this', y);
  y = drawNoticeBox(doc, 'Who is named, and who is not', [ATTRIBUTION], y);
  y += 2;
  drawNoticeBox(doc, 'This report is not signed', [UNSIGNED_NOTE], y);

  drawFooters(doc, { reference: `Cases not reviewed — ${period}` });
  return doc.output('blob');
}

export function reviewChaseFilename(report: CaseReadinessReport): string {
  return report.from === report.to
    ? `cases-not-reviewed-${report.from}.pdf`
    : `cases-not-reviewed-${report.from}-to-${report.to}.pdf`;
}

/** The headline the covering notice uses, so the two always agree. */
export function reviewChaseHeadline(report: CaseReadinessReport): string {
  return caseHeadline(report);
}
