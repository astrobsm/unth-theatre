import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from 'vitest';

import {
  ABSENCE_ANSWERS, absenceAnswerOption, absenceAnswerProblem, answerFlagsDayCase,
  describeAbsenceAnswer, isAbsenceAnswer, stillNeedsWardReview,
  type AbsenceAnswerKey,
} from '../../src/lib/anaesthesia/absenceAnswer';
import { buildPatientAbsentMessage } from '../../src/lib/anaesthesia/patientAbsentMessage';

/**
 * "Where is this patient?" — answered on the case.
 *
 * The question is asked by somebody who walked to a ward and found an empty
 * bed. Two things have to hold: the three answers on the screen are the three
 * in the message being replied to, and only one of them changes anything
 * about the booking.
 */

const ROOT = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const codeOf = (rel: string) =>
  read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[\t ]*\/\/.*$/gm, '');

const ROUTE = 'src/app/api/preop-reviews/watch/route.ts';
const FORM = 'src/components/preop/AbsenceAnswerForm.tsx';

describe('the three answers are the three in the message', () => {
  const facts = {
    recipientName: 'Dr Surgeon', attendedByName: 'Dr Anaesthetist',
    patientName: 'A Patient', folderNumber: 'F1', ward: 'WARD 1',
    procedureName: 'Adenotonsillectomy', surgeryDay: 'Friday, 4 December 2026',
    scheduledTime: '10:00', attendedAtLabel: '19:07', reason: 'Patient not in the ward',
  };

  it('generates the message options from the one list', () => {
    const msg = buildPatientAbsentMessage(facts);
    ABSENCE_ANSWERS.forEach((o, i) => {
      expect(msg, o.key).toContain(`${i + 1}. ${o.ask}`);
    });
  });

  it('still asks exactly three things', () => {
    // A fourth option is a fourth thing for the morning team to interpret at
    // seven o'clock with a list to start.
    expect(ABSENCE_ANSWERS).toHaveLength(3);
    const msg = buildPatientAbsentMessage(facts);
    expect(msg).toContain('One of three things is true');
    expect(msg).not.toContain('4. ');
  });

  it('tells the team they can answer on the case, not only by reply', () => {
    expect(buildPatientAbsentMessage(facts)).toContain('on the case in the ORM');
  });

  it('every option says what will happen if it is chosen', () => {
    // Pressed on a phone, before the consequence is visible. "It is a day
    // case" stops anybody being sent to a ward again, which the words alone
    // do not convey.
    for (const o of ABSENCE_ANSWERS) {
      expect(o.whatHappensNext.length, o.key).toBeGreaterThan(20);
    }
    expect(codeOf(FORM)).toContain('{o.whatHappensNext}');
  });
});

describe('only the day case changes the booking', () => {
  it('flags a day case and nothing else does', () => {
    expect(answerFlagsDayCase('DAY_CASE')).toBe(true);
    expect(answerFlagsDayCase('ADMITTED_ELSEWHERE')).toBe(false);
    expect(answerFlagsDayCase('NOT_ADMITTED')).toBe(false);
    expect(answerFlagsDayCase(null)).toBe(false);
  });

  it('stops asking for a ward review only for a day case', () => {
    // A day-case patient is never going to be on a ward the evening before,
    // so a further ward visit is a journey that cannot succeed. Every other
    // answer leaves the patient unseen.
    expect(stillNeedsWardReview('DAY_CASE')).toBe(false);
    expect(stillNeedsWardReview('NOT_ADMITTED')).toBe(true);
    expect(stillNeedsWardReview('ADMITTED_ELSEWHERE')).toBe(true);
    expect(stillNeedsWardReview(null)).toBe(true);
  });

  it('writes the answer and the flag in one transaction', () => {
    // A day case recorded without the flag being set sends the next
    // anaesthetist to the same empty bed, which is the failure this ends.
    const route = codeOf(ROUTE);
    const tx = route.slice(route.indexOf('await prisma.$transaction'),
      route.indexOf('await prisma.$transaction') + 900);
    expect(tx).toContain('absenceAnswer: answer');
    expect(tx).toContain('isDayCase: true');
  });

  it('does not write admissionType, which the booked surgery does not have', () => {
    // admissionType lives on the schedule DRAFT. Setting it here typechecked
    // as a mistake and would have silently done nothing had the field existed
    // under another name.
    const route = codeOf(ROUTE);
    const tx = route.slice(route.indexOf('await prisma.$transaction'),
      route.indexOf('await prisma.$transaction') + 900);
    expect(tx).not.toContain('admissionType');
  });
});

describe('an answer that cannot be acted on is refused', () => {
  it('insists on where the patient is, when they are elsewhere', () => {
    const p = absenceAnswerProblem('ADMITTED_ELSEWHERE', '');
    expect(p).toBeTruthy();
    expect(p).toContain('cannot find the patient');
    expect(absenceAnswerProblem('ADMITTED_ELSEWHERE', 'in radiology, back by 8pm')).toBeNull();
  });

  it('accepts the other two on their own', () => {
    // "Not admitted" and "day case" are complete statements.
    expect(absenceAnswerProblem('NOT_ADMITTED', '')).toBeNull();
    expect(absenceAnswerProblem('DAY_CASE', '')).toBeNull();
  });

  it('refuses anything that is not one of the three', () => {
    expect(absenceAnswerProblem('MAYBE', 'x')).toBeTruthy();
    expect(absenceAnswerProblem(null, 'x')).toBeTruthy();
    expect(isAbsenceAnswer('DAY_CASE')).toBe(true);
    expect(isAbsenceAnswer('SOMETHING_ELSE')).toBe(false);
    expect(absenceAnswerOption('nope')).toBeNull();
  });

  it('the screen and the server refuse with the same function', () => {
    // Two copies of "what counts as an answer" is how a button that submits
    // meets a route that rejects.
    expect(codeOf(FORM)).toContain('absenceAnswerProblem(choice, detail)');
    expect(codeOf(ROUTE)).toContain('absenceAnswerProblem(answer, detail)');
  });

  it('the database refuses a fourth value too', () => {
    const sql = read('prisma/migrations/20261204090000_absence_answer_on_the_case/migration.sql');
    for (const k of ABSENCE_ANSWERS.map((o) => o.key)) expect(sql, k).toContain(`'${k}'`);
    expect(sql).toContain('CHECK (');
  });
});

describe('who may answer', () => {
  it('is the team the question was put to, never the anaesthetist who asked', () => {
    // "It was a day case" is the answer that stops anybody being sent to the
    // ward again. Letting the asker give it would let the only party with an
    // interest in not making a second journey close the question.
    const route = read(ROUTE);
    const block = route.slice(route.indexOf('const MAY_ANSWER_ABSENCE'),
      route.indexOf('const MAY_ANSWER_ABSENCE') + 320);
    expect(block).toContain('SURGEON');
    expect(block).toContain('WARD_NURSE_IN_CHARGE');
    expect(block).not.toContain('ANAESTHETIST');
  });

  it('refuses an answer to a question nobody asked', () => {
    // Otherwise "it is a day case" becomes a booking change made through the
    // wrong door, against a case no anaesthetist failed to find.
    expect(codeOf(ROUTE)).toContain('if (!assignment?.patientAbsentAt)');
  });

  it('refuses once the patient has been found and reviewed', () => {
    const route = codeOf(ROUTE);
    const handler = route.slice(route.indexOf("action === 'absence-answer'"),
      route.indexOf("action === 'absence-answer'") + 2600);
    expect(handler).toContain('preOperativeAnestheticReview.findUnique');
    expect(handler).toContain('409');
  });
});

describe('the person who walked to the ward is told', () => {
  it('notifies whoever recorded the absence', () => {
    const route = codeOf(ROUTE);
    const handler = route.slice(route.indexOf("action === 'absence-answer'"),
      route.indexOf("action === 'absence-answer'") + 4200);
    expect(handler).toContain('userId: assignment.patientAbsentById');
    expect(handler).toContain('PREOP_REVIEW_ABSENCE_ANSWERED');
  });

  it('names whoever answered, in the sentence itself', () => {
    // An undertaking nobody's name is on is one the morning team cannot
    // follow up.
    expect(describeAbsenceAnswer('NOT_ADMITTED', 'tonight', 'Dr Okafor'))
      .toBe('The patient has not been admitted — Dr Okafor: tonight');
    expect(describeAbsenceAnswer('DAY_CASE', '', 'Dr Okafor'))
      .toBe('It is a day case — Dr Okafor');
    expect(describeAbsenceAnswer('nonsense', '', 'Dr Okafor')).toBe('');
  });

  it('leaves an audit entry saying whether a booking was changed', () => {
    const route = codeOf(ROUTE);
    const handler = route.slice(route.indexOf("action === 'absence-answer'"),
      route.indexOf("action === 'absence-answer'") + 4200);
    expect(handler).toContain('flaggedDayCase: flagsDayCase');
  });
});

describe('what the two screens show', () => {
  it('says on the row whether the team has answered yet', () => {
    // The morning team's next move differs, and opening every case to find
    // out is not a triage.
    const page = read('src/app/dashboard/preop-reviews/page.tsx');
    expect(page).toContain('awaiting the team');
    expect(page).toContain('· answered');
  });

  it('offers the form only to those who may answer, and only once', () => {
    // Both halves of the guard, named per screen rather than matched by a
    // clever pattern: the capability, so it is not shown to the anaesthetist
    // who asked, and the absence of an answer, so an answered case shows the
    // answer instead of a second form.
    const page = codeOf('src/app/dashboard/preop-reviews/page.tsx');
    expect(page).toContain('AbsenceAnswerForm');
    expect(page).toContain('canAnswerAbsence && !absentOpen.record.answer?.absenceAnswer');

    const watch = codeOf('src/app/dashboard/preop-reviews/watch/page.tsx');
    expect(watch).toContain('AbsenceAnswerForm');
    expect(watch).toContain('board.canAnswerAbsence && !c.absenceAnswer');
  });

  it('shows the answer under the visit, not instead of it', () => {
    // The answer explains the empty bed; it does not undo the journey, and
    // the morning team needs both halves.
    const notice = read('src/components/preop/PatientAbsentNotice.tsx');
    const visit = notice.indexOf('Patient not in the ward at');
    const reply = notice.indexOf('{answered.label}');
    expect(visit).toBeGreaterThan(-1);
    expect(reply).toBeGreaterThan(visit);
  });

  it('distinguishes unanswered from unasked', () => {
    expect(read('src/components/preop/PatientAbsentNotice.tsx'))
      .toContain('has not yet answered');
  });
});
