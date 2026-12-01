// ============================================================
// The check that makes the paper-consent declaration safe to offer
// ------------------------------------------------------------
// A surgeon may put a case on a list by declaring that the signed consent form
// is in the patient's folder. That is a reasonable thing to allow, and it is
// only reasonable because somebody looks: the nurse opens the folder at the
// pre-operative visit the day before.
//
// This runs when she records what she found. In the ordinary case — the form
// is there — it does nothing at all and says nothing, which is most of the
// point: a check that congratulates people for doing their job is noise, and
// noise is how a real warning gets dismissed.
//
// IT NEVER FAILS THE VISIT. The nurse's assessment is the clinical record and
// must be saved whatever happens here. Everything below is wrapped and logged
// out loud rather than swallowed, because a trail that quietly stops being
// written is worse than one that is absent.
// ============================================================

import prisma from '@/lib/prisma';
import { hasConsentFile } from '@/lib/consentPresence';
import { patientIdentifier } from '@/lib/patients/patientNumber';
import { breachQueryBody, breachQuerySubject, judgeDeclaration } from './paperDeclaration';

export interface BreachInput {
  surgeryId: string;
  /** What the nurse recorded: OBTAINED | NOT_OBTAINED | REFUSED | PENDING. */
  consentStatus: string | null | undefined;
  preopVisitId?: string | null;
  foundById?: string | null;
  foundByName?: string | null;
  foundNotes?: string | null;
}

export interface BreachOutcome {
  recorded: boolean;
  breachId?: string;
  queryId?: string;
  /** Why nothing was recorded, for the log. Never shown to the nurse. */
  verdict?: string;
}

const refNumber = (): string => {
  const d = new Date();
  const yy = d.getFullYear().toString().slice(-2);
  const mm = (d.getMonth() + 1).toString().padStart(2, '0');
  const dd = d.getDate().toString().padStart(2, '0');
  return `DQ-${yy}${mm}${dd}-${Math.floor(Math.random() * 9000 + 1000)}`;
};

/** WAT, like everything else dated in this application. */
const dayLabel = (d: Date | null | undefined): string =>
  (d ? new Date(d.getTime() + 60 * 60_000).toISOString().slice(0, 10) : 'not recorded');

export async function recordConsentDeclarationBreach(
  input: BreachInput,
): Promise<BreachOutcome> {
  try {
    const surgery = await prisma.surgery.findUnique({
      where: { id: input.surgeryId },
      select: {
        id: true,
        unit: true,
        procedureName: true,
        scheduledDate: true,
        consentOnPaperDeclared: true,
        consentPaperDeclaredById: true,
        consentPaperDeclaredByName: true,
        consentPaperDeclaredAt: true,
        consentSignedElectronically: true,
        consentCompletedAt: true,
        // NOT consentFileData. It is the base64 of a scanned A4 page and this
        // function needs one boolean about it — see lib/consentPresence.ts,
        // which asks Postgres the question instead of fetching the evidence.
        patient: { select: { name: true, folderNumber: true, ptNumber: true } },
      },
    });
    if (!surgery) return { recorded: false, verdict: 'NO_SUCH_CASE' };

    // Cheap exit first. The overwhelming majority of visits are against cases
    // where nobody declared anything, and those must not cost a second query.
    if (!surgery.consentOnPaperDeclared) {
      return { recorded: false, verdict: 'NOT_DECLARED' };
    }

    const verdict = judgeDeclaration(
      {
        hasUploadedFile: await hasConsentFile(surgery.id),
        signedElectronically: Boolean(
          surgery.consentSignedElectronically || surgery.consentCompletedAt,
        ),
        declaredOnPaper: true,
      },
      input.consentStatus,
    );
    if (verdict.kind !== 'BREACHED') return { recorded: false, verdict: verdict.kind };

    const patientLabel = [
      surgery.patient?.name ?? 'Patient not named',
      patientIdentifier(surgery.patient),
    ].filter(Boolean).join(' · ');
    const foundByName = (input.foundByName ?? '').trim() || 'Not recorded';

    // ONE ROW PER CASE. A second visit that finds the same empty folder is one
    // failure looked at twice, and nobody answers for it twice. The unique
    // index does the enforcing; this reads it first so a repeat visit does not
    // overwrite who found it and when.
    const already = await prisma.consentDeclarationBreach.findUnique({
      where: { surgeryId: surgery.id },
      select: { id: true, disciplinaryQueryId: true },
    });
    if (already) {
      return {
        recorded: false,
        breachId: already.id,
        queryId: already.disciplinaryQueryId ?? undefined,
        verdict: 'ALREADY_RECORDED',
      };
    }

    const breach = await prisma.consentDeclarationBreach.create({
      data: {
        surgeryId: surgery.id,
        declaredById: surgery.consentPaperDeclaredById,
        declaredByName: surgery.consentPaperDeclaredByName ?? 'Not recorded',
        declaredAt: surgery.consentPaperDeclaredAt,
        preopVisitId: input.preopVisitId ?? null,
        foundById: input.foundById ?? null,
        foundByName,
        foundStatus: verdict.foundStatus,
        foundNotes: (input.foundNotes ?? '').trim() || null,
        patientLabel,
        procedureName: surgery.procedureName ?? 'Not recorded',
        unit: surgery.unit ?? 'Not recorded',
        scheduledDate: surgery.scheduledDate ?? null,
      },
      select: { id: true },
    });

    // ── The query ────────────────────────────────────────────────────────
    //
    // Only where the declarer has an account, because DisciplinaryQuery
    // .recipientId is a hard foreign key to users and inventing one would be a
    // row that cannot insert. A declaration with no account behind it is still
    // RECORDED above — that is itself worth reporting rather than discarding.
    let queryId: string | undefined;
    if (surgery.consentPaperDeclaredById) {
      const person = await prisma.user.findUnique({
        where: { id: surgery.consentPaperDeclaredById },
        // The SURGERY's unit, not the account's: User has no unit column, and
        // the question this query is about is a case rather than a posting.
        select: { id: true, fullName: true, role: true },
      });
      if (person) {
        const created = await prisma.disciplinaryQuery.create({
          data: {
            referenceNumber: refNumber(),
            recipientId: person.id,
            recipientName: person.fullName,
            recipientRole: String(person.role),
            recipientUnit: surgery.unit || 'Not recorded',
            queryType: 'PROTOCOL_VIOLATION',
            subject: breachQuerySubject(patientLabel),
            description: breachQueryBody({
              declaredByName: person.fullName,
              declaredAt: surgery.consentPaperDeclaredAt,
              patientLabel,
              procedureName: surgery.procedureName ?? 'Not recorded',
              unit: surgery.unit ?? 'Not recorded',
              scheduledLabel: dayLabel(surgery.scheduledDate),
              foundByName,
              foundLabel: dayLabel(new Date()),
              foundNotes: (input.foundNotes ?? '').trim() || null,
            }),
            deadlineTime: new Date(Date.now() + 48 * 3_600_000),
            deadlineType: 'CONSENT_DECLARATION_48H',
            evidence: JSON.stringify({
              surgeryId: surgery.id,
              breachId: breach.id,
              preopVisitId: input.preopVisitId ?? null,
              foundStatus: verdict.foundStatus,
              foundById: input.foundById ?? null,
            }),
          },
          select: { id: true },
        });
        queryId = created.id;
        await prisma.consentDeclarationBreach.update({
          where: { id: breach.id },
          data: { disciplinaryQueryId: created.id },
        });

        // Told, not merely filed. A query somebody has to go looking for is a
        // query answered late, and the 48 hours start now.
        await prisma.notification.create({
          data: {
            userId: person.id,
            type: 'SAFETY_CONCERN',
            title: 'Consent declared at booking was not in the folder',
            message:
              `${patientLabel} — ${surgery.procedureName ?? 'case'}. `
              + `${foundByName} opened the folder at the pre-operative visit and did not find `
              + 'the signed consent form. Attach it to the case if it exists; a written '
              + 'explanation is due within 48 hours.',
            link: `/dashboard/surgeries/${surgery.id}/consent`,
          },
        }).catch((e) => {
          // The query stands whether or not the notification went out. Said
          // out loud, because a silent failure here means somebody is on a
          // 48-hour clock they were never shown.
          console.error('[consent-breach] query raised but recipient not notified:', e);
        });
      }
    }

    return { recorded: true, breachId: breach.id, queryId, verdict: 'BREACHED' };
  } catch (e) {
    // NEVER fails the visit. The nurse's assessment is the clinical record.
    console.error('[consent-breach] could not record a declaration breach:', e);
    return { recorded: false, verdict: 'ERROR' };
  }
}
