import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import prisma from '@/lib/prisma';
import { patientIdentifier } from '@/lib/patients/patientNumber';
import { PreOpVisitStatus } from '@prisma/client';
import { clearanceFor } from '@/lib/preopVisitClearance';
import { recordConsentDeclarationBreach } from '@/lib/consent/recordBreach.server';
import { dischargeConsentDebt } from '@/lib/consent/dischargeDebt.server';

export const dynamic = 'force-dynamic';

// GET: Fetch pre-operative visits (by date, surgeryId, or status)
export async function GET(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const dateParam = searchParams.get('date');
    const surgeryId = searchParams.get('surgeryId');
    const statusParam = searchParams.get('status');
    const viewMode = searchParams.get('view') || 'visits'; // 'visits' or 'pending-surgeries'

    // Target date: default is tomorrow (pre-op visits happen night before)
    const targetDate = dateParam ? new Date(dateParam) : new Date();
    if (!dateParam) {
      targetDate.setDate(targetDate.getDate() + 1); // Default: tomorrow's cases
    }
    const startOfDay = new Date(targetDate);
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(targetDate);
    endOfDay.setHours(23, 59, 59, 999);

    // Mode 1: Fetch pending surgeries that need pre-op visits
    if (viewMode === 'pending-surgeries') {
      const surgeries = await prisma.surgery.findMany({
        where: {
          scheduledDate: { gte: startOfDay, lte: endOfDay },
          status: { in: ['SCHEDULED', 'IN_HOLDING_AREA'] },
        },
        include: {
          patient: {
            select: {
              id: true,
              name: true,
              folderNumber: true,
              age: true,
              gender: true,
              ward: true,
            },
          },
          surgeon: { select: { fullName: true } },
          preOperativeVisits: {
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
        orderBy: [{ scheduledTime: 'asc' }],
      });

      return NextResponse.json({
        surgeries: surgeries.map(s => ({
          surgeryId: s.id,
          patientName: s.patient.name,
          folderNumber: s.patient.folderNumber,
          age: s.patient.age,
          gender: s.patient.gender,
          ward: s.patient.ward,
          diagnosis: s.indication,
          procedureName: s.procedureName,
          surgicalUnit: s.unit,
          scheduledDate: s.scheduledDate,
          scheduledTime: s.scheduledTime,
          surgeonName: s.surgeonName || s.surgeon?.fullName || 'TBD',
          hasPreOpVisit: s.preOperativeVisits.length > 0,
          latestVisitStatus: s.preOperativeVisits[0]?.overallStatus || null,
          latestVisit: s.preOperativeVisits[0] || null,
          // A signed informed consent from the booking form (uploaded scan or
          // completed electronic form) pre-sets the assessment consent status.
          consentOnFile: Boolean(s.consentUploadedAt || s.consentCompletedAt || s.consentSignedElectronically),
        })),
        date: targetDate.toISOString(),
      });
    }

    // Mode 2: Fetch existing pre-op visits
    const where: any = {};

    if (surgeryId) {
      where.surgeryId = surgeryId;
    } else {
      where.visitDate = { gte: startOfDay, lte: endOfDay };
    }

    if (statusParam) {
      where.overallStatus = statusParam;
    }

    const visits = await prisma.preOperativeVisit.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });

    return NextResponse.json(visits);
  } catch (error) {
    console.error('Pre-operative visit GET error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// POST: Create a pre-operative visit assessment
export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const { surgeryId } = body;

    if (!surgeryId) {
      return NextResponse.json({ error: 'surgeryId is required' }, { status: 400 });
    }

    // Get surgery details
    const surgery = await prisma.surgery.findUnique({
      where: { id: surgeryId },
      include: {
        patient: true,
        surgeon: { select: { fullName: true } },
      },
    });

    if (!surgery) {
      return NextResponse.json({ error: 'Surgery not found' }, { status: 404 });
    }

    // A consent recorded on the case by a surgeon answers a nurse's
    // NOT_OBTAINED: that flag means "no consent in the folder when I looked",
    // and a consent taken since is exactly the answer to it. A REFUSED is not
    // answered — see consentBlocks.
    const surgeryHasConsent = Boolean(
      surgery.consentFileData || surgery.consentSignedElectronically || surgery.consentCompletedAt,
    );

    let overallStatus: PreOpVisitStatus = clearanceFor(
      {
        patientAvailableInWard: body.patientAvailableInWard,
        consentStatus: body.consentStatus,
        surgicalFeePaymentStatus: body.surgicalFeePaymentStatus,
        preAnaestheticReviewDone: body.preAnaestheticReviewDone,
        npoStatus: body.npoStatus,
        investigationsComplete: body.investigationsComplete,
        patientEmotionalReadiness: body.patientEmotionalReadiness,
      },
      surgeryHasConsent,
    ) as PreOpVisitStatus;

    // Allow manual override
    if (body.overallStatus) {
      overallStatus = body.overallStatus as PreOpVisitStatus;
    }

    // Nurse signature is taken from the logged-in user's profile (name + phone
    // number) so it is authoritative and cannot be spoofed by free text.
    const nurseUser = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { fullName: true, phoneNumber: true },
    });
    const nurseSignature = nurseUser
      ? `${nurseUser.fullName}${nurseUser.phoneNumber ? ` — ${nurseUser.phoneNumber}` : ''}`
      : session.user.name || null;

    const visit = await prisma.preOperativeVisit.create({
      data: {
        surgeryId,
        patientName: surgery.patient.name,
        folderNumber: patientIdentifier(surgery.patient),
        ward: surgery.patient.ward,
        age: surgery.patient.age,
        gender: surgery.patient.gender,
        allergies: body.allergies || null,
        previousSurgeries: body.previousSurgeries || null,
        comorbidities: body.comorbidities || null,
        procedureName: surgery.procedureName,
        surgicalUnit: surgery.unit,
        scheduledDate: surgery.scheduledDate,
        scheduledTime: surgery.scheduledTime,
        surgeonName: surgery.surgeonName || surgery.surgeon?.fullName || 'N/A',
        visitDate: new Date(),
        visitedById: session.user.id,
        visitedByName: session.user.name || 'Unknown',
        patientAvailableInWard: body.patientAvailableInWard ?? true,
        surgicalFeePaymentStatus: body.surgicalFeePaymentStatus || 'UNKNOWN',
        consentStatus: body.consentStatus || 'PENDING',
        surgicalItemsAvailable: body.surgicalItemsAvailable ?? true,
        preAnaestheticReviewDone: body.preAnaestheticReviewDone ?? false,
        npoStatus: body.npoStatus || 'UNKNOWN',
        investigationsComplete: body.investigationsComplete ?? false,
        pendingInvestigations: body.pendingInvestigations || null,
        patientEmotionalReadiness: body.patientEmotionalReadiness || 'UNKNOWN',
        bloodReady: body.bloodReady ?? false,
        ivLineSecured: body.ivLineSecured ?? false,
        skinPrepDone: body.skinPrepDone ?? false,
        overallStatus,
        overallNotes: body.overallNotes || null,
        nurseSignature,
      },
    });

    // ── THE FOLDER WAS OPENED, AND THE DECLARATION CHECKED ──────────────
    //
    // A surgeon may put a case on a list by declaring that the signed
    // consent form is in the patient's folder. This is the look that makes
    // that safe to allow. It is silent in the ordinary case -- the form is
    // there, nothing is written, nobody is told -- and it NEVER fails this
    // request: the nurse's assessment is the clinical record and is already
    // saved above. See lib/consent/paperDeclaration.ts.
    await recordConsentDeclarationBreach({
      surgeryId,
      consentStatus: body.consentStatus,
      preopVisitId: visit.id,
      foundById: session.user.id,
      foundByName: session.user.name ?? null,
      foundNotes: body.consentNotes ?? null,
    });

    // ── AND THE PATIENT IS NO LONGER HELD BY CONSENT ───────────────────
    //
    // She opened the folder and the signed form was in it. Surgery
    // .preopOutstanding is written once at booking and never recomputed,
    // so without this the call-for-patient board, the holding area and the
    // surgeries list all went on showing the case blocked by a consent a
    // named nurse had already confirmed.
    await dischargeConsentDebt(surgeryId, body.consentStatus);

    return NextResponse.json(visit, { status: 201 });
  } catch (error) {
    console.error('Pre-operative visit POST error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// PUT: Update an existing pre-operative visit
export async function PUT(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const { visitId, ...updateData } = body;

    if (!visitId) {
      return NextResponse.json({ error: 'visitId is required' }, { status: 400 });
    }

    const existing = await prisma.preOperativeVisit.findUnique({ where: { id: visitId } });
    if (!existing) {
      return NextResponse.json({ error: 'Visit not found' }, { status: 404 });
    }

    const visit = await prisma.preOperativeVisit.update({
      where: { id: visitId },
      data: updateData,
    });

    // A visit CORRECTED to NOT_OBTAINED is the same finding arriving late,
    // and a nurse who ticks the wrong row and fixes it must count. The one
    // row per case is enforced on the other side, so a visit edited twice
    // cannot make somebody answerable twice.
    await recordConsentDeclarationBreach({
      surgeryId: visit.surgeryId,
      consentStatus: visit.consentStatus,
      preopVisitId: visit.id,
      foundById: session.user.id,
      foundByName: session.user.name ?? null,
      foundNotes: visit.consentNotes ?? null,
    });

    // A visit CORRECTED to OBTAINED is the same confirmation arriving
    // late, and must free the patient exactly as the first one would.
    await dischargeConsentDebt(visit.surgeryId, visit.consentStatus);

    return NextResponse.json(visit);
  } catch (error) {
    console.error('Pre-operative visit PUT error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
