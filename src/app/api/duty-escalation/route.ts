// ============================================================
// Outstanding duties over a period — the report, read-only
// ------------------------------------------------------------
//   GET ?from=YYYY-MM-DD&to=YYYY-MM-DD
//
// Three duties, each one a place where a team not doing its part stops
// somebody else working: the pre-operative review, the drug pack, the
// consumable pack. See lib/dutyEscalation/report.ts for why only one of the
// three can name an individual for work that was never done.
//
// WHO MAY ASK. Theatre management and the clinical heads, plus the CMAC and
// the CMD who receive it. Deliberately NOT everybody: the document is unsigned
// by design, and an unsigned report about named colleagues that anybody could
// generate would be a weapon rather than a record.
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/apiMiddleware';
import { collectDutyEvents } from '@/lib/dutyPerformance/collect';
import type { DutyEvent, DutyKey } from '@/lib/dutyPerformance/types';
import {
  ESCALATION_DUTIES,
  buildEscalationReport,
  headline,
  rangeLabel,
  ATTRIBUTION_NOTE,
  UNSIGNED_NOTE,
} from '@/lib/dutyEscalation/report';
// In a lib, not here: a route module may only export the fields Next
// recognises, and an extra one fails `next build` while passing tsc and
// the whole suite. See lib/dutyEscalation/access.ts.
import {
  ESCALATION_ROLES, MAX_RANGE_DAYS, isDay, rangeDays, watMonthAgo, watToday,
} from '@/lib/dutyEscalation/access';
import { collectCaseReadiness } from '@/lib/dutyEscalation/collectCases.server';
import { buildCaseReadiness, caseHeadline } from '@/lib/dutyEscalation/byCase';

export const dynamic = 'force-dynamic';


export async function GET(request: NextRequest) {
  const { error } = await requireRole(ESCALATION_ROLES as never);
  if (error) return error;

  try {
    const url = new URL(request.url);
    const from = url.searchParams.get('from') ?? watMonthAgo();
    const to = url.searchParams.get('to') ?? watToday();

    if (!isDay(from) || !isDay(to)) {
      return NextResponse.json(
        { error: 'Give the dates as YYYY-MM-DD.' },
        { status: 400 },
      );
    }
    if (from > to) {
      return NextResponse.json(
        { error: 'The first date is after the last one.' },
        { status: 400 },
      );
    }
    const days = rangeDays(from, to);
    if (days > MAX_RANGE_DAYS) {
      return NextResponse.json(
        {
          error: `That is ${days} days. This report reads every case in the period across `
            + `three duties, so it is capped at ${MAX_RANGE_DAYS} days — ask for a shorter `
            + 'range, or run it twice.',
        },
        { status: 400 },
      );
    }

    // Three collectors, in parallel. Each one is the SAME query the duty
    // performance board uses, so the two screens cannot disagree about what
    // is outstanding.
    const collected = await Promise.all(
      ESCALATION_DUTIES.map(async (duty) => [duty, await collectDutyEvents(duty, from, to)] as const),
    );
    const eventsByDuty: Partial<Record<DutyKey, DutyEvent[]>> = {};
    for (const [duty, events] of collected) eventsByDuty[duty] = events;

    const report = buildEscalationReport(from, to, eventsByDuty);

    // ── THE SAME DAY, BY CASE ───────────────────────────────────────
    //
    // The sections above are duty EVENTS, which for packing is one row
    // per line item: a day came out as 470 consumable rows and the
    // question disappeared into them. This is the answer to the question
    // actually asked -- which cases are not ready, and whose they are.
    //
    // Built from Surgery.scheduledDate, so the period and the dates on
    // screen are the same field. The duty collectors each filter on their
    // own copy of the operation date, and one day's report came back
    // carrying two different days.
    const cases = buildCaseReadiness(from, to, await collectCaseReadiness(from, to));

    // THE REPORT SHOWS ITS OWN BOUNDARIES.
    //
    // It was doubted on 2 December -- a table left on screen from an
    // earlier range was read as this one's answer, and there was no way
    // to tell from the page which days were actually in it. A report that
    // cannot be checked gets argued with instead of acted on.
    const caseDays = Array.from(new Set(
      report.sections.flatMap((s) => s.rows.map((r) => r.caseDay).filter(Boolean)),
    )).sort() as string[];

    return NextResponse.json({
      report,
      periodLabel: rangeLabel(from, to),
      headline: headline(report),
      /** One row per case: what is missing, and who is on it. */
      cases,
      caseHeadline: caseHeadline(cases),
      /** The operation days the rows actually carry. */
      caseDays,
      /** What was asked for, echoed so a stale table cannot pass for it. */
      asked: { from, to },
      attributionNote: ATTRIBUTION_NOTE,
      unsignedNote: UNSIGNED_NOTE,
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[duty-escalation] report failed:', err);
    return NextResponse.json(
      { error: 'Could not build the report.' },
      { status: 500 },
    );
  }
}
