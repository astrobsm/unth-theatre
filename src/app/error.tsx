'use client';

// Route-level error boundary for the whole app (anything under / that is not
// caught by a more specific boundary such as /dashboard). Replaces Next.js's
// bare "Application error: a client-side exception has occurred" with a calm,
// actionable screen. See src/components/errors/FriendlyError.tsx.

import FriendlyError from '@/components/errors/FriendlyError';

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <FriendlyError error={error} reset={reset} />;
}
