import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import prisma from '@/lib/prisma';
import { canAssignAnaesthesiaChiefResident } from '@/lib/anaesthesia/packAdmin';

export const dynamic = 'force-dynamic';

// The anaesthesia grades a chief resident is named from, plus the roles that
// would already have pack-edit rights, so the board shows the whole department.
const ANAESTHESIA_STAFF_ROLES = [
  'CONSULTANT_ANAESTHETIST',
  'ANAESTHETIST',
  'HEAD_OF_ANAESTHESIA',
  'ANAESTHETIC_TECHNICIAN',
];

async function actorFor(session: any) {
  if (!session?.user) return null;
  return prisma.user.findUnique({
    where: { id: session.user.id },
    select: { id: true, role: true, anaesthesiaChiefResident: true },
  });
}

// GET — the anaesthesia roster with each person's chief-resident flag. Only the
// roles that may assign it can see this list; the owner names the chief here.
export async function GET() {
  const session = await getServerSession(authOptions);
  const actor = await actorFor(session);
  if (!actor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!canAssignAnaesthesiaChiefResident(actor)) {
    return NextResponse.json({ error: 'Only an admin or the head of anaesthesia can assign the chief resident.' }, { status: 403 });
  }

  const staff = await prisma.user.findMany({
    where: { role: { in: ANAESTHESIA_STAFF_ROLES as any }, status: 'APPROVED' },
    select: { id: true, fullName: true, role: true, department: true, anaesthesiaChiefResident: true },
    orderBy: [{ anaesthesiaChiefResident: 'desc' }, { fullName: 'asc' }],
  });
  return NextResponse.json({ staff });
}

// POST — name or un-name a chief resident. Body: { userId, designated: boolean }.
export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions);
  const actor = await actorFor(session);
  if (!actor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!canAssignAnaesthesiaChiefResident(actor)) {
    return NextResponse.json({ error: 'Only an admin or the head of anaesthesia can assign the chief resident.' }, { status: 403 });
  }

  const body = await request.json().catch(() => ({}));
  const userId = String(body?.userId ?? '').trim();
  const designated = body?.designated === true;
  if (!userId) return NextResponse.json({ error: 'Which person?' }, { status: 400 });

  const target = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true } });
  if (!target) return NextResponse.json({ error: 'No such user.' }, { status: 404 });
  if (!ANAESTHESIA_STAFF_ROLES.includes(target.role as any)) {
    return NextResponse.json({ error: 'The chief resident must be a member of the anaesthesia department.' }, { status: 400 });
  }

  const updated = await prisma.user.update({
    where: { id: userId },
    data: { anaesthesiaChiefResident: designated },
    select: { id: true, fullName: true, role: true, anaesthesiaChiefResident: true },
  });

  try {
    await prisma.auditLog.create({
      data: {
        userId: actor.id,
        action: designated ? 'ASSIGN_ANAESTHESIA_CHIEF_RESIDENT' : 'REMOVE_ANAESTHESIA_CHIEF_RESIDENT',
        tableName: 'User',
        recordId: userId,
        changes: JSON.stringify({ anaesthesiaChiefResident: designated }),
      },
    });
  } catch (e) {
    console.error('[chief-residents] audit write failed', e);
  }

  return NextResponse.json({ user: updated });
}
