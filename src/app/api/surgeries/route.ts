import { auditChangesJson } from '@/lib/auditChanges';
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { idempotencyKeyFrom, replayIfSeen, rememberResult } from "@/lib/idempotency";
import { pushToUsers } from "@/lib/pushAll";
import { PAYER_REQUIRED_MESSAGE } from '@/lib/payer/categories';
import { applyRoutingToSurgery } from '@/lib/payer/applyRouting';
import { authOptions } from "@/lib/auth";
import prisma from "@/lib/prisma";
import { z } from "zod";
import { generateUniqueSurgeryCode } from "@/lib/surgeryCodes";
import { buildEmergencyAlertMessage } from "@/lib/emergencyAlert";
import { jsonWithETag } from "@/lib/etag";
import { resolveBasePack, BASE_PACK_LABEL, needsDrivenPack, NEEDS_PACK_LABEL } from "@/lib/baseConsumablePack";
import { checkSlot } from "@/lib/theatreOps/scheduling";
import { isClockTime } from "@/lib/theatreOps/clock";
import { recordProcedureUse } from "@/lib/procedures/usage";
import { ensureEmergencyBooking } from "@/lib/emergency/ensureBooking";
import { checkRequiredByTime } from "@/lib/emergency/requiredByTime";
import { safeCreateDraftEstimate } from '@/lib/estimates/autoDraft';
import { checkPreopRequirements } from '@/lib/preopRequirements';
import { parseProcedures, serialiseAdditional } from '@/lib/procedurePacks';
import { buildPackRequests } from '@/lib/packRequests';
import { fallbackPacks } from '@/lib/packs/fallback';
import { toConsumableCategory, toDrugType } from '@/lib/packs/enums';
import { apiError } from '@/lib/apiError';
import { quoteFor, koboToNaira, isMagnitude } from '@/lib/specialNeeds/pricing';
import { bookingContactDecision } from '@/lib/patients/contact';

export const dynamic = 'force-dynamic';

/**
 * An optional field that an untouched form control fills with "".
 *
 * z.coerce.number()("") is 0 and z.enum() rejects "", so neither an empty
 * string nor undefined can be passed straight through. This maps every
 * "nothing was entered" shape to null before the inner schema sees it, and
 * leaves a real value to be validated normally.
 */
const emptyToNull = <T extends z.ZodTypeAny>(inner: T) =>
  z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : v),
    inner.nullish(),
  );

const surgerySchema = z.object({
  patientId: z.string(),
  surgeonId: z.string().nullish(),
  /// Who is assisting. One column, so one person — see the booking form.
  assistantSurgeonId: z.string().nullish(),
  /// What the case needs by name, from the catalogue, plus whatever the
  /// magnitude bundle added. Resolved to rows after the surgery is created.
  specialNeeds: z
    .array(
      z.object({
        itemId: z.string(),
        quantity: z.number().int().positive().max(999),
        fromBundle: z.boolean().optional(),
      }),
    )
    .optional(),
  surgeonName: z.string(),
  unit: z.string(),
  subspecialty: z.string(),
  location: z.string().nullish(),
  theatreId: z.string().nullish(),
  indication: z.string(),
  procedureName: z.string(),
  /// Further procedures in the same operation, e.g. a skin graft with a tumour
  /// resection. Newline- or semicolon-separated; the principal procedure keeps its
  /// own field so nothing that reads procedureName today has to change.
  additionalProcedures: z.array(z.string()).or(z.string()).nullish(),
  scheduledDate: z.string(),
  // Both MANDATORY. A case with no committed start time cannot be assessed for
  // delay, and a case with no expected duration cannot have the next one
  // scheduled after it — so a silent default of 60 minutes was quietly
  // producing lists that could not happen.
  // Range-checked, not merely shaped. The regex alone accepted "25:70", which
  // then became an Invalid Date wherever the booking was combined with its
  // date — and an unreadable time is dropped from delay and urgency
  // calculations rather than flagged, so the case would simply stop being
  // counted. isClockTime is the same check the rest of theatreOps uses.
  scheduledTime: z
    .string()
    .refine(isClockTime, 'Give the start time as HH:MM on a 24-hour clock, for example 09:00 or 14:30'),
  estimatedDuration: z
    .number({ required_error: 'How long is the case expected to take, in minutes?' })
    .int()
    .min(5, 'A case takes at least 5 minutes')
    .max(24 * 60, 'That is longer than a day'),
  surgeryType: z.enum(['ELECTIVE', 'URGENT', 'EMERGENCY']).default('ELECTIVE'),
  /**
   * The planned case this booking came from, when it came from one.
   *
   * Nothing about the booking depends on it. It is here so the plan can be
   * marked published in the SAME request that created the case, instead of
   * in a second call from the browser whose answer nobody read -- which is
   * how cases ended up booked and still showing in Planned cases.
   */
  fromDraftId: z.string().trim().min(1).nullish(),
  magnitude: z.enum(['MAJOR', 'INTERMEDIATE', 'MINOR', 'SUPER_MAJOR']).nullish(),

  /**
   * WHO PAYS. Required, and there is no default.
   *
   * It is not a billing field. It decides which counter the drug and
   * consumable lists are SENT to, so an unanswered one is a trolley nobody
   * is picking rather than an invoice to correct later. UNSPECIFIED is a
   * fact about cases booked before the question existed and is deliberately
   * not offered here -- a required field with an escape hatch is not
   * required.
   *
   * EMERGENCY BOOKINGS DO NOT COME THROUGH THIS ROUTE and are left
   * UNSPECIFIED by the column default. Asking a registrar at three in the
   * morning which scheme the patient is on, before the case can be entered,
   * would be a worse failure than routing it the way everything routed last
   * week.
   */
  payerCategory: z.enum(['NHIA', 'NHIS', 'CEmONC', 'PRIVATE'], {
    required_error: PAYER_REQUIRED_MESSAGE,
    invalid_type_error: PAYER_REQUIRED_MESSAGE,
  }),
  /** Optional: the card is often at home, and that must not stop a booking. */
  payerSchemeId: z.string().trim().max(60).nullish(),
  payerIsNyscCorps: z.boolean().default(false),
  anesthesiaType: z.enum(['GENERAL', 'SPINAL', 'EPIDURAL', 'COMBINED_SPINAL_EPIDURAL', 'LOCAL', 'REGIONAL', 'SEDATION']).nullish(),
  needBloodTransfusion: z.boolean().default(false),
  // How many units, where the booker said. Null is not zero: a form that did
  // not ask gave no answer, and the pack rules read null as "transfusion
  // requested, amount unstated" rather than inventing one.
  // An empty box is NOT nought units. z.coerce.number() reads '' as 0, which
  // would say the booker answered "none" when they answered nothing -- the same
  // trap as z.coerce.boolean() reading the string "false" as true.
  bloodUnits: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : v),
    z.coerce.number().int().min(0).max(20).nullable(),
  ).optional(),
  needDiathermy: z.boolean().default(false),
  needStereo: z.boolean().default(false),
  needMontrellMattress: z.boolean().default(false),
  otherSpecialNeeds: z.string().nullish(),
  // Planned post-operative disposition (where the patient goes after surgery)
  // and whether it is a same-day (day-case) procedure.
  postOpDestination: z.string().nullish(),
  isDayCase: z.boolean().default(false),
  // Unit supervising consultant (chosen from the surgeon list).
  supervisingConsultantId: z.string().nullish(),
  supervisingConsultantName: z.string().nullish(),
  // ── Pre-operative safety labs & risk assessments ────────────────────────
  //
  // OPTIONAL at the schema, and that is the whole point of the 21 August
  // change. They were required here as well as in checkPreopRequirements, and
  // a validator is a harder refusal than a policy: relaxing the policy alone
  // would have left every lab-less booking failing with a 400 and a message
  // about a haemoglobin, which is precisely the wall the residents described.
  //
  // Still recorded, still returned as outstanding, still shown on the boards —
  // and now enterable by whoever actually holds the result rather than by the
  // resident booking the case.
  //
  // Empty strings arrive from an untouched form field, so they are mapped to
  // null rather than coerced: z.coerce.number()('') is 0, and a haemoglobin of
  // zero recorded as fact is worse than no haemoglobin at all.
  recentHb: emptyToNull(z.coerce.number().positive()),
  hbSampleAt: z.string().nullish(),
  potassium: emptyToNull(z.coerce.number().positive()),
  sodium: emptyToNull(z.coerce.number().positive()),
  creatinine: emptyToNull(z.coerce.number().positive()),
  hbsAgStatus: emptyToNull(z.enum(['NEGATIVE', 'POSITIVE', 'PENDING', 'NOT_DONE'])),
  hcvStatus: emptyToNull(z.enum(['NEGATIVE', 'POSITIVE', 'PENDING', 'NOT_DONE'])),
  hivStatus: emptyToNull(z.enum(['NEGATIVE', 'POSITIVE', 'PENDING', 'NOT_DONE'])),
  bloodPressureSystolic: emptyToNull(z.coerce.number().int().positive()),
  bloodPressureDiastolic: emptyToNull(z.coerce.number().int().positive()),
  bleedingRiskLevel: emptyToNull(z.enum(['LOW', 'MODERATE', 'HIGH'])),
  nutritionalStatusAtBooking: emptyToNull(z.enum(['GOOD', 'FAIR', 'POOR'])),
  // Pressure-sore risk is compulsory only for patients > 45 (enforced on the form).
  pressureSoreRiskAtBooking: z.enum(['LOW', 'MEDIUM', 'HIGH']).nullish(),
  // Clinical Summary collected on the booking form. Persisted on the Patient record
  // so the Pharmacy page (and other downstream views) can display them.
  comorbiditiesList: z.array(z.string()).optional(),
  otherComorbidities: z.string().nullish(),
  currentMedicationsList: z.array(z.string()).optional(),
  otherCurrentMedications: z.string().nullish(),
  // Auto-fetched on-duty team. We use the on-duty anaesthetist as the default
  // Surgery.anesthetistId so the Pharmacist can see who will collect the packed meds.
  onDutyTeam: z
    .object({
      date: z.string().optional(),
      shift: z.string().optional(),
      anaesthetistId: z.string().nullish(),
      anaesthetistName: z.string().nullish(),
      anaestheticTechnicianId: z.string().nullish(),
      anaestheticTechnicianName: z.string().nullish(),
      scrubNurseId: z.string().nullish(),
      scrubNurseName: z.string().nullish(),
      cleanerId: z.string().nullish(),
      cleanerName: z.string().nullish(),
      porterId: z.string().nullish(),
      porterName: z.string().nullish(),
    })
    .optional(),
  teamMembers: z.array(z.object({
    name: z.string(),
    role: z.enum(['CONSULTANT', 'SENIOR_REGISTRAR', 'REGISTRAR', 'HOUSE_OFFICER']),
    userId: z.string().nullish(),
    staffCode: z.string().nullish(),
    // What this person is doing on the case, as against which grade they
    // hold. Written by the booking form for the assisting surgeons, so a
    // case operated by three people records all three and says which of
    // them were assisting. See lib/surgery/assistants.ts.
    specialNotes: z.string().nullish(),
  })).optional(),

  // ── A case two or more units operate on together ──────────────────────
  //
  // surgeonId is nullish on purpose. A visiting surgeon from another
  // hospital has no account here and is exactly the case this feature
  // exists for, so a name alone must be bookable. What a null costs is the
  // dashboard entry, never the name on the list.
  isMultidisciplinary: z.boolean().optional(),
  participatingUnits: z.array(z.object({
    unit: z.string().min(1),
    surgeonName: z.string().min(1),
    surgeonId: z.string().nullish(),
    role: z.string().nullish(),
    note: z.string().nullish(),
  })).optional(),

  /// "This unit has no registrar / no senior registrar." Recorded rather than
  /// inferred from an empty team: a blank means the question was not answered
  /// and a declaration means the post is vacant, and the unit card shows the
  /// two differently.
  noUnitRegistrar: z.boolean().optional(),
  noUnitSeniorRegistrar: z.boolean().optional(),
  noUnitHouseOfficer: z.boolean().optional(),

  // ── Pre-pack plan: surgical consumables to be packed the night before ──
  consumableRequests: z.array(z.object({
    templateId: z.string().nullish(),
    name: z.string().min(1),
    category: z
      .enum([
        'GLOVES','GOWNS_DRAPES','SUTURES','SYRINGES_NEEDLES','CATHETERS_TUBING',
        'DRESSING_PACKS','SKIN_PREP','CLEANING_SOLUTION','STERILE_DRESSINGS',
        'IRRIGATION','DIATHERMY','SUCTION','ANAESTHESIA_AIRWAY','PPE','OTHER',
      ])
      .default('OTHER'),
    size: z.string().nullish(),
    unit: z.string().default('piece'),
    quantity: z.number().int().min(1).default(1),
    notes: z.string().nullish(),
  })).optional(),

  // ── Drugs / IV fluids / wound-dressing agents to be packed by Pharmacy ──
  drugDressingRequests: z.array(z.object({
    templateId: z.string().nullish(),
    name: z.string().min(1),
    type: z
      .enum([
        'ANTIBIOTIC','ANALGESIC','ANAESTHETIC_ADJUNCT','IV_FLUID',
        'WOUND_DRESSING_AGENT','ANTISEPTIC','HAEMOSTATIC','OTHER',
      ])
      .default('OTHER'),
    dosage: z.string().nullish(),
    route: z.string().nullish(),
    quantity: z.number().int().min(1).default(1),
    unit: z.string().default('vial'),
    notes: z.string().nullish(),
  })).optional(),

  // ── Informed consent file uploaded at booking (base64) ──
  // Emergencies only: a named clinician deferring a mandatory requirement.
  // The reason comes from the client; WHO is taken from the session below, never
  // from the body — a client-supplied name is not an attribution.
  preopOverrideReason: z.string().trim().nullish(),
  /**
   * Booked from the third section, with the remaining sections to follow before
   * the morning of surgery. See deferOutstanding in preopRequirements.ts.
   */
  deferOutstanding: z.boolean().optional(),
  /// Set only when the booker has been shown an existing identical case and has
  /// said they mean to book a second one. Absent on every ordinary booking, so
  /// the duplicate check is on by default and has to be opted out of
  /// deliberately rather than opted into.
  allowDuplicate: z.boolean().optional(),
  /**
   * "I have taken it; the signed form is in the folder."
   *
   * The third route to consent, and the commonest way consent really
   * exists here. A DECLARATION, not a document: it lets the case onto a
   * list and nothing else. The holding area still wants the form, and
   * checkPreopRequirements below is deliberately NOT told about this --
   * consent stays outstanding on the case until a document or a nurse
   * discharges it, which is the whole safety of the arrangement.
   *
   * WHO declared it is taken from the session, never from here. The three
   * attribution columns are absent from this schema on purpose: a
   * client-supplied name is not an attribution, and this is an
   * undertaking somebody is answerable for.
   */
  consentOnPaperDeclared: z.boolean().optional(),
  consentFile: z.object({
    name: z.string().min(1),
    mimeType: z.string().min(1),
    base64: z.string().min(10), // base64 payload (no "data:" prefix expected, but tolerated)
  }).optional(),

  // ── Electronic UNTH consent form captured & signed at booking ──
  consentForm: z.any().optional(),
});

export async function GET(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const status = searchParams.get('status');
    const date = searchParams.get('date');
    // Optional cap so dashboard widgets (e.g. CMAC/CMD "recent surgeries") fetch a
    // small, bounded payload instead of the entire surgery history. 1..100.
    const limitParam = searchParams.get('limit');
    const limit = limitParam
      ? Math.min(Math.max(parseInt(limitParam, 10) || 0, 1), 100)
      : null;

    const where: any = {};
    if (status) {
      where.status = status;
    }
    // One unit's cases. This is what lets the surgery page show a card per unit
    // and fetch only the one somebody opens, instead of every case in the
    // hospital so the browser can filter them again.
    const unit = searchParams.get('unit');
    if (unit) {
      where.unit = unit;
    }
    // ?id= was already being SENT — the checklist page asks for
    // /api/surgeries?id=<id> — and was silently ignored, so that page received
    // every surgery in the hospital and picked one out in the browser. Honoured
    // now, which turns a whole-table read into a primary-key lookup.
    const id = searchParams.get('id');
    if (id) {
      where.id = id;
    }
    if (date) {
      const startOfDay = new Date(date);
      startOfDay.setHours(0, 0, 0, 0);
      const endOfDay = new Date(date);
      endOfDay.setHours(23, 59, 59, 999);
      where.scheduledDate = {
        gte: startOfDay,
        lte: endOfDay,
      };
    }

    const surgeries = await prisma.surgery.findMany({
      where,
      // ── An explicit projection, because `include` was returning the consent
      //    scans ──────────────────────────────────────────────────────────────
      //
      // `include` adds relations to ALL scalar fields, and surgeries carries the
      // informed-consent scan as base64 in consentFileData. Measured on the
      // theatre server:
      //
      //     GET /api/surgeries (no filter)   606 cases    80 MB
      //     of which consent scans                        71 MB
      //     the same list without them                   1.5 MB
      //
      // Three "new case" pickers — cancellations, checklists and mortality —
      // call this endpoint unfiltered to populate a dropdown, so each of them
      // downloads eighty megabytes to list some procedure names. Nothing in the
      // application reads consent data from a list; it is viewed on the case
      // itself, fetched by id.
      //
      // Listed explicitly rather than excluded, so a blob column added to this
      // table next year does not silently join the payload.
      select: {
        id: true, patientId: true, procedureName: true, indication: true,
        scheduledDate: true, scheduledTime: true, createdAt: true,
        surgeryType: true, status: true, listOrder: true, magnitude: true,
        // Who pays, on the list projection: the badge belongs on the card,
        // not only on the case page. A category nobody can see from the list
        // is a category nobody corrects, and every case booked before the
        // question existed is sitting there as UNSPECIFIED.
        payerCategory: true, payerSchemeId: true, payerIsNyscCorps: true,
        subspecialty: true, unit: true, location: true, theatreId: true,
        surgeonName: true, supervisingConsultantName: true,
        anesthesiaType: true, anesthetistId: true, theatreTechnicianId: true,
        needBloodTransfusion: true, needDiathermy: true, needStereo: true,
        needStirups: true, needMontrellMattress: true, otherSpecialNeeds: true,
        readinessStatus: true, preopOutstanding: true,
        // A day-case patient is not on a ward the night before. Captured at
        // booking since the beginning and projected nowhere, so every screen
        // an anaesthetist works from showed the case as an ordinary inpatient
        // and somebody walked to a bed that was never occupied.
        isDayCase: true, postOpDestination: true,
        bookedById: true, bookedByName: true,
        consumablePackCode: true, pharmacyDrugCode: true,
        // Safe to add to the list projection above: joint cases are the
        // minority and the rows are a handful of short strings each, so this
        // costs one small extra query and nothing like the consent scans the
        // comment above is about.
        isMultidisciplinary: true,
        participatingUnits: {
          select: { id: true, unit: true, surgeonName: true, surgeonId: true, role: true, note: true },
        },
        patient: {
          select: {
            id: true,
            name: true,
            folderNumber: true,
            ptNumber: true,
            age: true,
            gender: true,
            ward: true,
          }
        },
        surgeon: {
          select: {
            fullName: true,
          }
        },
        pacuAssessment: {
          select: {
            id: true,
          },
        },
        holdingAreaAssessment: {
          select: {
            id: true,
            status: true,
            clearedForTheatre: true,
            transferredToTheatre: true,
          },
        },
      },
      // When a limit is requested return the most-recently booked cases; otherwise
      // keep the day-planning order (date, then time).
      orderBy: limit
        ? [{ createdAt: 'desc' }]
        : [{ scheduledDate: 'asc' }, { scheduledTime: 'asc' }],
      ...(limit ? { take: limit } : {}),
    });

    // Resolve theatre names (theatreId is a string FK-style, no Prisma relation)
    const theatreIds = Array.from(
      new Set(surgeries.map(s => s.theatreId).filter((x): x is string => !!x))
    );
    const theatres = theatreIds.length
      ? await prisma.theatreSuite.findMany({
          where: { id: { in: theatreIds } },
          select: { id: true, name: true, location: true },
        })
      : [];
    const theatreMap = new Map(theatres.map(t => [t.id, t]));

    // Resolve assigned anaesthetist + anaesthetic technician (both soft refs to
    // User.id, no Prisma relation) so every board can show them on the case.
    // bookedById joins the same lookup. A case with something outstanding needs
    // the person who booked it reachable — a name in a column cannot be rung,
    // and "who booked this?" was being answered by asking around the theatre.
    const staffIds = Array.from(
      new Set(
        surgeries
          .flatMap(s => [s.anesthetistId, (s as any).theatreTechnicianId, s.bookedById])
          .filter((x): x is string => !!x)
      )
    );
    const staff = staffIds.length
      ? await prisma.user.findMany({
          where: { id: { in: staffIds } },
          // role travels too: whether the booker is the consultant, the
          // registrar or a booking officer changes who you chase and how.
          select: { id: true, fullName: true, phoneNumber: true, role: true },
        })
      : [];
    const staffMap = new Map(staff.map(u => [u.id, u]));

    const enriched = surgeries.map(s => {
      const booker = s.bookedById ? staffMap.get(s.bookedById) ?? null : null;
      return {
        ...s,
        theatre: s.theatreId ? theatreMap.get(s.theatreId) ?? null : null,
        theatreName: s.theatreId ? theatreMap.get(s.theatreId)?.name ?? null : null,
        anaesthetist: s.anesthetistId ? staffMap.get(s.anesthetistId) ?? null : null,
        theatreTechnician: (s as any).theatreTechnicianId ? staffMap.get((s as any).theatreTechnicianId) ?? null : null,
        bookedBy: booker
          ? { id: booker.id, name: booker.fullName, role: booker.role, phone: booker.phoneNumber }
          // The name was captured on the case at booking, so a booker whose
          // account has since gone still shows as a name — just not reachable.
          : (s.bookedByName ? { id: null, name: s.bookedByName, role: null, phone: null } : null),
      };
    });

    // For daily planning views: sort by DATE first, then surgical UNIT, then the
    // theatre for that day, and finally the scheduled start time within the theatre.
    // Skipped when a limit was requested (those callers want most-recent-first).
    if (!limit) {
      enriched.sort((a, b) => {
        const dateA = a.scheduledDate ? new Date(a.scheduledDate).getTime() : 0;
        const dateB = b.scheduledDate ? new Date(b.scheduledDate).getTime() : 0;
        if (dateA !== dateB) return dateA - dateB;

        const unitA = (a.unit || '').toLowerCase();
        const unitB = (b.unit || '').toLowerCase();
        if (unitA < unitB) return -1;
        if (unitA > unitB) return 1;

        const theatreA = (a.theatreName || 'Unassigned Theatre').toLowerCase();
        const theatreB = (b.theatreName || 'Unassigned Theatre').toLowerCase();
        if (theatreA < theatreB) return -1;
        if (theatreA > theatreB) return 1;

        const timeA = (a.scheduledTime || '').toLowerCase();
        const timeB = (b.scheduledTime || '').toLowerCase();
        if (timeA < timeB) return -1;
        if (timeA > timeB) return 1;
        return 0;
      });
    }

    // ETag/304: when this day's schedule is unchanged, reply 304 (empty body).
    return jsonWithETag(request, enriched);

  } catch (error) {
    return apiError("surgeries.GET", error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);

    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Idempotency: if an offline-queued booking is replayed on reconnect, return
    // the original response instead of creating a duplicate surgery.
    const idemKey = idempotencyKeyFrom(request);
    const replay = await replayIfSeen(idemKey);
    if (replay) return replay;

    const body = await request.json();
    const validatedData = surgerySchema.parse(body);

    // Emergencies only. An emergency whose date has already gone is a mistyped
    // year or month, and it disappears: the radio announces on creation while
    // every list filters to a live day. Electives are deliberately left alone —
    // backdating one can be legitimate record-keeping.
    if (body?.surgeryType === 'EMERGENCY') {
      const dateVerdict = checkRequiredByTime(validatedData.scheduledDate);
      if (!dateVerdict.ok) {
        return NextResponse.json({ error: dateVerdict.message }, { status: 400 });
      }
    }

    /**
     * A PLAN WHOSE CASE IS ALREADY ON THE LIST.
     *
     * Publishing used to be two calls, and the second one -- the one that
     * takes the plan off Planned cases -- was sent without its answer being
     * read. Anything that stopped it left the case booked and the plan still
     * sitting there with a Publish button on it. Pressing that button is the
     * obvious thing to do, and before this it would book the patient a second
     * time whenever the date had been nudged, because the idempotency key is
     * tied to the date.
     *
     * So a booking that names its plan first asks whether that plan's case
     * already exists: the same patient, the same operation, the same day. If
     * it does, that case is returned and the plan is closed against it. No
     * second row, no second pack, no second patient on the morning list.
     *
     * Scoped to the fromDraftId path on purpose. A typed booking that happens
     * to look like another one is a different question -- it has its own
     * duplicate check further down, with its own allowDuplicate override --
     * and this must not quietly start answering it.
     */
    if (validatedData.fromDraftId) {
      const plan = await prisma.surgeryScheduleDraft.findUnique({
        where: { id: validatedData.fromDraftId },
        select: { id: true, publishedSurgeryId: true },
      });

      const planDay = new Date(validatedData.scheduledDate);
      const dayFrom = new Date(planDay); dayFrom.setHours(0, 0, 0, 0);
      const dayTo = new Date(planDay); dayTo.setHours(23, 59, 59, 999);

      const already = plan?.publishedSurgeryId
        ? await prisma.surgery.findFirst({
          where: { id: plan.publishedSurgeryId, status: { notIn: ['CANCELLED'] } },
        })
        : await prisma.surgery.findFirst({
          where: {
            patientId: validatedData.patientId,
            procedureName: validatedData.procedureName,
            scheduledDate: { gte: dayFrom, lte: dayTo },
            status: { notIn: ['CANCELLED'] },
          },
          orderBy: { createdAt: 'asc' },
        });

      if (already) {
        // Close the plan against the case that is already there. updateMany
        // so a plan that has gone missing between the two reads is a no-op
        // rather than a throw.
        let marked = false;
        try {
          await prisma.surgeryScheduleDraft.updateMany({
            where: { id: validatedData.fromDraftId },
            data: {
              status: 'PUBLISHED',
              publishedSurgeryId: already.id,
              publishedForDate: already.scheduledDate,
              publishedAt: new Date(),
              publishedById: session.user.id ?? null,
            },
          });
          marked = true;
        } catch (e) {
          console.error('[surgeries] could not close the plan against its existing case:', e);
        }

        return NextResponse.json({
          ...already,
          draftMarked: marked,
          // So the page can say "it was already booked" rather than
          // "booked", which would be a second message about a case the
          // theatre has had on its list for days.
          alreadyBooked: true,
        }, { status: 200 });
      }
    }

    // EVERY key left in `surgeryData` is spread into prisma.surgery.create().
    // A field that the form sends but the Surgery model does not have must be
    // pulled out HERE, or Prisma rejects the whole call with
    // "Invalid `prisma.surgery.create()` invocation: Unknown argument".
    //
    // deferOutstanding and allowDuplicate are both instructions to this handler
    // rather than columns — one defers the outstanding pre-op items, the other
    // waives the duplicate check — and both were read further down but never
    // removed from the spread. The form sends deferOutstanding on every
    // submission, not only an early one, so this broke booking outright.
    const {
      teamMembers,
      // Its own table; `isMultidisciplinary` stays in the spread because it
      // IS a column on surgeries.
      participatingUnits,
      surgeryType,
      surgeonId,
      assistantSurgeonId,
      specialNeeds,
      surgeonName,
      comorbiditiesList,
      otherComorbidities,
      currentMedicationsList,
      otherCurrentMedications,
      onDutyTeam,
      consumableRequests,
      drugDressingRequests,
      consentFile,
      consentForm,
      consentOnPaperDeclared,
      hbSampleAt,
      deferOutstanding: _deferOutstanding,
      allowDuplicate: _allowDuplicate,
      // An instruction to this handler, like the two above: which planned
      // case to close once the booking exists. NOT a column on surgeries,
      // so it has to come out of the spread or prisma.surgery.create()
      // rejects the whole call with "Unknown argument".
      fromDraftId: _fromDraftId,
      ...surgeryData
    } = validatedData;

    // The haemoglobin sample date is no longer able to refuse a booking.
    //
    // A stale FBC can be repeated between now and the morning, and an unbookable
    // case is not one anybody repeats an FBC for. An unreadable date is simply
    // dropped rather than rejected — it is the surgery that matters, not the
    // timestamp. Either way checkPreopRequirements below records the gap as
    // outstanding, it shows on every board, and the holding area still stops
    // the patient at the door until it is put right.
    const hbSampleAtSafe =
      hbSampleAt && !Number.isNaN(new Date(hbSampleAt).getTime()) ? hbSampleAt : null;

    // A BOOKING WITH NO UNIT IS REFUSED.
    //
    // unit is NOT NULL on the table, so an empty STRING has always satisfied
    // it. One did, on 21 October, and the case showed on the list under
    // "Unassigned unit" with no team card at all.
    //
    // The unit is not the theatre. A room is allocated later and a case
    // without one is merely undecided; a case without a unit belongs to
    // nobody, and the card, the blocker digest and the theatre allocation are
    // all built per unit. Refused here as well as on the form because the
    // form's early-booking button bypasses browser validation by design.
    if (!String(validatedData.unit ?? '').trim()) {
      return NextResponse.json(
        {
          error: 'A booking needs its surgical unit.',
          code: 'NO_UNIT',
          detail:
            'Pick the unit on the booking form, or type it if it is not in the list. '
            + 'Unlike the theatre, which is allocated later, the unit is who the case '
            + 'belongs to — without it the case appears under "Unassigned unit" with no '
            + 'team against it.',
        },
        { status: 400 },
      );
    }

    // A BOOKING WITH NO SURGEON IS REFUSED.
    //
    // surgeonName is z.string() with no minimum, so an empty one has always
    // passed validation, and surgeonId is nullish. Two O&G Firm 3 cases booked
    // on 18 October therefore reached the list with neither, and showed "Not
    // assigned" to everybody who opened the unit.
    //
    // Checked here as well as on the form because the form's early-booking
    // button bypasses browser validation by design, and because this route has
    // other callers. A case with no surgeon is not merely incomplete: it is
    // invisible to the unit card, the blocker digest, the preoperative review
    // watch and the audit summons, all of which are addressed to the surgeon.
    if (!surgeonId && !String(surgeonName ?? '').trim()) {
      return NextResponse.json(
        {
          error: 'A booking needs its operating surgeon.',
          code: 'NO_SURGEON',
          detail:
            'Pick the surgeon on the booking form. Unlike the theatre, which is '
            + 'allocated later, the surgeon is who the unit card, the reminders and '
            + 'the theatre audit are all addressed to.',
        },
        { status: 400 },
      );
    }

    // Resolve surgeon: if a user id was supplied, validate it and prefer the DB fullName.
    let resolvedSurgeonId: string | null = null;
    let resolvedSurgeonName = surgeonName;
    if (surgeonId) {
      const surgeonUser = await prisma.user.findUnique({
        where: { id: surgeonId },
        select: { id: true, fullName: true },
      });
      if (surgeonUser) {
        resolvedSurgeonId = surgeonUser.id;
        resolvedSurgeonName = surgeonUser.fullName || surgeonName;
      }
    }

    // Get patient details for emergency alert
    const patient = await prisma.patient.findUnique({
      where: { id: validatedData.patientId }
    });

    if (!patient) {
      return NextResponse.json({ error: "Patient not found" }, { status: 404 });
    }

    // ── A booking the hospital cannot tell the patient about ──────────────
    //
    // Enforced HERE rather than only on the registration form, because the
    // register is filled in once and a number typed into it months ago may have
    // been wrong all along. Booking is the moment the hospital takes on an
    // obligation to this person — to tell them when it slips, when it moves,
    // and that nobody but a ward nurse or the pharmacist may sell them a list —
    // and an obligation with no way to reach them is not one that can be kept.
    //
    // The next of kin counts. Plenty of patients here have no phone of their
    // own, and the number the family actually answers is the relative's.
    //
    // AN EMERGENCY IS NEVER HELD UP BY THIS. An unidentified trauma patient has
    // no phone and no relative on file, and a booking screen that refuses to
    // take them is a far worse failure than an untold patient. The emergency
    // path may pass `noContactReason`, which does not suppress the problem — it
    // records who decided it, so the ward can be asked for a number later.
    // The decision itself is in lib/patients/contact.ts and is tested there.
    // Kept out of this handler deliberately: a gate written inline here can
    // only ever be checked by asserting that the `if` still looks the way
    // somebody remembers, and that assertion passes just as happily when the
    // condition has been neutered.
    const contactDecision = bookingContactDecision({
      patient,
      surgeryType,
      noContactReason: body?.noContactReason,
    });

    if (!contactDecision.allow) {
      return NextResponse.json({
        error: contactDecision.refusal,
        code: 'NO_PATIENT_CONTACT',
        // So the form can put the cursor in the right box instead of making
        // somebody hunt a long page for it.
        field: 'phoneNumber',
        patientId: patient.id,
        mayOverride: contactDecision.mayOverride,
      }, { status: 400 });
    }

    if (contactDecision.recorded) {
      await prisma.auditLog.create({
        data: {
          userId: session.user.id,
          action: 'BOOKED_WITHOUT_PATIENT_CONTACT',
          tableName: 'patients',
          recordId: patient.id,
          changes: JSON.stringify({
            reason: contactDecision.recorded.reason,
            surgeryType,
          }),
        },
      }).catch(() => { /* an emergency booking must not fail over its own log */ });
    }

    // The same-day double-booking check used to sit here as a flat refusal. It
    // has been removed, not weakened: the ALREADY_BOOKED guard further down now
    // asks exactly the same question — this patient, this day, not cancelled —
    // and answers it usefully.
    //
    // This one could not be got past. It ignored allowDuplicate, so the "book
    // anyway" choice could never reach the code that honours it, and it
    // returned a bare 409 with no ALREADY_BOOKED marker, so the form could not
    // recognise it and show the existing case either. A surgeon with a patient
    // genuinely returning to theatre the same day saw one sentence and had no
    // way forward at all.

    // Persist Clinical Summary (comorbidities + current medications) on the Patient record
    // so the Pharmacist can read it on every prescription. We replace prior values to reflect
    // the most recent assessment by the booking clinician.
    const comorbLines: string[] = [];
    if (comorbiditiesList && comorbiditiesList.length) comorbLines.push(...comorbiditiesList);
    if (otherComorbidities && otherComorbidities.trim()) comorbLines.push(`Other: ${otherComorbidities.trim()}`);

    const medLines: string[] = [];
    if (currentMedicationsList && currentMedicationsList.length) medLines.push(...currentMedicationsList);
    if (otherCurrentMedications && otherCurrentMedications.trim()) medLines.push(`Other: ${otherCurrentMedications.trim()}`);

    if (comorbLines.length || medLines.length) {
      try {
        await prisma.patient.update({
          where: { id: patient.id },
          data: {
            ...(comorbLines.length ? { comorbidities: comorbLines.join('\n') } : {}),
            ...(medLines.length ? { otherMedications: medLines.join('\n') } : {}),
          },
        });
      } catch (e) {
        console.warn('Patient clinical-summary update skipped:', (e as Error)?.message);
      }
    }

    // === Theatre list scheduling: the surgeon's time, checked against the list ===
    //
    // Policy:
    //   * Start time and estimated duration are BOTH mandatory (see the schema).
    //   * 20 minutes sit between every pair of cases -- patient out, theatre
    //     cleaned, next patient in.
    //   * The time the surgeon chose is RESPECTED. It is checked against what is
    //     already booked and refused with an explanation if it will not fit,
    //     rather than being silently rewritten.
    //   * Everything must finish by 17:00.
    //
    // This replaces a version that overwrote whatever time an elective booking
    // asked for. That was worse than it sounds: the surgeon believed they had
    // booked 11:00, the system had booked 13:45, and nobody found out until the
    // ward sent the patient at the wrong hour. The arithmetic now lives in
    // lib/theatreOps/scheduling, where it is tested.
    if (surgeryType === 'ELECTIVE' || surgeryType === 'URGENT') {
      const listDate = new Date(validatedData.scheduledDate);
      const dayStart = new Date(listDate);
      dayStart.setHours(0, 0, 0, 0);
      const dayEnd = new Date(listDate);
      dayEnd.setHours(23, 59, 59, 999);

      // Sequenced within the assigned theatre when one is chosen; otherwise by
      // surgical unit, since a unit without its own theatre still cannot run two
      // cases at once.
      const theatreKey = (validatedData.theatreId || '').trim();
      const sameDayWhere: any = {
        scheduledDate: { gte: dayStart, lte: dayEnd },
        surgeryType: { in: ['ELECTIVE', 'URGENT'] },
        status: { notIn: ['CANCELLED'] },
      };
      if (theatreKey) sameDayWhere.theatreId = theatreKey;
      else sameDayWhere.unit = validatedData.unit;

      const sameDayCases = await prisma.surgery.findMany({
        where: sameDayWhere,
        select: { id: true, scheduledTime: true, estimatedDuration: true },
      });

      const verdict = checkSlot({
        scheduledTime: validatedData.scheduledTime,
        estimatedDuration: validatedData.estimatedDuration,
        existing: sameDayCases.map((x) => ({
          id: x.id,
          scheduledTime: x.scheduledTime,
          estimatedDuration: x.estimatedDuration || 60,
        })),
      });

      if (!verdict.ok) {
        const target = theatreKey ? 'this theatre' : validatedData.unit;
        return NextResponse.json(
          {
            error: `${target}: ${verdict.message}`,
            code: verdict.code,
            // So the form can offer the fix rather than leaving the surgeon to
            // do the arithmetic themselves.
            suggestedStart: verdict.suggestedStart,
          },
          { status: 400 }
        );
      }
    }

    // Auto-assign anaesthetist from the duty roster. Prefer whatever the client
    // already resolved (onDutyTeam.anaesthetistId); otherwise look it up server-side
    // from the Roster for the scheduled date/shift/theatre. Falls back to any theatre
    // if no one is rostered specifically for the chosen one — an anaesthetist on duty
    // anywhere in the suite is better than leaving the slot empty.
    // The client sends whoever its on-duty lookup resolved. For an EMERGENCY
    // that hint is worth having. For an ELECTIVE it is not trusted: the form
    // may have resolved it before the roster was published, which is exactly
    // how the on-call consultant ended up on fifteen elective cases. The
    // server holds the roster, so for a planned case the server decides.
    let resolvedAnaesthetistId: string | null =
      surgeryType === 'ELECTIVE' ? null : (onDutyTeam?.anaesthetistId || null);
    if (!resolvedAnaesthetistId) {
      try {
        const sched = new Date(validatedData.scheduledDate);
        const [hh, mm] = (validatedData.scheduledTime || '08:00').split(':').map((n) => parseInt(n, 10));
        if (!Number.isNaN(hh)) sched.setHours(hh, Number.isNaN(mm) ? 0 : mm, 0, 0);
        const hour = sched.getHours();
        const dateOnly = new Date(Date.UTC(sched.getFullYear(), sched.getMonth(), sched.getDate()));

        // An ELECTIVE case is never covered by the call team.
        //
        // It used to be. On 27 August the next day's elective anaesthetic
        // roster had not been published yet, so all fifteen of the following
        // day's cases fell through to the one person rostered — the emergency
        // on-call consultant — and were stamped with his name across eight
        // theatres. It read as an assignment, so nobody chased the missing
        // roster, and it put the on-call consultant on every elective list in
        // the hospital.
        //
        // A planned case with nobody rostered to its specialty is UNASSIGNED,
        // and says so. That is a gap somebody must fill, and it should look
        // like one. Emergencies keep the call fallback, because covering the
        // unplanned is exactly what being on call means.
        const isElective = surgeryType === 'ELECTIVE';
        const preferredShifts: Array<'MORNING' | 'CALL'> = isElective
          ? ['MORNING']
          : hour >= 8 && hour < 16 ? ['MORNING', 'CALL'] : ['CALL'];

        const rank = (s: string | null) =>
          s === 'CONSULTANT' ? 0 : s === 'SENIOR_REGISTRAR' ? 1 : s === 'REGISTRAR' ? 2 : 3;
        const tId = (validatedData.theatreId || '').trim();

        // For a given shift, prefer someone rostered to the chosen theatre,
        // otherwise anyone on that shift anywhere in the suite.
        const poolForShift = async (shift: 'MORNING' | 'CALL') => {
          const base = { date: dateOnly, shift, staffCategory: 'ANAESTHETISTS' as const, status: 'PUBLISHED' };
          const specific = tId
            ? await prisma.roster.findMany({ where: { ...base, theatreId: tId }, include: { user: { select: { id: true } } } })
            : [];
          if (specific.length) return specific;
          return prisma.roster.findMany({ where: base, include: { user: { select: { id: true } } } });
        };

        // Anaesthetists are rostered per SURGICAL SUBSPECIALTY on elective days
        // (Roster.subRole holds the covered subspecialty). Prefer whoever is
        // rostered to THIS case's subspecialty; only if nobody is do we fall back
        // to the most-senior anaesthetist on that shift (e.g. the call cover).
        const normSub = (s: string | null | undefined) => (s || '').trim().toLowerCase();
        const wantSub = normSub(validatedData.subspecialty);
        for (const shift of preferredShifts) {
          const pool = await poolForShift(shift);
          if (!pool.length) continue;
          const subspecialtyMatch = wantSub ? pool.filter((p) => normSub(p.subRole) === wantSub) : [];
          // For an elective case, an anaesthetist rostered to a DIFFERENT
          // specialty is not cover either — it is the same mistake wearing a
          // more convincing name. Only a match counts; otherwise the case stays
          // unassigned and the gap stays visible.
          const chooseFrom = subspecialtyMatch.length
            ? subspecialtyMatch
            : isElective ? [] : pool;
          if (!chooseFrom.length) continue;
          chooseFrom.sort((a, b) => rank(a.seniorityLevel) - rank(b.seniorityLevel));
          resolvedAnaesthetistId = chooseFrom[0]?.user.id || null;
          if (resolvedAnaesthetistId) break;
        }
      } catch (e) {
        console.warn('Auto-assign anaesthetist from roster failed:', (e as Error)?.message);
      }
    }

    // Patient-facing provider codes — always generated at booking so the surgeon
    // can immediately hand them to the patient (even if the item list is empty,
    // the provider can still confirm "nothing requested" when the code is keyed in).
    const consumablePackCode = await generateUniqueSurgeryCode(prisma, 'consumablePackCode', 'consumable');
    const pharmacyDrugCode = await generateUniqueSurgeryCode(prisma, 'pharmacyDrugCode', 'pharmacy');

    // ── Consent and pre-op requirements ─────────────────────────────────────
    // The labs above are enforced by the schema. Consent is checked here because
    // it can arrive two ways — a scanned paper form or an electronic signature —
    // and either satisfies it.
    //
    // Elective: hard block. Emergency: a named clinician may defer, with a
    // reason, because a hard block would mean theatre never hears about the case.
    const preop = checkPreopRequirements({
      urgency: surgeryType,
      // Pharmacy prepares from drugDressingRequests; the pack provider picks
      // from consumableRequests. Both are now required rather than optional.
      prescriptionItemCount: drugDressingRequests?.length ?? 0,
      consumableRequestCount: consumableRequests?.length ?? 0,
      labs: {
        recentHb: validatedData.recentHb,
        hbSampleAt: validatedData.hbSampleAt,
        potassium: validatedData.potassium,
        sodium: validatedData.sodium,
        creatinine: validatedData.creatinine,
        hbsAgStatus: validatedData.hbsAgStatus,
        hcvStatus: validatedData.hcvStatus,
        hivStatus: validatedData.hivStatus,
        bloodPressureSystolic: validatedData.bloodPressureSystolic,
        bloodPressureDiastolic: validatedData.bloodPressureDiastolic,
      },
      consent: {
        hasUploadedFile: Boolean(consentFile?.base64),
        signedElectronically: Boolean(consentForm),
      },
      // ALWAYS defer. A missing consent or a missing FBC is a real gap, and
      // refusing the booking never closed it — it only kept the case off the
      // list, so theatre did not know the patient existed and nobody was
      // prompted to chase the thing that was missing. Deferring records the
      // full list against the case, shows it on every board, and leaves the
      // holding area to stop the patient at the door until it is cleared.
      deferOutstanding: true,
      override: {
        reason: validatedData.preopOverrideReason ?? null,
        byId: (session?.user as { id?: string } | undefined)?.id ?? null,
        byName: (session?.user as { name?: string } | undefined)?.name ?? null,
      },
    });

    // No rejection here. With deferOutstanding set above, checkPreopRequirements
    // always returns ok and hands back the full list, which is written onto the
    // case as preopOutstanding a few lines further down and travels with it.
    //
    // Deliberately not a 400 any more: a booking refused for missing paperwork
    // produced neither the paperwork nor the booking. What it produced was an
    // afternoon of a surgeon retrying a form while a patient waited for a
    // folder to be processed.

    // ── Is this case already booked? ────────────────────────────────────────
    // On 19 August the orthopaedic team booked a case, saw no confirmation, and
    // tried again several times. Across the database that pattern has produced
    // 24 duplicated cases, 16 of them re-submitted within ten minutes of the
    // first — one of them 4.6 seconds apart. A duplicated case is not a
    // cosmetic problem: it takes a second theatre slot and has a second pack
    // prepared for a patient who is only having one operation.
    //
    // This is NOT a hard block. A second genuine operation on the same patient,
    // same day, is unusual but real, and a system that refused it outright
    // would be wrong in a way nobody could work around. It asks instead: the
    // booker is shown what already exists and must say explicitly that they
    // mean to book another.
    // Matched on the PATIENT and the DAY, not on the procedure name.
    //
    // Keying on procedureName as well meant the guard only ever caught a
    // literal re-submission of the same words, and said nothing when the same
    // patient was booked twice for the same day under two different procedures
    // — which is the common case, because a laparotomy and the colostomy done
    // through it are one operation. Booked separately they take two theatre
    // slots, have two packs prepared and appear on the list as two patients.
    // Seen from the list that is indistinguishable from a duplicate, which is
    // what it was reported as.
    //
    // The form already supports additional procedures on one case; nothing was
    // telling the booker that was the thing to do. Still not a hard block — a
    // patient genuinely returning to theatre the same day is real — but it now
    // has to be a decision rather than an accident.
    if (!validatedData.allowDuplicate) {
      const already = await prisma.surgery.findFirst({
        where: {
          patientId: validatedData.patientId,
          scheduledDate: new Date(validatedData.scheduledDate),
          status: { notIn: ['CANCELLED'] },
        },
        select: {
          id: true, scheduledTime: true, createdAt: true, procedureName: true,
          bookedByName: true, consumablePackCode: true, pharmacyDrugCode: true,
          patient: { select: { name: true, folderNumber: true } },
        },
        orderBy: { createdAt: 'asc' },
      });

      if (already) {
        // Same words or a different procedure on the same patient and day are
        // two different conversations, so the message distinguishes them: one
        // is "you have already booked this", the other is "this patient is
        // already going to theatre today — should this be part of that case?"
        const samePr =
          already.procedureName?.trim().toLowerCase()
          === validatedData.procedureName.trim().toLowerCase();
        return NextResponse.json(
          {
            error: samePr
              ? 'This case is already booked.'
              : `${already.patient?.name ?? 'This patient'} already has a case on the theatre list for this day: `
                + `${already.procedureName} at ${already.scheduledTime}. If this procedure is part of that `
                + `operation, add it to that case instead of booking a second slot.`,
            code: 'ALREADY_BOOKED',
            sameProcedure: samePr,
            existing: already,
          },
          { status: 409 },
        );
      }
    }

    const surgery = await prisma.surgery.create({
      data: {
        ...surgeryData,
        surgeonName: resolvedSurgeonName,
        surgeonId: resolvedSurgeonId,
        // Accepted here because the form now sends it. Without this line the
        // picker would look like it worked and record nobody — the same
        // shape of fault as the missing surgeon in October.
        assistantSurgeonId: assistantSurgeonId || null,
        consumablePackCode,
        pharmacyDrugCode,
        // Default the surgery anaesthetist to the on-duty anaesthetist for the chosen
        // theatre/date. The Pharmacist sees this name as "To be collected by".
        anesthetistId: resolvedAnaesthetistId,
        surgeryType: surgeryType,
        // Who booked it, recorded on the case itself. This used to be readable
        // only from the consumable request rows created further down, so a
        // booking with no consumable pack had no identifiable booker at all —
        // see the bookedById comment in schema.prisma.
        bookedById: (session.user as any).id ?? null,
        bookedByName: (session.user as any).fullName || (session.user as any).name || null,
        // Who said who pays, and when. The routing is computed from it, so
        // this is the first thing to look at when a pack list turns up at
        // the wrong counter. payerCategory itself arrives in surgeryData.
        payerSetAt: new Date(),
        payerSetById: (session.user as any).id ?? null,
        payerSetByName: (session.user as any).fullName || (session.user as any).name || null,
        // Normalised through the same parser the merge logic uses, so a repeated
        // or blank entry cannot reach the record.
        additionalProcedures: serialiseAdditional(
          parseProcedures(
            validatedData.procedureName,
            Array.isArray(validatedData.additionalProcedures)
              ? validatedData.additionalProcedures.join('\n')
              : validatedData.additionalProcedures ?? null
          )
        ),
        // A deferral is a debt, not a discharge: what is still missing stays on
        // the record and drives the outstanding flag on the boards.
        ...(preop.outstanding.length > 0
          ? {
              // A deferral records itself. The reason differs by route: a
              // clinician waiving a requirement writes one, while a case booked
              // from the third section gets a standard one — but both name who
              // did it and when, because an outstanding item nobody is
              // attached to is an outstanding item nobody clears.
              preopOverrideReason: preop.deferred
                ? (validatedData.preopOverrideReason?.trim() ||
                   'Booked from the third section. Remaining pre-operative sections due before the patient is called on the morning of surgery.')
                : (validatedData.preopOverrideReason ?? null),
              preopOverrideById: (session?.user as { id?: string } | undefined)?.id ?? null,
              preopOverrideByName: (session?.user as { name?: string } | undefined)?.name ?? null,
              preopOverrideAt: new Date(),
              preopOutstanding: preop.outstanding.join(','),
            }
          : {}),
        scheduledDate: new Date(validatedData.scheduledDate),
        // Hb sample timestamp (drives the "within 48 h" safety rule).
        hbSampleAt: hbSampleAtSafe ? new Date(hbSampleAtSafe) : null,
        // Informed consent file (base64) — visible to the holding-area nurse for
        // pre-theatre clearance.
        ...(consentFile
          ? {
              consentFileName: consentFile.name,
              consentFileMimeType: consentFile.mimeType,
              consentFileData: consentFile.base64.includes(",")
                ? consentFile.base64.split(",").pop() || consentFile.base64
                : consentFile.base64,
              consentUploadedAt: new Date(),
              consentUploadedById: (session.user as any).id,
            }
          : {}),
        // The paper declaration, and WHO made it -- from the session, never
        // from the body. It is recorded even where a file or a signature
        // also arrived: what somebody undertook is a fact about that
        // moment, and a document turning up as well does not unmake it.
        ...(consentOnPaperDeclared
          ? {
              consentOnPaperDeclared: true,
              consentPaperDeclaredById: (session.user as { id?: string }).id ?? null,
              consentPaperDeclaredByName:
                (session.user as { name?: string | null }).name ?? 'Not recorded',
              consentPaperDeclaredAt: new Date(),
            }
          : {}),
        // Electronic UNTH consent form captured & signed at booking. Stored as
        // JSON so every consent-aware view (holding area, pre-op, consent page)
        // can read it. A signed form marks the case as consented electronically.
        ...(consentForm && typeof consentForm === 'object'
          ? (() => {
              const signed = consentForm.useRepresentative
                ? !!consentForm.representativeSignature && !!consentForm.repDoctorSignature
                : !!consentForm.patientSignature && !!consentForm.doctorSignature;
              return {
                consentFormData: JSON.stringify(consentForm),
                consentSignedElectronically: signed,
                ...(signed ? { consentCompletedAt: new Date() } : {}),
              };
            })()
          : {}),
        // Create team members if provided
        teamMembers: teamMembers && teamMembers.length > 0 ? {
          create: teamMembers.map(tm => ({
            memberName: tm.name,
            // Link to staff record when picked from the database; null otherwise.
            userId: tm.userId || null,
            role: tm.role,
            specialNotes: tm.specialNotes || null,
          }))
        } : undefined,

        // The other units on a joint case. Deduplicated by unit before it
        // reaches the database: the form can produce two rows for one unit
        // if somebody changes their mind about which colleague is coming,
        // and the unique index would reject the whole booking for it. The
        // LAST row for a unit wins, because that is the one the booker
        // edited most recently.
        participatingUnits: (() => {
          if (!participatingUnits || participatingUnits.length === 0) return undefined;
          const byUnit = new Map<string, { unit: string; surgeonName: string; surgeonId: string | null; role: string | null; note: string | null }>();
          participatingUnits.forEach((u) => {
            const unit = (u.unit || '').trim();
            const surgeonName = (u.surgeonName || '').trim();
            // A unit with nobody named is not an invitation, it is a blank
            // row the form left behind.
            if (!unit || !surgeonName) return;
            byUnit.set(unit, {
              unit,
              surgeonName,
              surgeonId: u.surgeonId || null,
              role: u.role ? String(u.role).trim() || null : null,
              note: u.note ? String(u.note).trim() || null : null,
            });
          });
          const rows: { unit: string; surgeonName: string; surgeonId: string | null; role: string | null; note: string | null }[] = [];
          byUnit.forEach((v) => rows.push(v));
          return rows.length > 0 ? { create: rows } : undefined;
        })(),
      },
      include: {
        patient: true,
        surgeon: true,
        teamMembers: {
          include: {
            user: {
              select: {
                fullName: true,
                role: true,
              }
            }
          }
        }
      }
    });

    // What the surgeon asked for by name, plus whatever the magnitude
    // bundle added.
    //
    // BEST EFFORT, DELIBERATELY. A case that is on the theatre list with no
    // special-needs rows is a case the store has to be told about by hand;
    // a case that failed to book at all because one catalogue id had gone
    // stale is a patient not on the list. The first is recoverable in the
    // morning, the second is not, so a failure here is logged and the
    // booking stands.
    if (Array.isArray(specialNeeds) && specialNeeds.length > 0) {
      try {
        const ids = specialNeeds.map((n) => n.itemId);
        const known = await prisma.specialNeedItem.findMany({
          where: { id: { in: ids } },
          select: { id: true },
        });
        const knownIds = new Set(known.map((k) => k.id));

        const rows = specialNeeds
          .filter((n) => knownIds.has(n.itemId))
          .map((n) => ({
            surgeryId: surgery.id,
            itemId: n.itemId,
            quantity: n.quantity,
            fromBundle: !!n.fromBundle,
            requestedById: (session.user as any).id ?? null,
            requestedByName:
              (session.user as any).fullName || (session.user as any).name || null,
          }));

        if (rows.length !== specialNeeds.length) {
          console.warn(
            `[surgeries] ${specialNeeds.length - rows.length} special-need item(s) were not in the catalogue and were skipped for surgery ${surgery.id}`,
          );
        }
        if (rows.length) {
          await prisma.surgerySpecialNeed.createMany({ data: rows, skipDuplicates: true });
        }
      } catch (e) {
        console.error('[surgeries] could not record special needs:', e);
      }
    }

    // THE BUNDLE, IF THE APP DID NOT SEND IT.
    //
    // The booking form resolves the magnitude bundle on the device and
    // sends it as fromBundle lines. The Android app is a shell that loads
    // its code over the web, so a phone running a cached older build sends
    // none — and the case would then be priced for the surgeon's extras
    // only and deposit far too little. Adding it here costs one query and
    // closes that gap: the store also needs the rows to pick against.
    try {
      const sentBundle = (specialNeeds ?? []).some((n) => n.fromBundle);
      if (!sentBundle && isMagnitude(surgery.magnitude)) {
        const bundle = await prisma.magnitudeBundleItem.findMany({
          // EVERY LINE THE THEATRE CONFIGURED, PRICED OR NOT.
          //
          // This used to take priced lines only, so that no deposit went
          // out saying "this is not the full amount". What it actually
          // did was send the case down with a pack short of whatever
          // nobody had got round to pricing, which was most of the
          // catalogue. A deposit that declares itself incomplete is the
          // cheaper failure, and it is one the cashier can act on; a
          // chest drain that was never ordered is not.
          where: { magnitude: surgery.magnitude },
          select: { itemId: true, quantity: true },
        });
        const alreadyChosen = new Set((specialNeeds ?? []).map((n) => n.itemId));
        const add = bundle.filter((b) => !alreadyChosen.has(b.itemId));
        if (add.length > 0) {
          await prisma.surgerySpecialNeed.createMany({
            data: add.map((b) => ({
              surgeryId: surgery.id,
              itemId: b.itemId,
              quantity: b.quantity,
              fromBundle: true,
              requestedByName: 'Automatic (operation size)',
            })),
            skipDuplicates: true,
          });
        }
      }
    } catch (e) {
      console.error('[surgeries] could not attach the magnitude bundle:', e);
    }

    // Price the case, once, at booking.
    //
    // SNAPSHOTTED RATHER THAN READ LIVE. A deposit the patient has already
    // paid must not change because an administrator revised the tariff
    // afterwards — the figure on the receipt and the figure in the record
    // have to be the same one. A later change of magnitude leaves the
    // stored magnitude visibly inconsistent, which is the point: it should
    // be noticed, not silently repriced.
    //
    // Best effort for the same reason as the special needs: a case on the
    // list with no price is fixable in the morning, a case that failed to
    // book is not.
    try {
      // PRICED FROM THE CASE'S OWN LINES, not from a flat fee per
      // magnitude. Two major cases are not the same case: one needs a mesh
      // and a chest drain, the other needs neither, and charging both the
      // same overcharges one family and undercharges the hospital on the
      // other. Read back from the rows actually recorded above, so the
      // bundle and the surgeon's extras are both counted exactly once.
      const needRows = await prisma.surgerySpecialNeed.findMany({
        where: { surgeryId: surgery.id },
        select: {
          quantity: true,
          item: {
            select: { name: true, size: true, unitPrice: true, dispensedByPharmacy: true },
          },
        },
      });

      const quote = quoteFor(
        needRows.map((n) => ({
          unitPrice: n.item.unitPrice == null ? null : String(n.item.unitPrice),
          quantity: n.quantity,
          dispensedByPharmacy: n.item.dispensedByPharmacy,
          name: `${n.item.name}${n.item.size ? ` ${n.item.size}` : ''}`,
        })),
      );

      // The contingency is part of what the patient is asked for, so it
      // belongs in consumableAmount — the figure the cashier collects —
      // while the subtotal is kept beside it so a receipt can show the
      // two apart. unpricedLineCount is stored rather than recomputed:
      // whether this deposit was complete is a fact about the moment it
      // was taken, and prices set afterwards must not rewrite it.
      await prisma.caseDepositStatus.create({
        data: {
          surgeryId: surgery.id,
          magnitude: surgery.magnitude ?? null,
          consumableSubtotal: koboToNaira(quote.consumableSubtotalKobo),
          consumableContingency: koboToNaira(quote.consumableContingencyKobo),
          consumableAmount: koboToNaira(
            quote.consumableSubtotalKobo + quote.consumableContingencyKobo,
          ),
          pharmacySubtotal: koboToNaira(quote.pharmacySubtotalKobo),
          pharmacyAmount: koboToNaira(quote.pharmacySubtotalKobo),
          unpricedLineCount: quote.unpricedLines.length,
        },
      });

      if (!quote.complete) {
        console.warn(
          `[surgeries] case ${surgery.id} priced with ${quote.unpricedLines.length} unpriced line(s): ${quote.unpricedLines.join(', ')}`,
        );
      }
    } catch (e) {
      console.error('[surgeries] could not record the deposit status:', e);
    }

    // Persist booking-time pre-pack plan (consumables for pack provider, drugs for pharmacy).
    // The MANDATORY base pack is attached to every booking regardless of what the
    // surgeon selected, scaled to the operative magnitude, and stamped so the pack
    // provider can tell it apart from surgeon-added extras.
    const requesterId = (session.user as any).id;
    const requesterName = (session.user as any).fullName || (session.user as any).name || null;
    const basePackRows = resolveBasePack(validatedData.magnitude).map((b) => ({
      surgeryId: surgery.id,
      templateId: null,
      name: b.name,
      category: b.category as any,
      size: b.size,
      unit: b.unit,
      quantity: b.quantity,
      notes: BASE_PACK_LABEL,
      requestedById: requesterId,
      requestedByName: requesterName,
    }));

    // ── What this case earns from what the booker TICKED ────────────────
    // Diathermy without a pad and a pencil, or a transfusion without a giving
    // set, is a tick that drove a line on the theatre list and nothing at all
    // in the store. Decided in one place (needsDrivenPack) so the preview, the
    // regenerate button and this route cannot disagree about what a tick buys.
    const needs = needsDrivenPack({
      needDiathermy: validatedData.needDiathermy,
      needBloodTransfusion: validatedData.needBloodTransfusion,
      bloodUnits: validatedData.bloodUnits ?? null,
    });
    const needsConsumableRows = needs.consumables.map((b) => ({
      surgeryId: surgery.id,
      templateId: null,
      name: b.name,
      category: b.category as any,
      size: b.size,
      unit: b.unit,
      quantity: b.quantity,
      notes: NEEDS_PACK_LABEL,
      requestedById: requesterId,
      requestedByName: requesterName,
    }));
    const needsDrugRows = needs.drugs.map((d) => ({
      surgeryId: surgery.id,
      templateId: null,
      name: d.name,
      type: d.type as any,
      dosage: d.dosage,
      route: d.route,
      quantity: d.quantity,
      unit: d.unit,
      notes: NEEDS_PACK_LABEL,
      requestedById: requesterId,
      requestedByName: requesterName,
    }));

    // ── Packs from the confirmed procedure mapping ──────────────────────────
    // Fills in what the form did not send. A booker who chose items explicitly is
    // not overridden — they were looking at the patient; the mapping is a default,
    // not an authority.
    //
    // Never fails the booking: if the mapping screen has not been completed the
    // case is still booked, and the unmapped procedures are reported so somebody
    // can finish it.
    let mapped: Awaited<ReturnType<typeof buildPackRequests>> = {
      consumables: [], drugs: [], packsUsed: [], unmapped: [],
    };
    try {
      mapped = await buildPackRequests(
        validatedData.procedureName,
        Array.isArray(validatedData.additionalProcedures)
          ? validatedData.additionalProcedures.join('\n')
          : validatedData.additionalProcedures ?? null
      );
    } catch (err) {
      console.error('[surgeries] could not build pack requests from the mapping', err);
    }

    // ── The composed standard, where neither supplied a pack ─────────────
    //
    // buildPackRequests reads only ProcedurePackMap rows a person has
    // CONFIRMED, which is right — a name-match suggestion must never reach a
    // theatre trolley on its own. The consequence was that a case whose
    // procedure has no confirmed mapping was booked with the mandatory base
    // pack and NOTHING ELSE: the same PPE, skin prep and drapes for a
    // cataract and a thoracotomy, and "Pharmacy: nothing requested" on both.
    // Reported from the ward: "booked cases still have this old bundle
    // instead of the new one".
    //
    // The regenerate route has filled that gap since it was written — it
    // calls fallbackPacks after the mapping — but BOOKING never did. So the
    // pack a case got depended on whether somebody later found the Packs
    // button on the list. Same helper, same arguments, same order as
    // /api/surgeries/[id]/pack/generate: one way of deciding what a
    // procedure needs, not two.
    //
    // IT IS A FLOOR, NOT AN OVERRIDE. fallbackPacks decides each side on its
    // own and returns nothing for a side that already has lines, so a pack
    // the surgeon applied or a mapping a consultant confirmed is never
    // touched. Every generated line carries its provenance in `notes`, so a
    // pack provider can tell a composed line from an authored one.
    const haveConsumables = consumableRequests?.length || mapped.consumables.length;
    const haveDrugs = drugDressingRequests?.length || mapped.drugs.length;
    let composed = {
      consumables: [] as ReturnType<typeof fallbackPacks>['consumables'],
      drugs: [] as ReturnType<typeof fallbackPacks>['drugs'],
      generated: false,
    };
    try {
      composed = fallbackPacks({
        procedureName: validatedData.procedureName,
        subspecialty: validatedData.subspecialty ?? null,
        magnitude: validatedData.magnitude,
        surgeryType: validatedData.surgeryType,
        additionalProcedures: Array.isArray(validatedData.additionalProcedures)
          ? validatedData.additionalProcedures.join('\n')
          : validatedData.additionalProcedures ?? null,
        patientAge: patient.age ?? null,
        patientAgeUnit: patient.ageUnit ?? null,
        // Not inferred. Allergy is recorded on the pre-operative assessment,
        // not on the patient, and guessing it in either direction is worse
        // than asking — the generator warns that it must be confirmed.
        betaLactamAllergy: false,
        haveConsumables,
        haveDrugs,
      });
    } catch (err) {
      // Never fails the booking. A case on the list with a thin pack can be
      // topped up in the morning; a case that was refused cannot.
      console.error('[surgeries] could not compose the standard pack', err);
    }

    // Coerced field by field, NOT spread. The standards library carries a
    // richer vocabulary than these columns — its own category names, dosage,
    // route — and spreading it hands Prisma enum values the model does not
    // have, which rejects the whole insert. The regenerate route learned
    // this the expensive way; the comment there says so.
    //
    // Base-pack names are dropped here rather than deduplicated later, so
    // that a line a SURGEON asked for is never silently removed for
    // colliding with the base pack — they may want a second one.
    const basePackNames = new Set(basePackRows.map((r) => r.name.trim().toLowerCase()));
    const composedConsumables = composed.consumables
      .filter((c) => c?.name && !basePackNames.has(String(c.name).trim().toLowerCase()))
      .map((c) => ({
        templateId: null,
        name: String(c.name),
        category: toConsumableCategory(c.category),
        size: c.size ?? null,
        unit: c.unit ?? 'piece',
        quantity: Number(c.quantity) > 0 ? Math.round(Number(c.quantity)) : 1,
        notes: c.notes ?? null,
      }));
    const composedDrugs = composed.drugs
      .filter((d) => !!d?.name)
      .map((d) => ({
        templateId: null,
        name: String(d.name),
        // The column is `type`; the standards call it drugType.
        type: toDrugType(d.drugType ?? d.category),
        dosage: d.dosage ?? null,
        route: d.route ?? null,
        quantity: Number(d.quantity) > 0 ? Math.round(Number(d.quantity)) : 1,
        unit: d.unit ?? 'vial',
        notes: d.notes ?? null,
      }));

    // The composed lists join at the END of the chain, so they are reached
    // only when nothing a person chose and nothing a consultant confirmed
    // applies. Everything downstream — the inserts, the template lookup, the
    // pharmacy notification — then works unchanged, which is the point:
    // pharmacy is told about a composed list exactly as about an authored
    // one, because it is just as real to the person packing it.
    const effectiveConsumables = (consumableRequests?.length
      ? consumableRequests
      : (mapped.consumables.length ? mapped.consumables : composedConsumables));
    const effectiveDrugs = (drugDressingRequests?.length
      ? drugDressingRequests
      : (mapped.drugs.length ? mapped.drugs : composedDrugs));

    // ── The template names the item, not the client ──────────────────────────
    // The booking form sends a display label beside each templateId, resolved
    // against whichever slice of the catalogue that screen had loaded. When the
    // slice does not contain the template — a subspecialty filter changed after
    // the item was picked, a search narrowed the list — the form falls back to
    // "Unknown", and takes category OTHER and the default size and unit with it.
    //
    // Twenty lines across two cases were stored exactly that way, every one of
    // them carrying a templateId that resolves perfectly well: the pack provider
    // was asked to find "Unknown x2" when the case had requested a urine bag.
    //
    // The label was never the fact. The templateId is, and this side holds the
    // catalogue, so the template wins wherever there is one. What the client
    // sent survives only for free-text lines, which genuinely have no template.
    const packTemplateIds = Array.from(new Set(
      (effectiveConsumables ?? []).map((c) => c.templateId).filter((x): x is string => !!x)
    ));
    const packTemplates = packTemplateIds.length
      ? await prisma.surgicalConsumableTemplate.findMany({
          where: { id: { in: packTemplateIds } },
          select: { id: true, name: true, category: true, size: true, unit: true },
        })
      : [];
    const packTemplateById = new Map(packTemplates.map((t) => [t.id, t]));

    const extraRows = (effectiveConsumables ?? []).map((c) => {
      const t = c.templateId ? packTemplateById.get(c.templateId) : undefined;
      return {
        surgeryId: surgery.id,
        templateId: c.templateId ?? null,
        name: t?.name ?? c.name,
        category: (t?.category ?? c.category) as any,
        // Size and unit describe the catalogue item, so they come from it too —
        // a line labelled from a template but sized from a guess is a different
        // item wearing the right name.
        size: t ? t.size : (c.size ?? null),
        unit: t?.unit ?? c.unit ?? "piece",
        quantity: c.quantity,
        notes: c.notes ?? null,
        requestedById: requesterId,
        requestedByName: requesterName,
      };
    });
    // ── Nothing below this line may report a booked case as unbooked ────────
    // The surgery row is committed. Everything that follows is a consequence of
    // the booking, not the booking itself, and a consequence that fails must be
    // REPORTED rather than allowed to masquerade as the booking failing. The
    // route already understood this for the draft estimate and the procedure
    // statistic — both explicitly voided so they "can never fail a booking" —
    // but the pack lists, the audit log and the emergency alert were left able
    // to do exactly that.
    //
    // Each failure is named and returned to the client, so the surgeon is told
    // "booked, but the pharmacy list did not save" instead of "internal server
    // error" — a sentence they can act on, about a case that genuinely exists.
    const warnings: string[] = [];
    const step = async (what: string, fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (e) {
        console.error(`[surgeries] post-booking step failed (${what}) for ${surgery.id}`, e);
        warnings.push(what);
      }
    };

    await step('the consumable pack list', () =>
      prisma.surgeryConsumableRequest.createMany({
        data: [...basePackRows, ...needsConsumableRows, ...extraRows],
      })
    );

    // The drugs a tick earns go to PHARMACY, not to the pack provider, who
    // does not stock them. A line they cannot fill is a line that holds up
    // the whole pack while somebody works out whose it was.
    if (needsDrugRows.length) {
      await step('the drugs this case was booked to need', () =>
        prisma.surgeryDrugDressingRequest.createMany({ data: needsDrugRows })
      );
    }

    if (effectiveDrugs && effectiveDrugs.length) {
      // Same reasoning as the consumables above: the template names the drug.
      // Dosage and route are NOT overridden — the form offers the template's
      // defaults and lets the prescriber change them, so what arrives is a
      // clinical decision about this patient and must not be quietly replaced
      // by the catalogue default.
      const drugTemplateIds = Array.from(new Set(
        effectiveDrugs.map((d) => d.templateId).filter((x): x is string => !!x)
      ));
      const drugTemplates = drugTemplateIds.length
        ? await prisma.surgicalDrugDressingTemplate.findMany({
            where: { id: { in: drugTemplateIds } },
            select: { id: true, name: true, type: true, unit: true },
          })
        : [];
      const drugTemplateById = new Map(drugTemplates.map((t) => [t.id, t]));

      await step('the pharmacy pack list', () => prisma.surgeryDrugDressingRequest.createMany({
        data: effectiveDrugs.map((d) => {
          const t = d.templateId ? drugTemplateById.get(d.templateId) : undefined;
          return {
            surgeryId: surgery.id,
            templateId: d.templateId ?? null,
            name: t?.name ?? d.name,
            type: (t?.type ?? d.type) as any,
            dosage: d.dosage ?? null,
            route: d.route ?? null,
            quantity: d.quantity,
            unit: t?.unit ?? d.unit ?? "vial",
            notes: d.notes ?? null,
          };
        }),
      }));

      // Notify pharmacists so they can begin packing as soon as the booking lands
      try {
        const pharmacists = await prisma.user.findMany({
          where: { role: { in: ["PHARMACIST", "ADMIN", "SYSTEM_ADMINISTRATOR"] }, status: "APPROVED" },
          select: { id: true },
        });
        for (const p of pharmacists) {
          await prisma.notification.create({
            data: {
              userId: p.id,
              type: "STOCK_ALERT",
              title: "New surgical drug/dressing pack request",
              message: `${effectiveDrugs.length} item(s) requested for ${patient.name} (${validatedData.procedureName}) — ${new Date(validatedData.scheduledDate).toLocaleDateString()}.`,
              link: `/dashboard/medication-tracking?surgery=${surgery.id}`,
            },
          });
        }
        // Push to phones/PWAs too (native FCM + web-push; no-ops if unconfigured).
        void pushToUsers(pharmacists.map((p) => p.id), {
          title: '💊 New drug/dressing pack request',
          body: `${effectiveDrugs.length} item(s) for ${patient.name} — ${validatedData.procedureName}.`,
          url: `/dashboard/medication-tracking?surgery=${surgery.id}`,
          priority: 'HIGH', tag: 'pharmacy-pack',
        });
      } catch (e) {
        console.warn("Pharmacy notification skipped", e);
      }
    }

    // Notify consumable-pack providers (pre-pack night before surgery)
    if (consumableRequests && consumableRequests.length) {
      try {
        const packers = await prisma.user.findMany({
          where: { role: { in: ["CONSUMABLE_PACK_PROVIDER", "THEATRE_STORE_KEEPER", "ADMIN"] }, status: "APPROVED" },
          select: { id: true },
        });
        for (const p of packers) {
          await prisma.notification.create({
            data: {
              userId: p.id,
              type: "STOCK_ALERT",
              title: "New consumables pre-pack request",
              message: `${effectiveConsumables.length} item(s) requested for ${patient.name} — ${validatedData.procedureName} on ${new Date(validatedData.scheduledDate).toLocaleDateString()}.`,
              link: `/dashboard/consumable-pack-provider?surgery=${surgery.id}`,
            },
          });
        }
        void pushToUsers(packers.map((p) => p.id), {
          title: '📦 New consumables pre-pack request',
          body: `${effectiveConsumables.length} item(s) for ${patient.name} — ${validatedData.procedureName}.`,
          url: `/dashboard/consumable-pack-provider?surgery=${surgery.id}`,
          priority: 'HIGH', tag: 'consumable-pack',
        });
      } catch (e) {
        console.warn("Pack-provider notification skipped", e);
      }
    }

    // ---- Which counter picks each line -----------------------------------
    //
    // AFTER every pack row exists, and through the one service, so booking,
    // editing and a corrected payer category cannot disagree about where a
    // line should go. A private case routes exactly as it did before this
    // existed, which is why this is safe to run unconditionally.
    //
    // GUARDED: the booking is already committed by this point. A routing
    // that fails leaves every line where the column default put it -- the
    // pack providers for consumables, the Theatre Pharmacy for drugs, which
    // is where they went last week -- and that is a recoverable state. A 500
    // here would tell a surgeon their booking failed when it did not, and
    // they would book it again.
    try {
      await applyRoutingToSurgery(surgery.id);
    } catch (e) {
      console.warn('Pack routing skipped for', surgery.id, e);
    }

    // Log the action.
    //
    // GUARDED, because the row above is already committed. This same call is
    // wrapped in /api/patients with the note "continue anyway — patient was
    // created successfully", so the lesson had already been learned once and
    // not carried across. An audit log that cannot be written — most obviously
    // when session.user.id names an account this node has not received yet,
    // which two synchronising databases make entirely possible — used to throw,
    // and the route answered 500 for a booking that had SUCCEEDED. The surgeon
    // saw a failure, booked it again, and the list gained a phantom case.
    // ── Telling the invited units they are on a case ────────────────────
    //
    // The whole point of recording a joint case properly. A surgeon from
    // another unit used to learn they were operating when somebody
    // telephoned them, usually on the morning, and sometimes not at all.
    //
    // Sent at BOOKING, not the day before, and the dashboard card carries it
    // from then on. A notice that waits until the eve of surgery is a notice
    // that arrives after the invited surgeon has committed their day — which
    // is the thing that was actually going wrong.
    //
    // Only to colleagues with an account. A visiting surgeon named by hand
    // has no id to write to, and that is not a failure of the booking: the
    // name is on the list and whoever booked the case knows to ring them.
    if (surgery.isMultidisciplinary) {
      const invited = await prisma.surgeryParticipatingUnit.findMany({
        where: { surgeryId: surgery.id, surgeonId: { not: null } },
        select: { surgeonId: true, unit: true, role: true },
      });
      if (invited.length > 0) {
        const when = new Date(validatedData.scheduledDate).toLocaleDateString('en-GB', {
          weekday: 'long', day: 'numeric', month: 'long',
        });
        await step('the invitations to the other units', async () => {
          for (const i of invited) {
            if (!i.surgeonId) continue;
            await prisma.notification.create({
              data: {
                userId: i.surgeonId,
                type: 'SURGERY_SCHEDULED',
                title: `You are on a joint case — ${when}`,
                message:
                  `${patient.name} (${patient.folderNumber ?? 'no folder number'}) — `
                  + `${validatedData.procedureName}, ${when}`
                  + `${validatedData.scheduledTime ? ` at ${validatedData.scheduledTime}` : ''}. `
                  + `${i.unit} is joining this case`
                  + `${i.role ? ` for ${i.role}` : ''}. Booked by ${session.user.name ?? 'a colleague'}.`,
                link: `/dashboard/surgeries/${surgery.id}`,
              },
            });
          }
          const ids: string[] = [];
          invited.forEach((i) => { if (i.surgeonId) ids.push(i.surgeonId); });
          void pushToUsers(ids, {
            title: 'You are on a joint case',
            body: `${patient.name} — ${validatedData.procedureName}, ${when}.`,
            url: `/dashboard/surgeries/${surgery.id}`,
            priority: 'HIGH', tag: 'joint-case',
          });
        });
      }
    }

    await step('the audit record', () =>
      prisma.auditLog.create({
        data: {
          userId: session.user.id,
          action: 'CREATE_SURGERY',
          tableName: 'surgeries',
          recordId: surgery.id,
          changes: auditChangesJson(validatedData),
        }
      })
    );

    // If EMERGENCY surgery, create an emergency alert automatically
    if (surgeryType === 'EMERGENCY') {
      const escalationDeadline = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes from now

      await step('the emergency alert', () => prisma.emergencySurgeryAlert.create({
        data: {
          surgeryId: surgery.id,
          patientName: patient.name,
          folderNumber: patient.folderNumber || '',
          age: patient.age || 0,
          gender: patient.gender || 'Unknown',
          procedureName: validatedData.procedureName,
          surgicalUnit: validatedData.unit,
          indication: validatedData.indication,
          surgeonId: null,
          surgeonName: validatedData.surgeonName,
          estimatedStartTime: new Date(validatedData.scheduledDate + 'T' + validatedData.scheduledTime),
          priority: 'CRITICAL',
          status: 'ACTIVE',
          displayOnTv: true,
          bloodRequired: validatedData.needBloodTransfusion,
          // The booker's own figure where they gave one. The hard-coded 2 was a
          // guess printed to the whole theatre as though it were a request.
          bloodUnits: validatedData.needBloodTransfusion ? (validatedData.bloodUnits ?? 2) : null,
          alertMessage: buildEmergencyAlertMessage({
            patientName: patient.name,
            folderNumber: patient.folderNumber,
            age: patient.age,
            gender: patient.gender,
            procedureName: validatedData.procedureName,
            surgicalUnit: validatedData.unit,
            indication: validatedData.indication,
            surgeonName: validatedData.surgeonName,
            estimatedStartTime: validatedData.scheduledTime,
            priority: 'CRITICAL',
            bloodRequired: validatedData.needBloodTransfusion,
            bloodUnits: validatedData.needBloodTransfusion ? (validatedData.bloodUnits ?? 2) : null,
            anaesthesiaType: validatedData.anesthesiaType,
          }),
          additionalNotes: `Escalation deadline: ${escalationDeadline.toISOString()}`,
        }
      }));

      // One shared path onto the emergency board — see lib/emergency/ensureBooking.
      // Awaited so the case is listed before the response returns, but its
      // outcome can never fail the surgery. It returns an outcome rather than
      // throwing, which is why it was already safe; wrapped anyway so that a
      // future change inside it cannot quietly become able to fail a booking.
      await step('the emergency board listing', () =>
        ensureEmergencyBooking(surgery.id, { fallbackUserId: session.user.id })
      );

      // Log emergency alert creation
      await step('the emergency audit record', () => prisma.auditLog.create({
        data: {
          userId: session.user.id,
          action: 'CREATE_EMERGENCY_ALERT',
          tableName: 'EmergencySurgeryAlert',
          recordId: surgery.id,
          changes: JSON.stringify({ 
            type: 'AUTO_TRIGGERED',
            surgeryType: 'EMERGENCY',
            escalationDeadline: escalationDeadline.toISOString()
          }),
        }
      }));
    }

    // Feeds the ordering of the procedure picker. Deliberately not awaited in
    // a way that could fail the booking — a statistic is not worth a case.
    void recordProcedureUse(validatedData.subspecialty, validatedData.procedureName);

    // A DRAFT estimate, so costing starts from something that exists rather
    // than from someone remembering to create it. Same reasoning as above: an
    // estimate is a convenience and must never be able to fail a booking, so it
    // is voided rather than awaited and never throws.
    void safeCreateDraftEstimate({
      surgeryId: surgery.id,
      patientId: surgery.patientId,
      createdById: (session?.user as { id?: string } | undefined)?.id ?? null,
      createdByName: (session?.user as { name?: string } | undefined)?.name ?? null,
    });

    /**
     * THE PLAN COMES OFF THE PLANNED LIST, HERE, NOW.
     *
     * Awaited, because the whole point is that the plan does not outlive
     * the booking by even one page load. Never able to fail the booking:
     * the case is created and real, and refusing a 201 over a list that
     * did not tidy itself would be a far worse answer. What did happen is
     * reported in the response as draftMarked, so the page can fall back
     * to its PATCH rather than quietly leaving the plan there.
     *
     * Guarded on status: a plan already marked PUBLISHED is left exactly as
     * it was, so a replay or a second press cannot rewrite which case it
     * produced.
     */
    let draftMarked: boolean | null = null;
    if (validatedData.fromDraftId) {
      draftMarked = false;
      try {
        const marked = await prisma.surgeryScheduleDraft.updateMany({
          where: { id: validatedData.fromDraftId, status: { not: 'PUBLISHED' } },
          data: {
            status: 'PUBLISHED',
            publishedSurgeryId: surgery.id,
            publishedForDate: surgery.scheduledDate,
            publishedAt: new Date(),
            publishedById: session.user.id ?? null,
          },
        });
        // Nought rows is not a failure: it means the plan was already
        // published, which is the state the caller wanted anyway.
        draftMarked = true;
        if (marked.count === 0) {
          console.warn('[surgeries] plan %s was already published', validatedData.fromDraftId);
        }
      } catch (e) {
        // Said out loud. A plan that silently stays on the list is the
        // exact fault this block exists to end.
        console.error('[surgeries] case booked but the plan was not marked published:', e);
      }
    }

    // The case IS booked. Say so, and say plainly what did not complete
    // alongside it, rather than choosing between a lie and a 500.
    //
    // Additive: every existing reader of this response takes fields off the
    // surgery object and is unaffected by an extra one.
    // What is still owed on this case, so the form can say it plainly at the
    // moment of booking rather than leaving the person to discover it on a
    // board later — or, worse, at the theatre door tomorrow morning.
    const outstandingBody = preop.outstanding.length
      ? {
          outstanding: preop.outstanding,
          outstandingMessages: preop.outstandingMessages,
          outstandingDueBy: 'before the patient is called on the morning of surgery',
        }
      : {};

    const draftBody = draftMarked === null ? {} : { draftMarked };
    const responseBody = warnings.length
      ? { ...surgery, ...outstandingBody, ...draftBody, warnings }
      : { ...surgery, ...outstandingBody, ...draftBody };

    await rememberResult(idemKey, 201, responseBody, 'POST /api/surgeries');
    return NextResponse.json(responseBody, { status: 201 });

  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: "Invalid input data", details: error.errors },
        { status: 400 }
      );
    }

    // apiError, not a bare 500. This route already imported the helper and then
    // did not use it here, so a failed booking reached the surgeon as the words
    // "Internal server error" and nothing else — indistinguishable from a
    // database outage, a missing column, a null dereference or a pool timeout.
    // That is the exact situation apiError's own docstring says cost days.
    // The full error still goes to the server log; the browser now also gets
    // the Prisma code and the first line of the cause.
    return apiError("surgeries.create", error);
  }
}
