'use client';

// ============================================================
// "The anaesthetist went, and the bed was empty."
// ------------------------------------------------------------
// ONE RENDERING OF THIS EVIDENCE, USED EVERYWHERE IT APPEARS.
//
// This block is what a doctor has to show for a journey they actually made.
// It was written on the review watch board and is now also wanted on the
// Pre-Operative Reviews page, where the morning team reads the list. Copying
// the markup would have been quicker and would eventually have produced two
// screens describing the same visit in different words -- which, for a record
// that exists to move a summons from one person to another, is worse than not
// showing it at all.
//
// IT IS NOT A REVIEW AND SAYS SO EVERY TIME. The patient has still not been
// seen and the case is still unreviewed. What this records is ATTENDANCE: the
// duty discharged as far as one person could discharge it. A screen that let
// this read as a completed review would quietly declare an unexamined patient
// fit for anaesthesia.
// ============================================================

import { MapPin, UserX, MessageSquareReply, CalendarClock } from 'lucide-react';

// The clock lives in lib so it can be tested; see the note there on why
// the timezone is spelled out rather than left to the browser.
import { absentClock, absentStamp } from '@/lib/anaesthesia/absentClock';
import { absenceAnswerOption } from '@/lib/anaesthesia/absenceAnswer';

export { absentClock, absentStamp };

/** The location summary built by summariseReviewLocation on the server. */
export interface AbsentWhere {
  hasFix: boolean;
  verdict: string;
  label: string;
  sentence: string;
  mapUrl: string | null;
  corroborated: boolean;
}

/** What the server records when an anaesthetist attends and finds no patient. */
export interface PatientAbsentRecord {
  patientAbsentAt: string;
  patientAbsentByName: string | null;
  patientAbsentReason: string | null;
  patientAbsentWhere: AbsentWhere | null;
}

/** The surgical team's reply, where one has been given. */
export interface AbsenceAnswerRecord {
  absenceAnswer: string | null;
  absenceAnswerDetail: string | null;
  absenceAnsweredAt: string | null;
  absenceAnsweredByName: string | null;
}

export default function PatientAbsentNotice({
  record,
  answer = null,
  className = '',
  withDate = false,
}: {
  record: PatientAbsentRecord;
  /**
   * What the surgical team said when asked where the patient was.
   *
   * Rendered UNDER the visit rather than instead of it: the answer explains
   * the empty bed, it does not undo the journey, and the morning team needs
   * both halves to know what is actually going to happen.
   */
  answer?: AbsenceAnswerRecord | null;
  className?: string;
  /** Spell the day out too, where the reader may not know which day this is. */
  withDate?: boolean;
}) {
  const when = withDate
    ? absentStamp(record.patientAbsentAt)
    : absentClock(record.patientAbsentAt);

  // The option, looked up rather than re-described here, so the words under
  // the answer are the words on the button that produced it.
  const answered = absenceAnswerOption(answer?.absenceAnswer ?? null);

  return (
    <div className={`rounded-lg border border-purple-200 bg-purple-50 p-2 ${className}`}>
      <p className="text-sm font-medium text-purple-900">
        <UserX className="mr-1 inline h-4 w-4" aria-hidden="true" />
        Patient not in the ward at {when}
        {record.patientAbsentByName ? ` — ${record.patientAbsentByName} attended` : ''}
      </p>

      {/* What the anaesthetist actually wrote. This is the part the morning
          team is looking for, so it is never truncated or summarised. */}
      {record.patientAbsentReason && (
        <p className="mt-0.5 whitespace-pre-wrap text-sm text-purple-900">
          {record.patientAbsentReason}
        </p>
      )}

      {/* Where the handset was. Shown as one sentence and NEVER as a pass or
          a fail: a doctor at the bedside whose phone never found a satellite
          looks exactly like a doctor who was not there. */}
      {record.patientAbsentWhere && (
        <p className="mt-0.5 text-xs text-purple-700">
          <MapPin className="mr-1 inline h-3 w-3" aria-hidden="true" />
          {record.patientAbsentWhere.sentence}
          {record.patientAbsentWhere.mapUrl && (
            <>
              {' '}
              <a
                href={record.patientAbsentWhere.mapUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium underline"
              >
                See it on a map
              </a>
            </>
          )}
        </p>
      )}

      {/* Unanswered: say so plainly, because "asked and ignored" and "asked
          and answered" are the same blank space otherwise. */}
      {!answered && (
        <p className="mt-1 text-xs text-purple-800">
          Still unreviewed: the patient has not been seen. The surgical team has been asked to
          produce them or to declare it a day case, and has not yet answered.
        </p>
      )}

      {answered && (
        <div className="mt-2 rounded-md border border-sky-200 bg-sky-50 p-2">
          <p className="text-sm font-medium text-sky-900">
            <MessageSquareReply className="mr-1 inline h-4 w-4" aria-hidden="true" />
            {answered.label}
            {answer?.absenceAnsweredByName ? ` — ${answer.absenceAnsweredByName}` : ''}
            {answer?.absenceAnsweredAt
              ? ` at ${withDate ? absentStamp(answer.absenceAnsweredAt) : absentClock(answer.absenceAnsweredAt)}`
              : ''}
          </p>
          {answer?.absenceAnswerDetail && (
            <p className="mt-0.5 whitespace-pre-wrap text-sm text-sky-900">
              {answer.absenceAnswerDetail}
            </p>
          )}
          <p className="mt-1 text-xs text-sky-800">
            <CalendarClock className="mr-1 inline h-3 w-3" aria-hidden="true" />
            {answered.whatHappensNext}
          </p>
        </div>
      )}
    </div>
  );
}
