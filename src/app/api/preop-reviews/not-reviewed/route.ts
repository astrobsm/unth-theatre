// ============================================================
// One day's booked cases that nobody has reviewed, and who was on
// ------------------------------------------------------------
//   GET ?date=YYYY-MM-DD
//
// The pre-operative reviews screen already shows "3 still to review" per
// specialty. This is the same question answered as a document: which cases,
// whose they are, and which anaesthetists were on the list that day.
//
// WHY THE TEAM AND NOT ONLY THE CASES. A list of unreviewed cases with no
// team beside it invites the reader to guess who should have done them. The
// roster says who was covering each specialty, and printing it turns a
// complaint into something answerable: either the rostered team did not
// review their list, or nobody was rostered to it, and those need different
// remedies from different people.
//
// IT READS THE SAME RECORDS AS THE ESCALATION REPORT. collectCaseReadiness
// filters on Surgery.scheduledDate and nothing else, so this screen and
// Outstanding Duties cannot disagree about which cases were unreviewed on a
// given day — they did disagree, when each duty collector filtered on its own
// copy of the date.
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/apiMiddleware';
import { collectCaseReadiness } from '@/lib/dutyEscalation/collectCases.server';
import { buildCaseReadiness } from '@/lib/dutyEscalation/byCase';
import { getAnaesthetistTeamsForDate, selectTeam } from '@/lib/anaesthetistTeam';
import { rangeLabel } from '@/lib/dutyEscalation/report';

export const dynamic = 'force-dynamic';

/**
 * WHO MAY EXPORT A LIST NAMING ANAESTHETISTS.
 *
 * The two anaesthesia grades, whose list it is, plus theatre management and
 * the offices that act on it. Surgeons can see the reviews screen — they need
 * to know whether their own case is reviewed — but a document naming which
 * anaesthetists did not review is a departmental matter, and handing every
 * surgeon a one-click export of it would make this a weapon between
 * specialties rather than a record within one.
 */
const EXPORT_ROLES = [
  'ANAESTHETIST',
  'CONSULTANT_ANAESTHETIST',
  'HEAD_OF_ANAESTHESIA',
  'THEATRE_MANAGER',
  'THEATRE_CHAIRMAN',
  'CHIEF_MEDICAL_DIRECTOR',
  'CMAC',
  'DC_MAC',
  'ADMIN',
  'SYSTEM_ADMINISTRATOR',
] as const;

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const watToday = () => new Date(Date.now() + 60 * 60_000).toISOString().slice(0, 10);

export async function GET(request: NextRequest) {
  const { error } = await requireRole(EXPORT_ROLES as never);
  if (error) return error;

  try {
    const date = request.nextUrl.searchParams.get('date') ?? watToday();
    if (!isDay(date)) {
      return NextResponse.json({ error: 'Give the date as YYYY-MM-DD.' }, { status: 400 });
    }

    const cases = buildCaseReadiness(date, date, await collectCaseReadiness(date, date));
    const unreviewed = cases.rows.filter((r) => !r.reviewed);

    // ── WHO WAS ON, per specialty that actually has a case ──────────────
    //
    // Only the specialties on this list. A roster dump of the whole
    // department would bury the three teams the reader needs.
    const teams = await getAnaesthetistTeamsForDate(new Date(`${date}T12:00:00.000Z`));
    const units = Array.from(new Set(
      cases.rows.concat(unreviewed).map((r) => (r.unit ?? '').trim()).filter(Boolean),
    ));
    const onTheList = units.map((unit) => {
      const team = selectTeam(teams, unit);
      return {
        unit,
        subspecialty: team.subspecialty,
        /** allocated | subspecialty | on-call | none — the page says which. */
        source: team.source,
        consultant: team.consultant?.name ?? null,
        seniorRegistrar: team.seniorRegistrar?.name ?? null,
        registrar: team.registrar?.name ?? null,
      };
    });

    return NextResponse.json({
      date,
      periodLabel: rangeLabel(date, date),
      casesInPeriod: cases.casesInPeriod,
      notReviewed: unreviewed.length,
      rows: unreviewed,
      byReviewer: cases.byReviewer,
      byUnit: cases.byUnit,
      anaesthetistTeams: onTheList,
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[preop-reviews/not-reviewed] failed:', err);
    return NextResponse.json({ error: 'Could not build the list.' }, { status: 500 });
  }
}
