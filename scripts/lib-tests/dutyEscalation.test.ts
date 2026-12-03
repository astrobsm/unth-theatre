import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from 'vitest';

import {
  ESCALATION_DUTIES,
  canNameIndividual,
  outstandingRows,
  buildEscalationReport,
  headline,
  rangeLabel,
  ATTRIBUTION_NOTE,
  UNSIGNED_NOTE,
} from '../../src/lib/dutyEscalation/report';
import {
  ESCALATION_RECIPIENT_ROLES, ESCALATION_ROLES, MAX_RANGE_DAYS, rangeDays,
} from '../../src/lib/dutyEscalation/access';
import {
  buildCaseReadiness, caseHeadline, toRow, watDayOf, dayBefore,
  type CaseReadinessInput,
} from '../../src/lib/dutyEscalation/byCase';
import { MODULES } from '../../src/lib/modules';
import type { DutyEvent } from '../../src/lib/dutyPerformance/types';

/**
 * Outstanding duties, for the CMAC and the CMD.
 *
 * Two things in this report can harm somebody, and both are tested here
 * rather than read: WHO it names, and WHO it does not say produced it.
 *
 * A name printed against work the person was never given, on a document that
 * reaches the Chief Medical Director, cannot be un-forwarded. Nor can the name
 * of the member of staff who compiled it — which is why it has no author line
 * and why nothing may grow one.
 */

const ROOT = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const codeOf = (rel: string) =>
  read(rel)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[\t ]*\/\/.*$/gm, '');

const ev = (over: Partial<DutyEvent> = {}): DutyEvent => ({
  id: 'e1',
  personId: null,
  personName: null,
  unit: 'GS Unit I',
  label: 'A Patient · 123456 — Right hemicolectomy',
  dueAt: '2026-11-20T17:00:00.000Z',
  doneAt: null,
  // The evening the work fell due, and the day of the operation. For a review
  // or a pack these are DIFFERENT, and conflating them is what made the screen
  // answer a request for one day with another day's dates.
  dutyDay: '2026-11-20',
  caseDay: '2026-11-21',
  ...over,
});

describe('the three duties it covers', () => {
  it('is the review and the two packs, in that order', () => {
    expect(ESCALATION_DUTIES).toEqual([
      'PREOP_REVIEW', 'PHARMACY_PACKING', 'CONSUMABLE_PACKING',
    ]);
  });
});

describe('who may be named for work that was never done', () => {
  it('the review can name one, because the reviewer is assigned beforehand', () => {
    expect(canNameIndividual('PREOP_REVIEW')).toBe(true);
  });

  it('neither pack can, because an unpacked item has no packer', () => {
    // packedById is null precisely BECAUSE the work was never done, and this
    // hospital publishes no roster of who held the counter.
    expect(canNameIndividual('PHARMACY_PACKING')).toBe(false);
    expect(canNameIndividual('CONSUMABLE_PACKING')).toBe(false);
  });

  it('names the assigned reviewer on an unreviewed case', () => {
    const [row] = outstandingRows('PREOP_REVIEW', [ev({ personName: 'Dr Ike Chiazoka' })]);
    expect(row.attribution).toBe('NAMED');
    expect(row.personName).toBe('Dr Ike Chiazoka');
  });

  it('says so plainly when no reviewer was assigned', () => {
    // Distinct from "the duty cannot attribute". A review nobody was given is
    // a different failure from a pack nobody can be given.
    const [row] = outstandingRows('PREOP_REVIEW', [ev({ personName: null })]);
    expect(row.attribution).toBe('UNASSIGNED');
    expect(row.personName).toBeNull();
  });

  it('NEVER carries a name onto an unpacked row, even when the event has one', () => {
    // The whole safety of the document. A packer's name means "this person
    // packed it"; on an UNPACKED row it could only mislead a reader who is
    // deciding whether somebody is at fault.
    const [row] = outstandingRows('PHARMACY_PACKING', [ev({ personName: 'Pharm. Someone' })]);
    expect(row.attribution).toBe('TEAM');
    expect(row.personName).toBeNull();
  });
});

describe('what counts as outstanding', () => {
  it('is work that was never done, and only that', () => {
    const rows = outstandingRows('PREOP_REVIEW', [
      ev({ id: 'a', doneAt: null }),
      ev({ id: 'b', doneAt: '2026-11-20T16:00:00.000Z' }),
    ]);
    expect(rows).toHaveLength(1);
  });

  it('counts late-but-done as done, because it was done', () => {
    const rows = outstandingRows('PHARMACY_PACKING', [
      ev({ doneAt: '2026-11-21T09:00:00.000Z', dueAt: '2026-11-20T17:00:00.000Z' }),
    ]);
    expect(rows).toEqual([]);
  });
});

describe('the report as a whole', () => {
  const report = () => buildEscalationReport('2026-11-01', '2026-11-30', {
    PREOP_REVIEW: [
      ev({ id: 'r1', personName: 'Dr A' }),
      ev({ id: 'r2', personName: 'Dr A' }),
      ev({ id: 'r3', personName: 'Dr B', unit: 'Ortho Unit I' }),
      ev({ id: 'r4', doneAt: '2026-11-10T10:00:00.000Z' }),
    ],
    PHARMACY_PACKING: [ev({ id: 'p1', personName: 'Pharm. X' })],
    CONSUMABLE_PACKING: [],
  });

  it('counts what fell due and what was never done', () => {
    const r = report();
    expect(r.totalDue).toBe(5);
    expect(r.totalOutstanding).toBe(4);
  });

  it('tallies by unit, biggest first', () => {
    const r = report();
    expect(r.byUnit[0]).toEqual({ unit: 'GS Unit I', outstanding: 3 });
    expect(r.byUnit.find((u) => u.unit === 'Ortho Unit I')!.outstanding).toBe(1);
  });

  it('tallies named people only, never the team-attributed ones', () => {
    const r = report();
    expect(r.byPerson).toEqual([
      { name: 'Dr A', outstanding: 2 },
      { name: 'Dr B', outstanding: 1 },
    ]);
    // The pharmacy row had a name on the event and must not appear.
    expect(r.byPerson.some((p) => p.name === 'Pharm. X')).toBe(false);
  });

  it('keeps every section, including the ones with nothing outstanding', () => {
    // A duty that was fully done is evidence, not absence. Dropping it would
    // let a reader assume it was never measured.
    expect(report().sections).toHaveLength(3);
  });

  it('leads with the largest gap, in the terms the argument is made in', () => {
    const h = headline(report());
    expect(h).toContain('4 of 5');
    expect(h.toLowerCase()).toContain('pre-operative anaesthetic review');
  });

  it('says so when there is nothing to report', () => {
    const empty = buildEscalationReport('2026-11-01', '2026-11-30', {});
    expect(headline(empty)).toContain('Nothing outstanding');
    expect(empty.totalOutstanding).toBe(0);
  });
});

describe('the operation date and the day the work fell due are different', () => {
  it('carries both onto the row', () => {
    // Reported on 2 December: a theatre asked for one day's outstanding work
    // and was shown the previous day's dates, which reads as a broken filter.
    // The period selects by OPERATION date; a review is due the evening
    // before, so the duty day is usually the day before the case.
    const [row] = outstandingRows('PREOP_REVIEW', [ev({ personName: 'Dr A' })]);
    expect(row.caseDay).toBe('2026-11-21');
    expect(row.dutyDay).toBe('2026-11-20');
  });

  it('shows the operation date first on the screen and in the document', () => {
    const page = codeOf('src/app/dashboard/duty-escalation/page.tsx');
    expect(page).toContain('Operation date');
    expect(page).toContain('r.caseDay');
    const pdf = codeOf('src/lib/dutyEscalation/pdf.ts');
    expect(pdf).toContain("'Operation date'");
    expect(pdf).toContain('dayOf(r.caseDay)');
  });

  it('says on the screen which date the period filters on', () => {
    expect(read('src/app/dashboard/duty-escalation/page.tsx'))
      .toContain('By the date of the OPERATION');
  });

  it('the collectors fill it in for all three duties', () => {
    // Checked per collector rather than by counting `caseDay:` in the file.
    // The count was a proxy for "none of the three was forgotten", and it
    // broke the moment an unrelated duty set caseDay too — reporting a
    // regression where there was none while still not telling us WHICH
    // collector was missing it. Naming them does both jobs.
    const collect = codeOf('src/lib/dutyPerformance/collect.ts');
    const bodyOf = (fn: string): string => {
      const at = collect.indexOf(`async function ${fn}(`);
      expect(at, fn).toBeGreaterThan(-1);
      const next = collect.indexOf('async function ', at + 1);
      return collect.slice(at, next === -1 ? undefined : next);
    };
    for (const fn of ['collectPreopReview', 'collectPacking', 'collectPrescriptionPacking']) {
      expect(bodyOf(fn), fn).toContain('caseDay:');
    }
  });
});

describe('the report cannot be confused with the last one', () => {
  it('clears the previous results before fetching, not after', () => {
    // The old table used to sit on screen through the new request, so one
    // period's cases appeared under another period's dates. That is how this
    // report came to be doubted on 2 December.
    const page = codeOf('src/app/dashboard/duty-escalation/page.tsx');
    const cleared = page.indexOf('setReport(null)');
    const fetched = page.indexOf('await fetch(`/api/duty-escalation');
    expect(cleared).toBeGreaterThan(-1);
    expect(fetched).toBeGreaterThan(cleared);
  });

  it('echoes the operation days it actually returned', () => {
    const route = codeOf('src/app/api/duty-escalation/route.ts');
    expect(route).toContain('caseDays');
    expect(route).toContain('asked: { from, to }');
    expect(codeOf('src/app/dashboard/duty-escalation/page.tsx'))
      .toContain('Operation dates in this report');
  });
});

describe('a one-day window holds exactly that day', () => {
  // Proved by arithmetic rather than asserted. The window for a single WAT day
  // maps, after the UTC+1 shift, onto exactly one calendar date -- so a row
  // bearing any other operation date cannot have come from that query.
  const watDayStart = (iso: string) => {
    const [y, m, d] = iso.split('-').map((n) => parseInt(n, 10));
    return new Date(Date.UTC(y, (m || 1) - 1, d || 1, 0, 0, 0) - 60 * 60_000);
  };
  const caseDayOf = (at: Date) =>
    new Date(at.getTime() + 60 * 60_000).toISOString().slice(0, 10);

  it('every instant inside a 2 December window reads as 2 December', () => {
    const start = watDayStart('2026-12-02');
    const end = new Date(watDayStart('2026-12-02').getTime() + 24 * 3_600_000);
    for (const at of [start, new Date(start.getTime() + 3_600_000),
      new Date(end.getTime() - 1)]) {
      expect(caseDayOf(at), at.toISOString()).toBe('2026-12-02');
    }
  });

  it('a 1 December case is outside it', () => {
    const start = watDayStart('2026-12-02');
    for (const at of [new Date('2026-12-01T00:00:00Z'), new Date('2026-11-30T23:00:00Z')]) {
      expect(at.getTime() < start.getTime(), at.toISOString()).toBe(true);
      expect(caseDayOf(at)).toBe('2026-12-01');
    }
  });
});

describe('it opens on the question it is actually asked', () => {
  const page = () => codeOf('src/app/dashboard/duty-escalation/page.tsx');

  it("opens on TODAY'S list, not on a month", () => {
    // "The cases booked for today that were not reviewed yesterday, as is the
    // rule." Opening on a month meant the first thing anybody saw was a month
    // of other dates, and the screen read as broken.
    expect(page()).toContain("useState(params.get('from') || watToday())");
  });

  it('offers today, tomorrow and the week without typing a date', () => {
    const p = page();
    for (const label of ["'Today'", "'Tomorrow'", "'This week'", "'Last 30 days'"]) {
      expect(p, label).toContain(label);
    }
  });

  it('states the rule the reviews are judged against', () => {
    // 9pm WAT the evening before, per reviewDeadline in
    // lib/anaesthesia/reviewWatch.ts. A report that does not say the rule
    // invites an argument about the rule instead of about the cases.
    expect(page()).toContain('9pm the evening before');
  });

  it('the stated rule matches the one the watch enforces', () => {
    const watch = read('src/lib/anaesthesia/reviewWatch.ts');
    expect(watch).toContain('9pm WAT the evening before');
  });
});

const aCase = (over: Partial<CaseReadinessInput> = {}): CaseReadinessInput => ({
  id: 'c1',
  scheduledDate: '2026-12-02T00:00:00.000Z',
  scheduledTime: '09:00',
  procedureName: 'Right hemicolectomy',
  unit: 'GS Unit II',
  patientName: 'A Patient',
  folderNumber: '123456',
  surgeonName: 'Dr Eze',
  consultantNames: ['Prof Okafor'],
  seniorRegistrarNames: ['Dr Nwankwo'],
  reviewed: false,
  expectedReviewerName: 'Dr Ezugwu',
  reviewedByName: null,
  drugsTotal: 6,
  drugsUnpacked: 6,
  consumablesTotal: 33,
  consumablesUnpacked: 33,
  ...over,
});

describe('one row per case, not one row per glove', () => {
  it('counts the lines instead of listing them', () => {
    // A single day came out as 470 consumable rows and 88 drug rows, and the
    // question disappeared into them.
    const r = buildCaseReadiness('2026-12-02', '2026-12-02', [aCase()]);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].drugsUnpacked).toBe(6);
    expect(r.rows[0].consumablesUnpacked).toBe(33);
  });

  it('names the consultant and the senior registrar on every case', () => {
    const r = buildCaseReadiness('2026-12-02', '2026-12-02', [aCase()]);
    expect(r.rows[0].consultantNames).toEqual(['Prof Okafor']);
    expect(r.rows[0].seniorRegistrarNames).toEqual(['Dr Nwankwo']);
  });

  it('shows only the cases short of something', () => {
    // A list of everything in order is a longer document nobody finishes.
    const ready = aCase({
      id: 'c2', reviewed: true, drugsUnpacked: 0, consumablesUnpacked: 0,
    });
    const r = buildCaseReadiness('2026-12-02', '2026-12-02', [aCase(), ready]);
    expect(r.casesInPeriod).toBe(2);
    expect(r.casesOutstanding).toBe(1);
    expect(r.rows.map((x) => x.id)).toEqual(['c1']);
  });

  it('says which of the three is missing', () => {
    expect(toRow(aCase()).gaps).toEqual(['REVIEW', 'DRUGS', 'CONSUMABLES']);
    expect(toRow(aCase({ reviewed: true, drugsUnpacked: 0 })).gaps).toEqual(['CONSUMABLES']);
  });

  it('derives the operation day and the day it was all due', () => {
    const row = toRow(aCase());
    expect(row.caseDay).toBe('2026-12-02');
    expect(row.dueDay).toBe('2026-12-01');
  });

  it('tallies unreviewed cases by the anaesthetist who owed them', () => {
    const r = buildCaseReadiness('2026-12-02', '2026-12-02', [
      aCase({ id: 'a' }), aCase({ id: 'b' }),
      aCase({ id: 'c', expectedReviewerName: 'Dr Other' }),
    ]);
    expect(r.byReviewer).toEqual([
      { name: 'Dr Ezugwu', cases: 2 },
      { name: 'Dr Other', cases: 1 },
    ]);
  });

  it('never invents a reviewer for a case nobody was assigned', () => {
    const r = buildCaseReadiness('2026-12-02', '2026-12-02', [
      aCase({ expectedReviewerName: null }),
    ]);
    expect(r.byReviewer).toEqual([]);
    expect(r.rows[0].expectedReviewerName).toBeNull();
  });

  it('leads with the count of cases, not the count of items', () => {
    const r = buildCaseReadiness('2026-12-02', '2026-12-02', [aCase()]);
    expect(caseHeadline(r)).toContain('1 of 1 booked case');
    expect(caseHeadline(r)).toContain('never reviewed');
  });

  it('says so plainly when the list is clean', () => {
    const r = buildCaseReadiness('2026-12-02', '2026-12-02', [
      aCase({ reviewed: true, drugsUnpacked: 0, consumablesUnpacked: 0 }),
    ]);
    expect(caseHeadline(r)).toContain('are reviewed and packed');
  });
});

describe('one date, from the surgery itself', () => {
  it('reads the operation day in WAT', () => {
    // The duty collectors each filter on their own copy of the date, and one
    // day's report came back carrying two different operation days. This
    // reads Surgery.scheduledDate and nothing else.
    expect(watDayOf('2026-12-02T00:00:00.000Z')).toBe('2026-12-02');
    expect(watDayOf('2026-12-01T23:00:00.000Z')).toBe('2026-12-02');
  });

  it('the due day is the day before, every time', () => {
    expect(dayBefore('2026-12-02')).toBe('2026-12-01');
    expect(dayBefore('2026-01-01')).toBe('2025-12-31');
    expect(dayBefore('2026-03-01')).toBe('2026-02-28');
  });

  it('the collector filters on the surgery, not a copy of its date', () => {
    const lib = codeOf('src/lib/dutyEscalation/collectCases.server.ts');
    expect(lib).toContain('prisma.surgery.findMany');
    expect(lib).toContain('scheduledDate: { gte: start, lt: end }');
    // Cancelled cases need nothing.
    expect(lib).toContain("status: { not: 'CANCELLED' }");
  });

  it('counts the lines in the database rather than loading them', () => {
    const lib = codeOf('src/lib/dutyEscalation/collectCases.server.ts');
    expect(lib).toContain('groupBy');
    expect(lib).toContain('packedAt: null');
    expect(lib).toContain('removedAt: null');
  });
});

describe('the item-by-item lists are kept, but not first', () => {
  it('hides them behind a disclosure', () => {
    const page = codeOf('src/app/dashboard/duty-escalation/page.tsx');
    expect(page).toContain('showLines');
    expect(page).toContain('Show the item-by-item lists');
  });

  it('shows the case table without one', () => {
    const page = codeOf('src/app/dashboard/duty-escalation/page.tsx');
    expect(page).toContain('Cases not ready');
    expect(page).toContain('Senior registrar');
    expect(page).toContain('Consultant');
  });
});

describe('the review is the subject, and the PDF is the deliverable', () => {
  const pdf = () => codeOf('src/lib/dutyEscalation/reviewPdf.ts');
  const page = () => codeOf('src/app/dashboard/duty-escalation/page.tsx');

  it('the document is about cases not reviewed', () => {
    expect(pdf()).toContain("documentTitle: 'CASES NOT REVIEWED BEFORE SURGERY'");
  });

  it('names the consultant and the senior registrar on every line', () => {
    const src = pdf();
    expect(src).toContain("'Consultant'");
    expect(src).toContain("'Senior registrar'");
    expect(src).toContain('r.consultantNames');
    expect(src).toContain('r.seniorRegistrarNames');
  });

  it('says why a missing review is different from a missing pack', () => {
    // A list of names with no argument attached is read as a complaint.
    expect(read('src/lib/dutyEscalation/reviewPdf.ts'))
      .toContain('cannot be put right on the morning of surgery');
  });

  it('leaves the packs out unless they are asked for', () => {
    expect(pdf()).toContain('options.includePacking');
  });

  it('still carries no author line, and nothing may add one', () => {
    expect(pdf()).not.toContain('preparedBy');
    expect(pdf()).toContain('UNSIGNED_NOTE');
  });

  it('is the primary button on the screen', () => {
    const p = page();
    expect(p).toContain('Export the review chase (PDF)');
    expect(p).toContain('exportPdf(false)');
    expect(p).toContain('exportPdf(true)');
  });

  it('builds from the case table, not the line items', () => {
    expect(page()).toContain("import('@/lib/dutyEscalation/reviewPdf')");
    expect(page()).toContain('buildReviewChasePdf(cases');
  });
});

describe('the notice to the CMD leads with the review', () => {
  const send = () => read('src/app/api/duty-escalation/send/route.ts');

  it('opens on the unreviewed count, not the largest raw number', () => {
    // "470 outstanding" to a Chief Medical Director is 470 gloves, not 470
    // operations.
    expect(send()).toContain('had no `');
    expect(send()).toContain('pre-operative anaesthetic review by the time it was due');
  });

  it('counts the packs as CASES', () => {
    const src = send();
    expect(src).toContain('cases.drugsNotPacked');
    expect(src).toContain('cases.consumablesNotPacked');
  });

  it('warns that a count is not a verdict', () => {
    expect(send()).toContain('A count is not a verdict');
  });

  it('is titled for the duty it chases', () => {
    expect(send()).toContain('Cases not reviewed before surgery');
  });

  it('sends nothing when every case is ready', () => {
    expect(send()).toContain('cases.casesOutstanding === 0');
  });
});

describe('exporting a day’s unreviewed cases from the reviews screen', () => {
  const route = () => codeOf('src/app/api/preop-reviews/not-reviewed/route.ts');
  const page = () => codeOf('src/app/dashboard/preop-reviews/page.tsx');
  const pdf = () => codeOf('src/lib/dutyEscalation/reviewPdf.ts');

  it('answers for one selected date', () => {
    expect(route()).toContain("searchParams.get('date')");
    expect(route()).toContain('collectCaseReadiness(date, date)');
  });

  it('reads the same records as the escalation report', () => {
    // The two screens disagreed about which cases were unreviewed when each
    // duty collector filtered on its own copy of the operation date.
    expect(route()).toContain('collectCaseReadiness');
    expect(route()).toContain('buildCaseReadiness');
  });

  it('returns only the cases nobody reviewed', () => {
    expect(route()).toContain('cases.rows.filter((r) => !r.reviewed)');
  });

  it('names the anaesthetists the roster had on each list', () => {
    // Asked for directly. A list of unreviewed cases with no team beside it
    // invites the reader to guess who should have done them.
    const r = route();
    expect(r).toContain('getAnaesthetistTeamsForDate');
    expect(r).toContain('selectTeam');
    expect(r).toContain('seniorRegistrar');
  });

  it('uses the shared roster resolver rather than its own', () => {
    // The booking form, the readiness board and the coverage screen all have
    // to agree about who is covering a specialty today.
    expect(route()).toContain("from '@/lib/anaesthetistTeam'");
    expect(route()).not.toContain('prisma.roster');
  });

  it('says where each name came from', () => {
    // On-call cover is not an assignment, and a reader who cannot tell them
    // apart will hold somebody to a list they were never given.
    const src = pdf();
    expect(src).toContain('on-call cover');
    expect(src).toContain('nobody rostered');
  });

  it('is not open to every role that can see the screen', () => {
    // Surgeons can read the reviews page; a one-click export naming which
    // anaesthetists did not review is a departmental matter.
    const r = read('src/app/api/preop-reviews/not-reviewed/route.ts');
    const roles = r.slice(r.indexOf('const EXPORT_ROLES'), r.indexOf('] as const'));
    expect(roles).toContain('ANAESTHETIST');
    expect(roles).toContain('HEAD_OF_ANAESTHESIA');
    expect(roles).not.toContain("'SURGEON'");
  });

  it('has a button on the reviews screen', () => {
    expect(page()).toContain('Export cases not reviewed (PDF)');
    expect(page()).toContain('exportNotReviewed');
  });

  it('says so rather than making an empty document', () => {
    expect(page()).toContain('has been reviewed');
    expect(page()).toContain('nothing to export');
  });

  it('builds the same document as the escalation screen', () => {
    expect(page()).toContain("import('@/lib/dutyEscalation/reviewPdf')");
  });
});

describe('the period, as a person would write it', () => {
  it('collapses a single month', () => {
    expect(rangeLabel('2026-11-01', '2026-11-30')).toBe('1 – 30 November 2026');
  });

  it('spans two months in one year', () => {
    expect(rangeLabel('2026-10-28', '2026-11-03')).toBe('28 October – 3 November 2026');
  });

  it('spans two years', () => {
    expect(rangeLabel('2026-12-28', '2027-01-03'))
      .toBe('28 December 2026 – 3 January 2027');
  });

  it('says one day once', () => {
    expect(rangeLabel('2026-11-05', '2026-11-05')).toBe('5 November 2026');
  });
});

describe('the two notes that keep the document honest', () => {
  it('explains why some entries name nobody', () => {
    expect(ATTRIBUTION_NOTE).toContain('never packed has no packer');
    expect(ATTRIBUTION_NOTE).toContain('department');
  });

  it('says the report has no author', () => {
    expect(UNSIGNED_NOTE).toContain('does not identify');
  });

  it('says the figures can be reproduced, so it stands without one', () => {
    expect(UNSIGNED_NOTE).toContain('reproduced');
  });
});

describe('the document carries no author, and nothing may add one', () => {
  const pdf = () => codeOf('src/lib/dutyEscalation/pdf.ts');

  it('has no preparedBy, unlike the duty performance PDF', () => {
    // buildDutyPerformancePdf takes one and prints it under the title. This
    // one must never grow the option.
    expect(pdf()).not.toContain('preparedBy');
  });

  it('prints both notes, whether or not a team row appears', () => {
    // A reader who meets names in one table and none in the next will
    // otherwise draw the wrong conclusion about the second.
    expect(pdf()).toContain('ATTRIBUTION_NOTE');
    expect(pdf()).toContain('UNSIGNED_NOTE');
  });

  it('shows the owing team where it cannot name a person', () => {
    expect(pdf()).toContain('section.owner');
  });
});

describe('the notice to the two offices', () => {
  const send = () => codeOf('src/app/api/duty-escalation/send/route.ts');

  it('goes to the CMD and the CMAC', () => {
    // The list lives in the lib, because a route module may only export the
    // fields Next recognises -- see the guard at the end of this file.
    expect(ESCALATION_RECIPIENT_ROLES).toEqual(['CHIEF_MEDICAL_DIRECTOR', 'CMAC', 'DC_MAC']);
    expect(send()).toContain('ESCALATION_RECIPIENT_ROLES');
  });

  it('does not put the sender in the message', () => {
    const body = send();
    const notice = body.slice(body.indexOf('const lines ='), body.indexOf('let sent = 0'));
    expect(notice).not.toContain('session');
    expect(notice).not.toContain('user.name');
  });

  it('sends nothing when nothing is outstanding', () => {
    // A notice saying all is well is the one that teaches both offices to
    // stop opening them.
    // Counted in CASES now, not in line items.
    expect(send()).toContain('cases.casesOutstanding === 0');
  });

  it('audits the action, which is why "unsigned" is the honest word', () => {
    const body = send();
    expect(body).toContain('auditLog.create');
    expect(read('src/app/api/duty-escalation/send/route.ts'))
      .toContain('unsigned, not untraceable');
  });

  it('refuses rather than silently doing nothing when no office exists', () => {
    expect(send()).toContain('recipients.length === 0');
  });
});

describe('who may produce it', () => {
  it('is registered as a module', () => {
    const m = MODULES.find((x) => x.id === 'duty-escalation');
    expect(m).toBeDefined();
    expect(m!.paths).toContain('/dashboard/duty-escalation');
  });

  it('is not open to everybody', () => {
    // An unsigned report about named colleagues that anybody could generate
    // would be a weapon rather than a record.
    const m = MODULES.find((x) => x.id === 'duty-escalation')!;
    for (const r of ['SURGEON', 'ANAESTHETIST', 'SCRUB_NURSE', 'PHARMACIST', 'PORTER']) {
      expect(m.defaultRoles, r).not.toContain(r);
    }
  });

  it('reaches theatre management, the heads, and the two offices', () => {
    const m = MODULES.find((x) => x.id === 'duty-escalation')!;
    for (const r of ['THEATRE_MANAGER', 'THEATRE_CHAIRMAN', 'HEAD_OF_SURGERY',
      'HEAD_OF_ANAESTHESIA', 'CHIEF_MEDICAL_DIRECTOR', 'CMAC']) {
      expect(m.defaultRoles, r).toContain(r);
    }
  });

  it('appears in the sidebar as well as the module list', () => {
    // The two carry separate copies of every label; an entry in one and not
    // the other is a screen nobody can find.
    expect(read('src/app/dashboard/layout.tsx')).toContain("href: '/dashboard/duty-escalation'");
  });

  it('has a real page behind the path', () => {
    expect(read('src/app/dashboard/duty-escalation/page.tsx')).toContain('export default');
  });
});

describe('it reads the same records as the duty board', () => {
  it('collects through the shared engine rather than its own queries', () => {
    // A second query here would be a second opinion about what "outstanding"
    // means, and the two would diverge the moment somebody quoted one back.
    const route = codeOf('src/app/api/duty-escalation/route.ts');
    expect(route).toContain('collectDutyEvents');
    expect(route).not.toContain('prisma.');
  });

  it('caps the range rather than quietly truncating it', () => {
    const route = codeOf('src/app/api/duty-escalation/route.ts');
    expect(route).toContain('MAX_RANGE_DAYS');
    expect(read('src/app/api/duty-escalation/route.ts')).toContain('capped at');
    // Half a year, inclusive, and the arithmetic counts both ends.
    expect(MAX_RANGE_DAYS).toBe(185);
    expect(rangeDays('2026-11-01', '2026-11-01')).toBe(1);
    expect(rangeDays('2026-11-01', '2026-11-30')).toBe(30);
  });

  it('both routes gate on the same role list', () => {
    expect(ESCALATION_ROLES).toContain('THEATRE_MANAGER');
    expect(ESCALATION_ROLES).not.toContain('SURGEON');
    for (const f of ['src/app/api/duty-escalation/route.ts',
      'src/app/api/duty-escalation/send/route.ts']) {
      expect(codeOf(f), f).toContain('ESCALATION_ROLES');
    }
  });
});

/**
 * A ROUTE MODULE MAY ONLY EXPORT WHAT NEXT RECOGNISES.
 *
 * Exporting a shared constant from a route fails `next build` with
 * "is not a valid Route export field" — and fails nothing else. tsc --noEmit
 * accepts it, every test passes, and the first thing that notices is the
 * theatre server, after the commit is already pushed.
 *
 * It happened to this module: ESCALATION_ROLES was exported from the report
 * route so the send route could import it. The build caught it; the previous
 * build kept serving, which is the only reason it cost a deploy rather than a
 * list.
 *
 * So this walks EVERY route in the application, not just this one.
 */
describe('no route exports anything Next will refuse', () => {
  const ALLOWED = new Set([
    'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS',
    'dynamic', 'dynamicParams', 'revalidate', 'fetchCache', 'runtime',
    'preferredRegion', 'maxDuration', 'generateStaticParams', 'metadata',
    'generateMetadata', 'config', 'default',
  ]);

  const walk = (dir: string): string[] => {
    const { readdirSync } = require('fs') as typeof import('fs');
    return readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory()
      ? walk(join(dir, d.name))
      : (d.name === 'route.ts' || d.name === 'route.tsx' ? [join(dir, d.name)] : [])));
  };

  it('finds the routes at all', () => {
    expect(walk(join(ROOT, 'src/app/api')).length).toBeGreaterThan(50);
  });

  it('exports only fields Next accepts', () => {
    const offenders: string[] = [];
    for (const file of walk(join(ROOT, 'src/app/api'))) {
      const src = readFileSync(file, 'utf8');
      const rel = file.slice(ROOT.length + 1).replace(/\\/g, '/');
      for (const m of src.matchAll(
        /^export\s+(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z0-9_$]+)/gm,
      )) {
        if (!ALLOWED.has(m[1])) offenders.push(`${rel} exports ${m[1]}`);
      }
      // `export type` and `export interface` are erased before the build sees
      // them, and `export { x }` re-exports are rare enough to name here if
      // they ever appear.
      for (const m of src.matchAll(/^export\s*\{([^}]*)\}/gm)) {
        for (const name of m[1].split(',').map((x) => x.trim().split(/\s+as\s+/).pop()!.trim())) {
          if (name && !ALLOWED.has(name)) offenders.push(`${rel} re-exports ${name}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
