'use client';

// ============================================================
// Housekeeping — keeping the anaesthesia packs right
// ------------------------------------------------------------
// The anaesthesia packs are the drugs and consumables each technique is
// prescribed from. They were seeded once and then nobody could change them, so
// a drug that is never used stayed on every list and one that is needed was
// absent from all of them. This panel lets the department's senior cover — the
// head, an admin, or a chief resident the head names — download the whole set
// and edit it in place. The pack picker on the pre-anaesthetic review reads the
// same rows, so a correction here reaches the next case booked.
// ============================================================

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  X, Download, FileText, Plus, Trash2, Loader2, Pill, Package, ShieldCheck, AlertCircle,
} from 'lucide-react';
import { exportToCSV } from '@/lib/exportUtils';
import { installPdfTextGuard } from '@/lib/pdfSafeText';
import { ANAESTHESIA_PACK_TECHNIQUE } from '@/lib/anaesthesiaTypes';

type Kind = 'PHARMACY' | 'CONSUMABLE';

interface PackItem {
  id: string;
  packId: string;
  name: string;
  quantity: number;
  unit: string;
  category?: string | null;
  size?: string | null;
  drugType?: string | null;
  dosage?: string | null;
  route?: string | null;
  notes?: string | null;
  sortOrder: number;
}
interface Pack {
  id: string;
  name: string;
  subspecialty: string;
  kind: Kind;
  isActive: boolean;
  sortOrder: number;
  technique: string;
  items: PackItem[];
}
interface Staff {
  id: string; fullName: string; role: string; department: string | null; anaesthesiaChiefResident: boolean;
}

// The clinical order the techniques are shown in.
const TECHNIQUE_ORDER = Object.values(ANAESTHESIA_PACK_TECHNIQUE);

export default function AnaesthesiaHousekeeping({ onClose }: { onClose: () => void }) {
  const [packs, setPacks] = useState<Pack[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [canAssign, setCanAssign] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [newItem, setNewItem] = useState<Record<string, string>>({});
  const [staff, setStaff] = useState<Staff[]>([]);

  const loadPacks = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/anaesthesia-packs?all=true', { cache: 'no-store' });
      const body = await res.json();
      if (!res.ok) { setError(body?.error ?? 'Could not load the packs.'); return; }
      setPacks(body.packs ?? []);
      setCanEdit(!!body.canEdit);
      setCanAssign(!!body.canAssignChiefResident);
      setError(null);
    } catch {
      setError('Could not reach the server.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadStaff = useCallback(async () => {
    try {
      const res = await fetch('/api/anaesthesia/chief-residents', { cache: 'no-store' });
      if (!res.ok) return;
      const body = await res.json();
      setStaff(body.staff ?? []);
    } catch { /* the assignment panel just stays empty */ }
  }, []);

  useEffect(() => { void loadPacks(); }, [loadPacks]);
  useEffect(() => { if (canAssign) void loadStaff(); }, [canAssign, loadStaff]);

  // Packs grouped by technique, in clinical order, each split into drugs and
  // consumables.
  const byTechnique = useMemo(() => {
    const seen = new Set(packs.map((p) => p.technique));
    const order = [...TECHNIQUE_ORDER.filter((t) => seen.has(t)),
      ...Array.from(seen).filter((t) => !TECHNIQUE_ORDER.includes(t))];
    return order.map((technique) => ({
      technique,
      drugs: packs.filter((p) => p.technique === technique && p.kind === 'PHARMACY'),
      consumables: packs.filter((p) => p.technique === technique && p.kind === 'CONSUMABLE'),
    }));
  }, [packs]);

  const allRows = useMemo(() => {
    const rows: Array<Record<string, string | number>> = [];
    for (const p of packs) {
      for (const it of p.items) {
        rows.push({
          Technique: p.technique,
          List: p.kind === 'PHARMACY' ? 'Drugs' : 'Consumables',
          Pack: p.name,
          Item: it.name,
          Qty: it.quantity,
          Unit: it.unit,
          Type: (p.kind === 'PHARMACY' ? it.drugType : it.category) ?? '',
          'Size / Dosage': (p.kind === 'PHARMACY' ? it.dosage : it.size) ?? '',
          Route: it.route ?? '',
          Notes: it.notes ?? '',
        });
      }
    }
    return rows;
  }, [packs]);

  const downloadCsv = () => {
    if (!allRows.length) return;
    void exportToCSV(allRows, `anaesthesia-packs-${new Date().toISOString().slice(0, 10)}`);
  };

  const downloadPdf = async () => {
    if (!allRows.length) return;
    const [{ default: jsPDF }, autoTableMod] = await Promise.all([
      import('jspdf'), import('jspdf-autotable'),
    ]);
    const autoTable = (autoTableMod as any).default || (autoTableMod as any);
    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
    installPdfTextGuard(doc);
    doc.setFontSize(16);
    doc.text('UNTH Theatre — Anaesthesia Packs', 40, 40);
    doc.setFontSize(10); doc.setTextColor(110);
    doc.text(`Generated ${new Date().toLocaleString()}`, 40, 56);
    doc.setTextColor(0);

    let startY = 76;
    for (const grp of byTechnique) {
      for (const [label, list] of [['Drugs', grp.drugs], ['Consumables', grp.consumables]] as const) {
        const body = list.flatMap((p) => p.items.map((it) => [
          it.name,
          String(it.quantity),
          it.unit,
          (p.kind === 'PHARMACY' ? it.drugType : it.category) ?? '-',
          (p.kind === 'PHARMACY' ? it.dosage : it.size) ?? '-',
          it.route ?? '-',
          it.notes ?? '',
        ]));
        if (!body.length) continue;
        doc.setFontSize(12); doc.setTextColor(0);
        doc.text(`${grp.technique} — ${label}`, 40, startY);
        autoTable(doc, {
          startY: startY + 6,
          head: [['Item', 'Qty', 'Unit', label === 'Drugs' ? 'Drug type' : 'Category', label === 'Drugs' ? 'Dosage' : 'Size', 'Route', 'Notes']],
          body,
          styles: { fontSize: 8, cellPadding: 3, overflow: 'linebreak' },
          theme: 'grid',
          headStyles: { fillColor: [255, 255, 255], textColor: [0, 0, 0], lineColor: [120, 120, 120], lineWidth: 0.1, fontStyle: 'bold' },
          margin: { left: 40, right: 40 },
        });
        startY = (doc as any).lastAutoTable.finalY + 24;
        if (startY > 520) { doc.addPage(); startY = 40; }
      }
    }
    doc.save(`anaesthesia-packs-${new Date().toISOString().slice(0, 10)}.pdf`);
  };

  // Optimistic local edit; PATCH on blur.
  const setField = (packId: string, itemId: string, field: keyof PackItem, value: string | number) => {
    setPacks((prev) => prev.map((p) => p.id !== packId ? p : {
      ...p,
      items: p.items.map((it) => it.id === itemId ? { ...it, [field]: value } : it),
    }));
  };

  const saveField = async (item: PackItem, field: keyof PackItem) => {
    if (!canEdit) return;
    setSavingId(item.id);
    try {
      const res = await fetch('/api/anaesthesia-packs', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: item.id, [field]: (item as any)[field] }),
      });
      if (!res.ok) { const b = await res.json().catch(() => ({})); throw new Error(b?.error ?? 'Save failed'); }
    } catch (e: any) {
      setError(e?.message ?? 'Could not save.');
      await loadPacks();
    } finally {
      setSavingId(null);
    }
  };

  const removeItem = async (item: PackItem) => {
    if (!canEdit) return;
    if (!confirm(`Remove “${item.name}” from the pack?`)) return;
    setSavingId(item.id);
    try {
      const res = await fetch(`/api/anaesthesia-packs?id=${encodeURIComponent(item.id)}`, { method: 'DELETE' });
      if (!res.ok) { const b = await res.json().catch(() => ({})); throw new Error(b?.error ?? 'Delete failed'); }
      setPacks((prev) => prev.map((p) => p.id !== item.packId ? p : { ...p, items: p.items.filter((i) => i.id !== item.id) }));
    } catch (e: any) {
      setError(e?.message ?? 'Could not remove it.');
    } finally {
      setSavingId(null);
    }
  };

  const addItem = async (pack: Pack) => {
    const name = (newItem[pack.id] ?? '').trim();
    if (!name || !canEdit) return;
    setSavingId(pack.id);
    try {
      const res = await fetch('/api/anaesthesia-packs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packId: pack.id, name }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error ?? 'Could not add it.');
      setPacks((prev) => prev.map((p) => p.id !== pack.id ? p : { ...p, items: [...p.items, body.item] }));
      setNewItem((n) => ({ ...n, [pack.id]: '' }));
    } catch (e: any) {
      setError(e?.message ?? 'Could not add it.');
    } finally {
      setSavingId(null);
    }
  };

  const toggleChief = async (s: Staff) => {
    const designated = !s.anaesthesiaChiefResident;
    setStaff((prev) => prev.map((x) => x.id === s.id ? { ...x, anaesthesiaChiefResident: designated } : x));
    try {
      const res = await fetch('/api/anaesthesia/chief-residents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: s.id, designated }),
      });
      if (!res.ok) throw new Error();
    } catch {
      // put it back and say so
      setStaff((prev) => prev.map((x) => x.id === s.id ? { ...x, anaesthesiaChiefResident: !designated } : x));
      setError('Could not change that designation.');
    }
  };

  const cell = 'border border-gray-200 px-2 py-1 text-sm';
  const input = (extra = '') => `w-full bg-transparent px-1 py-0.5 text-sm focus:bg-blue-50 focus:outline-none rounded ${extra}`;

  const renderPack = (pack: Pack) => (
    <div key={pack.id} className="mb-3 rounded-lg border border-gray-200 bg-white">
      <div className="flex items-center justify-between gap-2 border-b border-gray-100 bg-gray-50 px-3 py-1.5">
        <span className="flex items-center gap-1.5 text-sm font-semibold text-gray-800">
          {pack.kind === 'PHARMACY' ? <Pill className="h-4 w-4 text-indigo-600" /> : <Package className="h-4 w-4 text-blue-600" />}
          {pack.name}
        </span>
        {!pack.isActive && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">inactive</span>}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <thead>
            <tr className="bg-gray-50 text-left text-[11px] uppercase text-gray-500">
              <th className={cell}>Item</th>
              <th className={`${cell} w-14`}>Qty</th>
              <th className={`${cell} w-20`}>Unit</th>
              <th className={cell}>{pack.kind === 'PHARMACY' ? 'Dosage' : 'Size'}</th>
              {pack.kind === 'PHARMACY' && <th className={`${cell} w-20`}>Route</th>}
              <th className={cell}>Notes</th>
              {canEdit && <th className={`${cell} w-10`}></th>}
            </tr>
          </thead>
          <tbody>
            {pack.items.length === 0 && (
              <tr><td className="px-2 py-2 text-sm text-gray-400" colSpan={7}>No items yet.</td></tr>
            )}
            {pack.items.map((it) => (
              <tr key={it.id} className={savingId === it.id ? 'bg-blue-50/40' : ''}>
                <td className={cell}>
                  <input disabled={!canEdit} className={input('font-medium')} value={it.name}
                    onChange={(e) => setField(pack.id, it.id, 'name', e.target.value)}
                    onBlur={() => saveField(it, 'name')} />
                </td>
                <td className={cell}>
                  <input disabled={!canEdit} type="number" min={1} className={input()} value={it.quantity}
                    onChange={(e) => setField(pack.id, it.id, 'quantity', Number(e.target.value) || 1)}
                    onBlur={() => saveField(it, 'quantity')} />
                </td>
                <td className={cell}>
                  <input disabled={!canEdit} className={input()} value={it.unit}
                    onChange={(e) => setField(pack.id, it.id, 'unit', e.target.value)}
                    onBlur={() => saveField(it, 'unit')} />
                </td>
                <td className={cell}>
                  <input disabled={!canEdit} className={input()}
                    value={(pack.kind === 'PHARMACY' ? it.dosage : it.size) ?? ''}
                    onChange={(e) => setField(pack.id, it.id, pack.kind === 'PHARMACY' ? 'dosage' : 'size', e.target.value)}
                    onBlur={() => saveField(it, pack.kind === 'PHARMACY' ? 'dosage' : 'size')} />
                </td>
                {pack.kind === 'PHARMACY' && (
                  <td className={cell}>
                    <input disabled={!canEdit} className={input()} value={it.route ?? ''}
                      onChange={(e) => setField(pack.id, it.id, 'route', e.target.value)}
                      onBlur={() => saveField(it, 'route')} />
                  </td>
                )}
                <td className={cell}>
                  <input disabled={!canEdit} className={input('text-gray-600')} value={it.notes ?? ''}
                    onChange={(e) => setField(pack.id, it.id, 'notes', e.target.value)}
                    onBlur={() => saveField(it, 'notes')} />
                </td>
                {canEdit && (
                  <td className={`${cell} text-center`}>
                    <button onClick={() => removeItem(it)} title="Remove" className="text-gray-400 hover:text-red-600">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {canEdit && (
        <div className="flex items-center gap-2 border-t border-gray-100 px-3 py-2">
          <input
            value={newItem[pack.id] ?? ''}
            onChange={(e) => setNewItem((n) => ({ ...n, [pack.id]: e.target.value }))}
            onKeyDown={(e) => { if (e.key === 'Enter') void addItem(pack); }}
            placeholder={pack.kind === 'PHARMACY' ? 'Add a drug…' : 'Add a consumable…'}
            className="flex-1 rounded border border-gray-300 px-2 py-1 text-sm"
          />
          <button
            onClick={() => addItem(pack)}
            disabled={!(newItem[pack.id] ?? '').trim() || savingId === pack.id}
            className="inline-flex items-center gap-1 rounded bg-blue-600 px-3 py-1 text-sm font-medium text-white hover:bg-blue-700 disabled:bg-gray-400"
          >
            <Plus className="h-4 w-4" /> Add
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-3 sm:p-6">
      <div className="w-full max-w-5xl rounded-xl bg-white shadow-xl">
        <div className="flex items-center justify-between gap-2 border-b border-gray-200 px-4 py-3">
          <div>
            <h2 className="text-lg font-bold text-gray-900">Housekeeping — Anaesthesia Packs</h2>
            <p className="text-xs text-gray-600">
              The drugs and consumables each technique is prescribed from.
              {canEdit ? ' You may edit them.' : ' Read-only — a chief resident, the head of anaesthesia or an admin may edit.'}
            </p>
          </div>
          <button onClick={onClose} className="rounded p-1 text-gray-500 hover:bg-gray-100" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 px-4 py-2">
          <button onClick={downloadCsv} disabled={!allRows.length}
            className="inline-flex items-center gap-1 rounded border border-gray-300 bg-white px-3 py-1.5 text-sm hover:bg-gray-50 disabled:opacity-50">
            <Download className="h-4 w-4" /> Download CSV
          </button>
          <button onClick={() => void downloadPdf()} disabled={!allRows.length}
            className="inline-flex items-center gap-1 rounded border border-gray-300 bg-white px-3 py-1.5 text-sm hover:bg-gray-50 disabled:opacity-50">
            <FileText className="h-4 w-4" /> Download PDF
          </button>
          <span className="ml-auto text-xs text-gray-500">{allRows.length} item{allRows.length === 1 ? '' : 's'} across all techniques</span>
        </div>

        {error && (
          <div className="flex items-center gap-2 border-b border-red-100 bg-red-50 px-4 py-2 text-sm text-red-700">
            <AlertCircle className="h-4 w-4" /> {error}
          </div>
        )}

        <div className="max-h-[70vh] overflow-y-auto px-4 py-3">
          {loading ? (
            <div className="py-10 text-center text-gray-500"><Loader2 className="mx-auto mb-2 h-6 w-6 animate-spin" /> Loading the packs…</div>
          ) : byTechnique.length === 0 ? (
            <div className="py-10 text-center text-gray-500">No anaesthesia packs are seeded yet.</div>
          ) : (
            byTechnique.map((grp) => (
              <section key={grp.technique} className="mb-6">
                <h3 className="mb-2 text-base font-bold text-gray-900">{grp.technique}</h3>
                {grp.drugs.length > 0 && (
                  <div className="mb-2">
                    <p className="mb-1 text-xs font-semibold uppercase text-indigo-700">Drugs → Theatre Pharmacy</p>
                    {grp.drugs.map(renderPack)}
                  </div>
                )}
                {grp.consumables.length > 0 && (
                  <div>
                    <p className="mb-1 text-xs font-semibold uppercase text-blue-700">Consumables → Pack providers</p>
                    {grp.consumables.map(renderPack)}
                  </div>
                )}
              </section>
            ))
          )}

          {/* Chief-resident designation — only the owner/head sees this. */}
          {canAssign && (
            <section className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50/40 p-3">
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-emerald-900">
                <ShieldCheck className="h-4 w-4" /> Chief Resident (Anaesthesia)
              </h3>
              <p className="mt-0.5 text-xs text-emerald-800">
                A chief resident may edit these packs. Tick who holds the post; untick when it passes on.
              </p>
              <div className="mt-2 space-y-1">
                {staff.length === 0 && <p className="text-xs text-gray-500">No anaesthesia staff on file.</p>}
                {staff.map((s) => (
                  <label key={s.id} className="flex items-center gap-2 rounded border border-gray-200 bg-white px-2 py-1.5 text-sm">
                    <input type="checkbox" checked={s.anaesthesiaChiefResident} onChange={() => toggleChief(s)} />
                    <span className="font-medium text-gray-900">{s.fullName}</span>
                    <span className="text-xs text-gray-500">{s.role.replace(/_/g, ' ')}</span>
                    {s.anaesthesiaChiefResident && (
                      <span className="ml-auto rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">Chief resident</span>
                    )}
                  </label>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
