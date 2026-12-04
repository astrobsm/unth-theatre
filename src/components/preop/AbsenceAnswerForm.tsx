'use client';

// ============================================================
// Answering "where is this patient?" on the case
// ------------------------------------------------------------
// Three buttons and one box. The three are the three in the WhatsApp message
// the surgical team is replying to -- generated from the same list, so nobody
// has to work out which button is option 2.
//
// WHY A FORM AND NOT A FREE TEXT BOX. The morning team has to act on this at
// seven in the morning with a list to start. "Admitted elsewhere", "not
// admitted" and "day case" lead to three different actions; a paragraph leads
// to somebody reading it and deciding. The box is there for the detail that
// makes the answer usable -- WHERE the patient is, WHEN they will be back --
// and never for the answer itself.
//
// IT REFUSES BEFORE THE ROUND TRIP, using the same function the server
// validates with. "The patient is elsewhere" with no "where" is not an answer:
// the anaesthetist still cannot find them.
// ============================================================

import { useState } from 'react';
import { Loader2, Send } from 'lucide-react';

import {
  ABSENCE_ANSWERS, absenceAnswerProblem, type AbsenceAnswerKey,
} from '@/lib/anaesthesia/absenceAnswer';

export default function AbsenceAnswerForm({
  surgeryId,
  day,
  onAnswered,
  className = '',
}: {
  surgeryId: string;
  /** The operating day, so the server writes against the right board. */
  day: string;
  /** Called with the server's sentence once it is recorded. */
  onAnswered: (message: string) => void;
  className?: string;
}) {
  const [choice, setChoice] = useState<AbsenceAnswerKey | null>(null);
  const [detail, setDetail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const option = ABSENCE_ANSWERS.find((o) => o.key === choice) ?? null;
  // Checked as the user types, with the function the route will apply.
  const problem = choice ? absenceAnswerProblem(choice, detail) : null;

  const submit = async () => {
    if (!choice || problem) {
      setError(problem ?? 'Choose one of the three answers.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/preop-reviews/watch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'absence-answer', surgeryId, day, answer: choice, detail }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error || 'Could not record that. Try again.');
        return;
      }
      onAnswered(String(data?.message || 'Recorded against the case.'));
    } catch {
      setError('Could not reach the server. Your answer has not been recorded.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`rounded-lg border border-gray-200 bg-white p-3 ${className}`}>
      <p className="text-sm font-semibold text-gray-900">
        Where is this patient?
      </p>
      <p className="mt-0.5 text-xs text-gray-600">
        One of these three is true and only your team knows which. The anaesthetist who
        went to the ward will be told your answer.
      </p>

      <div className="mt-2 space-y-1.5">
        {ABSENCE_ANSWERS.map((o) => (
          <label
            key={o.key}
            className={`flex cursor-pointer items-start gap-2 rounded-md border p-2 text-sm ${
              choice === o.key
                ? 'border-indigo-400 bg-indigo-50 text-indigo-900'
                : 'border-gray-200 text-gray-800 hover:bg-gray-50'
            }`}
          >
            <input
              type="radio"
              name={`absence-answer-${surgeryId}`}
              className="mt-0.5"
              checked={choice === o.key}
              onChange={() => { setChoice(o.key); setError(null); }}
            />
            <span>
              {o.label}
              {/* The consequence, said before the button is pressed rather
                  than after. "It is a day case" stops anybody being sent to
                  a ward again, which is not obvious from the words alone. */}
              <span className="mt-0.5 block text-xs font-normal text-gray-600">
                {o.whatHappensNext}
              </span>
            </span>
          </label>
        ))}
      </div>

      {option && (
        <div className="mt-2">
          <label className="block text-xs font-medium text-gray-700">
            {option.detailPrompt}
          </label>
          <textarea
            value={detail}
            onChange={(e) => { setDetail(e.target.value); setError(null); }}
            rows={2}
            maxLength={500}
            className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm"
            placeholder={option.key === 'ADMITTED_ELSEWHERE'
              ? 'e.g. in radiology for a chest film, back on the ward by 8pm'
              : ''}
          />
        </div>
      )}

      {(error || (choice && problem)) && (
        <p className="mt-2 text-sm text-red-700">{error ?? problem}</p>
      )}

      <div className="mt-2 flex justify-end">
        <button
          type="button"
          onClick={submit}
          disabled={busy || !choice || !!problem}
          className="inline-flex items-center gap-2 rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-gray-300"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          {busy ? 'Recording…' : 'Record this answer'}
        </button>
      </div>
    </div>
  );
}
