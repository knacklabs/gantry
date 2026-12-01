import type { ReactNode } from 'react';

import '../onboarding.css';

export function OnboardingLayout({ children }: { children: ReactNode }) {
  return (
    <section className="onboarding" aria-label="Employee onboarding">
      {children}
    </section>
  );
}
