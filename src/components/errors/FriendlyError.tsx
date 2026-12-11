'use client';

// ============================================================
// FriendlyError — the screen a user sees when something breaks
// ------------------------------------------------------------
// Next.js, left to itself, renders a bare line of text —
//   "Application error: a client-side exception has occurred
//    (see the browser console for more information)."
// — which tells a theatre nurse nothing except that something is wrong, and
// reads, in the middle of a case, like the system has died. This replaces it
// with a calm screen that says what happened and the one or two things the
// person can actually do about it.
//
// It distinguishes the single most common cause from everything else:
//
//   1. STALE VERSION. After a deploy, a tab still running the old build asks
//      for a code chunk whose hashed name no longer exists. The fix is simply
//      to reload onto the new build — so when the error looks like that, the
//      screen says "the app was updated" and the first button reloads. It also
//      tries the same cache-clear the background ChunkErrorReloader does, in
//      case the error surfaced through React rendering rather than window.error.
//
//   2. EVERYTHING ELSE. A calm "something went wrong on this screen", a
//      "Try again" that re-renders without a full reload, a reload, a way back
//      to the dashboard, and a short checklist (connection, sign in again),
//      plus a short reference code support can use to find the error.
// ============================================================

import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, RefreshCw, RotateCcw, Home, Wifi, LogIn, Copy, Check,
} from 'lucide-react';

export interface FriendlyErrorProps {
  /** The error React handed the boundary. */
  error: (Error & { digest?: string }) | undefined;
  /** Re-render the failed segment without a full page reload (from error.tsx). */
  reset?: () => void;
  /** Keep the "Back to dashboard" link, or hide it (e.g. the global boundary). */
  showDashboardLink?: boolean;
  /** Inline styles instead of Tailwind — for the global boundary, which renders
   *  outside the app's stylesheet. */
  bare?: boolean;
}

function looksLikeStaleBuild(error?: Error | null): boolean {
  if (!error) return false;
  const hay = `${error.name ?? ''} ${error.message ?? ''}`;
  return (
    /ChunkLoadError/i.test(hay) ||
    /Loading chunk\s+[\w-]+\s+failed/i.test(hay) ||
    /Loading CSS chunk/i.test(hay) ||
    /Failed to fetch dynamically imported module/i.test(hay) ||
    /error loading dynamically imported module/i.test(hay) ||
    /Importing a module script failed/i.test(hay)
  );
}

async function hardReload() {
  // Drop the stale app-shell / chunk caches (keep offline API data) so the
  // reload fetches the fresh build, mirroring ChunkErrorReloader.
  try {
    if (typeof window !== 'undefined' && 'caches' in window) {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((k) => /orm-(static|pages|rsc)-/i.test(k)).map((k) => caches.delete(k)),
      );
    }
  } catch { /* ignore */ }
  try { window.location.reload(); } catch { /* ignore */ }
}

export default function FriendlyError({
  error, reset, showDashboardLink = true, bare = false,
}: FriendlyErrorProps) {
  const stale = useMemo(() => looksLikeStaleBuild(error), [error]);
  const [online, setOnline] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    // Record it for the console and for anyone reading logs; never throw here.
    try {
      // eslint-disable-next-line no-console
      console.error('[FriendlyError]', error?.name, error?.message, error?.digest);
    } catch { /* ignore */ }
    try { setOnline(navigator.onLine !== false); } catch { /* ignore */ }
  }, [error]);

  const ref = error?.digest || (error?.message ? error.message.slice(0, 80) : 'unknown');

  const copyRef = async () => {
    try {
      await navigator.clipboard.writeText(ref);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* ignore */ }
  };

  // ---- global boundary: no app stylesheet, so inline styles only ----------
  if (bare) {
    return (
      <div style={{
        minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: '24px', fontFamily: 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif',
        background: '#f8fafc', color: '#0f172a',
      }}>
        <div style={{
          maxWidth: 460, width: '100%', background: '#fff', border: '1px solid #e2e8f0',
          borderRadius: 16, padding: 28, boxShadow: '0 1px 3px rgba(0,0,0,0.06)', textAlign: 'center',
        }}>
          <div style={{
            width: 48, height: 48, borderRadius: 999, background: '#fef3c7', color: '#b45309',
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center', marginBottom: 16,
          }}>
            <AlertTriangle size={24} />
          </div>
          <h1 style={{ fontSize: 18, fontWeight: 700, margin: '0 0 8px' }}>
            {stale ? 'The app was updated' : 'This screen ran into a problem'}
          </h1>
          <p style={{ fontSize: 14, color: '#475569', margin: '0 0 20px', lineHeight: 1.5 }}>
            {stale
              ? 'A new version was released while this page was open. Reload to continue — your work in progress is kept where the system saves it automatically.'
              : 'Nothing you did caused this. Reload the page to continue. If it keeps happening, note the reference below and tell the theatre IT desk.'}
          </p>
          <button
            onClick={() => void hardReload()}
            style={{
              width: '100%', background: '#1e40af', color: '#fff', border: 0, borderRadius: 10,
              padding: '12px 16px', fontSize: 15, fontWeight: 600, cursor: 'pointer',
            }}
          >
            Reload the page
          </button>
          <p style={{ fontSize: 12, color: '#94a3b8', marginTop: 16, wordBreak: 'break-word' }}>
            Reference: {ref}
          </p>
        </div>
      </div>
    );
  }

  // ---- route / dashboard boundary: Tailwind available ---------------------
  return (
    <div className="min-h-[70vh] flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-white border border-gray-200 rounded-2xl shadow-sm p-7 text-center">
        <div className={`mx-auto w-12 h-12 rounded-full flex items-center justify-center mb-4 ${
          stale ? 'bg-blue-50 text-blue-700' : 'bg-amber-50 text-amber-700'
        }`}>
          {stale ? <RefreshCw className="w-6 h-6" /> : <AlertTriangle className="w-6 h-6" />}
        </div>

        <h1 className="text-lg font-bold text-gray-900 mb-2">
          {stale ? 'The app was updated' : 'This screen ran into a problem'}
        </h1>

        <p className="text-sm text-gray-600 mb-5 leading-relaxed">
          {stale
            ? 'A new version was released while this page was open. Reload to continue — anything the system saves automatically is kept.'
            : 'Nothing you did caused this, and your saved data is safe. Try the steps below.'}
        </p>

        {!online && (
          <div className="flex items-center gap-2 justify-center text-sm text-amber-700 bg-amber-50 rounded-lg px-3 py-2 mb-4">
            <Wifi className="w-4 h-4" />
            You appear to be offline. Reconnect, then try again.
          </div>
        )}

        <div className="space-y-2">
          {stale ? (
            <button
              onClick={() => void hardReload()}
              className="w-full inline-flex items-center justify-center gap-2 bg-blue-600 text-white font-semibold rounded-lg px-4 py-2.5 hover:bg-blue-700 transition"
            >
              <RefreshCw className="w-4 h-4" /> Reload to the new version
            </button>
          ) : (
            <>
              {reset && (
                <button
                  onClick={() => reset()}
                  className="w-full inline-flex items-center justify-center gap-2 bg-blue-600 text-white font-semibold rounded-lg px-4 py-2.5 hover:bg-blue-700 transition"
                >
                  <RotateCcw className="w-4 h-4" /> Try again
                </button>
              )}
              <button
                onClick={() => void hardReload()}
                className="w-full inline-flex items-center justify-center gap-2 border border-gray-300 text-gray-700 font-medium rounded-lg px-4 py-2.5 hover:bg-gray-50 transition"
              >
                <RefreshCw className="w-4 h-4" /> Reload the page
              </button>
            </>
          )}

          {showDashboardLink && (
            <a
              href="/dashboard"
              className="w-full inline-flex items-center justify-center gap-2 border border-gray-300 text-gray-700 font-medium rounded-lg px-4 py-2.5 hover:bg-gray-50 transition"
            >
              <Home className="w-4 h-4" /> Back to the dashboard
            </a>
          )}
        </div>

        {!stale && (
          <div className="mt-5 text-left bg-gray-50 rounded-lg p-3">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1.5">If it keeps happening</p>
            <ul className="text-sm text-gray-600 space-y-1.5">
              <li className="flex gap-2"><Wifi className="w-4 h-4 text-gray-400 shrink-0 mt-0.5" /> Check your internet, then reload.</li>
              <li className="flex gap-2"><LogIn className="w-4 h-4 text-gray-400 shrink-0 mt-0.5" /> <span>Signed out for a while? <a href="/auth/login" className="text-blue-600 underline">Sign in again</a>.</span></li>
              <li className="flex gap-2"><AlertTriangle className="w-4 h-4 text-gray-400 shrink-0 mt-0.5" /> Still stuck? Send the reference below to the theatre IT desk.</li>
            </ul>
          </div>
        )}

        <button
          onClick={() => void copyRef()}
          className="mt-4 inline-flex items-center gap-1.5 text-xs text-gray-400 hover:text-gray-600"
          title="Copy the reference for support"
        >
          {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
          Reference: <span className="font-mono break-all">{ref}</span>
        </button>
      </div>
    </div>
  );
}
