'use client';

/**
 * Every duty, one period, on the research and analytics board.
 *
 * The duty performance board answers one duty at a time, which is right for
 * chasing a department and wrong for asking where the theatre is losing.
 *
 * WHAT IS ON SCREEN IS WHAT IS IN THE PDF, in the same order: the figures,
 * then what to do about them, then who to thank, then who to chase. The
 * recommendations come before the names deliberately — a reader who meets the
 * names first reads the page as an accusation.
 */

import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Download, Loader2, ThumbsUp } from 'lucide-react';

interface DutyLine {
  key: string;
  label: string;
  owner: string;
  due: number;
  done: number;
  outstanding: number;
  late: number;
  completionRate: number | null;
  punctualityRate: number | null;
  attributable: boolean;
}

interface Recommendation {
  duty: string | null;
  kind: 'act' | 'watch' | 'commend';
  finding: string;
  action: string;
}

interface Analytics {
  from: string;
  to: string;
  casesInPeriod: number;
  theatresUsed: number;
  lines: DutyLine[];
  recommendations: Recommendation[];
  commendations: { name: string; duties: string[] }[];
  chases: { name: string; duties: string[]; outstanding: number }[];
}

const watToday = () => new Date(Date.now() + 60 * 60_000).toISOString().slice(0, 10);
const watDaysAgo = (n: number) => {
  const d = new Date(Date.now() + 60 * 60_000);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};
const pct = (r: number | null) => (r === null ? '—' : `${Math.round(r * 100)}%`);

/** Red below this, amber below the second, green above. */
const rateClass = (r: number | null) => {
  if (r === null) return 'text-gray-400';
  if (r < 0.6) return 'font-semibold text-red-700';
  if (r < 0.95) return 'text-amber-700';
  return 'text-green-700';
};

export default function DutyAnalyticsTab() {
  const [from, setFrom] = useState(watDaysAgo(29));
  const [to, setTo] = useState(watToday());
  const [a, setA] = useState<Analytics | null>(null);
  const [head, setHead] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    setNote('');
    // Cleared before the request, not after: the previous period's figures
    // sitting under a new heading is how a report stops being believed.
    setA(null);
    try {
      const res = await fetch(`/api/theatre-analytics/duties?from=${from}&to=${to}`, {
        cache: 'no-store',
      });
      const d = await res.json();
      if (!res.ok) { setError(d.error || 'Could not build the analytics.'); return; }
      setA(d.analytics);
      setHead(d.headline ?? '');
    } catch {
      setError('Could not reach the server.');
    } finally {
      setLoading(false);
    }
  }, [from, to]);

  useEffect(() => { void load(); }, [load]);

  const exportPdf = async () => {
    if (!a) return;
    setBusy(true);
    setNote('');
    try {
      const { buildDutyAnalyticsPdf, dutyAnalyticsFilename } =
        await import('@/lib/dutyAnalytics/pdf');
      const blob = await buildDutyAnalyticsPdf(a as never, {
        periodLabel: a.from === a.to ? a.from : `${a.from} to ${a.to}`,
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = dutyAnalyticsFilename(a as never);
      link.click();
      URL.revokeObjectURL(url);
      setNote('Downloaded.');
    } catch {
      setNote('The document could not be built.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-gray-200 bg-white p-3">
        <div>
          <label htmlFor="da-from" className="block text-xs font-medium text-gray-700 mb-1">From</label>
          <input id="da-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)}
            className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
        </div>
        <div>
          <label htmlFor="da-to" className="block text-xs font-medium text-gray-700 mb-1">To</label>
          <input id="da-to" type="date" value={to} onChange={(e) => setTo(e.target.value)}
            className="rounded-lg border border-gray-300 px-3 py-2 text-sm" />
        </div>
        <button onClick={() => void load()} disabled={loading}
          className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
          {loading ? 'Reading…' : 'Show'}
        </button>
        <div className="flex flex-wrap gap-1.5">
          {([['This month', watDaysAgo(29), watToday()],
            ['This week', watDaysAgo(6), watToday()],
            ['Today', watToday(), watToday()]] as [string, string, string][]).map(([l, f, t]) => (
              <button key={l} type="button" onClick={() => { setFrom(f); setTo(t); }}
                className={`rounded-full border px-3 py-1 text-xs ${from === f && to === t
                  ? 'border-indigo-600 bg-indigo-50 font-semibold text-indigo-700'
                  : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'}`}>
                {l}
              </button>
            ))}
        </div>
        <button onClick={() => void exportPdf()} disabled={busy || !a}
          className="ml-auto inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 disabled:opacity-50">
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
          Export PDF
        </button>
      </div>

      {error && (
        <p className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>
      )}
      {note && <p className="text-sm text-gray-700">{note}</p>}

      {a && (
        <>
          <p className="rounded-lg border border-indigo-200 bg-indigo-50 p-3 text-sm font-medium text-indigo-900">
            {head}
          </p>

          {/* 1. The figures. */}
          <div className="rounded-lg border border-gray-200 bg-white overflow-hidden">
            <div className="border-b border-gray-100 bg-gray-50 px-3 py-2">
              <p className="text-sm font-semibold text-gray-900">Every duty, against the cases that ran</p>
              <p className="mt-0.5 text-xs text-gray-600">
                {a.casesInPeriod} case{a.casesInPeriod === 1 ? '' : 's'} across {a.theatresUsed} theatre
                {a.theatresUsed === 1 ? '' : 's'}. A duty’s “fell due” is not the case count — one case
                raises many consumable lines — so compare each duty against its own total, not against
                the others.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-white text-left text-xs text-gray-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">Duty</th>
                    <th className="px-3 py-2 font-medium">Owed by</th>
                    <th className="px-3 py-2 font-medium">Fell due</th>
                    <th className="px-3 py-2 font-medium">Never done</th>
                    <th className="px-3 py-2 font-medium">Late</th>
                    <th className="px-3 py-2 font-medium">Completed</th>
                    <th className="px-3 py-2 font-medium">On time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {a.lines.map((l) => (
                    <tr key={l.key}>
                      <td className="px-3 py-2">
                        {l.label}
                        {!l.attributable && (
                          <span className="ml-1 text-xs text-gray-400" title="Undone work in this duty names no individual">
                            (department)
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-gray-600">{l.owner}</td>
                      <td className="px-3 py-2">{l.due}</td>
                      <td className="px-3 py-2">{l.outstanding}</td>
                      <td className="px-3 py-2 text-gray-600">{l.late}</td>
                      <td className={`px-3 py-2 ${rateClass(l.completionRate)}`}>{pct(l.completionRate)}</td>
                      <td className={`px-3 py-2 ${rateClass(l.punctualityRate)}`}>{pct(l.punctualityRate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* 2. What to do — before the names, deliberately. */}
          {a.recommendations.length > 0 && (
            <div className="rounded-lg border border-gray-200 bg-white p-3">
              <p className="text-sm font-semibold text-gray-900">What the figures suggest</p>
              <ul className="mt-2 space-y-2">
                {a.recommendations.map((r, i) => (
                  <li key={`${r.duty}-${i}`} className="rounded-lg border border-gray-100 bg-gray-50 p-2">
                    <span className={`mr-2 rounded px-1.5 py-0.5 text-xs font-semibold ${
                      r.kind === 'act' ? 'bg-red-100 text-red-800'
                        : r.kind === 'commend' ? 'bg-green-100 text-green-800'
                          : 'bg-amber-100 text-amber-900'}`}>
                      {r.kind === 'act' ? 'Act' : r.kind === 'commend' ? 'Commend' : 'Watch'}
                    </span>
                    <span className="text-sm font-medium text-gray-900">{r.finding}</span>
                    <p className="mt-1 text-xs text-gray-700">{r.action}</p>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-gray-500">
                Each line is produced from the figures by a rule in the application, not written into
                a template.
              </p>
            </div>
          )}

          {/* 3. Who to thank. */}
          {a.commendations.length > 0 && (
            <div className="rounded-lg border border-green-200 bg-white p-3">
              <p className="flex items-center gap-2 text-sm font-semibold text-gray-900">
                <ThumbsUp className="w-4 h-4 text-green-700" /> Worth a letter
              </p>
              <ul className="mt-2 flex flex-wrap gap-2">
                {a.commendations.map((c) => (
                  <li key={c.name} className="rounded-full bg-green-50 px-3 py-1 text-xs text-green-900">
                    {c.name} · {c.duties.length} dut{c.duties.length === 1 ? 'y' : 'ies'}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* 4. Who to chase. */}
          {a.chases.length > 0 && (
            <div className="rounded-lg border border-amber-300 bg-white p-3">
              <p className="flex items-center gap-2 text-sm font-semibold text-gray-900">
                <AlertTriangle className="w-4 h-4 text-amber-600" /> To be spoken to
              </p>
              <ul className="mt-2 space-y-1">
                {a.chases.map((c) => (
                  <li key={c.name} className="text-sm text-gray-800">
                    <span className="font-medium">{c.name}</span>
                    <span className="text-gray-500"> — {c.duties.join('; ')}</span>
                    {c.outstanding > 0 && <span className="text-amber-800"> · {c.outstanding} never done</span>}
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-gray-500">
                A name here is a reason to ask a question, not a conclusion. One person against a
                whole unit’s list is as likely to be somebody covering it alone as somebody
                neglecting it — the roster can tell you which, and these figures cannot. Duties where
                undone work names no individual contribute nobody to this list.
              </p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
