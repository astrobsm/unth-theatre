// ============================================================
// Who may read the duty analytics, and over how long
// ------------------------------------------------------------
// IN A LIB, NOT IN THE ROUTE. A Next.js route module may export only the
// fields Next recognises; an extra export fails `next build` and nothing
// else — not tsc, not the test suite. That cost a deploy on 2 December.
// ============================================================

/**
 * WHO SEES THE WHOLE THEATRE'S PERFORMANCE.
 *
 * Theatre management, the clinical heads and the offices above them. This is
 * every department's figures with named individuals in the chase lists, which
 * is a management document rather than a research one — the research board's
 * own access rules govern the rest of that screen, not this.
 */
export const ANALYTICS_ROLES = [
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

/**
 * How long a single run may cover.
 *
 * Ten collectors over a year is a query nobody can load on hospital wifi, and
 * a report that times out is a report that gets ignored. Stated out loud
 * rather than silently truncated: a range quietly shortened produces a figure
 * that is quietly wrong, and this one carries people's names.
 */
export const MAX_ANALYTICS_DAYS = 92;

export const isDay = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s);

/** Today in WAT — the theatre's day, not the server's. */
export const watToday = (): string =>
  new Date(Date.now() + 60 * 60_000).toISOString().slice(0, 10);

/** N days back, as a WAT day. */
export const watDaysAgo = (n: number): string => {
  const d = new Date(Date.now() + 60 * 60_000);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

/** Midnight WAT on a given day, as an instant. */
export const watDayStart = (iso: string): Date => {
  const [y, m, d] = iso.split('-').map((n) => parseInt(n, 10));
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1, 0, 0, 0) - 60 * 60_000);
};

/** The half-open instant range a WAT day range covers. */
export const watWindow = (from: string, to: string): { start: Date; end: Date } => ({
  start: watDayStart(from),
  end: new Date(watDayStart(to).getTime() + 24 * 3_600_000),
});

/** Inclusive length in days, for the cap. */
export const rangeDays = (from: string, to: string): number =>
  Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000,
  ) + 1;

/**
 * The period a request asked for, defaulted to the last 30 days.
 *
 * A month is the span a board meeting reads. A single day is too noisy to
 * rank anybody on, and the volume floor in report.ts would leave most of it
 * unranked anyway.
 */
export function analyticsWindow(
  fromParam: string | null,
  toParam: string | null,
): { from: string; to: string; days: number } {
  const from = fromParam || watDaysAgo(29);
  const to = toParam || watToday();
  return { from, to, days: rangeDays(from, to) };
}
