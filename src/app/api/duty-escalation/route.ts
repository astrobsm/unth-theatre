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

export const dynamic = 'force-dynamic';

export const ESCALATION_ROLES = [
  'ADMIN',
  'SYSTEM_ADMINISTRATOR',
  'THEATRE_MANAGER',
  'THEATRE_CHAIRMAN',
  'CHIEF_MEDICAL_DIRECTOR',
  'CMAC',
  'DC_MAC',
  'HEAD_OF_SURGERY',
  'HEAD_OF_OBSTETRICS_GYNAECOLOGY',
  'HEAD_OF_ANAESTHESIA',
] as const;

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

/** Today in WAT — the theatre's day, not the server's. */
const watToday = () => new Date(Date.now() + 60 * 60_000).toISOString().slice(0, 10);

/** The same day last month, for the default range. */
const watMonthAgo = () => {
  const d = new Date(Date.now() + 60 * 60_000);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 10);
};

/**
 * How far back this will look in one request.
 *
 * Ten collectors over a year is a long query on a hospital connection, and a
 * report nobody can load is a report nobody reads. Said out loud rather than
 * silently truncated: a range that is quietly shortened produces a figure
 * that is quietly wrong.
 */
export const MAX_RANGE_DAYS = 185;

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
    const days = Math.round(
      (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000,
    ) + 1;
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

    return NextResponse.json({
      report,
      periodLabel: rangeLabel(from, to),
      headline: headline(report),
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
