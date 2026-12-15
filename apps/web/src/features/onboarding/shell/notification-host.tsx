import { Toaster } from '../../../ui/primitives/toast';
import { usePreferences } from '../../preferences/preferences-provider';

export function NotificationHost({ onboarding }: { onboarding: boolean }) {
  const { effectiveTheme } = usePreferences();
  return (
    <Toaster
      className={onboarding ? 'onboarding-notifications' : undefined}
      theme={effectiveTheme}
      position="bottom-right"
      closeButton
      toastOptions={{
        style: {
          background: 'var(--surface)',
          color: 'var(--text)',
          borderColor: 'var(--border-strong)',
        },
      }}
    />
  );
}
