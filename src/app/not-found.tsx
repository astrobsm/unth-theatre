// Friendly 404. Shown when a link points at a page that no longer exists —
// another place a user could otherwise meet a bare, worrying screen.

import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="min-h-[70vh] flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-white border border-gray-200 rounded-2xl shadow-sm p-7 text-center">
        <p className="text-4xl font-bold text-gray-300 mb-2">404</p>
        <h1 className="text-lg font-bold text-gray-900 mb-2">This page could not be found</h1>
        <p className="text-sm text-gray-600 mb-5 leading-relaxed">
          The link may be out of date, or the page may have been moved. Nothing is broken —
          head back to the dashboard and carry on.
        </p>
        <Link
          href="/dashboard"
          className="inline-flex items-center justify-center gap-2 bg-blue-600 text-white font-semibold rounded-lg px-5 py-2.5 hover:bg-blue-700 transition"
        >
          Back to the dashboard
        </Link>
      </div>
    </div>
  );
}
