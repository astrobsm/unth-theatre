import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import prisma from '@/lib/prisma';
import {
  canEditAnaesthesiaPacks,
  canAssignAnaesthesiaChiefResident,
} from '@/lib/anaesthesia/packAdmin';

export const dynamic = 'force-dynamic';

const PREFIX = 'ANAESTHESIA::';

/**
 * The actor's role AND their chief-resident flag — the flag lives on the user
 * row, not in the session, so it is read here. One indexed lookup; cheap enough
 * to run on every packs fetch so the picker and Housekeeping share one path.
 */
async function loadActor(userId: string) {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, anaesthesiaChiefResident: true, fullName: true },
  });
  return u;
}

// GET /api/anaesthesia-packs[?technique=General|Spinal|...][&kind=CONSUMABLE|PHARMACY][&all=true]
// Returns anaesthesia packs (stored in surgical_packs, keyed by the ANAESTHESIA::
// prefix) with their items. Used by the pack picker on the pre-anaesthetic
// review AND by Housekeeping on the anaesthetist board. The response carries the
// caller's capabilities so the screen can show the right controls.
export async function GET(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const technique = searchParams.get('technique')?.trim();
  const kind = searchParams.get('kind')?.trim();
  const includeInactive = searchParams.get('all') === 'true';

  const where: any = {
    subspecialty: technique ? `${PREFIX}${technique}` : { startsWith: PREFIX },
  };
  if (!includeInactive) where.isActive = true;
  if (kind === 'CONSUMABLE' || kind === 'PHARMACY') where.kind = kind;

  const [rows, actor] = await Promise.all([
    prisma.surgicalPack.findMany({
      where,
      orderBy: [{ subspecialty: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
      include: { items: { orderBy: { sortOrder: 'asc' } } },
    }),
    loadActor((session.user as any).id),
  ]);

  // Surface the technique (strip the prefix) so the client can group/filter.
  const packs = rows.map((p) => ({ ...p, technique: p.subspecialty.replace(PREFIX, '') }));
  return NextResponse.json({
    packs,
    canEdit: canEditAnaesthesiaPacks(actor ?? { role: null }),
    canAssignChiefResident: canAssignAnaesthesiaChiefResident(actor ?? { role: null }),
  });
}

/** The fields a Housekeeping edit may set on a pack item. */
const ITEM_FIELDS = ['name', 'quantity', 'unit', 'category', 'size', 'drugType', 'dosage', 'route', 'notes'] as const;

function sanitiseItem(body: any): Record<string, any> {
  const data: Record<string, any> = {};
  for (const f of ITEM_FIELDS) {
    if (!(f in (body ?? {}))) continue;
    if (f === 'quantity') {
      const n = Number(body.quantity);
      data.quantity = Number.isFinite(n) && n > 0 ? Math.round(n) : 1;
    } else {
      const v = body[f];
      data[f] = v == null ? null : String(v).trim().slice(0, 300) || null;
    }
  }
  return data;
}

/** Load the actor and refuse unless they may edit the packs. */
async function requireEditor(session: any) {
  const actor = await loadActor(session.user.id);
  if (!actor || !canEditAnaesthesiaPacks(actor)) {
    return { actor: null, error: NextResponse.json({ error: 'You do not have access to edit the anaesthesia packs.' }, { status: 403 }) };
  }
  return { actor, error: null as NextResponse | null };
}

/** Confirm a pack id is an anaesthesia pack — never let this route touch a
 *  surgical pack belonging to another part of the app. */
async function anaesthesiaPack(packId: string) {
  const pack = await prisma.surgicalPack.findUnique({ where: { id: packId } });
  if (!pack || !pack.subspecialty.startsWith(PREFIX)) return null;
  return pack;
}

async function audit(userId: string, action: string, recordId: string, changes: unknown) {
  try {
    await prisma.auditLog.create({
      data: { userId, action, tableName: 'SurgicalPackItem', recordId, changes: JSON.stringify(changes) },
    });
  } catch (e) {
    console.error('[anaesthesia-packs] audit write failed', e);
  }
}

// POST — add an item to an anaesthesia pack. Body: { packId, name, ... }.
export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { actor, error } = await requireEditor(session);
  if (error) return error;

  const body = await request.json().catch(() => ({}));
  const packId = String(body?.packId ?? '').trim();
  const pack = await anaesthesiaPack(packId);
  if (!pack) return NextResponse.json({ error: 'Not an anaesthesia pack.' }, { status: 400 });

  const data = sanitiseItem(body);
  if (!data.name) return NextResponse.json({ error: 'An item needs a name.' }, { status: 400 });

  const last = await prisma.surgicalPackItem.findFirst({
    where: { packId }, orderBy: { sortOrder: 'desc' }, select: { sortOrder: true },
  });
  const created = await prisma.surgicalPackItem.create({
    data: {
      packId,
      name: data.name,
      quantity: data.quantity ?? 1,
      unit: data.unit ?? (pack.kind === 'PHARMACY' ? 'vial' : 'piece'),
      category: data.category ?? null,
      size: data.size ?? null,
      drugType: data.drugType ?? null,
      dosage: data.dosage ?? null,
      route: data.route ?? null,
      notes: data.notes ?? null,
      sortOrder: (last?.sortOrder ?? 0) + 1,
    },
  });
  await audit(actor!.id, 'CREATE', created.id, { packId, name: created.name });
  return NextResponse.json({ item: created });
}

// PATCH — edit an item. Body: { id, ...fields }.
export async function PATCH(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { actor, error } = await requireEditor(session);
  if (error) return error;

  const body = await request.json().catch(() => ({}));
  const id = String(body?.id ?? '').trim();
  const existing = id ? await prisma.surgicalPackItem.findUnique({ where: { id } }) : null;
  if (!existing || !(await anaesthesiaPack(existing.packId))) {
    return NextResponse.json({ error: 'Item not found on an anaesthesia pack.' }, { status: 404 });
  }

  const data = sanitiseItem(body);
  if ('name' in data && !data.name) return NextResponse.json({ error: 'An item needs a name.' }, { status: 400 });
  if (Object.keys(data).length === 0) return NextResponse.json({ error: 'Nothing to change.' }, { status: 400 });

  const updated = await prisma.surgicalPackItem.update({ where: { id }, data });
  await audit(actor!.id, 'UPDATE', id, { before: existing, after: updated });
  return NextResponse.json({ item: updated });
}

// DELETE — remove an item. ?id=...
export async function DELETE(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { actor, error } = await requireEditor(session);
  if (error) return error;

  const id = new URL(request.url).searchParams.get('id')?.trim() ?? '';
  const existing = id ? await prisma.surgicalPackItem.findUnique({ where: { id } }) : null;
  if (!existing || !(await anaesthesiaPack(existing.packId))) {
    return NextResponse.json({ error: 'Item not found on an anaesthesia pack.' }, { status: 404 });
  }
  await prisma.surgicalPackItem.delete({ where: { id } });
  await audit(actor!.id, 'DELETE', id, { removed: existing });
  return NextResponse.json({ ok: true });
}
