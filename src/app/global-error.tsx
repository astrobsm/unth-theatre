'use client';

// Global error boundary — the last line of defence. It catches errors thrown
// in the ROOT layout itself, where the ordinary app/error.tsx cannot help
// because the layout (and its stylesheet) never mounted. It therefore renders
// its own <html>/<body> and uses inline styles (bare), not Tailwind.
//
// Without this, an error at the very top of the tree falls through to Next.js's
// bare "Application error: a client-side exception has occurred" message.

import FriendlyError from '@/components/errors/FriendlyError';

export default function GlobalError({
  error,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body>
        <FriendlyError error={error} bare showDashboardLink={false} />
      </body>
    </html>
  );
}
