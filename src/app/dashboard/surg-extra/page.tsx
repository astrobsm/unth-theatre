'use client';

import { Scissors } from 'lucide-react';
import ExtraRequestForm from '@/components/extras/ExtraRequestForm';

export default function SurgExtraPage() {
  return (
    <div className="p-4 sm:p-6">
      <header className="max-w-4xl mx-auto mb-5">
        <div className="flex items-center gap-2">
          <Scissors className="h-5 w-5 text-blue-600" />
          <h1 className="text-lg font-semibold text-gray-900">Surg-extra</h1>
        </div>
        <p className="text-sm text-gray-500 mt-1">
          Request extra drugs, dressings or consumables during a procedure. Pick the case,
          tap a list, choose the items, and send — it reaches the pharmacy and the consumable
          pack providers, attributed to you.
        </p>
      </header>
      <ExtraRequestForm variant="surg" />
    </div>
  );
}
