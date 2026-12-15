import { useEffect } from 'react';

import {
  browserCsrfHeader,
  type BrowserAuthenticationMode,
} from './browser-auth';

export function useLocalSessionRenewal(
  mode: BrowserAuthenticationMode | undefined,
) {
  useEffect(() => {
    if (mode !== 'local') return;

    let lastAttempt = 0;
    function renew() {
      lastAttempt = Date.now();
      // Only an explicit change should prompt the user to sign in again.
      void fetch('/ui/api/auth/session/renew', {
        method: 'POST',
        credentials: 'same-origin',
        headers: browserCsrfHeader(),
      }).catch(() => {});
    }
    function onActivity() {
      if (Date.now() - lastAttempt >= 60_000) renew();
    }
    function onVisibilityChange() {
      if (document.visibilityState === 'visible') renew();
    }

    renew();
    const timer = window.setInterval(renew, 4 * 60_000);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pointerdown', onActivity);
    window.addEventListener('keydown', onActivity);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pointerdown', onActivity);
      window.removeEventListener('keydown', onActivity);
    };
  }, [mode]);
}
