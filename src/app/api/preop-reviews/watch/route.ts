// ============================================================
// Tomorrow's reviews: who is expected, who has done one, and handing back
// ------------------------------------------------------------
// GET is the tracking board — for each case on a day, the anaesthetist the
// case names, how that name was arrived at, whether a review exists, and
// where the case stands against the 7pm and 9pm deadlines.
//
// POST carries the two actions the rule needs and nothing else wrote:
//
//   handback — "I cannot review this." Records it and tells the HOD. Allowed
//   after 7pm, but then recorded as late, because refusing the declaration
//   would leave the anaesthetist no way to say the true thing and would make
//   the 9pm finding worse rather than better. The rules already distinguish
//   handed-back-in-time from handed-back-too-late.
//
//   reassign — the HOD naming somebody else. Theirs alone: an anaesthetist
//   who could hand a case to a colleague directly would be choosing their own
//   replacement, and the rule exists precisely so that a person who can see
//   the whole rota makes that choice.
//
//   patient-absent — "I went, and the patient was not in the ward." Added
//   3 November after two urology cases listed for the next morning turned out
//   not to be in their ward: day cases, most likely, never admitted. The
//   review form then asked for a fitness decision, which nobody can honestly
//   give about a patient they have not seen, so the review could not be
//   finished and the case read as though no anaesthetist had been near it.
//
//   This records the visit instead, with the handset's position behind it, and
//   writes to the people who can produce the patient. It does NOT mark the
//   case reviewed — the patient still has not been seen, and the morning team
//   must be able to see that. What it changes is who answers for it at 9pm.
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import prisma from '@/lib/prisma';
import { watDay, watDayRange } from '@/lib/watDay';
import { pushToUsers } from '@/lib/pushAll';
import { classifyAnaesthetistAssignment, type RosterRow } from '@/lib/anaesthetistAssignment';
import { getAnaesthetistTeamsForDate, subspecialtyForUnit } from '@/lib/anaesthetistTeam';
import { expectedReviewersFor } from '@/lib/anaesthesia/expectedReviewers';
import { buildReviewChaseMessage, registerForState } from '@/lib/anaesthesia/reviewChaseMessage';
import { fixColumns, summariseReviewLocation, tidyReason } from '@/lib/anaesthesia/reviewLocation';
import {
  buildPatientAbsentMessage,
  buildPatientAbsentNotice,
} from '@/lib/anaesthesia/patientAbsentMessage';
import { roleAllowed } from '@/lib/roleGroups';
import {
  ABSENCE_ANSWERS, absenceAnswerOption, absenceAnswerProblem, answerFlagsDayCase,
  describeAbsenceAnswer,
} from '@/lib/anaesthesia/absenceAnswer';
import {
  reviewWatchState, handbackDeadline, reviewDeadline, bookedTooLateToReview,
  type ReviewWatchInput,
} from '@/lib/anaesthesia/reviewWatch';
import {
  buildHodBriefing, briefingProblem, briefingSummary, splitForBriefing,
  type BriefCase,
} from '@/lib/anaesthesia/hodBriefing';

export const dynamic = 'force-dynamic';

/** Who may name a replacement. The rule says the HOD; admins can act for them. */
const MAY_REASSIGN = [
  'HEAD_OF_ANAESTHESIA', 'ADMIN', 'SYSTEM_ADMINISTRATOR', 'THEATRE_MANAGER',
];

/**
 * Who may write to a defaulting reviewer.
 *
 * The same people who may reassign, plus the head of surgery -- the surgical
 * team is the party left exposed by a missing review, and the message says so
 * on their behalf. Deliberately not every anaesthetist: a chase that any
 * colleague can fire is a chase nobody reads.
 */
const MAY_CHASE = [
  'HEAD_OF_ANAESTHESIA', 'ADMIN', 'SYSTEM_ADMINISTRATOR', 'THEATRE_MANAGER',
  'THEATRE_CHAIRMAN',
];

/**
 * Who may record "I went and the patient was not there".
 *
 * Any anaesthetist, not only the one the case names. The person who walks to
 * the ward is usually the registrar on the roster rather than the consultant
 * the booking carries, and a rule that only let the named person record it
 * would mean the doctor who actually went could not say so. The record names
 * whoever made it, which is what makes that safe.
 */
const MAY_RECORD_ABSENCE = [
  'ANAESTHETIST', 'CONSULTANT_ANAESTHETIST', 'HEAD_OF_ANAESTHESIA',
  'ADMIN', 'SYSTEM_ADMINISTRATOR', 'THEATRE_MANAGER',
];

/**
 * Who may write the whole day's unreviewed list to the head of department.
 *
 * Management and the chairman, not the head of anaesthesia themselves --
 * this is a letter TO that post, and a post that writes to itself is a
 * letter nobody acts on. The head of surgery is in because the surgical
 * list is the party left exposed by a morning of unreviewed cases.
 */
const MAY_BRIEF_HOD = [
  'ADMIN', 'SYSTEM_ADMINISTRATOR', 'THEATRE_MANAGER', 'THEATRE_CHAIRMAN',
  'HEAD_OF_SURGERY', 'CMAC', 'DC_MAC',
];

/**
 * Who may NAME the head of anaesthesia.
 *
 * ADMIN alone, because naming them is a role change and PATCH
 * /api/users/[id] -- the one place in this system that changes a role --
 * allows ADMIN and nobody else. Listed here so the button matches the rule
 * that will actually be applied, rather than appearing for somebody who
 * will then be refused.
 */
const MAY_ASSIGN_HOD = ['ADMIN'];

/**
 * Who may answer "where is this patient?".
 *
 * THE PEOPLE THE QUESTION IS ACTUALLY PUT TO. The message goes to whoever
 * booked the case and the surgeon on it, so those are the people who must be
 * able to answer it; the ward sister is here because she is very often the
 * only person who knows where a patient has been taken, and making her relay
 * it through a consultant is how an answer takes until morning.
 *
 * ANAESTHETISTS ARE DELIBERATELY NOT ON THIS LIST, including the one who
 * recorded the absence. They asked the question. A screen that let the asker
 * answer it would let a case be flagged a day case by the only party with an
 * interest in not making a second journey -- and "it was a day case" is the
 * answer that stops anybody being sent to the ward again.
 */
// Gated with roleAllowed, NOT list.includes: a plain includes cannot see
// ROLE_INHERITS, so a Head of Surgery -- who inherits CONSULTANT_SURGEON --
// would be locked out of answering a question put to their own firm, with
// nothing on the screen to say why. The guard in houseOfficerAccess.test.ts
// caught exactly that here.
const MAY_ANSWER_ABSENCE = [
  'SURGEON', 'CONSULTANT_SURGEON', 'HEAD_OF_SURGERY',
  'WARD_NURSE_IN_CHARGE',
  'ADMIN', 'SYSTEM_ADMINISTRATOR', 'THEATRE_MANAGER',
];

const WATCHED = ['SCHEDULED', 'IN_HOLDING_AREA', 'READY_FOR_THEATRE'] as const;

/** A WAT wall-clock time, as "16:40". The deadlines are all Enugu time. */
function watTime(at: Date): string {
  return at.toLocaleTimeString('en-GB', {
    timeZone: 'Africa/Lagos', hour: '2-digit', minute: '2-digit',
  });
}

/** A unit name that names no unit. Saves a pointless lookup per case. */
const s0 = (v: string) => !v.trim() || /^unassigned/i.test(v.trim());

/** Tomorrow, in WAT. What the board opens on. */
function tomorrow(): string {
  const [y, m, d] = watDay(new Date()).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/**
 * THE BOARD, BUILT ONCE.
 *
 * GET renders it and the head-of-department briefing reads it. Pulled into
 * one function rather than written twice, because the only thing worse than
 * a board that is wrong is a briefing to the head of department that
 * disagrees with the board it was sent from -- and two hand-maintained
 * copies of a state machine disagree eventually. The booking wizard in this
 * same repository keeps two orderings of one step list and they are already
 * transposed.
 */
async function boardFor(day: string, now: Date, viewerId: string) {
  const { start, end } = watDayRange(day);

    const surgeries = await prisma.surgery.findMany({
      where: { scheduledDate: { gte: start, lt: end }, status: { in: [...WATCHED] } },
      orderBy: [{ unit: 'asc' }, { scheduledTime: 'asc' }],
      select: {
        id: true, procedureName: true, scheduledDate: true, scheduledTime: true,
        createdAt: true, status: true, unit: true, subspecialty: true,
        anesthetistId: true,
        patient: { select: { name: true, folderNumber: true, ward: true } },
        anesthetist: { select: { id: true, fullName: true, phoneNumber: true } },
        surgeon: { select: { fullName: true } },
        preOpReviews: {
          select: {
            id: true, reviewDate: true, anesthetistId: true, anesthetistName: true, status: true,
            reviewerLatitude: true, reviewerLongitude: true, reviewerAccuracyM: true,
            reviewerFixVerdict: true, reviewerDistanceM: true,
            reviewerLocationUnavailableReason: true,
          },
          take: 1,
        },
        reviewAssignment: true,
      },
    });

    const rosterRows: RosterRow[] = (await prisma.roster.findMany({
      where: {
        date: new Date(`${day}T00:00:00.000Z`),
        staffCategory: 'ANAESTHETISTS',
        status: 'PUBLISHED',
      },
      select: { userId: true, shift: true, subRole: true },
    })).map((r) => ({ userId: r.userId, shift: String(r.shift), subRole: r.subRole }));

    // WHO IS EXPECTED TO REVIEW. The registrar and senior registrar rostered
    // to the case's specialty that day -- not the consultant.
    //
    // This board used to name whoever was on the booking, which is usually
    // the consultant, because that is who the booking route fills in. So it
    // asked the wrong person for the review and then recorded the wrong
    // person as having missed it. The consultant approves; the registrar and
    // senior registrar do the pre-operative assessment.
    const teams = await getAnaesthetistTeamsForDate(new Date(`${day}T12:00:00.000Z`));

    // One lookup per distinct unit, not per case: a list of eleven cases in
    // four units is four queries, not eleven.
    const unitNames = Array.from(new Set(
      surgeries.map((s) => s.unit).filter((u): u is string => !!u && !s0(u)),
    ));
    const subForUnit = new Map<string, string | null>();
    for (let i = 0; i < unitNames.length; i += 1) {
      subForUnit.set(unitNames[i], await subspecialtyForUnit(unitNames[i]));
    }

    const cases = surgeries.map((s) => {
      const review = s.preOpReviews[0] ?? null;
      const a = s.reviewAssignment;
      const assignmentSource = classifyAnaesthetistAssignment({
        anaesthetistId: s.anesthetistId,
        subspecialty: s.subspecialty,
        rosterRows,
      });
      const input: ReviewWatchInput = {
        surgeryDate: s.scheduledDate,
        bookedAt: s.createdAt,
        status: s.status,
        expectedReviewerId: s.anesthetistId,
        assignmentSource,
        reviewedAt: review?.reviewDate ?? null,
        patientAbsentAt: a?.patientAbsentAt ?? null,
        patientAbsentById: a?.patientAbsentById ?? null,
        handedBackAt: a?.handedBackAt ?? null,
        reassignedToId: a?.reassignedToId ?? null,
      };
      const reviewers = expectedReviewersFor({
        subspecialty: s.subspecialty || subForUnit.get(s.unit || '') || s.unit || null,
        teams,
        namedOnCase: s.anesthetist
          ? { userId: s.anesthetist.id, name: s.anesthetist.fullName, phone: s.anesthetist.phoneNumber, seniority: null, role: null }
          : null,
      });

      return {
        surgeryId: s.id,
        procedureName: s.procedureName,
        scheduledTime: s.scheduledTime,
        unit: s.unit,
        subspecialty: s.subspecialty,
        patient: s.patient,
        surgeonName: s.surgeon?.fullName ?? null,
        // Kept so nothing reading the old shape breaks; it is now the first
        // of the people below rather than the consultant on the booking.
        expectedReviewer: reviewers.reviewers[0]
          ? { id: reviewers.reviewers[0].userId, fullName: reviewers.reviewers[0].name }
          : null,
        expectedReviewers: reviewers.reviewers.map((r) => ({
          id: r.userId, fullName: r.name, phone: r.phone, grade: r.grade,
        })),
        reviewerSource: reviewers.source,
        assignmentSource,
        reviewedAt: review?.reviewDate ?? null,
        reviewedByName: review?.anesthetistName ?? null,
        reviewId: review?.id ?? null,
        // Where the review was entered from, and where the ward visit was
        // claimed from. Shown as one line each, never as a pass or a fail:
        // a doctor at the bedside whose handset never found a satellite looks
        // exactly like a doctor who was not there.
        reviewedWhere: review
          ? summariseReviewLocation({
            latitude: review.reviewerLatitude,
            longitude: review.reviewerLongitude,
            accuracyM: review.reviewerAccuracyM,
            unavailableReason: review.reviewerLocationUnavailableReason,
          }, 'Entered')
          : null,
        patientAbsentAt: a?.patientAbsentAt ?? null,
        patientAbsentByName: a?.patientAbsentByName ?? null,
        patientAbsentReason: a?.patientAbsentReason ?? null,
        patientAbsentWhere: a?.patientAbsentAt
          ? summariseReviewLocation({
            latitude: a.patientAbsentLatitude,
            longitude: a.patientAbsentLongitude,
            accuracyM: a.patientAbsentAccuracyM,
            unavailableReason: a.patientAbsentLocationUnavailable,
          }, 'The ward visit was recorded')
          : null,
        absenceAnswer: a?.absenceAnswer ?? null,
        absenceAnswerDetail: a?.absenceAnswerDetail ?? null,
        absenceAnsweredAt: a?.absenceAnsweredAt ?? null,
        absenceAnsweredByName: a?.absenceAnsweredByName ?? null,
        handedBackAt: a?.handedBackAt ?? null,
        handedBackReason: a?.handedBackReason ?? null,
        reassignedToName: a?.reassignedToName ?? null,
        lapsedAt: a?.lapsedAt ?? null,
        lapseGround: a?.lapseGround ?? null,
        state: reviewWatchState(input, now),
        bookedTooLate: bookedTooLateToReview(input),
        // "Mine" now follows the people who are actually expected to do it.
        mine: reviewers.reviewers.some((r) => r.userId === viewerId)
          || s.anesthetistId === viewerId
          || a?.reassignedToId === viewerId,
      };
    });

    return { cases, rosterPublished: rosterRows.length > 0 };
}

export async function GET(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const dayParam = searchParams.get('day');
  const day = dayParam && /^\d{4}-\d{2}-\d{2}$/.test(dayParam) ? dayParam : tomorrow();
  const now = new Date();

  try {
    const { cases, rosterPublished } = await boardFor(day, now, session.user.id);

    return NextResponse.json({
      day,
      handbackBy: handbackDeadline(`${day}T00:00:00.000Z`),
      reviewBy: reviewDeadline(`${day}T00:00:00.000Z`),
      rosterPublished,
      canReassign: MAY_REASSIGN.includes(session.user.role),
      canChase: MAY_CHASE.includes(session.user.role),
      canRecordAbsence: MAY_RECORD_ABSENCE.includes(session.user.role),
      canAnswerAbsence: roleAllowed(session.user.role, MAY_ANSWER_ABSENCE),
      canBriefHod: MAY_BRIEF_HOD.includes(session.user.role),
      canAssignHod: MAY_ASSIGN_HOD.includes(session.user.role),
      cases,
    });
  } catch (error) {
    console.error('preop watch board failed:', error);
    return NextResponse.json({ error: 'Could not read the board' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: 'Malformed request' }, { status: 400 });
  }

  const surgeryId = typeof body.surgeryId === 'string' ? body.surgeryId : '';
  const action = String(body.action ?? '');

  /**
   * THE WHOLE DAY, TO THE HEAD OF DEPARTMENT.
   *
   * Handled before the per-case guard below, because this one is about the
   * board rather than about a case -- it carries a day, not a surgeryId.
   *
   * The list is recomputed here from the database through the same
   * boardFor() the screen is drawn from. Never taken from the request: a
   * client that could name the cases could write to the head of department
   * about reviews that exist, and a briefing that names one doctor wrongly
   * is the last briefing from this system anybody reads.
   */
  if (action === 'brief-hod') {
    if (!MAY_BRIEF_HOD.includes(session.user.role)) {
      return NextResponse.json(
        {
          error: 'Only theatre management, the chairman or the head of surgery can '
            + 'write the day\u2019s unreviewed list to the head of department.',
        },
        { status: 403 },
      );
    }

    const asked = typeof body.day === 'string' ? body.day : '';
    const briefDay = /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : tomorrow();
    const at = new Date();

    const { cases } = await boardFor(briefDay, at, session.user.id);
    const brief: BriefCase[] = cases.map((c) => ({
      patientName: c.patient?.name ?? null,
      folderNumber: c.patient?.folderNumber ?? null,
      procedureName: c.procedureName,
      scheduledTime: c.scheduledTime,
      unit: c.unit,
      surgeonName: c.surgeonName,
      state: c.state,
      reviewers: c.expectedReviewers.map((r) => ({ name: r.fullName, grade: r.grade })),
      reassignedToName: c.reassignedToName,
      handedBackAt: c.handedBackAt ? String(c.handedBackAt) : null,
      handedBackReason: c.handedBackReason,
      patientAbsentByName: c.patientAbsentByName,
      patientAbsentReason: c.patientAbsentReason,
    }));

    // Nothing to send is an answer, not a failure. A briefing sent on a day
    // when every case has a review is how these stop being read.
    const problem = briefingProblem(brief);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });

    const hods = await prisma.user.findMany({
      where: { role: 'HEAD_OF_ANAESTHESIA', status: 'APPROVED' },
      select: { id: true, fullName: true, phoneNumber: true },
    });

    const common = {
      day: briefDay,
      handbackBy: handbackDeadline(`${briefDay}T00:00:00.000Z`),
      reviewBy: reviewDeadline(`${briefDay}T00:00:00.000Z`),
      cases: brief,
      senderName: session.user.name ?? null,
      senderRole: 'Theatre Management',
      now: at,
    };

    const whatsapp: { id: string; name: string; number: string | null; text: string }[] = [];
    for (const h of hods) {
      const text = buildHodBriefing({ ...common, hodName: h.fullName });
      // In-app first, so the briefing exists whether or not WhatsApp opens.
      await prisma.notification.create({
        data: {
          userId: h.id,
          type: 'PREOP_REVIEW_WATCH',
          title: 'Unreviewed cases on tomorrow\u2019s list',
          message: text,
          link: '/dashboard/preop-reviews/watch',
        },
      }).catch(() => undefined);
      await pushToUsers([h.id], {
        title: 'Unreviewed cases need a reviewer named',
        body: briefingSummary(brief),
        url: '/dashboard/preop-reviews/watch',
      }).catch(() => undefined);
      whatsapp.push({ id: h.id, name: h.fullName, number: h.phoneNumber, text });
    }

    /*
      NOBODY HOLDS THE POST.

      Said out loud rather than reported as a send. Every HOD notification
      in this route -- hand-backs, ward absences, and now this -- is written
      to whoever holds HEAD_OF_ANAESTHESIA, so when no account does, all of
      them have been going nowhere quietly. The text is still returned so it
      can be sent by hand, and the answer names the cure.
    */
    const text = hods.length > 0
      ? whatsapp[0].text
      : buildHodBriefing({ ...common, hodName: null });

    await prisma.auditLog.create({
      data: {
        userId: session.user.id,
        action: 'PREOP_REVIEW_HOD_BRIEFED',
        tableName: 'preop_review_assignments',
        recordId: briefDay,
        changes: JSON.stringify({
          day: briefDay,
          summary: briefingSummary(brief),
          unreviewed: splitForBriefing(brief).unreviewed.length,
          sentTo: hods.map((h) => ({ id: h.id, name: h.fullName })),
        }),
      },
    }).catch(() => undefined);

    return NextResponse.json({
      message: hods.length > 0
        ? `Written to ${hods.map((h) => h.fullName).join(', ')}. ${briefingSummary(brief)}`
        : 'NOBODY holds the Head of Anaesthesia post, so this reached no inbox. '
          + 'The message is below to send by hand \u2014 and use \u201cName the Head of '
          + 'Anaesthesia\u201d above, because hand-backs and ward-absence notices have '
          + 'been going nowhere for the same reason.',
      whatsapp,
      text,
      noHod: hods.length === 0,
      summary: briefingSummary(brief),
    });
  }

  if (!surgeryId) return NextResponse.json({ error: 'Which case?' }, { status: 400 });

  const surgery = await prisma.surgery.findUnique({
    where: { id: surgeryId },
    select: {
      id: true, procedureName: true, scheduledDate: true, scheduledTime: true,
      anesthetistId: true, surgeonId: true, bookedById: true, bookedByName: true,
      patient: { select: { name: true, folderNumber: true, ward: true } },
      surgeon: { select: { id: true, fullName: true, phoneNumber: true } },
    },
  });
  if (!surgery) return NextResponse.json({ error: 'No such case.' }, { status: 404 });

  const day = watDay(surgery.scheduledDate);
  const now = new Date();

  if (action === 'handback') {
    const isAssigned = surgery.anesthetistId === session.user.id;
    const canActFor = MAY_REASSIGN.includes(session.user.role);
    if (!isAssigned && !canActFor) {
      return NextResponse.json(
        { error: 'Only the anaesthetist assigned to this case can hand it back.' },
        { status: 403 },
      );
    }
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 5) {
      return NextResponse.json(
        { error: 'Say briefly why you cannot review it — the HOD needs it to decide who can.' },
        { status: 400 },
      );
    }

    const late = now.getTime() > handbackDeadline(surgery.scheduledDate).getTime();

    await prisma.preopReviewAssignment.upsert({
      where: { surgeryId },
      create: {
        surgeryId,
        surgeryDate: new Date(`${day}T00:00:00.000Z`),
        expectedReviewerId: surgery.anesthetistId,
        handedBackAt: now,
        handedBackById: session.user.id,
        handedBackReason: reason,
      },
      update: {
        handedBackAt: now,
        handedBackById: session.user.id,
        handedBackReason: reason,
        // Handing back again undoes a previous reassignment, so the HOD is
        // asked afresh rather than the case appearing already covered.
        reassignedToId: null, reassignedToName: null, reassignedAt: null,
      },
    });

    const label = `${surgery.patient?.name ?? 'Patient'} `
      + `(${surgery.patient?.folderNumber ?? '—'}) — ${surgery.procedureName}, listed ${day}`;

    const hods = await prisma.user.findMany({
      where: { role: 'HEAD_OF_ANAESTHESIA', status: 'APPROVED' },
      select: { id: true },
    });
    for (const h of hods) {
      await prisma.notification.create({
        data: {
          userId: h.id,
          type: 'PREOP_REVIEW_HANDBACK',
          title: late
            ? 'Case handed back AFTER the 7pm deadline'
            : 'A case needs another anaesthetist to review it',
          message: `${label}. Reason: ${reason}`
            + (late ? ' This was declared after 7pm, which leaves little time to reassign.' : ''),
          link: '/dashboard/preop-reviews/watch',
        },
      }).catch(() => undefined);
      await pushToUsers([h.id], {
        title: late ? 'Handed back after 7pm' : 'A case needs reassigning',
        body: label,
        url: '/dashboard/preop-reviews/watch',
      }).catch(() => undefined);
    }

    return NextResponse.json({
      ok: true, late,
      message: hods.length === 0
        ? 'Recorded — but no Head of Anaesthesia account exists, so nobody was notified. '
          + 'Tell the HOD directly.'
        : late
          ? 'Recorded and the HOD notified. Note this was after 7pm, so it is recorded as late.'
          : 'Recorded and the HOD notified.',
    });
  }

  // ------------------------------------------------------------------
  // patient-absent -- attended, and there was nobody in the bed
  // ------------------------------------------------------------------
  if (action === 'patient-absent') {
    if (!MAY_RECORD_ABSENCE.includes(session.user.role)) {
      return NextResponse.json(
        { error: 'Only an anaesthetist can record that a patient was not in the ward.' },
        { status: 403 },
      );
    }

    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 5) {
      return NextResponse.json({
        error: 'Say briefly what you found — "not yet admitted", "away for imaging", '
          + '"ward says day case". The surgical team needs it to know what to do.',
      }, { status: 400 });
    }

    // Already reviewed? Then this is somebody looking at a stale screen, and
    // writing an absence over a completed review would undo a real record.
    const existingReview = await prisma.preOperativeAnestheticReview.findUnique({
      where: { surgeryId },
      select: { id: true, anesthetistName: true, reviewDate: true },
    });
    if (existingReview) {
      return NextResponse.json({
        error: `This case already has a review, entered by `
          + `${existingReview.anesthetistName || 'an anaesthetist'}. Open it from the list `
          + 'rather than recording a ward visit against it.',
      }, { status: 409 });
    }

    // The position, assessed here. A client that could name its own verdict
    // could claim to have been on site from anywhere.
    const raw = (body.fix ?? {}) as Record<string, unknown>;
    const fix = fixColumns({
      latitude: typeof raw.latitude === 'number' ? raw.latitude : null,
      longitude: typeof raw.longitude === 'number' ? raw.longitude : null,
      accuracyM: typeof raw.accuracyM === 'number' ? raw.accuracyM : null,
      unavailableReason: typeof raw.unavailableReason === 'string' ? raw.unavailableReason : null,
    });

    await prisma.preopReviewAssignment.upsert({
      where: { surgeryId },
      create: {
        surgeryId,
        surgeryDate: new Date(`${day}T00:00:00.000Z`),
        expectedReviewerId: surgery.anesthetistId,
        patientAbsentAt: now,
        patientAbsentById: session.user.id,
        patientAbsentByName: session.user.name || null,
        patientAbsentReason: tidyReason(reason, 500),
        patientAbsentLatitude: fix.latitude,
        patientAbsentLongitude: fix.longitude,
        patientAbsentAccuracyM: fix.accuracyM,
        patientAbsentFixVerdict: fix.fixVerdict,
        patientAbsentDistanceM: fix.distanceM,
        patientAbsentLocationUnavailable: fix.unavailableReason,
      },
      update: {
        // A second visit overwrites the first: the latest attempt is the one
        // the evening watch and the morning team need, and the audit log keeps
        // the earlier one.
        patientAbsentAt: now,
        patientAbsentById: session.user.id,
        patientAbsentByName: session.user.name || null,
        patientAbsentReason: tidyReason(reason, 500),
        patientAbsentLatitude: fix.latitude,
        patientAbsentLongitude: fix.longitude,
        patientAbsentAccuracyM: fix.accuracyM,
        patientAbsentFixVerdict: fix.fixVerdict,
        patientAbsentDistanceM: fix.distanceM,
        patientAbsentLocationUnavailable: fix.unavailableReason,
      },
    });

    const longDay = new Date(`${day}T12:00:00.000Z`).toLocaleDateString('en-GB', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Lagos',
    });
    const facts = {
      attendedByName: session.user.name ?? null,
      patientName: surgery.patient?.name ?? null,
      folderNumber: surgery.patient?.folderNumber ?? null,
      ward: surgery.patient?.ward ?? null,
      procedureName: surgery.procedureName,
      surgeryDay: longDay,
      scheduledTime: surgery.scheduledTime,
      attendedAtLabel: watTime(now),
      reason,
    };

    // Who can produce the patient: whoever booked it and the surgeon on it.
    // The HOD of Anaesthesia is told as well, because the case will still be
    // unreviewed at 9pm and they are the one who hears about that.
    const people: Array<{ id: string; name: string; phone: string | null; why: string }> = [];
    const seen = new Set<string>();
    const add = (u: { id: string; fullName: string; phoneNumber: string | null } | null, why: string) => {
      if (!u || seen.has(u.id)) return;
      seen.add(u.id);
      people.push({ id: u.id, name: u.fullName, phone: u.phoneNumber, why });
    };

    if (surgery.bookedById) {
      add(await prisma.user.findUnique({
        where: { id: surgery.bookedById },
        select: { id: true, fullName: true, phoneNumber: true },
      }), 'Booked the case');
    }
    add(surgery.surgeon ?? null, 'Surgeon on the case');

    const notice = buildPatientAbsentNotice({ ...facts, recipientName: null });
    for (const p of people) {
      await prisma.notification.create({
        data: {
          userId: p.id,
          type: 'PREOP_REVIEW_WATCH',
          title: 'Your patient was not in the ward for anaesthetic review',
          message: notice,
          link: `/dashboard/surgeries/${surgeryId}`,
        },
      }).catch(() => undefined);
      await pushToUsers([p.id], {
        title: 'Patient not in the ward for anaesthetic review',
        body: `${surgery.patient?.name ?? 'A patient'} — ${surgery.procedureName}`,
        url: `/dashboard/surgeries/${surgeryId}`,
      }).catch(() => undefined);
    }

    const hods = await prisma.user.findMany({
      where: { role: 'HEAD_OF_ANAESTHESIA', status: 'APPROVED' },
      select: { id: true },
    });
    for (const h of hods) {
      await prisma.notification.create({
        data: {
          userId: h.id,
          type: 'PREOP_REVIEW_WATCH',
          title: 'A listed patient was not in the ward to be reviewed',
          message: `${notice} Recorded by ${session.user.name ?? 'an anaesthetist'}; `
            + 'the surgical team has been written to.',
          link: '/dashboard/preop-reviews/watch',
        },
      }).catch(() => undefined);
    }

    // What happened and who was told. An attendance claim that left no trace
    // would be worth nothing to the person who made it.
    await prisma.auditLog.create({
      data: {
        userId: session.user.id,
        action: 'PREOP_REVIEW_PATIENT_ABSENT',
        tableName: 'preop_review_assignments',
        recordId: surgeryId,
        changes: JSON.stringify({
          surgeryDay: day,
          attendedAt: now.toISOString(),
          reason,
          fixVerdict: fix.fixVerdict,
          distanceM: fix.distanceM,
          accuracyM: fix.accuracyM,
          locationUnavailable: fix.unavailableReason,
          told: people.map((p) => ({ id: p.id, name: p.name, why: p.why })),
        }),
      },
    }).catch(() => undefined);

    const where = summariseReviewLocation({
      latitude: fix.latitude, longitude: fix.longitude, accuracyM: fix.accuracyM,
      unavailableReason: fix.unavailableReason,
    }, 'The visit was recorded');

    return NextResponse.json({
      ok: true,
      recordedAt: now,
      where: { label: where.label, sentence: where.sentence, mapUrl: where.mapUrl },
      // The anaesthetist taps these to send it themselves. The record above is
      // already written, so a blocked pop-up can only leave the message
      // unsent — never sent and unrecorded.
      whatsapp: people.map((p) => ({
        id: p.id,
        name: p.name,
        number: p.phone,
        text: buildPatientAbsentMessage({ ...facts, recipientName: p.name }),
      })),
      message: people.length === 0
        ? 'Recorded against the case. Nobody is named as having booked it and it has no '
          + 'surgeon on file, so there was nobody to write to — tell the ward directly.'
        : `Recorded against the case, and ${people.map((p) => p.name).join(' and ')} `
          + `${people.length === 1 ? 'has' : 'have'} been told on the ORM. `
          + 'This case is NOT marked reviewed — the patient still has to be seen.',
    });
  }

  // ── The surgical team answers "where is this patient?" ────────────────
  //
  // The question was asked by somebody who walked to a ward and found an
  // empty bed. Answering it here, rather than on WhatsApp, is the whole
  // point: the morning team reads the case, not the registrar's phone.
  if (action === 'absence-answer') {
    if (!roleAllowed(session.user.role, MAY_ANSWER_ABSENCE)) {
      return NextResponse.json(
        { error: 'This is the surgical team’s answer to give — the team that booked '
          + 'the case, the surgeon on it, or the ward sister.' },
        { status: 403 },
      );
    }

    const answer = typeof body.answer === 'string' ? body.answer : '';
    const detail = typeof body.detail === 'string' ? body.detail : '';

    // Validated with the same function the button uses, so the screen and the
    // server cannot disagree about what counts as an answer.
    const problem = absenceAnswerProblem(answer, detail);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });

    const assignment = await prisma.preopReviewAssignment.findUnique({
      where: { surgeryId },
      select: { patientAbsentAt: true, patientAbsentById: true, patientAbsentByName: true },
    });

    // Nobody has asked. Answering an unasked question would put "it is a day
    // case" against a case no anaesthetist has been unable to find, which is
    // a booking change made through the wrong door.
    if (!assignment?.patientAbsentAt) {
      return NextResponse.json({
        error: 'No one has reported this patient missing from the ward, so there is '
          + 'nothing to answer here. Change the booking itself if the case was listed '
          + 'wrongly.',
      }, { status: 409 });
    }

    const existingReview = await prisma.preOperativeAnestheticReview.findUnique({
      where: { surgeryId },
      select: { id: true, anesthetistName: true },
    });
    if (existingReview) {
      return NextResponse.json({
        error: `This case has since been reviewed by `
          + `${existingReview.anesthetistName || 'an anaesthetist'}. The patient has been `
          + 'found and seen, so there is nothing left to answer.',
      }, { status: 409 });
    }

    const option = absenceAnswerOption(answer)!;
    const now = new Date();
    const flagsDayCase = answerFlagsDayCase(answer);

    // One transaction: the answer and the consequence it carries. A day case
    // recorded without the flag being set would send the next anaesthetist to
    // the same empty bed, which is the exact failure this is here to end.
    await prisma.$transaction(async (tx) => {
      await tx.preopReviewAssignment.update({
        where: { surgeryId },
        data: {
          absenceAnswer: answer,
          absenceAnswerDetail: tidyReason(detail, 500) || null,
          absenceAnsweredAt: now,
          absenceAnsweredById: session.user.id,
          absenceAnsweredByName: session.user.name || null,
        },
      });
      if (flagsDayCase) {
        await tx.surgery.update({
          where: { id: surgeryId },
          // isDayCase only: admissionType lives on the schedule DRAFT, which
          // is the plan a case was built from, not the booked surgery. The
          // booked record carries the one boolean every screen reads.
          data: { isDayCase: true },
        });
      }
    });

    // Tell whoever made the journey. They asked the question and would
    // otherwise find out by opening the board again on the off chance.
    if (assignment.patientAbsentById) {
      await prisma.notification.create({
        data: {
          userId: assignment.patientAbsentById,
          type: 'PREOP_REVIEW_ABSENCE_ANSWERED',
          title: flagsDayCase
            ? 'Answered: it is a day case'
            : 'Answered: where the patient is',
          message: describeAbsenceAnswer(answer, detail, session.user.name || null)
            + (flagsDayCase
              ? ' The case is now flagged as a day case; the review belongs in the '
                + 'holding area before the start.'
              : ' The case is still unreviewed.'),
          link: '/dashboard/preop-reviews/watch',
        },
      }).catch(() => undefined);
    }

    await prisma.auditLog.create({
      data: {
        userId: session.user.id,
        action: 'PREOP_REVIEW_ABSENCE_ANSWERED',
        tableName: 'preop_review_assignments',
        recordId: surgeryId,
        changes: JSON.stringify({
          answer,
          detail,
          answeredAt: now.toISOString(),
          flaggedDayCase: flagsDayCase,
          askedBy: assignment.patientAbsentByName,
        }),
      },
    }).catch(() => undefined);

    return NextResponse.json({
      ok: true,
      answer,
      answeredAt: now,
      flaggedDayCase: flagsDayCase,
      message: flagsDayCase
        ? 'Recorded. The case is now flagged as a day case, so nobody will be sent to a '
          + 'ward for it again, and the review will be done in the holding area before '
          + 'the start.'
        : `Recorded against the case, and ${assignment.patientAbsentByName || 'the '
          + 'anaesthetist'} has been told. ${option.whatHappensNext}`,
    });
  }

  if (action === 'reassign') {
    if (!MAY_REASSIGN.includes(session.user.role)) {
      return NextResponse.json(
        { error: 'Naming a replacement reviewer is the Head of Anaesthesia’s decision.' },
        { status: 403 },
      );
    }
    const toUserId = typeof body.toUserId === 'string' ? body.toUserId : '';
    if (!toUserId) return NextResponse.json({ error: 'Name the anaesthetist.' }, { status: 400 });

    const to = await prisma.user.findUnique({
      where: { id: toUserId }, select: { id: true, fullName: true },
    });
    if (!to) return NextResponse.json({ error: 'No such user.' }, { status: 404 });

    await prisma.preopReviewAssignment.upsert({
      where: { surgeryId },
      create: {
        surgeryId,
        surgeryDate: new Date(`${day}T00:00:00.000Z`),
        expectedReviewerId: surgery.anesthetistId,
        reassignedToId: to.id, reassignedToName: to.fullName,
        reassignedAt: now, reassignedById: session.user.id,
      },
      update: {
        reassignedToId: to.id, reassignedToName: to.fullName,
        reassignedAt: now, reassignedById: session.user.id,
      },
    });

    const label = `${surgery.patient?.name ?? 'Patient'} — ${surgery.procedureName}, listed ${day}`;
    await prisma.notification.create({
      data: {
        userId: to.id,
        type: 'PREOP_REVIEW_ASSIGNED',
        title: 'You have been asked to review a case before tomorrow',
        message: `${label}. The review is due by 9pm this evening.`,
        link: `/dashboard/preop-reviews/new?surgeryId=${surgeryId}`,
      },
    }).catch(() => undefined);
    await pushToUsers([to.id], {
      title: 'Preoperative review reassigned to you',
      body: `${label}. Due by 9pm.`,
      url: `/dashboard/preop-reviews/new?surgeryId=${surgeryId}`,
    }).catch(() => undefined);

    return NextResponse.json({ ok: true, message: `${to.fullName} has been asked to review it.` });
  }

  // ------------------------------------------------------------------
  // chase -- write to the people who were expected to review and did not
  // ------------------------------------------------------------------
  //
  // THE RECORD IS WRITTEN BEFORE THE LINK IS HANDED BACK. A blocked pop-up
  // can then only leave the message unsent; it can never leave it sent and
  // unrecorded. This is the same order the roster chase uses and for the same
  // reason -- the half that matters is the one that survives in the system.
  //
  // WHATSAPP RATHER THAN A QUEUED MESSAGE. A queued WHATSAPP row waits on a
  // provider this installation does not have configured, so "chased" would
  // mean the registrar heard nothing. wa.me reaches them, and it arrives from
  // a person rather than from a system, which for an appeal is the point.
  if (action === 'chase') {
    if (!MAY_CHASE.includes(session.user.role)) {
      return NextResponse.json(
        { error: 'Only the HOD, theatre management or an administrator can chase a review.' },
        { status: 403 },
      );
    }

    const day2 = watDay(surgery.scheduledDate);
    const teams = await getAnaesthetistTeamsForDate(new Date(`${day2}T12:00:00.000Z`));
    const full = await prisma.surgery.findUnique({
      where: { id: surgeryId },
      select: {
        unit: true, subspecialty: true, scheduledTime: true, status: true, createdAt: true,
        anesthetistId: true,
        anesthetist: { select: { id: true, fullName: true, phoneNumber: true } },
        surgeon: { select: { fullName: true } },
        preOpReviews: { select: { reviewDate: true }, take: 1 },
        reviewAssignment: true,
      },
    });
    if (!full) return NextResponse.json({ error: 'No such case.' }, { status: 404 });

    // The state is recomputed here from the database rather than taken from
    // the request. A client that could name the state could chase a colleague
    // who is not late, which is how a chase stops being read.
    const state = reviewWatchState({
      surgeryDate: surgery.scheduledDate,
      bookedAt: full.createdAt,
      status: full.status,
      expectedReviewerId: full.anesthetistId,
      assignmentSource: 'unrostered',
      reviewedAt: full.preOpReviews[0]?.reviewDate ?? null,
      // Without this, management could chase an anaesthetist who had already
      // walked to the ward and recorded that the patient was not in it --
      // which is precisely the chase that makes staff stop reading them.
      patientAbsentAt: full.reviewAssignment?.patientAbsentAt ?? null,
      handedBackAt: full.reviewAssignment?.handedBackAt ?? null,
      reassignedToId: full.reviewAssignment?.reassignedToId ?? null,
    }, now);

    const register = registerForState(state);
    if (!register) {
      return NextResponse.json({
        error: state === 'REVIEWED'
          ? 'This case has already been reviewed.'
          : state === 'PATIENT_NOT_IN_WARD'
            ? 'An anaesthetist already went to the ward for this case and the patient was '
              + 'not there. Chasing them for it is the one thing that will not help — the '
              + 'surgical team has to produce the patient, and they have been written to.'
            : 'This case is not late yet. Chasing somebody who is still within time is how a chase stops being read.',
      }, { status: 400 });
    }

    const resolved = expectedReviewersFor({
      subspecialty: full.subspecialty || (full.unit ? await subspecialtyForUnit(full.unit) : null) || full.unit || null,
      teams,
      namedOnCase: full.anesthetist
        ? { userId: full.anesthetist.id, name: full.anesthetist.fullName, phone: full.anesthetist.phoneNumber, seniority: null, role: null }
        : null,
    });

    if (resolved.reviewers.length === 0) {
      return NextResponse.json({
        error: 'Nobody is named to review this case, so there is nobody to chase. '
          + 'Reassign it instead.',
      }, { status: 400 });
    }

    const longDay = new Date(`${day2}T12:00:00.000Z`).toLocaleDateString('en-GB', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Lagos',
    });

    const whatsapp: { id: string; name: string; number: string | null; text: string }[] = [];

    for (let i = 0; i < resolved.reviewers.length; i += 1) {
      const r = resolved.reviewers[i];
      const text = buildReviewChaseMessage({
        reviewerName: r.name,
        patientName: surgery.patient?.name ?? null,
        folderNumber: surgery.patient?.folderNumber ?? null,
        procedureName: surgery.procedureName,
        surgeryDay: longDay,
        scheduledTime: full.scheduledTime,
        unit: full.unit,
        surgeonName: full.surgeon?.fullName ?? null,
        register,
        fromName: session.user.name ?? null,
        fromRole: 'Theatre Management',
      });

      // In-app first, so the chase exists whether or not WhatsApp opens.
      await prisma.notification.create({
        data: {
          userId: r.userId,
          type: 'PREOP_REVIEW_CHASE',
          title: register === 'MISSED'
            ? 'A pre-operative review has missed the 9pm deadline'
            : 'A pre-operative review is overdue',
          message: text,
          link: `/dashboard/preop-reviews/new?surgeryId=${surgeryId}`,
        },
      }).catch(() => undefined);

      await pushToUsers([r.userId], {
        title: register === 'MISSED' ? 'Review missed the 9pm deadline' : 'Review overdue',
        body: `${surgery.patient?.name ?? 'A patient'} — ${surgery.procedureName}`,
        url: `/dashboard/preop-reviews/new?surgeryId=${surgeryId}`,
      }).catch(() => undefined);

      whatsapp.push({ id: r.userId, name: r.name, number: r.phone, text });
    }

    // Who chased whom, and when. A chase that leaves no trace cannot be shown
    // to have happened, which is exactly the failure the message complains of.
    await prisma.auditLog.create({
      data: {
        userId: session.user.id,
        action: 'PREOP_REVIEW_CHASED',
        tableName: 'preop_review_assignments',
        recordId: surgeryId,
        changes: JSON.stringify({
          register,
          state,
          surgeryDay: day2,
          reviewers: resolved.reviewers.map((r) => ({ id: r.userId, name: r.name, grade: r.grade })),
          reviewerSource: resolved.source,
        }),
      },
    }).catch(() => undefined);

    const reachable = whatsapp.filter((w) => w.number).length;
    return NextResponse.json({
      ok: true,
      whatsapp,
      message: reachable === whatsapp.length
        ? `Written to ${whatsapp.length === 1 ? whatsapp[0].name : `${whatsapp.length} reviewers`}. Opening WhatsApp.`
        : reachable === 0
          ? 'Recorded on their dashboards. None of them has a phone number on file, so there is nothing to open.'
          : `Recorded for all ${whatsapp.length}. Only ${reachable} has a phone number on file.`,
    });
  }

  return NextResponse.json({ error: `Unknown action "${action}".` }, { status: 400 });
}
