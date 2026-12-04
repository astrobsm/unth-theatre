// ============================================================
// Enugu time, for the record of a ward visit that found no patient
// ------------------------------------------------------------
// KEPT OUT OF THE COMPONENT SO IT CAN BE TESTED. The rest of
// PatientAbsentNotice is markup; this is arithmetic about a timestamp that is
// evidence, and arithmetic that nothing can execute in a test is arithmetic
// nobody has checked.
//
// THE TIMEZONE IS NOT OPTIONAL. The original helper on the review watch board
// called toLocaleTimeString without one, so it rendered in the BROWSER's zone
// -- right by luck on a theatre machine set to WAT, wrong on any handset or
// laptop that is not. This particular timestamp says when somebody stood in a
// ward. A visit at 19:07 that prints as 18:07 invites exactly the argument
// the record exists to settle.
//
// WAT is UTC+1 with no daylight saving, so Africa/Lagos is unambiguous all
// year and no offset has to be maintained here.
// ============================================================

const WAT = 'Africa/Lagos';

/** "19:07" — the time in Enugu, whatever the reading device is set to. */
export const absentClock = (iso: string): string =>
  new Date(iso).toLocaleTimeString('en-GB', {
    hour: '2-digit', minute: '2-digit', timeZone: WAT,
  });

/**
 * "Thursday 4 December, 00:30" — the same, with the day.
 *
 * Used where the reader may not know which day they are looking at: the
 * reviews page shows one date's list, but the visit it is quoting happened
 * the evening before, and a bare clock time there reads as today's.
 */
export const absentStamp = (iso: string): string =>
  new Date(iso).toLocaleString('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long',
    hour: '2-digit', minute: '2-digit', timeZone: WAT,
  });
