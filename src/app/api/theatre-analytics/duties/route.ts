// ============================================================
// Every duty, one period, for the research and analytics board
// ------------------------------------------------------------
//   GET ?from=YYYY-MM-DD&to=YYYY-MM-DD
//
// The duty performance board answers one duty at a time, which is the right
// shape for chasing a department and the wrong shape for asking where the
// theatre is losing. This runs all of them and puts a denominator under each:
// the cases that actually ran in the period.
//
// IT RUNS THE SAME COLLECTORS. A second set of queries here would be a second
// opinion about what "outstanding" means, and the two boards would disagree
// in front of whoever quoted one of them.
//
// The duties are collected in sequence rather than in parallel. Ten
// collectors at once against one pooled connection is how a report that
// nobody can load gets written, and this one is read over hospital wifi.
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/apiMiddleware';
import prisma from '@/lib/prisma';
import { collectDutyEvents } from '@/lib/dutyPerformance/collect';
import { buildDutyReport } from '@/lib/dutyPerformance/report';
import { DUTY_KEYS } from '@/lib/dutyPerformance/types';
import { buildCombinedAnalytics, combinedHeadline } from '@/lib/dutyAnalytics/combined';
import {
  ANALYTICS_ROLES, MAX_ANALYTICS_DAYS, analyticsWindow, isDay, watWindow,
} from '@/lib/dutyAnalytics/access';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const { error } = await requireRole(ANALYTICS_ROLES as never);
  if (error) return error;

  try {
    const sp = request.nextUrl.searchParams;
    const { from, to, days } = analyticsWindow(sp.get('from'), sp.get('to'));

    if (!isDay(from) || !isDay(to)) {
      return NextResponse.json({ error: 'Give the dates as YYYY-MM-DD.' }, { status: 400 });
    }
    if (from > to) {
      return NextResponse.json({ error: 'The first date is after the last one.' }, { status: 400 });
    }
    if (days > MAX_ANALYTICS_DAYS) {
      return NextResponse.json({
        error: `That is ${days} days. This reads every case in the period across every duty, `
          + `so it is capped at ${MAX_ANALYTICS_DAYS} days. Ask for a shorter range.`,
      }, { status: 400 });
    }

    // THE DENOMINATOR. Cases that actually ran, so a figure can be read
    // without knowing the size of the list it came from. The same WAT window
    // the duty collectors use, from one shared helper rather than arithmetic
    // repeated here -- two copies of a timezone shift is how this report came
    // to show one day's cases under another day's heading.
    const { start, end } = watWindow(from, to);
    const cases = await prisma.surgery.findMany({
      where: {
        scheduledDate: { gte: start, lt: end },
        status: { not: 'CANCELLED' },
      },
      select: { id: true, theatreId: true },
    });
    const theatresUsed = new Set(
      cases.map((c) => c.theatreId).filter((t): t is string => !!t),
    ).size;

    // Sequential on purpose. See the header.
    const reports = [];
    for (const duty of DUTY_KEYS) {
      const events = await collectDutyEvents(duty, from, to);
      reports.push(buildDutyReport(duty, events, { from, to }));
    }

    const analytics = buildCombinedAnalytics({
      from, to, reports, casesInPeriod: cases.length, theatresUsed,
    });

    return NextResponse.json({
      analytics,
      headline: combinedHeadline(analytics),
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[theatre-analytics/duties] failed:', err);
    return NextResponse.json({ error: 'Could not build the analytics.' }, { status: 500 });
  }
}
