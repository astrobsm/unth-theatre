// ============================================================
// The whole theatre's duty performance, as a document
// ------------------------------------------------------------
// ORDERED THE WAY IT SHOULD BE READ, not the way the data arrives:
//
//   1. the figures, every duty against the cases that ran
//   2. what to do about them, derived from those figures
//   3. who to thank
//   4. who to chase
//
// Recommendations come BEFORE the names on purpose. A reader who meets the
// names first reads the whole document as an accusation and argues with it;
// a reader who meets the finding first is being asked to act on a theatre
// rather than on a person.
//
// IT CARRIES AN AUTHOR, unlike the escalation chase. This is a management
// report on the whole complex, produced by somebody accountable for reading
// it — not an unsigned notice about a colleague's missed duty. Where it names
// individuals it does so in the chase list, which is a list of people to
// speak to, and the person who generated it should be known to whoever acts
// on it.
// ============================================================

import {
  newDocument, drawHeader, drawFooters, drawSectionHeading, drawNoticeBox,
  ensureSpace, getAutoTable, PAGE, INK,
} from '@/lib/institutionalPdf';
import { combinedHeadline, type CombinedAnalytics } from './combined';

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

const pct = (r: number | null): string => (r === null ? '—' : `${Math.round(r * 100)}%`);

const finalY = (doc: unknown): number =>
  (doc as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;

export interface DutyAnalyticsPdfOptions {
  /** Who produced it. Printed, unlike the escalation chase. */
  preparedBy?: string | null;
  periodLabel: string;
}

export async function buildDutyAnalyticsPdf(
  a: CombinedAnalytics,
  options: DutyAnalyticsPdfOptions,
): Promise<Blob> {
  const doc = await newDocument();
  const autoTable = await getAutoTable();

  let y = drawHeader(doc, {
    department: 'Theatre Complex',
    documentTitle: 'THEATRE DUTY PERFORMANCE',
    reference: options.periodLabel,
  });

  y = drawNoticeBox(doc, 'In summary', [combinedHeadline(a)], y);
  y += 2;

  // ── 1. The figures ───────────────────────────────────────────────────
  y = ensureSpace(doc, y, 44);
  y = drawSectionHeading(doc, 'Every duty, against the cases that ran', y);
  autoTable(doc, {
    ...TABLE_STYLES,
    startY: y,
    head: [['Duty', 'Owed by', 'Fell due', 'Done', 'Never done', 'Late', 'Completed', 'On time']],
    body: a.lines.map((l) => [
      l.label,
      l.owner,
      String(l.due),
      String(l.done),
      String(l.outstanding),
      String(l.late),
      pct(l.completionRate),
      pct(l.punctualityRate),
    ]),
  });
  y = finalY(doc) + 4;

  y = drawNoticeBox(doc, 'Reading the denominator', [
    `${a.casesInPeriod} case${a.casesInPeriod === 1 ? '' : 's'} ran in this period across `
    + `${a.theatresUsed} theatre${a.theatresUsed === 1 ? '' : 's'}. A duty's "fell due" count is `
    + 'not the number of cases: one case raises many consumable lines and one drug list, so the '
    + 'duties cannot be compared with each other by volume — only each against its own total.',
  ], y);
  y += 2;

  // ── 2. What to do ────────────────────────────────────────────────────
  if (a.recommendations.length) {
    y = ensureSpace(doc, y, 44);
    y = drawSectionHeading(doc, 'What the figures suggest', y);
    autoTable(doc, {
      ...TABLE_STYLES,
      startY: y,
      head: [['', 'Finding', 'Suggested action']],
      body: a.recommendations.map((r) => [
        r.kind === 'act' ? 'Act' : r.kind === 'commend' ? 'Commend' : 'Watch',
        r.finding,
        r.action,
      ]),
      columnStyles: { 0: { cellWidth: 16 }, 1: { cellWidth: 62 } },
    });
    y = finalY(doc) + 4;
    y = drawNoticeBox(doc, 'Where these come from', [
      'Each line above is produced from the figures by a rule in the application, not written '
      + 'into a template. Where a duty shows nothing done at all, the suggested action is to '
      + 'check the recording before the people: a step that is done and never recorded is '
      + 'indistinguishable in these numbers from one that never happened, and it is the '
      + 'commoner of the two.',
    ], y);
    y += 2;
  }

  // ── 3. Who to thank ──────────────────────────────────────────────────
  if (a.commendations.length) {
    y = ensureSpace(doc, y, 40);
    y = drawSectionHeading(doc, 'Worth a letter', y);
    autoTable(doc, {
      ...TABLE_STYLES,
      startY: y,
      head: [['Name', 'Duties']],
      body: a.commendations.map((c) => [c.name, c.duties.join('; ')]),
    });
    y = finalY(doc) + 6;
  }

  // ── 4. Who to chase ──────────────────────────────────────────────────
  if (a.chases.length) {
    y = ensureSpace(doc, y, 44);
    y = drawSectionHeading(doc, 'To be spoken to', y);
    autoTable(doc, {
      ...TABLE_STYLES,
      startY: y,
      head: [['Name', 'Duties', 'Never done']],
      body: a.chases.map((c) => [c.name, c.duties.join('; '), String(c.outstanding)]),
    });
    y = finalY(doc) + 4;
    y = drawNoticeBox(doc, 'Before using this list', [
      'These are people whose completion fell below the chase threshold ON DUTIES WHERE THE '
      + 'RECORD NAMES AN INDIVIDUAL, and only those with enough work to be ranked at all. '
      + 'A name here is a reason to ask a question, not a conclusion: one person against a '
      + 'whole unit’s list is as likely to be somebody covering it alone as somebody '
      + 'neglecting it, and the roster can tell you which while these figures cannot. '
      + 'Duties where undone work has no individual on record — the packs, the emergency '
      + 'acknowledgement — contribute nobody to this list by design.',
    ], y);
  }

  drawFooters(doc, {
    reference: `Theatre duty performance — ${options.periodLabel}`,
  });
  return doc.output('blob');
}

export function dutyAnalyticsFilename(a: CombinedAnalytics): string {
  return `theatre-duty-performance-${a.from}-to-${a.to}.pdf`;
}
