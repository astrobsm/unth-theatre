import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from 'vitest';

import {
  deadlinesInWindow, dueDay, weekPeriod, ROSTER_DUE_DAYS_BEFORE,
} from '../../src/lib/rosterChase/overdue';
import { DUTIES, DUTY_KEYS, type DutyKey } from '../../src/lib/dutyPerformance/types';
import { ROSTER_DEPARTMENTS, ROSTER_ADMIN_ROLES } from '../../src/lib/rosterDepartments';
import {
  isAttributable, UNATTRIBUTABLE_DUTIES, recommend, toLine,
} from '../../src/lib/dutyAnalytics/combined';
import type { DutyReport } from '../../src/lib/dutyPerformance/types';

/**
 * Roster submission as a duty on the performance engine.
 *
 * The arithmetic here is the part that was got wrong first time round: the
 * roster for a week is published the week BEFORE it, so the weeks a report
 * grades are not the weeks the report's window covers. A sign error there
 * returns an empty list, which reads on screen as "no rosters were due" —
 * indistinguishable from a department that is up to date.
 */

const ROOT = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const codeOf = (rel: string) =>
  read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[\t ]*\/\/.*$/gm, '');

describe('which weeks a window grades', () => {
  // A long way past every date used here, so nothing is filtered as not-yet-due
  // except where a test says so.
  const LATER = '2027-06-01';

  it('grades the deadlines inside the window, not the weeks it covers', () => {
    // Monday 2 November 2026 is a Monday. Its roster was due 26 October.
    // So a window over November grades the weeks STARTING in November and the
    // first week of December — the ones whose deadline fell in November.
    const got = deadlinesInWindow('2026-11-01', '2026-11-30', LATER);
    expect(got.length).toBeGreaterThan(0);
    for (const d of got) {
      expect(d.due >= '2026-11-01' && d.due <= '2026-11-30', d.due).toBe(true);
      // Every graded week begins AFTER the window it is graded in starts.
      expect(d.start > d.due).toBe(true);
    }
  });

  it('reaches the week a deadline at the very end of the window belongs to', () => {
    // The bug: walking from the window's own start stops short of this week
    // entirely and the list comes back empty.
    const got = deadlinesInWindow('2026-11-01', '2026-11-30', LATER);
    const lastDue = got[got.length - 1].due;
    expect(lastDue).toBe('2026-11-30');
    // 30 November 2026 is a Monday, so the week it buys starts 7 December.
    expect(got[got.length - 1].start).toBe('2026-12-07');
  });

  it('includes a week whose deadline falls on the first day of the window', () => {
    const got = deadlinesInWindow('2026-11-30', '2026-11-30', LATER);
    expect(got).toHaveLength(1);
    expect(got[0].due).toBe('2026-11-30');
  });

  it('does not count a week whose deadline has not passed', () => {
    // Asked on 20 November about November: the deadlines after the 20th are
    // not failures, they are not yet due.
    const got = deadlinesInWindow('2026-11-01', '2026-11-30', '2026-11-20');
    expect(got.length).toBeGreaterThan(0);
    for (const d of got) expect(d.due < '2026-11-20', d.due).toBe(true);
  });

  it('counts a week whose deadline passed today as due', () => {
    // The deadline is a whole day: asked ON the deadline, it has not passed.
    expect(deadlinesInWindow('2026-11-30', '2026-11-30', '2026-11-30')).toHaveLength(0);
    expect(deadlinesInWindow('2026-11-30', '2026-11-30', '2026-12-01')).toHaveLength(1);
  });

  it('gives one week per seven days, with no gaps and no repeats', () => {
    const got = deadlinesInWindow('2026-09-01', '2026-11-30', LATER);
    const starts = got.map((d) => d.start);
    expect(new Set(starts).size).toBe(starts.length);
    for (let i = 1; i < got.length; i += 1) {
      const prev = new Date(`${got[i - 1].start}T12:00:00Z`).getTime();
      const next = new Date(`${got[i].start}T12:00:00Z`).getTime();
      expect(next - prev).toBe(7 * 86_400_000);
    }
  });

  it('takes its deadline from the one rule, so nothing can drift', () => {
    // Not a second copy of "seven days" in the collector.
    for (const d of deadlinesInWindow('2026-11-01', '2026-11-30', LATER)) {
      const w = weekPeriod(d.start);
      expect(d.due).toBe(dueDay(w!));
    }
    expect(codeOf('src/lib/dutyPerformance/collect.ts'))
      .toContain('deadlinesInWindow(from, to)');
    expect(ROSTER_DUE_DAYS_BEFORE).toBe(7);
  });

  it('answers nothing rather than guessing on a bad window', () => {
    expect(deadlinesInWindow('2026-11-30', '2026-11-01', LATER)).toEqual([]);
    expect(deadlinesInWindow('rubbish', '2026-11-30', LATER)).toEqual([]);
    expect(deadlinesInWindow('2026-11-01', '', LATER)).toEqual([]);
  });
});

describe('the duty itself', () => {
  it('is one of the duties the engine runs', () => {
    expect(DUTY_KEYS).toContain('ROSTER_SUBMISSION' as DutyKey);
    expect(DUTIES.ROSTER_SUBMISSION).toBeDefined();
  });

  it('can name an individual, unlike the packs', () => {
    // A supervisor is assigned BEFORE the period, so an unpublished roster
    // still has an owner. That is the whole difference.
    expect(isAttributable('ROSTER_SUBMISSION' as DutyKey)).toBe(true);
    expect(UNATTRIBUTABLE_DUTIES).not.toContain('ROSTER_SUBMISSION' as DutyKey);
  });

  it('names nobody where two people share the department, or none is assigned', () => {
    // Picking one of two assigned supervisors by alphabet would put a real
    // person's name against a figure they only half own.
    const src = codeOf('src/lib/dutyPerformance/collect.ts');
    expect(src).toContain('assigned.length === 1 ? assigned[0] : null');
  });

  it('counts the publishing, and says so, because drafting is not publishing', () => {
    const d = DUTIES.ROSTER_SUBMISSION;
    expect(d.verb).toBe('published');
    expect(d.steps.join(' ')).toContain('THIS IS THE STEP THAT COUNTS');
    expect(d.whyShort).toContain('PUBLISHED');
    // And the detail line distinguishes the two states.
    expect(codeOf('src/lib/dutyPerformance/collect.ts'))
      .toContain('drafted, never published');
  });

  it('grades the first publication, so a later correction is never a penalty', () => {
    const src = codeOf('src/lib/dutyPerformance/collect.ts');
    expect(src).toContain('covering.length ? covering[0] : null');
    expect(DUTIES.ROSTER_SUBMISSION.steps.join(' ')).toContain('FIRST publication');
  });

  it('never names a global administrator, who may edit every roster', () => {
    // Every department's managerRoles BEGINS with ROSTER_ADMIN_ROLES, because
    // an administrator may edit any roster. Correct for editing, wrong for a
    // chase: it would send the theatre manager a letter about the porters'
    // roster twelve times a month, which is how a chase becomes noise.
    const roles = DUTIES.ROSTER_SUBMISSION.roles;
    for (const admin of ROSTER_ADMIN_ROLES) expect(roles, admin).not.toContain(admin);
  });

  it('takes its roles from the roster departments rather than a fresh list', () => {
    // This list was wrong on its first draft — it named a NURSE_MANAGER role
    // the enum does not have. Four hand-maintained role lists already drift
    // in this repo; a fifth written out by hand would drift the same way.
    const roles = DUTIES.ROSTER_SUBMISSION.roles;
    const managed = new Set<string>();
    ROSTER_DEPARTMENTS.forEach((d) => d.managerRoles.forEach((r) => managed.add(r)));
    const heads = ['HEAD_OF_ANAESTHESIA', 'HEAD_OF_PHARMACY'];
    for (const r of roles) {
      expect(managed.has(r) || heads.indexOf(r) !== -1, r).toBe(true);
    }
    // And every non-admin manager role really is reachable.
    for (const r of Array.from(managed)) {
      if (ROSTER_ADMIN_ROLES.indexOf(r) !== -1) continue;
      expect(roles, r).toContain(r);
    }
    expect(roles).toContain('HEAD_OF_ANAESTHESIA');
    expect(roles).toContain('HEAD_OF_PHARMACY');
  });

  it('separates the day it was owed from the week it is about', () => {
    // They are a week apart by definition here, and a screen that mixed them
    // up is what the 2 December report was about.
    const src = codeOf('src/lib/dutyPerformance/collect.ts');
    expect(src).toContain('dutyDay: period.due');
    expect(src).toContain('caseDay: period.start');
  });
});

describe('what the report tells management when no roster was published', () => {
  const report = (over: Partial<DutyReport> = {}): DutyReport => ({
    duty: 'ROSTER_SUBMISSION' as DutyKey,
    from: '2026-11-01', to: '2026-11-30',
    total: 48, done: 0, outstanding: 48, late: 0, onTime: 0,
    completionRate: 0, punctualityRate: null,
    people: [], unranked: [], units: [], commendable: [], chaseable: [], cases: [],
    ...over,
  } as DutyReport);

  it('says to check for an unpublished draft, not a broken screen', () => {
    // The generic nil-figure advice is "confirm the screen is saving". For
    // rosters that is the wrong place to look: the commonest cause is a
    // complete roster left in DRAFT, which is a real failure with a
    // one-button fix, not a recording fault.
    const rec = recommend([toLine(report())], 40)
      .find((r) => r.duty === 'ROSTER_SUBMISSION');
    expect(rec).toBeDefined();
    expect(rec!.action).toContain('DRAFT');
    expect(rec!.action).not.toContain('is saving');
  });

  it('warns that this figure explains unnamed work on the other duties', () => {
    // Attribution everywhere else reads PUBLISHED roster rows, so an
    // unpublished roster shows up as unknown staff on duties that were done.
    const rec = recommend([toLine(report())], 40)
      .find((r) => r.duty === 'ROSTER_SUBMISSION');
    expect(rec!.action).toContain('upstream');
  });

  it('still gives every other duty the recording-failure advice', () => {
    const packs = report({
      duty: 'CONSUMABLE_PACKING' as DutyKey, total: 470, outstanding: 470,
    });
    const rec = recommend([toLine(packs)], 40)
      .find((r) => r.duty === 'CONSUMABLE_PACKING');
    expect(rec!.action).toContain('confirm the screen');
    expect(rec!.action).not.toContain('DRAFT');
  });
});
