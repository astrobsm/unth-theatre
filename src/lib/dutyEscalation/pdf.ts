// ============================================================
// The report as a document that can be handed over
// ------------------------------------------------------------
// On the hospital's letterhead, through lib/institutionalPdf, so it looks
// like what it is: a record produced by the theatre's own system.
//
// IT HAS NO AUTHOR LINE, AND THAT IS THE POINT.
//
// buildDutyPerformancePdf takes a `preparedBy` and prints it under the title.
// This one has no such option and must never grow one: the teams it counts
// are the sender's colleagues, and a name on a document that goes to the
// Chief Medical Director cannot be un-forwarded. What it contains is not an
// allegation somebody typed — it is a count of records the system already
// holds, which is why it stands without a signature.
//
// NOR DOES IT NAME ANYBODY IT CANNOT HONESTLY NAME. Only the pre-operative
// review records an expected reviewer before the fact. An item that was never
// packed has no packer, so those rows are the department's and say so. The
// note is printed whether or not such a row appears, because a reader who
// meets names in one table and none in the next will otherwise draw the wrong
// conclusion about the second.
// ============================================================

import {
  newDocument, drawHeader, drawFooters, drawSectionHeading, drawNoticeBox,
  ensureSpace, getAutoTable, PAGE, CONTENT_WIDTH, INK,
} from '@/lib/institutionalPdf';
import {
  ATTRIBUTION_NOTE, UNSIGNED_NOTE, headline, rangeLabel,
  type EscalationReport,
} from './report';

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

/** How many case rows each duty prints before it is summarised instead. */
const ROWS_PER_DUTY = 60;

const dayOf = (iso: string | null): string => (iso ? iso.slice(0, 10) : '—');

export async function buildEscalationPdf(report: EscalationReport): Promise<Blob> {
  const doc = await newDocument();
  const autoTable = await getAutoTable();
  const period = rangeLabel(report.from, report.to);

  // No author anywhere in the header. `reference` carries the PERIOD, so a
  // page separated from its covering note still says what it covers.
  let y = drawHeader(doc, {
    department: 'Theatre Complex',
    documentTitle: 'OUTSTANDING THEATRE DUTIES',
    reference: period,
  });

  y = drawNoticeBox(doc, 'In summary', [headline(report)], y);
  y += 2;

  // ── What each duty owes, and what it did not do ──────────────────────
  y = drawSectionHeading(doc, 'Summary', y);
  autoTable(doc, {
    ...TABLE_STYLES,
    startY: y,
    head: [['Duty', 'Owed by', 'Fell due', 'Never done', 'Not done %']],
    body: report.sections.map((s) => [
      s.label,
      s.owner,
      String(s.due),
      String(s.outstanding),
      s.due > 0 ? `${Math.round((s.outstanding / s.due) * 100)}%` : '—',
    ]),
  });
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6;

  if (report.byUnit.length) {
    y = ensureSpace(doc, y, 40);
    y = drawSectionHeading(doc, 'By unit', y);
    autoTable(doc, {
      ...TABLE_STYLES,
      startY: y,
      head: [['Unit', 'Outstanding']],
      body: report.byUnit.map((u) => [u.unit, String(u.outstanding)]),
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6;
  }

  // ── The cases themselves ─────────────────────────────────────────────
  for (const section of report.sections) {
    if (section.outstanding === 0) continue;
    y = ensureSpace(doc, y, 44);
    y = drawSectionHeading(
      doc,
      `${section.label} — ${section.outstanding} outstanding`,
      y,
    );

    const shown = section.rows.slice(0, ROWS_PER_DUTY);
    autoTable(doc, {
      ...TABLE_STYLES,
      startY: y,
      head: [[
        'Operation date', 'Was due', 'Case', 'Unit',
        section.attributable ? 'Responsible' : 'Responsible (team)',
      ]],
      body: shown.map((r) => [
        // The OPERATION first. A reader asked about Tuesday's list wants
        // Tuesday's cases; the evening the work fell due is the second
        // column, not the only one.
        dayOf(r.caseDay),
        dayOf(r.dutyDay ?? r.dueAt),
        r.label,
        r.unit ?? 'Not recorded',
        r.attribution === 'NAMED'
          ? (r.personName ?? '')
          : r.attribution === 'UNASSIGNED'
            ? 'No reviewer was assigned'
            : section.owner,
      ]),
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 4;

    if (section.rows.length > shown.length) {
      y = ensureSpace(doc, y, 14);
      doc.setFont('times', 'italic');
      doc.setFontSize(8.5);
      doc.setTextColor(...INK.muted);
      doc.text(
        `and ${section.rows.length - shown.length} more, on the Outstanding Duties screen.`,
        PAGE.margin, y,
      );
      y += 6;
    }
  }

  // ── The two notes that keep it honest ────────────────────────────────
  y = ensureSpace(doc, y, 46);
  y = drawSectionHeading(doc, 'How to read this', y);
  y = drawNoticeBox(doc, 'Why some entries name no one', [ATTRIBUTION_NOTE], y);
  y += 2;
  drawNoticeBox(doc, 'This report is not signed', [UNSIGNED_NOTE], y);

  drawFooters(doc, {
    // Deliberately no author. The footer carries the period so a printed page
    // that has left its covering note still says what it covers.
    reference: `Outstanding duties — ${period}`,
  });

  return doc.output('blob');
}

export function escalationPdfFilename(report: EscalationReport): string {
  return `outstanding-duties-${report.from}-to-${report.to}.pdf`;
}
