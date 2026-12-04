import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from 'vitest';

import { absentClock, absentStamp } from '../../src/lib/anaesthesia/absentClock';

/**
 * "The anaesthetist went, and the bed was empty."
 *
 * This record exists to move a summons from the doctor who made the journey to
 * whoever listed a patient who was not there. Two things therefore have to
 * hold, and both are tested rather than read: the time it quotes is the time
 * in Enugu, and nothing on the screen lets an explanation be mistaken for an
 * assessment.
 */

const ROOT = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const codeOf = (rel: string) =>
  read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[\t ]*\/\/.*$/gm, '');

const PAGE = 'src/app/dashboard/preop-reviews/page.tsx';
const WATCH = 'src/app/dashboard/preop-reviews/watch/page.tsx';
const NOTICE = 'src/components/preop/PatientAbsentNotice.tsx';
const CLOCK = 'src/lib/anaesthesia/absentClock.ts';

describe('the time it quotes is Enugu time', () => {
  it('renders WAT whatever the reading device is set to', () => {
    // 19:07 WAT is 18:07 UTC. The WhatsApp message quoted 19:07, so a screen
    // that printed 18:07 beside it would invite exactly the argument this
    // record exists to settle.
    expect(absentClock('2026-12-03T18:07:00.000Z')).toBe('19:07');
  });

  it('crosses midnight the way Enugu does, not the way UTC does', () => {
    // 23:30 UTC is already half past midnight the NEXT day in Enugu.
    expect(absentStamp('2026-12-03T23:30:00.000Z')).toContain('4 December');
    expect(absentClock('2026-12-03T23:30:00.000Z')).toBe('00:30');
  });

  it('names the zone explicitly rather than trusting the browser', () => {
    // The original helper on the watch board called toLocaleTimeString with
    // no timeZone, so it rendered in whatever zone the handset was set to:
    // right by luck on a theatre machine, wrong on a phone that is not.
    const src = codeOf(CLOCK);
    const calls = src.split('toLocale').length - 1;
    expect(calls).toBeGreaterThan(0);
    // Every formatting call names a zone, and the zone is Enugu. Asserted on
    // the count so a third helper added later without one fails here.
    expect(src.split('timeZone: WAT').length - 1).toBe(calls);
    expect(src).toContain("const WAT = 'Africa/Lagos'");
  });

  it('fixed the same omission on the watch board it was extracted from', () => {
    const src = codeOf(WATCH);
    const clock = src.slice(src.indexOf('const clock ='), src.indexOf('const clock =') + 240);
    expect(clock).toContain("timeZone: 'Africa/Lagos'");
  });
});

describe('an explanation is never mistaken for an assessment', () => {
  it('the notice says the case is still unreviewed', () => {
    expect(read(NOTICE)).toContain('Still unreviewed');
  });

  it('the dialog says it is a record of attendance, not a review', () => {
    expect(read(PAGE)).toContain('record of attendance, not a review');
    expect(read(PAGE)).toContain('unheard and unexamined');
  });

  it('offers the documentation BESIDE the review button, never instead of it', () => {
    // A row that offered only the explanation would read as though the case
    // were settled. The patient still has to be seen.
    const page = codeOf(PAGE);
    const absentBtn = page.indexOf('See what the anaesthetist recorded');
    const reviewLink = page.indexOf('<Link href={returnHere(href)}');
    expect(absentBtn).toBeGreaterThan(-1);
    expect(reviewLink).toBeGreaterThan(absentBtn);
  });

  it('does not flag a case that has since been reviewed', () => {
    // The patient has been seen; leaving the notice up would have the morning
    // team chasing a ward for somebody already assessed.
    expect(codeOf(PAGE)).toContain('if (!c?.patientAbsentAt || c?.reviewedAt) return;');
  });
});

describe('one rendering of the evidence', () => {
  it('the watch board uses the shared notice instead of its own markup', () => {
    const watch = codeOf(WATCH);
    expect(watch).toContain('<PatientAbsentNotice');
    // The markup it used to carry is gone, not duplicated.
    expect(watch).not.toContain('Patient not in the ward at {clock(');
  });

  it('the reviews page uses the same component', () => {
    expect(codeOf(PAGE)).toContain('<PatientAbsentNotice');
  });

  it('only one file renders the sentence', () => {
    for (const f of [PAGE, WATCH]) {
      expect(codeOf(f), f).not.toContain('Patient not in the ward at ');
    }
    expect(read(NOTICE)).toContain('Patient not in the ward at ');
  });
});

describe('where the reviews page gets it from', () => {
  it('asks the watch board for the day on screen', () => {
    // /api/surgeries answers "what is booked" and is read by half the app;
    // widening it for this one screen would push its needs onto every caller.
    expect(codeOf(PAGE)).toContain('/api/preop-reviews/watch?day=${dateFilter}');
  });

  it('refetches when the date changes, with the rest of the page', () => {
    const page = codeOf(PAGE);
    expect(page).toContain('fetchAbsentVisits()');
    expect(page).toContain('Promise.all([fetchReviews(), fetchBookedSurgeries(), fetchAbsentVisits()])');
  });

  it('never blanks the booked list when the board is unavailable', () => {
    // The absence note is extra information about why a case has no review.
    // It is not the list the morning team came here to read.
    const page = codeOf(PAGE);
    const fn = page.slice(page.indexOf('const fetchAbsentVisits'),
      page.indexOf('const fetchAbsentVisits') + 1400);
    expect(fn).toContain('if (!res.ok) return;');
    expect(fn).toContain('} catch {');
  });

  it('keys the map by surgery so a row can ask about one case', () => {
    expect(codeOf(PAGE)).toContain('absentBySurgeryId.get(surgery.id)');
    expect(codeOf(PAGE)).toContain('absentBySurgeryId.has(surgery.id)');
  });
});

describe('the words on the screen', () => {
  it('uses the wording the theatre asked for on the row', () => {
    expect(read(PAGE)).toContain('Patient not available for review');
  });

  it('says who attended and when, and shows what they wrote in full', () => {
    const notice = read(NOTICE);
    expect(notice).toContain('attended');
    expect(notice).toContain('patientAbsentReason');
    // Never truncated: this is the part the morning team is looking for.
    expect(notice).toContain('whitespace-pre-wrap');
  });

  it('shows the position as a sentence, never as a pass or a fail', () => {
    // A doctor at the bedside whose phone never found a satellite looks
    // exactly like a doctor who was not there.
    const notice = read(NOTICE);
    expect(notice).toContain('patientAbsentWhere.sentence');
    expect(notice).not.toMatch(/Verified|Confirmed on site|FAILED/);
  });
});
