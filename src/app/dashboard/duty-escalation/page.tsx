'use client';

/**
 * Outstanding duties over a period, and the two offices that can act on it.
 *
 * Three duties, each one a place where a team not doing its part stops
 * somebody else working. The argument the screen exists to make is on it in
 * one sentence, because a page of counts with no argument gets filed.
 *
 * THE DOCUMENT IS UNSIGNED AND THE SCREEN SAYS SO BEFORE IT IS SENT, together
 * with the one thing that is not true of it: the action is written to the
 * audit trail, because that table cannot hold a row without an actor. Unsigned
 * is the honest word, not anonymous, and somebody deciding whether to press
 * the button is entitled to know which they are getting.
 */

import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  AlertTriangle, Download, FileWarning, Loader2, Send, ShieldAlert, Users,
} from 'lucide-react';

interface Row {
  duty: string;
  dutyLabel: string;
  owner: string;
  label: string;
  unit: string | null;
  caseDay: string | null;
  dutyDay: string | null;
  dueAt: string | null;
  personName: string | null;
  attribution: 'NAMED' | 'UNASSIGNED' | 'TEAM';
}

interface Section {
  duty: string;
  label: string;
  owner: string;
  due: number;
  outstanding: number;
  rows: Row[];
  attributable: boolean;
}

interface CaseRow {
  id: string;
  caseDay: string;
  dueDay: string;
  label: string;
  unit: string | null;
  scheduledTime: string | null;
  surgeonName: string | null;
  consultantNames: string[];
  seniorRegistrarNames: string[];
  reviewed: boolean;
  expectedReviewerName: string | null;
  drugsTotal: number;
  drugsUnpacked: number;
  consumablesTotal: number;
  consumablesUnpacked: number;
  gaps: ('REVIEW' | 'DRUGS' | 'CONSUMABLES')[];
}

interface CaseReport {
  rows: CaseRow[];
  casesInPeriod: number;
  casesOutstanding: number;
  notReviewed: number;
  drugsNotPacked: number;
  consumablesNotPacked: number;
  byUnit: { unit: string; cases: number }[];
  byReviewer: { name: string; cases: number }[];
  caseDays: string[];
}

interface Report {
  from: string;
  to: string;
  sections: Section[];
  totalDue: number;
  totalOutstanding: number;
  byUnit: { unit: string; outstanding: number }[];
  byPerson: { name: string; outstanding: number }[];
}

/** Today in WAT — the theatre's day. */
const watToday = () => new Date(Date.now() + 60 * 60_000).toISOString().slice(0, 10);
const watMonthAgo = () => {
  const d = new Date(Date.now() + 60 * 60_000);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 10);
};
const watTomorrow = () => {
  const d = new Date(Date.now() + 60 * 60_000);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};
const watDaysAgo = (n: number) => {
  const d = new Date(Date.now() + 60 * 60_000);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

export default function DutyEscalationPage() {
  const params = useSearchParams();
  // OPENS ON TODAY'S LIST.
  //
  // "The cases booked for today that were not reviewed yesterday, as is
  // the rule" is the question this screen is asked, and it was opening on
  // a month instead -- so the first thing anybody saw was a month of other
  // people's dates and the screen read as broken.
  const [from, setFrom] = useState(params.get('from') || watToday());
  const [to, setTo] = useState(params.get('to') || watToday());
  const [report, setReport] = useState<Report | null>(null);
  const [period, setPeriod] = useState('');
  const [head, setHead] = useState('');
  const [attributionNote, setAttributionNote] = useState('');
  const [unsignedNote, setUnsignedNote] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [confirmSend, setConfirmSend] = useState(false);
  /** The operation days the rows actually carry, from the server. */
  const [caseDays, setCaseDays] = useState<string[]>([]);
  /** One row per CASE. The answer to the question this screen is asked. */
  const [cases, setCases] = useState<CaseReport | null>(null);
  const [caseHead, setCaseHead] = useState('');
  /** Line-by-line is kept, behind a disclosure. 470 rows is not a report. */
  const [showLines, setShowLines] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    setNote('');
    // CLEARED BEFORE THE REQUEST, not after it.
    //
    // The previous range's table used to stay on screen while the new one
    // was being fetched, so a slow connection showed one period's cases
    // under another period's dates. That is how this report came to be
    // doubted, and a reporting screen that cannot be trusted is worse
    // than no reporting screen.
    setReport(null);
    setCases(null);
    setCaseHead('');
    setCaseDays([]);
    setConfirmSend(false);
    try {
      const res = await fetch(`/api/duty-escalation?from=${from}&to=${to}`, { cache: 'no-store' });
      const d = await res.json();
      if (!res.ok) {
        setError(d.error || 'Could not build the report.');
        setReport(null);
        return;
      }
      setReport(d.report);
      setCases(d.cases ?? null);
      setCaseHead(d.caseHeadline ?? '');
      setCaseDays(d.caseDays ?? []);
      setPeriod(d.periodLabel ?? '');
      setHead(d.headline ?? '');
      setAttributionNote(d.attributionNote ?? '');
      setUnsignedNote(d.unsignedNote ?? '');
    } catch {
      setError('Could not reach the server.');
    } finally {
      setLoading(false);
    }
  }, [from, to]);

  useEffect(() => { void load(); }, [load]);

  /**
   * The PDF is built in the browser, from the report already on screen.
   *
   * Lazily imported so jsPDF stays out of this page's bundle — the same
   * pattern the estimates screen uses, and the reason this page opens on a
   * phone over hospital wifi.
   */
  /**
   * THE REVIEW CHASE, as a document for the CMD.
   *
   * One row per case with the consultant and the senior registrar on it, not
   * one row per glove. The packs go in only if asked for: the review is the
   * duty this screen exists to chase, and a document that opens with 470
   * consumable lines buries it.
   *
   * jsPDF is imported lazily so it stays out of this page's bundle, which is
   * why the screen opens at all on a handset over hospital wifi.
   */
  const exportPdf = async (withPacking: boolean) => {
    if (!cases) return;
    setBusy('pdf');
    setNote('');
    try {
      const { buildReviewChasePdf, reviewChaseFilename } =
        await import('@/lib/dutyEscalation/reviewPdf');
      const blob = await buildReviewChasePdf(cases as never, { includePacking: withPacking });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = reviewChaseFilename(cases as never);
      a.click();
      URL.revokeObjectURL(url);
      setNote('Downloaded. The document carries no name.');
    } catch {
      setNote('The document could not be built.');
    } finally {
      setBusy('');
    }
  };

  const send = async () => {
    setBusy('send');
    setNote('');
    try {
      const res = await fetch('/api/duty-escalation/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to }),
      });
      const d = await res.json();
      setNote(d.error || d.message || 'Done.');
      setConfirmSend(false);
    } catch {
      setNote('Could not reach the server.');
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto">
      <div className="flex items-start gap-3 mb-1">
        <ShieldAlert className="w-7 h-7 text-amber-600 shrink-0 mt-0.5" />
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Outstanding Duties</h1>
          <p className="text-sm text-gray-600">
            Cases never reviewed, drugs never packed, consumables never packed — and who
            owed them. A review is due by 9pm the evening before the operation; a pack,
            by the time the list starts. For the CMAC and the CMD.
          </p>
        </div>
      </div>

      {/* The period. */}
      <div className="mt-4 flex flex-wrap items-end gap-3 rounded-lg border border-gray-200 bg-white p-3">
        <div>
          <label htmlFor="from" className="block text-xs font-medium text-gray-700 mb-1">From</label>
          <input
            id="from" type="date" value={from} onChange={(e) => setFrom(e.target.value)}
            className="rounded-lg border border-gray-300 px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label htmlFor="to" className="block text-xs font-medium text-gray-700 mb-1">To</label>
          <input
            id="to" type="date" value={to} onChange={(e) => setTo(e.target.value)}
            className="rounded-lg border border-gray-300 px-3 py-2 text-sm"
          />
        </div>
        <button
          onClick={() => void load()}
          disabled={loading}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {loading ? 'Reading…' : 'Show'}
        </button>
        <div className="flex flex-wrap gap-1.5">
          {([
            ['Today', watToday(), watToday()],
            ['Tomorrow', watTomorrow(), watTomorrow()],
            ['This week', watDaysAgo(6), watToday()],
            ['Last 30 days', watMonthAgo(), watToday()],
          ] as [string, string, string][]).map(([label, f, t]) => (
            <button
              key={label}
              type="button"
              onClick={() => { setFrom(f); setTo(t); }}
              className={`rounded-full border px-3 py-1 text-xs ${
                from === f && to === t
                  ? 'border-blue-600 bg-blue-50 font-semibold text-blue-700'
                  : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="w-full text-xs text-gray-500">
          By the date of the OPERATION. A review or a pack is due the evening before,
          so the day somebody had to act is usually the day before the case — both
          are shown.
        </p>
      </div>

      {error && (
        <p className="mt-4 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">
          {error}
        </p>
      )}

      {report && (
        <>
          <p className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm font-medium text-amber-900">
            {head}
          </p>
          <p className="mt-1 text-xs text-gray-500">
            Showing cases scheduled {period}.{' '}
            {caseDays.length > 0
              ? `Operation dates in this report: ${caseDays.join(', ')}.`
              : 'No cases fell due in this period.'}
          </p>

          {/* What each duty owed, and what it did not do. */}
          <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
            {report.sections.map((s) => (
              <div key={s.duty} className="rounded-lg border border-gray-200 bg-white p-3">
                <p className="text-sm font-semibold text-gray-900">{s.label}</p>
                <p className="text-xs text-gray-500">{s.owner}</p>
                <p className="mt-2 text-3xl font-bold text-amber-700">{s.outstanding}</p>
                <p className="text-xs text-gray-600">
                  never done, of {s.due} that fell due
                </p>
              </div>
            ))}
          </div>

          {report.byUnit.length > 0 && (
            <div className="mt-4 rounded-lg border border-gray-200 bg-white p-3">
              <p className="flex items-center gap-2 text-sm font-semibold text-gray-900">
                <Users className="w-4 h-4" /> By unit
              </p>
              <ul className="mt-2 flex flex-wrap gap-2">
                {report.byUnit.map((u) => (
                  <li key={u.unit} className="rounded-full bg-gray-100 px-3 py-1 text-xs text-gray-800">
                    {u.unit} · <span className="font-semibold">{u.outstanding}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* ONE ROW PER CASE. The question this screen is asked is which
              cases are not ready and whose they are; the per-duty lists below
              answer it one glove at a time. */}
          {cases && (
            <div className="mt-4 rounded-lg border border-gray-200 bg-white overflow-hidden">
              <div className="border-b border-gray-100 bg-gray-50 px-3 py-2">
                <p className="text-sm font-semibold text-gray-900">
                  Cases not ready — {cases.casesOutstanding} of {cases.casesInPeriod} booked
                </p>
                <p className="mt-0.5 text-xs text-gray-600">{caseHead}</p>
              </div>
              {cases.rows.length === 0 ? (
                <p className="px-3 py-4 text-sm text-gray-600">
                  Every booked case in this period is reviewed and packed.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-white text-left text-xs text-gray-500">
                      <tr>
                        <th className="px-3 py-2 font-medium">Operation date</th>
                        <th className="px-3 py-2 font-medium">Case</th>
                        <th className="px-3 py-2 font-medium">Unit</th>
                        <th className="px-3 py-2 font-medium">Consultant</th>
                        <th className="px-3 py-2 font-medium">Senior registrar</th>
                        <th className="px-3 py-2 font-medium">Review</th>
                        <th className="px-3 py-2 font-medium">Drugs</th>
                        <th className="px-3 py-2 font-medium">Consumables</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {cases.rows.map((c) => (
                        <tr key={c.id}>
                          <td className="px-3 py-2 whitespace-nowrap font-medium text-gray-900">
                            {c.caseDay}
                            {c.scheduledTime ? <span className="text-gray-500"> {c.scheduledTime}</span> : null}
                          </td>
                          <td className="px-3 py-2">{c.label}</td>
                          <td className="px-3 py-2 text-gray-600">{c.unit ?? 'Not recorded'}</td>
                          <td className="px-3 py-2">
                            {c.consultantNames.length
                              ? c.consultantNames.join(', ')
                              : <span className="text-amber-700">none named</span>}
                          </td>
                          <td className="px-3 py-2">
                            {c.seniorRegistrarNames.length
                              ? c.seniorRegistrarNames.join(', ')
                              : <span className="text-amber-700">none named</span>}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {c.reviewed ? (
                              <span className="text-green-700">done</span>
                            ) : (
                              <span className="font-medium text-red-700">
                                not reviewed
                                {c.expectedReviewerName ? ` — ${c.expectedReviewerName}` : ' — nobody assigned'}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {c.drugsUnpacked > 0
                              ? <span className="font-medium text-red-700">{c.drugsUnpacked} of {c.drugsTotal} unpacked</span>
                              : <span className="text-green-700">packed</span>}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {c.consumablesUnpacked > 0
                              ? <span className="font-medium text-red-700">{c.consumablesUnpacked} of {c.consumablesTotal} unpacked</span>
                              : <span className="text-green-700">packed</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {cases && cases.byReviewer.length > 0 && (
            <div className="mt-3 rounded-lg border border-gray-200 bg-white p-3">
              <p className="text-sm font-semibold text-gray-900">Unreviewed cases, by anaesthetist</p>
              <ul className="mt-2 flex flex-wrap gap-2">
                {cases.byReviewer.map((p) => (
                  <li key={p.name} className="rounded-full bg-gray-100 px-3 py-1 text-xs text-gray-800">
                    {p.name} · <span className="font-semibold">{p.cases}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-gray-500">
                A count is not a verdict. One name against a whole unit’s list may be a person
                not reviewing, or a person covering a unit alone — the records cannot tell the
                two apart, and the roster can.
              </p>
            </div>
          )}

          {/* Line by line, for whoever has to go and pack it. Behind a
              disclosure because 470 rows of gloves and syringes is not a
              report, and it buried the question on the day it shipped. */}
          <button
            type="button"
            onClick={() => setShowLines((v) => !v)}
            className="mt-4 text-sm font-medium text-blue-700 underline"
          >
            {showLines ? 'Hide the item-by-item lists' : 'Show the item-by-item lists'}
          </button>

          {/* The cases themselves. */}
          {showLines && report.sections.filter((s) => s.outstanding > 0).map((s) => (
            <div key={s.duty} className="mt-4 rounded-lg border border-gray-200 bg-white overflow-hidden">
              <div className="border-b border-gray-100 bg-gray-50 px-3 py-2">
                <p className="text-sm font-semibold text-gray-900">
                  {s.label} — {s.outstanding} outstanding
                </p>
                {s.duty === 'PREOP_REVIEW' && (
                  <p className="mt-0.5 text-xs text-gray-600">
                    The rule is 9pm the evening before the operation. These were not
                    reviewed by then, and have not been reviewed since.
                  </p>
                )}
                {!s.attributable && (
                  <p className="mt-0.5 flex items-start gap-1.5 text-xs text-gray-600">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600" />
                    An item that was never packed has no packer on record, so these are the
                    department’s to answer rather than any one member’s.
                  </p>
                )}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-white text-left text-xs text-gray-500">
                    <tr>
                      <th className="px-3 py-2 font-medium">Operation date</th>
                      <th className="px-3 py-2 font-medium">Was due</th>
                      <th className="px-3 py-2 font-medium">Case</th>
                      <th className="px-3 py-2 font-medium">Unit</th>
                      <th className="px-3 py-2 font-medium">Responsible</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {s.rows.slice(0, 200).map((r, i) => (
                      <tr key={`${r.duty}-${i}`}>
                        <td className="px-3 py-2 whitespace-nowrap font-medium text-gray-900">
                          {(r.caseDay ?? '').slice(0, 10) || '—'}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap text-gray-500">
                          {(r.dutyDay ?? r.dueAt ?? '').slice(0, 10) || '—'}
                        </td>
                        <td className="px-3 py-2">{r.label}</td>
                        <td className="px-3 py-2 text-gray-600">{r.unit ?? 'Not recorded'}</td>
                        <td className="px-3 py-2">
                          {r.attribution === 'NAMED' ? (
                            <span className="font-medium text-gray-900">{r.personName}</span>
                          ) : r.attribution === 'UNASSIGNED' ? (
                            <span className="text-amber-700">No reviewer was assigned</span>
                          ) : (
                            <span className="text-gray-600">{r.owner}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {s.rows.length > 200 && (
                  <p className="px-3 py-2 text-xs text-gray-500">
                    and {s.rows.length - 200} more — all of them are in the PDF.
                  </p>
                )}
              </div>
            </div>
          ))}

          {/* What the document will and will not say. Before it is sent. */}
          <div className="mt-5 rounded-lg border border-gray-300 bg-gray-50 p-3">
            <p className="flex items-center gap-2 text-sm font-semibold text-gray-900">
              <FileWarning className="w-4 h-4" /> Before you send it
            </p>
            <p className="mt-1 text-xs text-gray-700">{unsignedNote}</p>
            <p className="mt-2 text-xs text-gray-700">{attributionNote}</p>
            <p className="mt-2 text-xs text-gray-700">
              <span className="font-semibold">Unsigned is not untraceable.</span> The notice and
              the document carry no name, and the CMAC and the CMD are not told who generated
              them. The action itself is written to the audit trail, which a system
              administrator can read — the audit table cannot hold a row without a user.
            </p>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button
              onClick={() => void exportPdf(false)}
              disabled={busy !== '' || !cases || cases.notReviewed === 0}
              title={cases && cases.notReviewed === 0
                ? 'Every case in this period was reviewed.'
                : 'One page per case, with the consultant and senior registrar. No author line.'}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            >
              {busy === 'pdf' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              Export the review chase (PDF)
            </button>
            <button
              onClick={() => void exportPdf(true)}
              disabled={busy !== '' || !cases || cases.casesOutstanding === 0}
              className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 disabled:opacity-50"
            >
              <Download className="w-4 h-4" />
              …with the packs as well
            </button>

            {!confirmSend ? (
              <button
                onClick={() => setConfirmSend(true)}
                disabled={busy !== '' || report.totalOutstanding === 0}
                className="inline-flex items-center gap-2 rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
              >
                <Send className="w-4 h-4" /> Send to the CMAC and the CMD
              </button>
            ) : (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3">
                <p className="text-sm text-gray-900">
                  Send {report.totalOutstanding} outstanding {report.totalOutstanding === 1 ? 'item' : 'items'} for {period} to the CMAC and the CMD?
                </p>
                <div className="mt-2 flex gap-2">
                  <button
                    onClick={() => void send()}
                    disabled={busy !== ''}
                    className="inline-flex items-center gap-2 rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
                  >
                    {busy === 'send' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                    Yes, send it
                  </button>
                  <button
                    onClick={() => setConfirmSend(false)}
                    className="rounded-lg border border-gray-300 px-4 py-2 text-sm text-gray-700"
                  >
                    Not now
                  </button>
                </div>
              </div>
            )}
          </div>

          {note && (
            <p className="mt-3 rounded-lg border border-gray-200 bg-white p-3 text-sm text-gray-800">
              {note}
            </p>
          )}
        </>
      )}
    </div>
  );
}
