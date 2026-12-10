/**
 * A booking queued on a phone must be legible on the theatre list — who it is,
 * and whether it is actually saved.
 *
 * WHAT HAPPENED, 10 December 2026. A phone booked three cases. Two synced. The
 * third showed "Patient details not loaded", could not be opened, and did not
 * appear on any other device. It was proven absent from BOTH databases: it had
 * never reached the server. It lived only in this device's offline queue, folded
 * into every read by the interceptor, and — because the server list never
 * contained it to supersede it — it sat there for ever. Refreshing could not fix
 * it; the row was never going to change.
 *
 * Two things made it unreadable, and both are fixed here:
 *
 *   1. The optimistic row is built from the booking BODY (materialiseCreate),
 *      and the body carried only patientId, never the patient. So every queued
 *      booking rendered "Patient details not loaded" until it synced — and a
 *      booking that never synced stayed nameless. The booking form now carries a
 *      display-only `patient` in the body (the server strips it), so the row can
 *      be named and re-entered.
 *
 *   2. The surgeries list rendered a pending/failed local booking exactly like a
 *      truncated cache row. The `_offlinePending` / `_offlineFailed` flags that
 *      materialiseCreate stamps were ignored. They are the difference between
 *      "still saving" and "this never saved — enter it again", which is the one
 *      thing the user needed to be told.
 */
import { describe, expect, it } from 'vitest';

import {
  materialiseCreate,
  PENDING_FLAG,
  FAILED_FLAG,
  type PendingRecord,
} from '../../src/lib/offlineMerge';
import { patientLabel } from '../../src/lib/patientDisplay';

const booking = (over: Partial<PendingRecord> = {}): PendingRecord => ({
  clientId: 'offline-123',
  entityType: 'surgeries',
  op: 'create',
  url: '/api/surgeries',
  method: 'POST',
  createdAt: Date.now(),
  body: {
    patientId: 'p-77',
    procedureName: 'Wound washout and closure',
    scheduledDate: '2026-12-10',
    // Display-only, carried by the booking form so a queued case is not nameless.
    patient: {
      id: 'p-77',
      name: 'Ada Okeke',
      folderNumber: 'PT573900',
      age: 34,
      gender: 'Female',
      ward: 'WARD 4',
    },
  },
  ...over,
});

describe('a queued booking carries the patient, so the list can name it', () => {
  it('materialises a row whose patient the list resolves — not "details not loaded"', () => {
    const row = materialiseCreate(booking());
    const label = patientLabel((row as { patient?: unknown }).patient as never);
    expect(label.notLoaded).toBe(false);
    expect(label.name).toBe('Ada Okeke');
    expect(label.identifier).toBe('PT573900');
  });

  it('flags the row as pending so the list badges "syncing", not a glitch', () => {
    const row = materialiseCreate(booking()) as Record<string, unknown>;
    expect(row[PENDING_FLAG]).toBe('create');
    expect(row[FAILED_FLAG]).toBeUndefined();
  });

  it('flags a dead-lettered booking as failed, so the list says "re-enter it"', () => {
    const row = materialiseCreate(booking({ failed: true })) as Record<string, unknown>;
    expect(row[FAILED_FLAG]).toBe(true);
    // The patient is still shown, which is what makes "enter it again" possible:
    // the person can see which case was lost.
    const label = patientLabel((row as { patient?: unknown }).patient as never);
    expect(label.name).toBe('Ada Okeke');
  });

  it('still flags a legacy booking with no patient, so the badge carries it', () => {
    // A booking queued before the form carried the patient has no patient in its
    // body. Its name falls back to "not loaded" — but the pending/failed flag is
    // present, so the list can still say WHY, which is the part that was missing.
    const legacy = booking({ body: { patientId: 'p-77', procedureName: 'X', scheduledDate: '2026-12-10' }, failed: true });
    const row = materialiseCreate(legacy) as Record<string, unknown>;
    expect(row[FAILED_FLAG]).toBe(true);
    expect(patientLabel((row as { patient?: unknown }).patient as never).notLoaded).toBe(true);
  });
});
