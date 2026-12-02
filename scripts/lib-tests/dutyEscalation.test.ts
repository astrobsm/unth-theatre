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
  dutyDay: '2026-11-20',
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
    expect(send()).toContain("'CHIEF_MEDICAL_DIRECTOR', 'CMAC', 'DC_MAC'");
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
    expect(send()).toContain('totalOutstanding === 0');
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
  });
});
