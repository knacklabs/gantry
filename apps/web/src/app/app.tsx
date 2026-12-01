import { QueryClientProvider } from '@tanstack/react-query';
import { CatchBoundary, RouterProvider } from '@tanstack/react-router';

import { PreferencesProvider } from '../features/preferences/preferences-provider';
import { queryClient } from '../lib/query/query-client';
import { TooltipProvider } from '../ui/primitives/tooltip';
import { ConnectionGateProvider } from '../ui/compositions/connection-gate';
import { router } from './router';
import { ErrorRecovery } from './error-recovery';

export function App() {
  return (
    <CatchBoundary getResetKey={() => 'app'} errorComponent={ErrorRecovery}>
      <TooltipProvider>
        <PreferencesProvider>
          <QueryClientProvider client={queryClient}>
            <ConnectionGateProvider>
              <RouterProvider router={router} />
            </ConnectionGateProvider>
          </QueryClientProvider>
        </PreferencesProvider>
      </TooltipProvider>
    </CatchBoundary>
  );
}
