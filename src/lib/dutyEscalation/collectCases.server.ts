// ============================================================
// The cases on a list, and what each one is still short of
// ------------------------------------------------------------
// ONE QUERY, ONE DATE. Every duty collector in lib/dutyPerformance filters on
// its own copy of the operation date — the assignment's surgeryDate, the
// request's surgery.scheduledDate — and a single day's report came back
// carrying two different operation days. Here the period filters on
// Surgery.scheduledDate and the screen shows Surgery.scheduledDate, so the
// report cannot disagree with itself about which day it is describing.
//
// The counts come from _count, not from loading the lines: a day's list is
// 470 consumable rows and the question is how many are unpacked, not which
// glove.
// ============================================================

import prisma from '@/lib/prisma';
import type { CaseReadinessInput } from './byCase';

/** Midnight WAT on a given day, as an instant. */
function watDayStart(iso: string): Date {
  const [y, m, d] = iso.split('-').map((n) => parseInt(n, 10));
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1, 0, 0, 0) - 60 * 60_000);
}

export async function collectCaseReadiness(
  from: string,
  to: string,
): Promise<CaseReadinessInput[]> {
  const start = watDayStart(from);
  const end = new Date(watDayStart(to).getTime() + 24 * 3_600_000);

  const rows = await prisma.surgery.findMany({
    where: {
      scheduledDate: { gte: start, lt: end },
      // A cancelled case needs nothing. Counting it would report a team for
      // work that was withdrawn.
      status: { not: 'CANCELLED' },
    },
    select: {
      id: true,
      scheduledDate: true,
      scheduledTime: true,
      procedureName: true,
      unit: true,
      surgeonName: true,
      supervisingConsultantName: true,
      patient: { select: { name: true, folderNumber: true } },
      // Who is on the case. The CMAC's next question after "which case" is
      // "whose", and a report that cannot answer it sends somebody to look.
      teamMembers: { select: { memberName: true, role: true } },
      // Written once per case (surgeryId is unique on the review).
      preOpReviews: {
        select: { id: true, anesthetist: { select: { fullName: true } } },
      },
      reviewAssignment: {
        select: {
          expectedReviewerName: true,
          reassignedToName: true,
          reviewedAt: true,
          assignmentSource: true,
        },
      },
    },
    orderBy: [{ scheduledDate: 'asc' }, { scheduledTime: 'asc' }],
    take: 2000,
  });

  const ids = rows.map((r) => r.id);
  if (ids.length === 0) return [];

  // Counted in the database, not by loading every line.
  const [drugTotals, drugUnpacked, consTotals, consUnpacked] = await Promise.all([
    prisma.surgeryDrugDressingRequest.groupBy({
      by: ['surgeryId'], where: { surgeryId: { in: ids }, removedAt: null }, _count: { _all: true },
    }),
    prisma.surgeryDrugDressingRequest.groupBy({
      by: ['surgeryId'],
      where: { surgeryId: { in: ids }, removedAt: null, packedAt: null },
      _count: { _all: true },
    }),
    prisma.surgeryConsumableRequest.groupBy({
      by: ['surgeryId'], where: { surgeryId: { in: ids }, removedAt: null }, _count: { _all: true },
    }),
    prisma.surgeryConsumableRequest.groupBy({
      by: ['surgeryId'],
      where: { surgeryId: { in: ids }, removedAt: null, packedAt: null },
      _count: { _all: true },
    }),
  ]);

  const tally = (
    g: { surgeryId: string; _count: { _all: number } }[],
  ): Map<string, number> => new Map(g.map((x) => [x.surgeryId, x._count._all]));

  const dT = tally(drugTotals);
  const dU = tally(drugUnpacked);
  const cT = tally(consTotals);
  const cU = tally(consUnpacked);

  const namesOf = (
    team: { memberName: string | null; role: string }[],
    role: string,
  ): string[] => Array.from(new Set(
    team.filter((t) => t.role === role)
      .map((t) => (t.memberName ?? '').trim())
      .filter(Boolean),
  ));

  return rows.map((r) => {
    const team = r.teamMembers ?? [];
    const consultants = namesOf(team, 'CONSULTANT');
    // The consultant on the booking counts too, and is often the only one.
    const supervising = (r.supervisingConsultantName ?? '').trim();
    if (supervising && !consultants.includes(supervising)) consultants.unshift(supervising);

    const review = r.preOpReviews?.[0] ?? null;
    const a = r.reviewAssignment;
    // A fallback is cover, not an assignment: reviewWatch.ts makes the same
    // distinction before it summons anybody, and a report that ignored it
    // would put a name against work nobody gave them.
    const realAssignment = a && a.assignmentSource !== 'unrostered' && a.assignmentSource !== 'none';

    return {
      id: r.id,
      scheduledDate: r.scheduledDate,
      scheduledTime: r.scheduledTime ?? null,
      procedureName: r.procedureName ?? null,
      unit: r.unit ?? null,
      patientName: r.patient?.name ?? null,
      folderNumber: r.patient?.folderNumber ?? null,
      surgeonName: r.surgeonName ?? null,
      consultantNames: consultants,
      seniorRegistrarNames: namesOf(team, 'SENIOR_REGISTRAR'),
      // Either record proves it happened. The review row is the document; the
      // assignment's reviewedAt is what the watch stamps.
      reviewed: Boolean(review || a?.reviewedAt),
      expectedReviewerName: (a?.reassignedToName
        ?? (realAssignment ? a?.expectedReviewerName : null)
        ?? null),
      reviewedByName: review?.anesthetist?.fullName ?? null,
      drugsTotal: dT.get(r.id) ?? 0,
      drugsUnpacked: dU.get(r.id) ?? 0,
      consumablesTotal: cT.get(r.id) ?? 0,
      consumablesUnpacked: cU.get(r.id) ?? 0,
    };
  });
}
