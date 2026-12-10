'use client';

// ============================================================
// Ana-extra / Surg-extra — requesting extra items mid-procedure
// ------------------------------------------------------------
// A case is packed at booking. When the anaesthetist or the surgical team
// needs something more while the patient is on the table, that used to be a
// verbal request at the theatre door and the pharmacy / pack provider found
// out by being handed a slip they had no record of.
//
// This form picks the live case, lets the requester tap through the drug and
// consumable catalogues, and posts the additions to the SAME pack-amendment
// endpoint the surgical team's editor uses (/api/surgeries/[id]/pack with
// `submit: true`). That endpoint creates addedAfterBooking rows and notifies
// the pharmacy, the consumable pack providers and the theatre store keeper —
// so the request reaches a record, not a corridor.
//
// It only ADDS. Withdrawing or re-quantifying the packed list stays with the
// surgical team through the case's own pack editor; the route enforces this.
// ============================================================

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Search, X, Trash2, Send, Loader2, PackagePlus, Pill, CheckCircle2,
  Plus, Minus, RefreshCw,
} from 'lucide-react';
import { watToday } from '@/lib/watDay';

type ListKind = 'CONSUMABLE' | 'PHARMACY';

interface CatalogueItem {
  id: string;
  name: string;
  /** size for a consumable, default dose for a drug. */
  size: string | null;
  unit: string;
  /** category (consumable) or type (drug) — the section it belongs in. */
  group: string;
  defaultQuantity: number;
  route: string | null;
}

interface CaseRow {
  id: string;
  procedureName: string | null;
  scheduledDate: string | null;
  scheduledTime: string | null;
  status: string | null;
  theatreName: string | null;
  patient: { name: string | null; folderNumber: string | null; ward: string | null } | null;
}

interface StagedItem {
  key: string;
  list: ListKind;
  templateId: string | null;
  name: string;
  size: string | null;
  unit: string;
  group: string;
  route: string | null;
  quantity: number;
}

export type ExtraVariant = 'ana' | 'surg';

const COPY: Record<ExtraVariant, {
  drugsLabel: string; drugsHint: string;
  consumablesLabel: string; consumablesHint: string;
  defaultReason: string;
}> = {
  ana: {
    drugsLabel: 'Anaesthesia drugs',
    drugsHint: 'Induction agents, relaxants, reversal, vasopressors, local anaesthetics…',
    consumablesLabel: 'Consumables',
    consumablesHint: 'Airways, lines, filters, syringes…',
    defaultReason: 'Extra items required by the anaesthetist during the procedure',
  },
  surg: {
    drugsLabel: 'Drugs & dressings',
    drugsHint: 'Haemostatics, irrigation, antibiotics, dressings…',
    consumablesLabel: 'Consumables',
    consumablesHint: 'Sutures, meshes, staplers, drapes…',
    defaultReason: 'Extra items required by the surgical team during the procedure',
  },
};

const MIN_REASON = 10; // mirrors MIN_PACK_REASON on the server

const itemLabel = (c: CatalogueItem) => (c.size ? `${c.name} — ${c.size}` : c.name);

export default function ExtraRequestForm({ variant }: { variant: ExtraVariant }) {
  const copy = COPY[variant];

  // ---- case selection ------------------------------------------------------
  const [date, setDate] = useState<string>(watToday());
  const [cases, setCases] = useState<CaseRow[]>([]);
  const [casesLoading, setCasesLoading] = useState(true);
  const [casesError, setCasesError] = useState<string | null>(null);
  const [caseQuery, setCaseQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const loadCases = useCallback(async (forDate: string) => {
    setCasesLoading(true);
    setCasesError(null);
    try {
      const res = await fetch(`/api/surgeries?date=${encodeURIComponent(forDate)}`, { cache: 'no-store' });
      if (!res.ok) throw new Error();
      const data = await res.json();
      setCases(Array.isArray(data) ? data : []);
    } catch {
      setCases([]);
      setCasesError('Could not load the theatre list. Check your connection and refresh.');
    } finally {
      setCasesLoading(false);
    }
  }, []);

  useEffect(() => { loadCases(date); }, [date, loadCases]);

  const visibleCases = useMemo(() => {
    const q = caseQuery.trim().toLowerCase();
    if (!q) return cases;
    return cases.filter((c) => {
      const hay = [
        c.patient?.name, c.patient?.folderNumber, c.procedureName, c.theatreName, c.patient?.ward,
      ].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(q);
    });
  }, [cases, caseQuery]);

  const selectedCase = useMemo(
    () => cases.find((c) => c.id === selectedId) ?? null,
    [cases, selectedId],
  );

  // ---- catalogue -----------------------------------------------------------
  const [catalogue, setCatalogue] = useState<Partial<Record<ListKind, CatalogueItem[]>>>({});
  const [catalogueLoading, setCatalogueLoading] = useState<ListKind | null>(null);
  const [catalogueFailed, setCatalogueFailed] = useState<Partial<Record<ListKind, boolean>>>({});

  const loadCatalogue = useCallback(async (list: ListKind) => {
    if (catalogue[list] || catalogueLoading === list) return;
    setCatalogueLoading(list);
    try {
      const url = list === 'PHARMACY'
        ? '/api/admin/drug-dressing-templates?activeOnly=true'
        : '/api/admin/consumable-templates?activeOnly=true';
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error();
      const data = await res.json();
      const rows: CatalogueItem[] = (Array.isArray(data) ? data : [])
        .map((t: Record<string, unknown>) => ({
          id: String(t.id ?? ''),
          name: String(t.name ?? '').trim(),
          size: String((list === 'PHARMACY' ? t.defaultDosage : t.size) ?? '').trim() || null,
          unit: String(t.unit ?? (list === 'PHARMACY' ? 'vial' : 'piece')),
          group: String((list === 'PHARMACY' ? t.type : t.category) ?? 'OTHER').toUpperCase(),
          defaultQuantity: Number(t.defaultQuantity ?? 1) || 1,
          route: String(t.defaultRoute ?? '').trim() || null,
        }))
        .filter((c: CatalogueItem) => c.name !== '');
      setCatalogue((p) => ({ ...p, [list]: rows }));
    } catch {
      setCatalogue((p) => ({ ...p, [list]: [] }));
      setCatalogueFailed((p) => ({ ...p, [list]: true }));
    } finally {
      setCatalogueLoading(null);
    }
  }, [catalogue, catalogueLoading]);

  // ---- staging -------------------------------------------------------------
  const [staged, setStaged] = useState<StagedItem[]>([]);
  const [reason, setReason] = useState<string>(copy.defaultReason);

  const addFromCatalogue = (list: ListKind, c: CatalogueItem) => {
    setStaged((prev) => {
      // Same catalogue row tapped twice bumps the quantity rather than
      // stacking a duplicate line — the pack provider reads one line, qty 2.
      const existing = prev.find((s) => s.list === list && s.templateId === c.id);
      if (existing) {
        return prev.map((s) => (s === existing ? { ...s, quantity: s.quantity + c.defaultQuantity } : s));
      }
      return [...prev, {
        key: `${list}:${c.id}:${Date.now()}`,
        list,
        templateId: c.id || null,
        name: c.name,
        size: c.size,
        unit: c.unit,
        group: c.group,
        route: c.route,
        quantity: c.defaultQuantity,
      }];
    });
  };

  const bumpQty = (key: string, delta: number) =>
    setStaged((prev) => prev.map((s) => (s.key === key
      ? { ...s, quantity: Math.max(1, Math.min(999, s.quantity + delta)) }
      : s)));

  const setQty = (key: string, v: number) =>
    setStaged((prev) => prev.map((s) => (s.key === key
      ? { ...s, quantity: Math.max(1, Math.min(999, Math.round(v) || 1)) }
      : s)));

  const removeStaged = (key: string) =>
    setStaged((prev) => prev.filter((s) => s.key !== key));

  // ---- submission ----------------------------------------------------------
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  const reasonValid = reason.trim().length >= MIN_REASON;
  const canSubmit = !!selectedId && staged.length > 0 && reasonValid && !submitting;

  const submit = async () => {
    if (!selectedId || staged.length === 0 || !reasonValid) return;
    setSubmitting(true);
    setResult(null);
    try {
      const res = await fetch(`/api/surgeries/${selectedId}/pack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          add: staged.map((s) => ({
            list: s.list,
            name: s.name.trim(),
            quantity: s.quantity,
            unit: s.unit,
            route: s.route || undefined,
            reason: reason.trim(),
            templateId: s.templateId,
            ...(s.list === 'CONSUMABLE'
              ? { category: s.group, size: s.size || null }
              : { type: s.group, dosage: s.size || null }),
          })),
          submit: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setResult({ ok: false, message: data?.error || 'The request could not be sent. Please try again.' });
        return;
      }
      setResult({
        ok: true,
        message: `Sent to the pharmacy and the consumable pack providers — ${staged.length} ${staged.length === 1 ? 'item' : 'items'}.`,
      });
      setStaged([]);
      setReason(copy.defaultReason);
    } catch {
      setResult({ ok: false, message: 'Network error — the request was not sent.' });
    } finally {
      setSubmitting(false);
    }
  };

  const drugs = staged.filter((s) => s.list === 'PHARMACY');
  const consumables = staged.filter((s) => s.list === 'CONSUMABLE');

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* ---- step 1: pick the case ---- */}
      <section className="bg-white rounded-xl shadow-sm border border-gray-200 p-4 sm:p-6">
        <div className="flex items-center justify-between gap-3 mb-3">
          <h2 className="text-sm font-semibold text-gray-900">1 · Choose the case</h2>
          <div className="flex items-center gap-2">
            <input
              type="date"
              value={date}
              onChange={(e) => { setDate(e.target.value); setSelectedId(null); }}
              className="text-sm border border-gray-300 rounded-lg px-2 py-1.5"
            />
            <button
              type="button"
              onClick={() => loadCases(date)}
              className="inline-flex items-center gap-1 text-sm text-gray-600 hover:text-gray-900 px-2 py-1.5 rounded-lg border border-gray-200"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </button>
          </div>
        </div>

        <div className="relative mb-3">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
          <input
            type="text"
            value={caseQuery}
            onChange={(e) => setCaseQuery(e.target.value)}
            placeholder="Search by patient name, folder number, procedure or theatre"
            className="w-full pl-9 pr-9 py-2 text-sm border border-gray-300 rounded-lg"
          />
          {caseQuery && (
            <button
              type="button"
              onClick={() => setCaseQuery('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
              aria-label="Clear search"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {casesLoading ? (
          <div className="flex items-center gap-2 text-sm text-gray-500 py-6 justify-center">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading the theatre list…
          </div>
        ) : casesError ? (
          <p className="text-sm text-red-600 py-4">{casesError}</p>
        ) : visibleCases.length === 0 ? (
          <p className="text-sm text-gray-500 py-4">
            {cases.length === 0
              ? 'No cases scheduled for this day.'
              : 'No cases match your search.'}
          </p>
        ) : (
          <ul className="divide-y divide-gray-100 max-h-72 overflow-y-auto">
            {visibleCases.map((c) => {
              const active = c.id === selectedId;
              return (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(active ? null : c.id)}
                    className={`w-full text-left px-3 py-2.5 rounded-lg transition flex items-center justify-between gap-3 ${
                      active ? 'bg-blue-50 ring-1 ring-blue-300' : 'hover:bg-gray-50'
                    }`}
                  >
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-gray-900 truncate">
                        {c.patient?.name || 'Unknown patient'}
                        {c.patient?.folderNumber ? <span className="text-gray-400 font-normal"> · {c.patient.folderNumber}</span> : null}
                      </span>
                      <span className="block text-xs text-gray-500 truncate">
                        {c.procedureName || 'Procedure not named'}
                        {c.theatreName ? ` · ${c.theatreName}` : ''}
                        {c.scheduledTime ? ` · ${c.scheduledTime}` : ''}
                      </span>
                    </span>
                    {active && <CheckCircle2 className="h-5 w-5 text-blue-600 shrink-0" />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* ---- step 2: add items ---- */}
      {selectedCase && (
        <section className="bg-white rounded-xl shadow-sm border border-gray-200 p-4 sm:p-6 space-y-5">
          <div>
            <h2 className="text-sm font-semibold text-gray-900">2 · Add the extra items</h2>
            <p className="text-xs text-gray-500 mt-0.5">
              For <span className="font-medium text-gray-700">{selectedCase.patient?.name || 'this patient'}</span>
              {selectedCase.procedureName ? ` — ${selectedCase.procedureName}` : ''}
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <CataloguePicker
              list="PHARMACY"
              icon={<Pill className="h-4 w-4" />}
              label={copy.drugsLabel}
              hint={copy.drugsHint}
              items={catalogue.PHARMACY}
              loading={catalogueLoading === 'PHARMACY'}
              failed={!!catalogueFailed.PHARMACY}
              onOpen={() => loadCatalogue('PHARMACY')}
              onPick={(c) => addFromCatalogue('PHARMACY', c)}
            />
            <CataloguePicker
              list="CONSUMABLE"
              icon={<PackagePlus className="h-4 w-4" />}
              label={copy.consumablesLabel}
              hint={copy.consumablesHint}
              items={catalogue.CONSUMABLE}
              loading={catalogueLoading === 'CONSUMABLE'}
              failed={!!catalogueFailed.CONSUMABLE}
              onOpen={() => loadCatalogue('CONSUMABLE')}
              onPick={(c) => addFromCatalogue('CONSUMABLE', c)}
            />
          </div>

          {/* staged lists */}
          {staged.length === 0 ? (
            <p className="text-sm text-gray-400 border border-dashed border-gray-200 rounded-lg py-6 text-center">
              Nothing added yet. Tap a list above to choose items.
            </p>
          ) : (
            <div className="space-y-4">
              {drugs.length > 0 && (
                <StagedList title={copy.drugsLabel} items={drugs} onQty={setQty} onBump={bumpQty} onRemove={removeStaged} />
              )}
              {consumables.length > 0 && (
                <StagedList title={copy.consumablesLabel} items={consumables} onQty={setQty} onBump={bumpQty} onRemove={removeStaged} />
              )}
            </div>
          )}

          {/* reason + submit */}
          <div className="pt-2 border-t border-gray-100 space-y-3">
            <label className="block">
              <span className="text-xs font-medium text-gray-700">Reason the pack provider will read</span>
              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={2}
                className="mt-1 w-full text-sm border border-gray-300 rounded-lg px-3 py-2"
              />
              {!reasonValid && (
                <span className="text-xs text-amber-600">Please give a reason of at least {MIN_REASON} characters.</span>
              )}
            </label>

            {result && (
              <div
                className={`flex items-start gap-2 text-sm rounded-lg px-3 py-2 ${
                  result.ok ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'
                }`}
              >
                {result.ok ? <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" /> : <X className="h-4 w-4 mt-0.5 shrink-0" />}
                <span>{result.message}</span>
              </div>
            )}

            <button
              type="button"
              onClick={submit}
              disabled={!canSubmit}
              className="w-full inline-flex items-center justify-center gap-2 bg-blue-600 text-white font-medium rounded-lg px-4 py-2.5 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-blue-700 transition"
            >
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              {submitting ? 'Sending…' : `Send request${staged.length ? ` (${staged.length})` : ''}`}
            </button>
            <p className="text-[11px] text-gray-400 text-center">
              Goes to the pharmacy, the consumable pack providers and the theatre store, attributed to you.
            </p>
          </div>
        </section>
      )}
    </div>
  );
}

// ---- catalogue dropdown --------------------------------------------------
function CataloguePicker({
  list, icon, label, hint, items, loading, failed, onOpen, onPick,
}: {
  list: ListKind;
  icon: React.ReactNode;
  label: string;
  hint: string;
  items: CatalogueItem[] | undefined;
  loading: boolean;
  failed: boolean;
  onOpen: () => void;
  onPick: (c: CatalogueItem) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next) onOpen();
  };

  const filtered = useMemo(() => {
    const rows = items ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return rows.slice(0, 50);
    return rows.filter((c) => c.name.toLowerCase().includes(q) || (c.size ?? '').toLowerCase().includes(q)).slice(0, 50);
  }, [items, query]);

  return (
    <div className="border border-gray-200 rounded-lg">
      <button
        type="button"
        onClick={toggle}
        className="w-full flex items-center gap-2 px-3 py-3 text-left"
      >
        <span className="text-blue-600">{icon}</span>
        <span className="min-w-0">
          <span className="block text-sm font-medium text-gray-900">{label}</span>
          <span className="block text-xs text-gray-400 truncate">{hint}</span>
        </span>
        <span className="ml-auto text-xs text-blue-600 font-medium">{open ? 'Close' : 'Tap to add'}</span>
      </button>

      {open && (
        <div className="border-t border-gray-100 p-2">
          <div className="relative mb-2">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400" />
            <input
              autoFocus
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search ${label.toLowerCase()}…`}
              className="w-full pl-8 pr-2 py-1.5 text-sm border border-gray-300 rounded-lg"
            />
          </div>
          {loading ? (
            <div className="flex items-center gap-2 text-xs text-gray-500 py-4 justify-center">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…
            </div>
          ) : failed ? (
            <p className="text-xs text-red-600 py-3 px-1">Could not load the catalogue. Close and reopen to retry.</p>
          ) : filtered.length === 0 ? (
            <p className="text-xs text-gray-400 py-3 px-1">No matching items.</p>
          ) : (
            <ul className="max-h-56 overflow-y-auto">
              {filtered.map((c) => (
                <li key={`${list}:${c.id}`}>
                  <button
                    type="button"
                    onClick={() => onPick(c)}
                    className="w-full flex items-center justify-between gap-2 px-2 py-1.5 text-left rounded hover:bg-blue-50"
                  >
                    <span className="text-sm text-gray-800 truncate">{itemLabel(c)}</span>
                    <Plus className="h-3.5 w-3.5 text-blue-600 shrink-0" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

// ---- staged list ---------------------------------------------------------
function StagedList({
  title, items, onQty, onBump, onRemove,
}: {
  title: string;
  items: StagedItem[];
  onQty: (key: string, v: number) => void;
  onBump: (key: string, delta: number) => void;
  onRemove: (key: string) => void;
}) {
  return (
    <div>
      <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1.5">{title}</h3>
      <ul className="space-y-1.5">
        {items.map((s) => (
          <li key={s.key} className="flex items-center gap-2 bg-gray-50 rounded-lg px-2.5 py-2">
            <span className="min-w-0 flex-1">
              <span className="block text-sm text-gray-900 truncate">
                {s.name}{s.size ? <span className="text-gray-400"> — {s.size}</span> : null}
              </span>
              <span className="block text-[11px] text-gray-400">{s.unit}{s.route ? ` · ${s.route}` : ''}</span>
            </span>
            <div className="flex items-center gap-1 shrink-0">
              <button type="button" onClick={() => onBump(s.key, -1)} className="p-1 rounded border border-gray-200 text-gray-600 hover:bg-white" aria-label="Decrease">
                <Minus className="h-3.5 w-3.5" />
              </button>
              <input
                type="number"
                min={1}
                max={999}
                value={s.quantity}
                onChange={(e) => onQty(s.key, Number(e.target.value))}
                className="w-12 text-center text-sm border border-gray-200 rounded py-0.5"
              />
              <button type="button" onClick={() => onBump(s.key, 1)} className="p-1 rounded border border-gray-200 text-gray-600 hover:bg-white" aria-label="Increase">
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
            <button type="button" onClick={() => onRemove(s.key)} className="p-1 text-gray-400 hover:text-red-600 shrink-0" aria-label="Remove">
              <Trash2 className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
