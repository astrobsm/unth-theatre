import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from 'vitest';

import {
  missingForPublish,
  canPublish,
  publishDefaults,
  publishPayload,
  publishIdempotencyKey,
  validatePublishChoice,
  asDateInput,
  type ScheduleDraft,
} from '../../src/lib/surgeryDrafts/draft';

/**
 * Tentative cases, and the line between a plan and a booking.
 *
 * Two things here are worth a test rather than a reading. A plan that can be
 * published while something essential is missing produces a case the theatre
 * cannot run; and a publish that is not idempotent produces the same patient
 * on the list twice, which is worse than either.
 */

const ROOT = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const codeOf = (rel: string) =>
  read(rel)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[\t ]*\/\/.*$/gm, '');

const full = (over: Partial<ScheduleDraft> = {}): ScheduleDraft => ({
  id: 'draft-1',
  unit: 'GS Unit I',
  subspecialty: 'General Surgery',
  patientId: 'patient-9',
  surgeonName: 'Dr Eze',
  procedureName: 'Right hemicolectomy',
  indication: 'Caecal mass',
  status: 'DRAFT',
  estimatedDuration: 120,
  // Both required by POST /api/surgeries with no default. A plan without them
  // reached the server and was refused there, naming fields the planner had
  // never been shown — see the suite below.
  payerCategory: 'NHIA',
  admissionType: 'INPATIENT',
  ...over,
});

describe('what a plan still needs before it can be a case', () => {
  it('lets a complete plan through', () => {
    expect(missingForPublish(full())).toEqual([]);
    expect(canPublish(full())).toBe(true);
  });

  it('refuses a plan with no patient record, however well it is described', () => {
    // The case a unit hits most: the person is known, the folder is not open.
    const d = full({ patientId: null, patientName: 'Mrs Okeke' });
    const missing = missingForPublish(d);
    expect(missing.map((m) => m.field)).toContain('patientId');
    expect(missing.find((m) => m.field === 'patientId')!.say).toContain('Mrs Okeke');
    expect(canPublish(d)).toBe(false);
  });

  it('says something different when there is no name at all', () => {
    const say = missingForPublish(full({ patientId: null }))[0].say;
    expect(say).toContain('No patient yet');
  });

  it('names every missing thing at once, not one per attempt', () => {
    const missing = missingForPublish(
      full({ patientId: null, surgeonName: null, indication: null }),
    );
    expect(missing.map((m) => m.field).sort()).toEqual(['indication', 'patientId', 'surgeonName']);
  });

  it('will not publish something already published', () => {
    expect(canPublish(full({ status: 'PUBLISHED' }))).toBe(false);
    expect(canPublish(full({ status: 'WITHDRAWN' }))).toBe(false);
  });

  it('treats blank strings as missing rather than present', () => {
    expect(canPublish(full({ surgeonName: '   ' }))).toBe(false);
  });

  it('refuses a plan that has not said who pays', () => {
    // The reported fault. Publishing went to the server, the server refused
    // it by name, and the dialog offered "Go to payer category" on a screen
    // that has no payer category on it.
    const d = full({ payerCategory: null });
    expect(missingForPublish(d).map((m) => m.field)).toContain('payerCategory');
    expect(canPublish(d)).toBe(false);
  });

  it('refuses a value the booking route would not accept either', () => {
    expect(canPublish(full({ payerCategory: 'UNSPECIFIED' }))).toBe(false);
    expect(canPublish(full({ payerCategory: 'nhia' }))).toBe(false);
  });

  it('refuses a plan where nobody said whether the patient is admitted', () => {
    const d = full({ admissionType: null });
    expect(missingForPublish(d).map((m) => m.field)).toContain('admissionType');
  });

  it('does not ask again where a plan ticked day case before the question existed', () => {
    const d = full({ admissionType: null, isDayCase: true });
    expect(missingForPublish(d).map((m) => m.field)).not.toContain('admissionType');
  });
});

/**
 * THE GUARD THAT WOULD HAVE CAUGHT THIS ON THE DAY IT WAS WRITTEN.
 *
 * publishPayload hands a body to POST /api/surgeries. That route's schema is
 * the authority on what a booking needs, and it grows: payerCategory was added
 * to it as a required field with no default, and nothing told the plan. Every
 * publish from the planned-cases screen was refused from that moment, and the
 * refusal named a field that appeared on no screen the planner could see.
 *
 * So the two are compared here, by reading the route's own schema rather than
 * by keeping a second list of its requirements — a second list is the thing
 * that drifted.
 */
describe('the plan supplies everything the booking route insists on', () => {
  /** The top-level keys of surgerySchema that have no default and no escape. */
  const requiredKeys = (): string[] => {
    const src = read('src/app/api/surgeries/route.ts');
    const start = src.indexOf('const surgerySchema = z.object({');
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf('\n});', start);
    expect(end).toBeGreaterThan(start);
    const lines = src.slice(start, end).split('\n');

    const entries: { key: string; text: string }[] = [];
    for (const line of lines) {
      const m = /^ {2}([A-Za-z0-9_]+):/.exec(line);
      if (m) entries.push({ key: m[1], text: line });
      else if (entries.length) entries[entries.length - 1].text += `\n${line}`;
    }
    // Guards the parser. Every assertion below is vacuous if this found
    // nothing, and a silently empty list is the failure mode this suite is
    // meant to prevent rather than demonstrate.
    expect(entries.length).toBeGreaterThan(20);

    const optional = /\.optional\(\)|\.nullish\(\)|\.nullable\(\)|\.default\(|emptyToNull\(/;
    return entries.filter((e) => !optional.test(e.text)).map((e) => e.key);
  };

  it('reads the route schema and finds the fields with no way out', () => {
    const required = requiredKeys();
    expect(required).toContain('patientId');
    expect(required).toContain('scheduledTime');
    // The one that was added and never reached the plan.
    expect(required).toContain('payerCategory');
    // Not required: it has a default, so the plan may legitimately omit it.
    expect(required).not.toContain('surgeryType');
  });

  it('sends every one of them', () => {
    const body = publishPayload(full(), { scheduledDate: '2026-11-26', scheduledTime: '09:00' });
    const absent = requiredKeys().filter((k) => {
      const v = body[k];
      return v === undefined || v === null || v === '';
    });
    // Named, not counted: whoever meets this failure needs to know WHICH
    // field the booking route will refuse the next publish for.
    expect(absent).toEqual([]);
  });
});

describe('the Publish box opens on the date the unit was aiming for', () => {
  it('fills in the tentative date and time', () => {
    const d = full({ targetDate: '2026-11-26T00:00:00.000Z', preferredTime: '09:30' });
    expect(publishDefaults(d)).toEqual({ date: '2026-11-26', time: '09:30' });
  });

  it('leaves the date blank when the unit never set one', () => {
    expect(publishDefaults(full())).toEqual({ date: '', time: '' });
  });

  it('does not offer a time that is not a time', () => {
    // "25:70" parsed as a shape and then became an Invalid Date wherever it
    // was combined with a date. isClockTime is the check the rest of the app
    // uses, and this must not be the one place with its own opinion.
    expect(publishDefaults(full({ preferredTime: '25:70' })).time).toBe('');
  });
});

describe('publishing twice must not book twice', () => {
  it('keys on the draft, so a second press replays the first booking', () => {
    const a = publishIdempotencyKey('draft-1', '2026-11-26');
    const b = publishIdempotencyKey('draft-1', '2026-11-26');
    expect(a).toBe(b);
    expect(a).toContain('draft-1');
  });

  it('treats a different date as a different booking', () => {
    // A withdrawn plan republished to a new date is genuinely a new case and
    // must not replay the old response.
    expect(publishIdempotencyKey('draft-1', '2026-11-26')).not.toBe(
      publishIdempotencyKey('draft-1', '2026-12-03'),
    );
  });
});

describe('the body handed to the booking route', () => {
  it('carries the fields the route insists on', () => {
    const body = publishPayload(full(), { scheduledDate: '2026-11-26', scheduledTime: '09:00' });
    expect(body.patientId).toBe('patient-9');
    expect(body.unit).toBe('GS Unit I');
    expect(body.subspecialty).toBe('General Surgery');
    expect(body.indication).toBe('Caecal mass');
    expect(body.procedureName).toBe('Right hemicolectomy');
    expect(body.scheduledDate).toBe('2026-11-26');
    expect(body.scheduledTime).toBe('09:00');
    expect(body.estimatedDuration).toBe(120);
  });

  it("carries the unit's note onto the case as remarks", () => {
    // Otherwise the one piece of the plan explaining why it was planned that
    // way is dropped at the moment it becomes real.
    const body = publishPayload(full({ notes: 'Wants the Tuesday list' }), {
      scheduledDate: '2026-11-26', scheduledTime: '09:00',
    });
    expect(body.remarks).toBe('Wants the Tuesday list');
  });

  it('never sends a duration of zero', () => {
    const body = publishPayload(full({ estimatedDuration: 0 }), {
      scheduledDate: '2026-11-26', scheduledTime: '09:00',
    });
    expect(body.estimatedDuration).toBe(60);
  });

  it('carries who pays, which is what the booking route refused it for', () => {
    const body = publishPayload(
      full({ payerCategory: 'NHIA', payerSchemeId: 'ENR-4821', payerIsNyscCorps: true }),
      { scheduledDate: '2026-11-26', scheduledTime: '09:00' },
    );
    expect(body.payerCategory).toBe('NHIA');
    expect(body.payerSchemeId).toBe('ENR-4821');
    expect(body.payerIsNyscCorps).toBe(true);
  });

  it('derives the day-case flag from the answer, never from an untouched box', () => {
    // The whole argument of lib/booking/admissionType.ts, applied to the plan:
    // a plan nobody answered must not publish as a decided inpatient.
    const asked = publishPayload(full({ admissionType: 'DAY_CASE' }), {
      scheduledDate: '2026-11-26', scheduledTime: '09:00',
    });
    expect(asked.isDayCase).toBe(true);

    const inpatient = publishPayload(full({ admissionType: 'INPATIENT' }), {
      scheduledDate: '2026-11-26', scheduledTime: '09:00',
    });
    expect(inpatient.isDayCase).toBe(false);
  });

  it('lets the answer win where the two ever disagree', () => {
    // They cannot be made to disagree any more -- both routes keep the
    // boolean in step with the answer -- but rows written before that could.
    // An untouched boolean is not an answer, so the answer wins.
    const body = publishPayload(full({ admissionType: 'INPATIENT', isDayCase: true }), {
      scheduledDate: '2026-11-26', scheduledTime: '09:00',
    });
    expect(body.isDayCase).toBe(false);
  });

  it('honours a plan that ticked day case before the question existed', () => {
    const old = publishPayload(full({ admissionType: null, isDayCase: true }), {
      scheduledDate: '2026-11-26', scheduledTime: '09:00',
    });
    expect(old.isDayCase).toBe(true);
  });

  it('invents nothing the plan does not hold', () => {
    // No labs, no consent, no team. A draft that filled those in would be
    // recording as fact things nobody checked.
    const body = publishPayload(full(), { scheduledDate: '2026-11-26', scheduledTime: '09:00' });
    ['recentHb', 'potassium', 'hivStatus', 'consent', 'onDutyTeam', 'teamMembers'].forEach((k) => {
      expect(body).not.toHaveProperty(k);
    });
  });
});

describe('the date and time chosen at the moment of publishing', () => {
  it('insists on a date', () => {
    expect(validatePublishChoice({ scheduledDate: '', scheduledTime: '09:00' })).toContain('date');
  });

  it('insists on a real clock time', () => {
    expect(validatePublishChoice({ scheduledDate: '2026-11-26', scheduledTime: '25:70' }))
      .toContain('24-hour');
    expect(validatePublishChoice({ scheduledDate: '2026-11-26', scheduledTime: '' }))
      .not.toBeNull();
  });

  it('accepts a good pair', () => {
    expect(validatePublishChoice({ scheduledDate: '2026-11-26', scheduledTime: '09:00' })).toBeNull();
  });

  it('reads a date in local terms, not UTC', () => {
    // asDateInput taking the UTC date would show a Nigerian user the day
    // before for anything written late in the evening.
    const d = new Date(2026, 10, 26, 23, 30);
    expect(asDateInput(d)).toBe('2026-11-26');
  });
});

describe('this module does not create surgeries', () => {
  // The design decision the whole module rests on. The booking route attaches
  // the magnitude bundle, resolves special needs, records the on-duty team,
  // enforces the cut-off and quotes the deposit. A second creation path would
  // have reproduced some of that and diverged on the rest, and the half it got
  // wrong would be invisible until a case reached theatre with no pack.

  it('has no surgery insert of its own', () => {
    expect(codeOf('src/app/api/surgery-drafts/route.ts')).not.toContain('prisma.surgery.create');
    expect(codeOf('src/app/api/surgery-drafts/[id]/route.ts')).not.toContain('prisma.surgery.create');
  });

  it('publishes through the ordinary booking route, with the idempotency key', () => {
    const page = codeOf('src/app/dashboard/surgery-drafts/page.tsx');
    expect(page).toContain("fetch('/api/surgeries'");
    expect(page).toContain("'X-Idempotency-Key': publishIdempotencyKey(");
  });

  it('books the case before it marks the plan', () => {
    // In the other order a failed booking leaves a plan claiming to be on a
    // list it is not on, which is the one outcome nobody can see from either
    // screen.
    const page = codeOf('src/app/dashboard/surgery-drafts/page.tsx');
    expect(page.indexOf("fetch('/api/surgeries'")).toBeLessThan(
      page.indexOf("status: 'PUBLISHED'"),
    );
  });

  it('shows the booking route\'s own refusal rather than a generic one', () => {
    const page = codeOf('src/app/dashboard/surgery-drafts/page.tsx');
    expect(page).toContain('created.error');
  });
});

describe('the table is registered for replication', () => {
  it('is classified in the sync policy', () => {
    // An unclassified table that capture is switched on for has no rule for
    // what to do with an arriving row. The migration enables capture, so the
    // policy must name it or the capture suite fails by name.
    const policy = read('src/lib/sync/syncPolicy.ts');
    expect(policy).toContain("table: 'surgery_schedule_drafts'");
  });

  it('switches capture on in the migration', () => {
    const sql = read('prisma/migrations/20261117140000_surgery_schedule_draft/migration.sql');
    expect(sql).toContain("sync_enable_table('surgery_schedule_drafts')");
  });

  it('keeps the date nullable, which is the point of the module', () => {
    const sql = read('prisma/migrations/20261117140000_surgery_schedule_draft/migration.sql');
    expect(sql).toMatch(/"targetDate"\s+TIMESTAMP\(3\),/);
  });
});

describe('a published plan comes off the planned list', () => {
  /**
   * The fault this covers, in the words it was reported in: cases booked for
   * 23 November, on the theatre list, and still sitting in Planned cases
   * marked "ready to publish".
   *
   * Publishing was two calls from the browser -- book the case, then PATCH the
   * plan to PUBLISHED -- and the second was sent without its answer ever being
   * read. Anything that stopped it (a dropped connection between the two, a
   * refusal, a 500) left the case real and the plan still showing a Publish
   * button. The obvious response is to press it again, and before this the
   * second press booked the patient twice whenever the date had been nudged,
   * because the idempotency key is tied to the date.
   */
  it('tells the booking route which plan it came from', () => {
    const body = publishPayload(full(), { scheduledDate: '2026-11-26', scheduledTime: '09:00' });
    expect(body.fromDraftId).toBe('draft-1');
  });

  it('keeps that out of the spread the booking route hands to Prisma', () => {
    // fromDraftId is an instruction to the handler, not a column. Left in the
    // spread it reaches prisma.surgery.create() and fails the WHOLE booking
    // with "Unknown argument" -- the trap deferOutstanding already fell into
    // once, which broke booking outright.
    const route = codeOf('src/app/api/surgeries/route.ts');
    expect(route).toContain('fromDraftId: _fromDraftId');
  });

  it('marks the plan inside the request that created the case', () => {
    const route = codeOf('src/app/api/surgeries/route.ts');
    expect(route).toContain('prisma.surgeryScheduleDraft.updateMany');
    expect(route).toContain('draftMarked');
  });

  it('never lets a plan that would not close fail a booking that worked', () => {
    // The case is created and real. Refusing a 201 because a list did not
    // tidy itself would be a far worse answer than an untidy list.
    const route = codeOf('src/app/api/surgeries/route.ts');
    const marker = route.indexOf('prisma.surgeryScheduleDraft.updateMany');
    expect(marker).toBeGreaterThan(-1);
    expect(route.slice(marker - 400, marker + 1200)).toContain('catch');
  });

  it('adopts the case that is already there instead of booking it twice', () => {
    const route = codeOf('src/app/api/surgeries/route.ts');
    expect(route).toContain('alreadyBooked');
  });

  it('reads the answer to the fallback PATCH rather than sending and forgetting', () => {
    const page = codeOf('src/app/dashboard/surgery-drafts/page.tsx');
    expect(page).toContain('patch?.ok');
  });

  it('takes the card off the list the moment it is marked', () => {
    // Rather than only after the reload comes back. On a weak connection that
    // round trip is seconds long, and a card still showing a Publish button
    // is an invitation to press it again.
    const page = codeOf('src/app/dashboard/surgery-drafts/page.tsx');
    expect(page).toContain("setDrafts((prev) => prev.filter((x) => x.id !== d.id))");
  });

  it('says so out loud when the plan would not close', () => {
    const page = codeOf('src/app/dashboard/surgery-drafts/page.tsx');
    expect(page).toContain('do not book it again');
  });
});

/**
 * The plan form and the booking form, asked the same questions.
 *
 * The complaint was a dialog saying "Payer category needs attention" with a
 * button that did nothing. The cause was not the dialog: the question was on
 * one form and not the other, so the only place it could be asked was a
 * server refusal pointing at a field nobody could see.
 */
describe('the planned cases form asks what the booking form asks', () => {
  const page = () => codeOf('src/app/dashboard/surgery-drafts/page.tsx');

  it('has a payer category control the person can actually use', () => {
    const src = page();
    expect(src).toContain('BOOKABLE_PAYER_CATEGORIES');
    expect(src).toContain('name="payerCategory"');
  });

  it('names its controls, so a refusal can take somebody to one', () => {
    // The dialog finds a field by its name attribute. A select with no name
    // leaves it offering "Go to it" with nowhere to go.
    expect(page()).toContain('name={name}');
  });

  it('asks admission as a question with no default, not as a tick-box', () => {
    const src = page();
    expect(src).toContain('ADMISSION_TYPE_OPTIONS');
    expect(src).toContain('name="admissionType"');
    // The old control, which could not tell an answer from an untouched box.
    expect(src).not.toContain('label="Going home the same day (day case)"');
  });

  it('offers what the folder already says rather than asking it twice', () => {
    expect(page()).toContain('pt.payerCategory');
  });

  it('asks for both in the panel Publish opens, where they can be answered', () => {
    const src = page();
    expect(src).toContain("want.has('payerCategory')");
    expect(src).toContain("want.has('admissionType')");
  });
});

describe('the plan stores them, in step with each other', () => {
  it('accepts them on create and on edit', () => {
    const create = codeOf('src/app/api/surgery-drafts/route.ts');
    const edit = codeOf('src/app/api/surgery-drafts/[id]/route.ts');
    for (const src of [create, edit]) {
      expect(src).toContain('payerCategory');
      expect(src).toContain('admissionType');
    }
    // The PATCH whitelist is copied by hand, and a field in the validator but
    // not in the whitelist is accepted and then silently dropped.
    expect(edit).toContain("'payerCategory', 'payerSchemeId', 'payerIsNyscCorps', 'admissionType'");
  });

  it('keeps a scheme number off a self-paying case', () => {
    const create = codeOf('src/app/api/surgery-drafts/route.ts');
    expect(create).toContain("d.payerCategory !== 'PRIVATE'");
    const edit = codeOf('src/app/api/surgery-drafts/[id]/route.ts');
    expect(edit).toContain('data.payerSchemeId = null');
  });

  it('keeps the stored day-case boolean following the answer', () => {
    const edit = codeOf('src/app/api/surgery-drafts/[id]/route.ts');
    expect(edit).toContain("data.isDayCase = p.admissionType === 'DAY_CASE'");
  });

  it('has a migration that adds the columns', () => {
    const sql = read('prisma/migrations/20261129120000_plan_carries_payer_and_admission/migration.sql');
    expect(sql).toContain('ALTER TABLE "surgery_schedule_drafts"');
    expect(sql).toContain('"payerCategory"');
    expect(sql).toContain('"admissionType"');
    // Nullable and no default, both of them: a default here would be an
    // answer nobody gave, which is the whole fault being fixed.
    expect(sql).not.toMatch(/"payerCategory"\s+TEXT\s+NOT NULL/);
    expect(sql).not.toMatch(/"admissionType"\s+TEXT\s+DEFAULT/);
  });
});
