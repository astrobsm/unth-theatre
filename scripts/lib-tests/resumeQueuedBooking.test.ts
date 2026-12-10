/**
 * Re-opening a booking that was queued on a device but never saved.
 *
 * A phone booked a case offline; its replay never landed, so it sat on the list
 * as a stand-in nobody could open elsewhere. Tapping its badge must drop the
 * booker back into the form with what they typed already filled in — so they can
 * fix what stranded it (almost always the patient, whose own offline id never
 * resolved) and submit it for real. The booking SLOT must survive the trip: the
 * date and time it was booked into are not to be reset.
 *
 * The body-to-draft mapping is the testable heart of that, and the one place a
 * field-name mismatch (surgeonId vs selectedSurgeonId, a comma string of
 * consultants vs an array) would quietly drop a value.
 */
import { describe, it, expect } from 'vitest';

import { draftFromQueuedBody, queuedResumeFromRow } from '../../src/lib/booking/resumeQueued';

describe('turning a queued booking body back into a form draft', () => {
  const body = {
    patientId: 'patient-123',
    procedureName: 'Wound washout and closure',
    indication: 'Eyebrow laceration',
    unit: 'PS Unit 2',
    subspecialty: 'Plastic Surgery',
    theatreId: 'theatre-1',
    surgeonId: 'surgeon-9',
    surgeonName: 'Emmanuel Chibuike Nnadi',
    supervisingConsultantId: 'c-1, c-2',
    scheduledDate: '2026-12-10',
    scheduledTime: '10:20',
    estimatedDuration: 90,
    surgeryType: 'ELECTIVE',
    isDayCase: false,
    additionalProcedures: ['Suture removal'],
  };

  it('maps the fields the form hydrates from, across the name differences', () => {
    const d = draftFromQueuedBody(body);
    expect(d.selectedPatientId).toBe('patient-123');
    expect(d.procedureName).toBe('Wound washout and closure');
    expect(d.unit).toBe('PS Unit 2');
    expect(d.subspecialty).toBe('Plastic Surgery');
    expect(d.selectedTheatreId).toBe('theatre-1');
    expect(d.selectedSurgeonId).toBe('surgeon-9');
    expect(d.supervisingConsultantIds).toEqual(['c-1', 'c-2']);
    expect(d.estimatedDuration).toBe('90');
    expect(d.extraProcedures).toEqual(['Suture removal']);
  });

  it('KEEPS THE BOOKING TIME — the slot is not reset on resume', () => {
    const d = draftFromQueuedBody(body);
    expect(d.scheduledDate).toBe('2026-12-10');
    expect(d.scheduledTime).toBe('10:20');
    // And in the fields bag, which is what restores the native date/time inputs.
    expect((d.fields as Record<string, string>).scheduledTime).toBe('10:20');
  });

  it('carries indication through the fields bag — it has no React state', () => {
    // indication is an uncontrolled input; without this it would come back blank.
    expect((draftFromQueuedBody(body).fields as Record<string, string>).indication)
      .toBe('Eyebrow laceration');
  });

  it('drops an offline-only patient id, so the booker re-picks the patient', () => {
    // THE USUAL CAUSE. The booking referenced a patient registered offline whose
    // own id never synced. Carrying that dead id forward would just strand it
    // again; blanking it forces the one fix that makes the case savable.
    const d = draftFromQueuedBody({ ...body, patientId: 'offline-1765' });
    expect(d.selectedPatientId).toBe('');
  });

  it('is unfazed by a body missing optional fields', () => {
    const d = draftFromQueuedBody({ patientId: 'p1', procedureName: 'X', scheduledDate: '2026-12-10' });
    expect(d.supervisingConsultantIds).toEqual([]);
    expect(d.selectedSurgeonId).toBe('');
    expect(d.estimatedDuration).toBe('');
    expect((d.fields as Record<string, string>).indication).toBeUndefined();
  });
});

describe('building the hand-off from a merged list row', () => {
  it('takes the client id from the row and labels it for the banner', () => {
    const row = {
      id: 'offline-abc',
      procedureName: 'Wound washout and closure',
      patient: { name: 'Ada Okeke' },
      patientId: 'offline-9',
      scheduledTime: '10:20',
      scheduledDate: '2026-12-10',
    };
    const resume = queuedResumeFromRow(row);
    expect(resume.clientId).toBe('offline-abc');
    expect(resume.label).toEqual({ patientName: 'Ada Okeke', procedureName: 'Wound washout and closure' });
    // The booking time still rides along for the form to restore.
    expect(resume.draft.scheduledTime).toBe('10:20');
  });

  it('handles a row whose patient never loaded', () => {
    const resume = queuedResumeFromRow({ id: 'offline-x', procedureName: 'Debulking' });
    expect(resume.label.patientName).toBeNull();
    expect(resume.clientId).toBe('offline-x');
  });
});
