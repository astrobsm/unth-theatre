'use client';

// Dashboard-scoped error boundary. A thrown render error in any dashboard page
// is caught here and shown as a calm, actionable screen inside the dashboard
// chrome (the sidebar and root layout survive), instead of Next.js's bare
// "Application error" line. See src/components/errors/FriendlyError.tsx.

import FriendlyError from '@/components/errors/FriendlyError';

export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <FriendlyError error={error} reset={reset} />;
}
