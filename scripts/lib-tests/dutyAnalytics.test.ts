import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from 'vitest';

import {
  buildCombinedAnalytics, combinedHeadline, recommend, toLine, isAttributable,
  UNATTRIBUTABLE_DUTIES, POOR_COMPLETION, GOOD_COMPLETION,
} from '../../src/lib/dutyAnalytics/combined';
import { rangeDays, watWindow, analyticsWindow, MAX_ANALYTICS_DAYS, ANALYTICS_ROLES }
  from '../../src/lib/dutyAnalytics/access';
import { DUTY_KEYS, type DutyKey, type DutyReport } from '../../src/lib/dutyPerformance/types';

/**
 * Every duty, one period, with a denominator and a recommendation.
 *
 * Two things here can mislead a reader into acting on the wrong person, and
 * both are tested rather than read: whether a duty's undone work names
 * anybody at all, and whether a recommendation says "check the recording"
 * before it says "chase the department".
 */

const ROOT = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const codeOf = (rel: string) =>
  read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[\t ]*\/\/.*$/gm, '');

const report = (duty: DutyKey, over: Partial<DutyReport> = {}): DutyReport => ({
  duty,
  from: '2026-11-01',
  to: '2026-11-30',
  total: 20,
  done: 18,
  outstanding: 2,
  late: 1,
  onTime: 17,
  completionRate: 0.9,
  punctualityRate: 17 / 18,
  people: [],
  unranked: [],
  units: [],
  commendable: [],
  chaseable: [],
  cases: [],
  ...over,
} as DutyReport);

describe('which duties can name an individual', () => {
  it('the packs and the emergency acknowledgement cannot', () => {
    // An item nobody packed has no packer; an alert nobody answered has no
    // row. Ranking people on those would invent a denominator.
    for (const d of UNATTRIBUTABLE_DUTIES) expect(isAttributable(d), d).toBe(false);
  });

  it('the review and the theatre duties can', () => {
    for (const d of ['PREOP_REVIEW', 'PACU_ADMISSION', 'PATIENT_RECEPTION'] as DutyKey[]) {
      expect(isAttributable(d), d).toBe(true);
    }
  });

  it('is a stated list, not inferred from the rows', () => {
    // A duty with one attributable row and forty unattributable ones would
    // otherwise read as attributable.
    expect(codeOf('src/lib/dutyAnalytics/combined.ts'))
      .toContain('UNATTRIBUTABLE_DUTIES.indexOf(duty) === -1');
  });
});

describe('recommendations are derived, not written', () => {
  it('says check the recording when a duty shows nothing done at all', () => {
    // The most important rule. A step that is done and never recorded is
    // indistinguishable here from one that never happened, and it is the
    // commoner of the two. 470 of 470 unpacked was exactly this shape.
    const lines = [toLine(report('CONSUMABLE_PACKING', {
      total: 470, done: 0, outstanding: 470, late: 0, onTime: 0, completionRate: 0,
    }))];
    const recs = recommend(lines, 17);
    const first = recs.find((r) => r.duty === 'CONSUMABLE_PACKING');
    expect(first).toBeDefined();
    expect(first!.action).toContain('confirm the screen');
    expect(first!.finding).toContain('not one of 470');
  });

  it('puts the review first because it stops a case', () => {
    const lines = [
      toLine(report('PREOP_REVIEW', { total: 8, done: 1, outstanding: 7, completionRate: 1 / 8 })),
    ];
    const recs = recommend(lines, 8);
    expect(recs[0].duty).toBe('PREOP_REVIEW');
    expect(recs[0].action).toContain('cannot be done on the morning');
  });

  it('asks the unit heads before the individuals on an attributable duty', () => {
    const lines = [toLine(report('PACU_ADMISSION', {
      total: 30, done: 10, outstanding: 20, completionRate: 1 / 3,
      chaseable: [{ name: 'A Nurse', outstanding: 9 } as never],
    }))];
    const rec = recommend(lines, 30).find((r) => r.duty === 'PACU_ADMISSION');
    expect(rec!.action).toContain('rota or a workload problem');
  });

  it('names the department, never a person, on an unattributable duty', () => {
    const lines = [toLine(report('PHARMACY_PACKING', {
      total: 88, done: 20, outstanding: 68, completionRate: 20 / 88,
    }))];
    const rec = recommend(lines, 17).find((r) => r.duty === 'PHARMACY_PACKING');
    expect(rec!.action).toContain('as a department');
    expect(rec!.action).toContain('before asking who');
  });

  it('distinguishes late work from undone work', () => {
    const lines = [toLine(report('SURGERY_TIMING', {
      total: 40, done: 40, outstanding: 0, late: 30, onTime: 10,
      completionRate: 1, punctualityRate: 0.25,
    }))];
    const rec = recommend(lines, 40).find((r) => r.duty === 'SURGERY_TIMING');
    expect(rec!.kind).toBe('watch');
    expect(rec!.action).toContain('wrong hour');
  });

  it('says what is going right', () => {
    // A board that only ever arrives with complaints is a board people stop
    // reading.
    const lines = [toLine(report('PACU_DISCHARGE', {
      total: 40, done: 40, outstanding: 0, completionRate: 1, punctualityRate: 1,
    }))];
    const rec = recommend(lines, 40).find((r) => r.kind === 'commend');
    expect(rec).toBeDefined();
    expect(rec!.action).toContain('in writing');
  });

  it('calls out a period where nothing at all was recorded', () => {
    const recs = recommend([], 17);
    expect(recs[0].action).toContain('recording failure');
  });

  it('says nothing about a duty with no instances', () => {
    // Beside a duty that DID run: a duty with nothing due is silent, rather
    // than reported as a failure with a null rate.
    const lines = [
      toLine(report('EMERGENCY_ACK', {
        total: 0, done: 0, outstanding: 0, completionRate: null, punctualityRate: null,
      })),
      toLine(report('PACU_DISCHARGE', {
        total: 20, done: 19, outstanding: 1, completionRate: 0.95, punctualityRate: 1,
      })),
    ];
    expect(recommend(lines, 20).some((r) => r.duty === 'EMERGENCY_ACK')).toBe(false);
  });

  it('reports a whole period with nothing recorded, separately', () => {
    // 20 cases ran and not one duty logged an instance. That is a recording
    // failure, and saying so beats reporting twenty duties at nil.
    const silent = [toLine(report('EMERGENCY_ACK', {
      total: 0, done: 0, outstanding: 0, completionRate: null, punctualityRate: null,
    }))];
    const recs = recommend(silent, 20);
    expect(recs).toHaveLength(1);
    expect(recs[0].action).toContain('recording failure');
  });
});

describe('the denominator', () => {
  it('reports the cases that ran, separately from the duty totals', () => {
    const a = buildCombinedAnalytics({
      from: '2026-11-01', to: '2026-11-30',
      reports: [report('PREOP_REVIEW')],
      casesInPeriod: 17, theatresUsed: 5,
    });
    expect(a.casesInPeriod).toBe(17);
    expect(a.theatresUsed).toBe(5);
    expect(a.lines[0].due).toBe(20);
  });

  it('warns that duty totals are not case counts', () => {
    // One case raises many consumable lines and one drug list, so the duties
    // cannot be compared with each other by volume.
    expect(read('src/lib/dutyAnalytics/pdf.ts')).toContain('not the number of cases');
  });

  it('headlines the weakest duty, with the case count', () => {
    const a = buildCombinedAnalytics({
      from: '2026-11-01', to: '2026-11-30',
      reports: [
        report('PREOP_REVIEW', { completionRate: 0.2, outstanding: 16 }),
        report('PACU_DISCHARGE', { completionRate: 0.99, outstanding: 1 }),
      ],
      casesInPeriod: 17, theatresUsed: 5,
    });
    const h = combinedHeadline(a);
    expect(h).toContain('17 cases');
    expect(h.toLowerCase()).toContain('pre-operative anaesthetic review');
  });
});

describe('who to thank and who to chase', () => {
  it('rolls one person up across every duty they appear on', () => {
    const a = buildCombinedAnalytics({
      from: '2026-11-01', to: '2026-11-30',
      reports: [
        report('PREOP_REVIEW', { chaseable: [{ name: 'Dr A', outstanding: 5 } as never] }),
        report('PACU_ADMISSION', { chaseable: [{ name: 'Dr A', outstanding: 3 } as never] }),
        report('PATIENT_RECEPTION', { commendable: [{ name: 'Nurse B' } as never] }),
      ],
      casesInPeriod: 17, theatresUsed: 5,
    });
    expect(a.chases[0]).toEqual({
      name: 'Dr A',
      duties: ['Pre-operative anaesthetic review', 'Receiving a patient into recovery'],
      outstanding: 8,
    });
    expect(a.commendations[0].name).toBe('Nurse B');
  });

  it('warns that a name is a question, not a conclusion', () => {
    // One person against a whole unit's list is as likely to be somebody
    // covering it alone as somebody neglecting it.
    for (const f of ['src/lib/dutyAnalytics/pdf.ts',
      'src/components/research/DutyAnalyticsTab.tsx']) {
      expect(read(f), f).toContain('not a conclusion');
    }
  });
});

describe('the document', () => {
  const pdf = () => codeOf('src/lib/dutyAnalytics/pdf.ts');

  it('puts the findings before the names', () => {
    // A reader who meets the names first reads it as an accusation.
    const src = pdf();
    expect(src.indexOf('What the figures suggest'))
      .toBeLessThan(src.indexOf('To be spoken to'));
  });

  it('carries an author, unlike the unsigned escalation chase', () => {
    // A management report on the whole complex, not an unsigned notice about
    // one colleague's missed duty.
    expect(pdf()).toContain('preparedBy');
  });

  it('says where the recommendations came from', () => {
    expect(read('src/lib/dutyAnalytics/pdf.ts')).toContain('into a template');
  });
});

describe('the window and who may read it', () => {
  it('counts a range inclusively', () => {
    expect(rangeDays('2026-11-01', '2026-11-01')).toBe(1);
    expect(rangeDays('2026-11-01', '2026-11-30')).toBe(30);
  });

  it('uses the same WAT window as the duty collectors', () => {
    const w = watWindow('2026-12-02', '2026-12-02');
    expect(w.start.toISOString()).toBe('2026-12-01T23:00:00.000Z');
    expect(w.end.toISOString()).toBe('2026-12-02T23:00:00.000Z');
  });

  it('defaults to the last thirty days', () => {
    const { from, to, days } = analyticsWindow(null, null);
    expect(days).toBe(30);
    expect(from < to).toBe(true);
  });

  it('caps the range rather than timing out', () => {
    expect(MAX_ANALYTICS_DAYS).toBe(92);
    expect(read('src/app/api/theatre-analytics/duties/route.ts')).toContain('capped at');
  });

  it('is a management view, not open to every clinician', () => {
    const roles = ANALYTICS_ROLES as readonly string[];
    expect(roles).toContain('THEATRE_MANAGER');
    expect(roles).toContain('HEAD_OF_ANAESTHESIA');
    expect(roles).not.toContain('SURGEON');
    expect(roles).not.toContain('ANAESTHETIST');
  });

  it('runs every duty the engine knows', () => {
    const route = codeOf('src/app/api/theatre-analytics/duties/route.ts');
    expect(route).toContain('for (const duty of DUTY_KEYS)');
    expect(DUTY_KEYS.length).toBeGreaterThanOrEqual(10);
  });

  it('collects sequentially, not ten queries at once', () => {
    // Ten collectors at once against one pooled connection is how a report
    // nobody can load gets written.
    const route = codeOf('src/app/api/theatre-analytics/duties/route.ts');
    expect(route).toContain('await collectDutyEvents(duty, from, to)');
    expect(route).not.toContain('Promise.all(DUTY_KEYS');
  });

  it('keeps its shared constants out of the route module', () => {
    // A route may export only the fields Next recognises; an extra export
    // fails next build and nothing else.
    const route = read('src/app/api/theatre-analytics/duties/route.ts');
    const exported = Array.from(route.matchAll(/^export\s+(?:async\s+)?(?:const|function)\s+(\w+)/gm))
      .map((m) => m[1]);
    expect(exported.sort()).toEqual(['GET', 'dynamic']);
  });
});

describe('it is reachable from Research and Analytics', () => {
  it('has a tab', () => {
    const page = codeOf('src/app/dashboard/research/page.tsx');
    expect(page).toContain("setTab('duties')");
    expect(page).toContain('Duty Performance');
    expect(page).toContain('<DutyAnalyticsTab />');
  });

  it('clears the previous period before fetching', () => {
    expect(codeOf('src/components/research/DutyAnalyticsTab.tsx')).toContain('setA(null)');
  });
});
