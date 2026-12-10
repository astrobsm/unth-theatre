// ============================================================
// Re-opening a booking that was queued on this device but never saved
// ------------------------------------------------------------
// A booking made with no network is queued and shown on the list as "Saved on
// this device · syncing…", or — if its replay was refused — as "Not saved,
// enter it again". Either way the data the booker typed is sitting in the
// pending record, and the fix for a stuck one is to put it back in the booking
// form, let them correct what was missing (usually the patient, whose own
// offline id never resolved), and submit it properly.
//
// This module is the bridge between the two screens. It is PURE where it can be
// — the body-to-draft mapping is the testable part — and keeps the hand-off in
// sessionStorage so the list page and the form do not have to share state.
//
// WHY A DRAFT, NOT THE RAW BODY. The booking form already has one tested way to
// reload itself: applyDraft(BookingDraft). The queued record holds the POST
// BODY, whose field names differ (surgeonId vs selectedSurgeonId, a comma
// string of consultants vs an array, theatreId vs selectedTheatreId). Mapping
// the body onto a BookingDraft here means the form needs no second hydration
// path, and the `fields` bag carries the uncontrolled inputs — indication above
// all — back through the same restore the draft resume already uses.
//
// THE BOOKING TIME IS KEPT. scheduledDate and scheduledTime are carried
// straight through (in the draft and in `fields`), so re-opening a case does
// not reset the slot it was booked into — that was an explicit requirement.
// ============================================================

import type { BookingDraft } from './draftState';

const RESUME_KEY = 'orm:resume-queued-booking';

export interface QueuedResume {
  /** The pending record's client id (the row's id), so the stand-in can be
   *  discarded once the case has been entered for real. */
  clientId: string;
  draft: BookingDraft;
  /** Shown in the form's banner so the booker sees which case they are fixing. */
  label: { patientName: string | null; procedureName: string | null };
}

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v : undefined;

/** An id minted by the server, not this device. An `offline-…` id never
 *  resolved, so it is dropped and the booker re-picks the patient — which is
 *  the missing detail that stranded the case in the first place. */
const serverId = (v: unknown): string =>
  typeof v === 'string' && v && !v.startsWith('offline-') ? v : '';

/**
 * Convert a queued booking's POST body (as it sits on the merged list row) into
 * the BookingDraft the form hydrates from. Pure, so the mapping is tested
 * directly rather than inferred from the form's behaviour.
 */
export function draftFromQueuedBody(body: Record<string, unknown>): BookingDraft {
  const consultantIds = str(body.supervisingConsultantId)
    ? String(body.supervisingConsultantId).split(',').map((s) => s.trim()).filter(Boolean)
    : [];

  // The uncontrolled native inputs the form restores from `fields`. indication
  // is the one that matters — it has no React state, so without this it would
  // come back blank. The date and time are also carried here as a belt to the
  // controlled state's braces, and only fill an input the restore finds empty.
  const fields: Record<string, string> = {};
  if (str(body.indication)) fields.indication = String(body.indication);
  if (str(body.scheduledDate)) fields.scheduledDate = String(body.scheduledDate);
  if (str(body.scheduledTime)) fields.scheduledTime = String(body.scheduledTime);
  if (str(body.surgeonName)) fields.surgeonName = String(body.surgeonName);

  return {
    selectedPatientId: serverId(body.patientId),
    procedureName: str(body.procedureName) ?? '',
    extraProcedures: body.additionalProcedures,
    unit: str(body.unit) ?? '',
    subspecialty: str(body.subspecialty) ?? '',
    selectedTheatreId: serverId(body.theatreId),
    selectedSurgeonId: serverId(body.surgeonId),
    supervisingConsultantIds: consultantIds,
    scheduledDate: str(body.scheduledDate) ?? '',
    scheduledTime: str(body.scheduledTime) ?? '',
    estimatedDuration: body.estimatedDuration != null ? String(body.estimatedDuration) : '',
    payerCategory: str(body.payerCategory) ?? '',
    payerSchemeId: str(body.payerSchemeId) ?? '',
    payerIsNyscCorps: body.payerIsNyscCorps === true,
    magnitude: str(body.magnitude) ?? '',
    anesthesiaType: str(body.anesthesiaType) ?? '',
    needBloodTransfusion: body.needBloodTransfusion === true,
    otherSpecialNeeds: str(body.otherSpecialNeeds) ?? '',
    postOpDestination: str(body.postOpDestination) ?? '',
    isDayCase: typeof body.isDayCase === 'boolean' ? body.isDayCase : undefined,
    isMultidisciplinary: body.isMultidisciplinary === true,
    participatingUnits: body.participatingUnits,
    fields,
  };
}

/** Build the hand-off payload from a merged list row. */
export function queuedResumeFromRow(row: Record<string, unknown>): QueuedResume {
  const patient = (row.patient ?? null) as { name?: string | null } | null;
  return {
    clientId: String(row.id ?? ''),
    draft: draftFromQueuedBody(row),
    label: {
      patientName: patient?.name ?? null,
      procedureName: str(row.procedureName) ?? null,
    },
  };
}

// --- sessionStorage hand-off (browser only; guarded for SSR/tests) ----------

export function stashQueuedResume(resume: QueuedResume): boolean {
  try {
    sessionStorage.setItem(RESUME_KEY, JSON.stringify(resume));
    return true;
  } catch {
    return false;
  }
}

/** Is a queued resume waiting? Peeks WITHOUT consuming, so the form's ordinary
 *  "continue your saved draft" offer can stand aside for it. */
export function hasQueuedResume(): boolean {
  try {
    return sessionStorage.getItem(RESUME_KEY) !== null;
  } catch {
    return false;
  }
}

/** Read AND clear the hand-off, so a resume happens once and a refresh of the
 *  form does not silently re-apply it over whatever the booker has since done. */
export function takeQueuedResume(): QueuedResume | null {
  try {
    const raw = sessionStorage.getItem(RESUME_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(RESUME_KEY);
    return JSON.parse(raw) as QueuedResume;
  } catch {
    return null;
  }
}
