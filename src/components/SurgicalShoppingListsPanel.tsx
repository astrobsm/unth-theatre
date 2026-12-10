'use client';

/**
 * Surgical Shopping Lists Panel — Pharmacy view of per-surgery
 * drug / IV / wound-dressing items selected at booking time.
 *
 * Lets pharmacy see (and pack) what each surgery will need a night
 * before, grouped by surgery. Pulls from /api/drug-dressing-requests.
 *
 * Status flow: REQUESTED → PACKING → PACKED → DELIVERED (or CANCELLED).
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Package,
  RefreshCw,
  ChevronDown,
  ChevronRight,
  ShieldAlert,
  CheckCircle,
  PlayCircle,
  Truck,
  AlertCircle,
  Siren,
  MessageCircle,
  Search,
  X,
} from 'lucide-react';
import { isNarcotic } from '@/lib/narcotics';
import { whatsappChatLink } from '@/lib/whatsapp';
import DepositPanel, { type CollectionRow, type DepositRow } from '@/components/deposits/DepositPanel';
import { categoryLabel } from '@/lib/deposits/depositBands';

type PackStatus = 'REQUESTED' | 'PACKING' | 'PACKED' | 'DELIVERED' | 'CANCELLED';

interface DDRequest {
  id: string;
  surgeryId: string;
  name: string;
  type: string;
  dosage?: string | null;
  route?: string | null;
  quantity: number;
  unit: string;
  notes?: string | null;
  status: PackStatus;
  packedByName?: string | null;
  packedAt?: string | null;
  surgery: {
    id: string;
    procedureName: string;
    scheduledDate: string;
    scheduledTime?: string | null;
    subspecialty?: string | null;
    surgeonName?: string | null;
    location?: string | null;
    theatreName?: string | null;
    theatreLocation?: string | null;
    scrubNurse?: { fullName: string; phoneNumber?: string | null } | null;
    surgeryType?: string | null;
    magnitude?: string | null;
    patient: { name: string; folderNumber?: string | null; ward?: string | null };
  };
}

interface Props {
  fromDate: string; // YYYY-MM-DD
  toDate: string;
  canPack: boolean;
  /**
   * Whether this viewer may record the pharmacy deposit and sign drugs out.
   * Separate from canPack: packing a box and saying money changed hands are
   * different authorities, and the API checks the second one itself.
   */
  canRecordDeposits?: boolean;
}

const STATUS_FILTERS: { value: PackStatus | 'ALL'; label: string }[] = [
  { value: 'ALL', label: 'All' },
  { value: 'REQUESTED', label: 'Requested' },
  { value: 'PACKING', label: 'Packing' },
  { value: 'PACKED', label: 'Packed' },
  { value: 'DELIVERED', label: 'Delivered' },
];

const statusBadgeClass = (s: PackStatus) => {
  switch (s) {
    case 'REQUESTED': return 'bg-amber-100 text-amber-800 border-amber-300';
    case 'PACKING': return 'bg-blue-100 text-blue-800 border-blue-300';
    case 'PACKED': return 'bg-green-100 text-green-800 border-green-300';
    case 'DELIVERED': return 'bg-purple-100 text-purple-800 border-purple-300';
    case 'CANCELLED': return 'bg-gray-100 text-gray-700 border-gray-300';
  }
};

export default function SurgicalShoppingListsPanel({
  fromDate, toDate, canPack, canRecordDeposits = false,
}: Props) {
  const [items, setItems] = useState<DDRequest[]>([]);
  // Deposits for the whole range, fetched once rather than once per card.
  const [bands, setBands] = useState<Record<string, string | null> | null>(null);
  const [deposits, setDeposits] = useState<DepositRow[]>([]);
  const [collections, setCollections] = useState<CollectionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<PackStatus | 'ALL'>('ALL');
  // Find one patient among a long day's list. A client-side substring match on
  // name or folder number, so it is instant and works with the handset offline.
  const [nameQuery, setNameQuery] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (fromDate) params.set('fromDate', `${fromDate}T00:00:00.000Z`);
      if (toDate) params.set('toDate', `${toDate}T23:59:59.999Z`);
      const res = await fetch(`/api/drug-dressing-requests?${params.toString()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setItems(Array.isArray(data) ? data : []);
    } catch (e: any) {
      setError(e?.message ?? 'Failed to load');
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate]);

  useEffect(() => { load(); }, [load]);

  // Auto-refresh every 60s
  useEffect(() => {
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);

  const filtered = useMemo(
    () => statusFilter === 'ALL' ? items : items.filter(i => i.status === statusFilter),
    [items, statusFilter]
  );

  // Group by surgery, narrowing to the searched patient name / folder if given.
  const grouped = useMemo(() => {
    const q = nameQuery.trim().toLowerCase();
    const m = new Map<string, { surgery: DDRequest['surgery']; items: DDRequest[] }>();
    for (const it of filtered) {
      if (q) {
        const name = (it.surgery.patient?.name ?? '').toLowerCase();
        const folder = (it.surgery.patient?.folderNumber ?? '').toLowerCase();
        if (!name.includes(q) && !folder.includes(q)) continue;
      }
      const g = m.get(it.surgeryId);
      if (g) g.items.push(it);
      else m.set(it.surgeryId, { surgery: it.surgery, items: [it] });
    }
    // Emergencies first, then earliest scheduled
    return Array.from(m.values()).sort((a, b) => {
      const ae = a.surgery.surgeryType === 'EMERGENCY' ? 0 : 1;
      const be = b.surgery.surgeryType === 'EMERGENCY' ? 0 : 1;
      if (ae !== be) return ae - be;
      return new Date(a.surgery.scheduledDate).getTime() - new Date(b.surgery.scheduledDate).getTime();
    });
  }, [filtered, nameQuery]);

  const totals = useMemo(() => {
    const t = { REQUESTED: 0, PACKING: 0, PACKED: 0, DELIVERED: 0, CANCELLED: 0 } as Record<PackStatus, number>;
    for (const i of items) t[i.status]++;
    return t;
  }, [items]);

  const updateItem = async (id: string, action: 'START_PACKING' | 'PACKED' | 'DELIVERED' | 'CANCEL') => {
    setBusy(b => ({ ...b, [id]: true }));
    try {
      const res = await fetch('/api/drug-dressing-requests', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error ?? `HTTP ${res.status}`);
      }
      await load();
    } catch (e: any) {
      alert(`Failed to update: ${e?.message ?? e}`);
    } finally {
      setBusy(b => ({ ...b, [id]: false }));
    }
  };

  /**
   * The money, for every case on screen.
   *
   * Keyed on the surgery ids actually listed rather than on a date, because
   * this panel takes a RANGE and the deposits endpoint takes a day. Asking by
   * id also means a case that falls outside the pharmacy's date window but is
   * still on this list cannot quietly lose its payment panel.
   */
  const loadDeposits = useCallback(async () => {
    const ids = Array.from(new Set(items.map((i) => i.surgeryId))).filter(Boolean);
    if (!ids.length) {
      setDeposits([]);
      setCollections([]);
      return;
    }
    try {
      const res = await fetch(`/api/surgery-deposits?surgeryIds=${ids.join(',')}`, {
        credentials: 'include',
      });
      if (!res.ok) return;
      const d = await res.json();
      setBands(d.settings ?? null);
      setDeposits(d.deposits ?? []);
      setCollections(d.collections ?? []);
    } catch {
      /* the lists still render; only the money panel goes quiet */
    }
  }, [items]);

  useEffect(() => { void loadDeposits(); }, [loadDeposits]);

  return (
    <section className="bg-white rounded-lg shadow-sm mb-6 overflow-hidden border border-blue-100">
      <header className="bg-gradient-to-r from-blue-50 to-indigo-50 px-4 py-3 border-b border-blue-100 flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <Package className="h-5 w-5 text-blue-700" />
          <div>
            <h2 className="text-base font-semibold text-gray-900">Surgical Shopping Lists — Drugs / IV / Wound Dressings</h2>
            <p className="text-xs text-gray-600">
              Selected at booking. Pack the night before surgery. Date follows the Pharmacy request date on this page.
            </p>
          </div>
        </div>
        <button
          onClick={load}
          disabled={loading}
          className="inline-flex items-center gap-1 text-sm bg-white border border-gray-300 rounded px-2 py-1 hover:bg-gray-50"
          title="Refresh"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </header>

      <div className="px-4 py-3 border-b border-gray-100 flex flex-wrap items-center gap-2">
        {STATUS_FILTERS.map(f => {
          const count = f.value === 'ALL' ? items.length : totals[f.value as PackStatus] ?? 0;
          const active = statusFilter === f.value;
          return (
            <button
              key={f.value}
              onClick={() => setStatusFilter(f.value)}
              className={`text-xs px-3 py-1.5 rounded-full border font-medium ${
                active
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
              }`}
            >
              {f.label} <span className={`ml-1 ${active ? 'text-blue-100' : 'text-gray-500'}`}>({count})</span>
            </button>
          );
        })}

        {/* Find a patient by name on this list. */}
        <div className="relative ml-auto w-full sm:w-64">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            value={nameQuery}
            onChange={(e) => setNameQuery(e.target.value)}
            placeholder="Search patient by name or folder"
            aria-label="Search patient by name or folder number"
            className="w-full rounded-full border border-gray-300 bg-white py-1.5 pl-8 pr-8 text-sm focus:border-blue-500 focus:ring-2 focus:ring-blue-500"
          />
          {nameQuery && (
            <button
              type="button"
              onClick={() => setNameQuery('')}
              aria-label="Clear patient search"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="bg-red-50 text-red-700 text-sm px-4 py-2 border-b border-red-100 flex items-center gap-2">
          <AlertCircle className="h-4 w-4" /> {error}
        </div>
      )}

      {loading && items.length === 0 ? (
        <div className="px-4 py-6 text-sm text-gray-500 text-center">Loading shopping lists…</div>
      ) : grouped.length === 0 ? (
        <div className="px-4 py-6 text-sm text-gray-500 text-center">
          {nameQuery.trim()
            ? `No patient matching “${nameQuery.trim()}” on this list.`
            : 'No surgical shopping lists in this date range.'}
        </div>
      ) : (
        <ul className="divide-y divide-gray-100">
          {grouped.map(({ surgery, items: gItems }) => {
            const isOpen = expanded[surgery.id] !== false; // default open
            const allPacked = gItems.every(i => i.status === 'PACKED' || i.status === 'DELIVERED' || i.status === 'CANCELLED');
            const anyPacking = gItems.some(i => i.status === 'PACKING');
            const narcoticCount = gItems.filter(i => isNarcotic(i.name)).length;
            const isEmergency = surgery.surgeryType === 'EMERGENCY';
            const dt = new Date(surgery.scheduledDate);
            const theatreName = surgery.theatreName || surgery.location || 'Theatre not assigned';
            const theatreLocation = surgery.theatreLocation || surgery.location || null;

            return (
              <li key={surgery.id} className={`px-4 py-3 ${isEmergency ? 'bg-red-50/40 border-l-4 border-red-500' : ''}`}>
                <button
                  type="button"
                  onClick={() => setExpanded(e => ({ ...e, [surgery.id]: !isOpen }))}
                  className="w-full flex items-start justify-between gap-3 text-left"
                >
                  <div className="flex items-start gap-2 flex-1 min-w-0">
                    {isOpen ? <ChevronDown className="h-4 w-4 mt-1 text-gray-500" /> : <ChevronRight className="h-4 w-4 mt-1 text-gray-500" />}
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        {isEmergency && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase bg-red-600 text-white px-2 py-0.5 rounded-full">
                            <Siren className="h-3 w-3" /> Emergency
                          </span>
                        )}
                        <span className="font-semibold text-gray-900">{surgery.patient.name}</span>
                        {surgery.patient.folderNumber && (
                          <span className="text-xs text-gray-500">Folder: {surgery.patient.folderNumber}</span>
                        )}
                        {narcoticCount > 0 && (
                          <span className="inline-flex items-center gap-1 text-xs bg-red-50 text-red-700 border border-red-300 px-2 py-0.5 rounded-full">
                            <ShieldAlert className="h-3 w-3" /> {narcoticCount} narcotic
                          </span>
                        )}
                        {allPacked && (
                          <span className="text-xs bg-green-100 text-green-800 border border-green-300 px-2 py-0.5 rounded-full">All packed</span>
                        )}
                        {!allPacked && anyPacking && (
                          <span className="text-xs bg-blue-100 text-blue-800 border border-blue-300 px-2 py-0.5 rounded-full">In progress</span>
                        )}
                      </div>
                      <div className="text-xs text-gray-600 mt-0.5">
                        <span className="font-medium">{surgery.procedureName}</span>
                        {surgery.subspecialty && <span> · {surgery.subspecialty}</span>}
                        {surgery.surgeonName && <span> · {surgery.surgeonName}</span>}
                        <span> · {theatreName}</span>
                      </div>
                      <div className="text-xs text-gray-500 mt-0.5">
                        Scheduled: {dt.toLocaleDateString()}{surgery.scheduledTime ? ` · ${surgery.scheduledTime}` : ''}
                      </div>
                      {/* Where the patient is, and how big the operation is.
                          The first says which ward to send to, the second is
                          what the deposit band is read from. */}
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
                        <span className="inline-flex items-center rounded border border-teal-300 bg-teal-50 px-2 py-0.5 font-semibold text-teal-900">
                          Ward: {surgery.patient.ward || 'not recorded'}
                        </span>
                        {categoryLabel(surgery.magnitude) ? (
                          <span className="inline-flex items-center rounded border border-indigo-300 bg-indigo-50 px-2 py-0.5 font-semibold text-indigo-900">
                            {categoryLabel(surgery.magnitude)}
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-amber-900">
                            No operative magnitude on this booking
                          </span>
                        )}
                      </div>
                      <div className="mt-2 rounded-md border border-blue-200 bg-blue-50 px-2 py-1.5 text-xs">
                        <div className="text-blue-900">
                          <span className="font-semibold">Theatre:</span> {theatreName}
                          {theatreLocation && theatreLocation !== theatreName ? <span className="text-gray-600"> · {theatreLocation}</span> : null}
                        </div>
                        <div className="mt-0.5">
                          <span className="font-semibold text-blue-900">Scrub nurse:</span>{' '}
                          {surgery.scrubNurse?.fullName ? (
                            <>
                              <span className="text-gray-800">{surgery.scrubNurse.fullName}</span>
                              {surgery.scrubNurse.phoneNumber ? (
                                <a
                                  href={whatsappChatLink(surgery.scrubNurse.phoneNumber) || `tel:${surgery.scrubNurse.phoneNumber.replace(/\s+/g, '')}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="ml-2 inline-flex items-center gap-1 text-green-700 hover:underline font-medium"
                                >
                                  <MessageCircle className="h-3 w-3" /> {surgery.scrubNurse.phoneNumber}
                                </a>
                              ) : (
                                <span className="ml-1 text-gray-400">(no phone on file)</span>
                              )}
                            </>
                          ) : (
                            <span className="text-gray-500">Not assigned yet</span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                  <span className="text-xs text-gray-500 whitespace-nowrap">{gItems.length} item{gItems.length === 1 ? '' : 's'}</span>
                </button>

                {/* Outside the header button on purpose: a button inside a
                    button is invalid, and every click in here would collapse
                    the card instead of recording a payment. */}
                <DepositPanel
                  surgeryId={surgery.id}
                  magnitude={surgery.magnitude ?? null}
                  kind="PHARMACY"
                  settings={bands}
                  deposit={deposits.find((d) => d.surgeryId === surgery.id && d.kind === 'PHARMACY') ?? null}
                  collections={collections.filter((c) => c.surgeryId === surgery.id)}
                  canWrite={canRecordDeposits}
                  onChanged={loadDeposits}
                />

                {isOpen && (
                  <div className="mt-3 overflow-x-auto">
                    <table className="min-w-full text-xs">
                      <thead className="bg-gray-50 text-gray-600">
                        <tr>
                          <th className="px-2 py-1.5 text-left font-semibold">Item</th>
                          <th className="px-2 py-1.5 text-left font-semibold">Type</th>
                          <th className="px-2 py-1.5 text-left font-semibold">Dosage</th>
                          <th className="px-2 py-1.5 text-left font-semibold">Route</th>
                          <th className="px-2 py-1.5 text-left font-semibold">Qty</th>
                          <th className="px-2 py-1.5 text-left font-semibold">Status</th>
                          {canPack && <th className="px-2 py-1.5 text-left font-semibold">Action</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {gItems.map(it => {
                          const narcotic = isNarcotic(it.name);
                          return (
                            <tr key={it.id} className={narcotic ? 'bg-red-50' : ''}>
                              <td className={`px-2 py-1.5 font-medium ${narcotic ? 'text-red-800' : 'text-gray-900'}`}>
                                {narcotic && <ShieldAlert className="inline h-3 w-3 mr-1 text-red-600" />}
                                {it.name}
                                {it.notes && <div className="text-[10px] text-gray-500">{it.notes}</div>}
                              </td>
                              <td className="px-2 py-1.5 text-gray-600">{it.type.replace(/_/g, ' ')}</td>
                              <td className="px-2 py-1.5 text-gray-600">{it.dosage || '—'}</td>
                              <td className="px-2 py-1.5 text-gray-600">{it.route || '—'}</td>
                              <td className="px-2 py-1.5 text-gray-600">{it.quantity} {it.unit}</td>
                              <td className="px-2 py-1.5">
                                <span className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold ${statusBadgeClass(it.status)}`}>
                                  {it.status}
                                </span>
                                {it.packedByName && it.packedAt && (
                                  <div className="text-[10px] text-gray-500 mt-0.5">
                                    by {it.packedByName} · {new Date(it.packedAt).toLocaleString()}
                                  </div>
                                )}
                              </td>
                              {canPack && (
                                <td className="px-2 py-1.5 whitespace-nowrap">
                                  <div className="flex flex-wrap gap-1">
                                    {it.status === 'REQUESTED' && (
                                      <button
                                        onClick={() => updateItem(it.id, 'START_PACKING')}
                                        disabled={!!busy[it.id]}
                                        className="inline-flex items-center gap-1 text-[10px] bg-blue-600 hover:bg-blue-700 disabled:bg-gray-400 text-white px-2 py-0.5 rounded"
                                      >
                                        <PlayCircle className="h-3 w-3" /> Start
                                      </button>
                                    )}
                                    {(it.status === 'REQUESTED' || it.status === 'PACKING') && (
                                      <button
                                        onClick={() => updateItem(it.id, 'PACKED')}
                                        disabled={!!busy[it.id]}
                                        className="inline-flex items-center gap-1 text-[10px] bg-green-600 hover:bg-green-700 disabled:bg-gray-400 text-white px-2 py-0.5 rounded"
                                      >
                                        <CheckCircle className="h-3 w-3" /> Packed
                                      </button>
                                    )}
                                    {it.status === 'PACKED' && (
                                      <button
                                        onClick={() => updateItem(it.id, 'DELIVERED')}
                                        disabled={!!busy[it.id]}
                                        className="inline-flex items-center gap-1 text-[10px] bg-purple-600 hover:bg-purple-700 disabled:bg-gray-400 text-white px-2 py-0.5 rounded"
                                      >
                                        <Truck className="h-3 w-3" /> Delivered
                                      </button>
                                    )}
                                  </div>
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
