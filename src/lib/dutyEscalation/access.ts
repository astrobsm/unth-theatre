// ============================================================
// Who may produce this report, who receives it, and how far back it reads
// ------------------------------------------------------------
// IN A LIB, NOT IN THE ROUTE, because a Next.js route module may only export
// the fields Next itself recognises — GET, POST, dynamic and the rest. An
// extra export fails `next build` with "is not a valid Route export field",
// and it fails NOTHING ELSE: tsc --noEmit accepts it, and so does the whole
// test suite. It was caught by the theatre server's build, after the commit.
//
// So anything two routes need to share lives here.
// ============================================================

/**
 * WHO MAY GENERATE AN UNSIGNED REPORT ABOUT NAMED COLLEAGUES.
 *
 * Theatre management, the clinical heads, and the two offices it is addressed
 * to. Deliberately narrow: the document carries no author by design, and one
 * that anybody could produce about anybody would be a weapon rather than a
 * record.
 */
export const ESCALATION_ROLES = [
  'ADMIN',
  'SYSTEM_ADMINISTRATOR',
  'THEATRE_MANAGER',
  'THEATRE_CHAIRMAN',
  'CHIEF_MEDICAL_DIRECTOR',
  'CMAC',
  'DC_MAC',
  'HEAD_OF_SURGERY',
  'HEAD_OF_OBSTETRICS_GYNAECOLOGY',
  'HEAD_OF_ANAESTHESIA',
] as const;

/** Who it is addressed to: the two offices that can act across departments. */
export const ESCALATION_RECIPIENT_ROLES = ['CHIEF_MEDICAL_DIRECTOR', 'CMAC', 'DC_MAC'];

/**
 * How far back this will look in one request.
 *
 * Three collectors over a year is a long query on a hospital connection, and a
 * report nobody can load is a report nobody reads. The cap is said out loud
 * rather than silently applied: a range quietly shortened produces a figure
 * that is quietly wrong, and this one goes to the Chief Medical Director.
 */
export const MAX_RANGE_DAYS = 185;

export const isDay = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s);

/** Today in WAT — the theatre's day, not the server's. */
export const watToday = (): string =>
  new Date(Date.now() + 60 * 60_000).toISOString().slice(0, 10);

/** The same day last month, for the default range. */
export const watMonthAgo = (): string => {
  const d = new Date(Date.now() + 60 * 60_000);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 10);
};

/** Inclusive length of a range in days, for the cap. */
export const rangeDays = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
