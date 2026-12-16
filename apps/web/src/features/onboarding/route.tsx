import { useQuery } from '@tanstack/react-query';
import { createRoute, redirect } from '@tanstack/react-router';
import { useEffect, useReducer, useState } from 'react';

import { rootRoute } from '../../app/root-route';
import { Button } from '../../ui/primitives/button';
import { onboardingApi, OnboardingApiError } from './api';
import { useOnboardingError } from './errors';
import { OnboardingShell, type OnboardingStep } from './shell/onboarding-shell';
import { onboardingControllerReducer, type OnboardingStage } from './state';
import { onboardingScreens } from './steps/registry';
import {
  readIdentityDraft,
  saveIdentityDraft,
  type EmployeeIdentity,
} from './splash/identity';

export const onboardingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'onboarding',
  beforeLoad: ({ context }) => {
    if (context.session?.principal.role !== 'administrator')
      throw redirect({ to: '/auth/no-access' });
  },
  component: OnboardingRoute,
});

function OnboardingRoute() {
  const [identity, setIdentity] = useState(readIdentityDraft);
  const [editingIdentity, setEditingIdentity] = useState(false);
  const [stepsLocked, setStepsLocked] = useState(false);
  const [controller, dispatch] = useReducer(onboardingControllerReducer, null);
  const status = useQuery({
    queryKey: ['onboarding', 'status', 'controller'],
    queryFn: async ({ signal }) => {
      const data = await onboardingApi.status({ signal });
      signal.throwIfAborted();
      // Apply the new navigation limit before a save or resume can navigate.
      dispatch({ type: 'loaded', status: data });
      if (data.setup) saveIdentityDraft(null);
      return data;
    },
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    retry: false,
  });
  const loadError = status.isError
    ? status.error instanceof OnboardingApiError
      ? status.error.message
      : 'Your setup could not load. Retry to resume your saved progress.'
    : null;
  useOnboardingError('status', loadError);
  useEffect(() => {
    document.title = 'Set up your first employee · Gantry';
  }, []);

  const refresh = async () => {
    const result = await status.refetch({ throwOnError: true });
    return result.data!;
  };
  const navigate = (step: OnboardingStage) => {
    if (step === 'identity') setEditingIdentity(true);
    else {
      setEditingIdentity(false);
      dispatch({ type: 'navigate', step });
    }
  };
  const onIdentity = (value: EmployeeIdentity) => {
    saveIdentityDraft(value);
    setIdentity(value);
    setEditingIdentity(false);
  };

  if (status.isError) {
    return (
      <main
        className="mx-auto max-w-xl px-6 py-16"
        aria-labelledby="onboarding-error"
      >
        {/* forge-ui-ignore bold-text: DESIGN.md uses bold page titles throughout onboarding. */}
        <h1 id="onboarding-error" className="text-2xl font-semibold">
          Setup could not load
        </h1>
        <p role="alert" className="my-4 text-muted-foreground">
          {loadError}
        </p>
        <Button
          disabled={status.isFetching}
          onClick={() => void status.refetch()}
        >
          {status.isFetching ? 'Retrying…' : 'Retry'}
        </Button>
      </main>
    );
  }
  if (!controller || status.isPending)
    return (
      <main className="p-8" role="status" aria-live="polite">
        Loading your saved setup…
      </main>
    );

  const step =
    controller.step === 'identity' && identity && !editingIdentity
      ? 'model'
      : controller.step;
  const screen = onboardingScreens[step];
  const Screen = screen.component;
  const content = Screen ? (
    <Screen
      status={controller.status}
      navigate={navigate}
      refresh={refresh}
      identity={identity}
      onIdentity={onIdentity}
      setStepsLocked={setStepsLocked}
    />
  ) : (
    <div className="mx-auto max-w-xl py-12">
      {/* forge-ui-ignore bold-text: DESIGN.md uses bold page titles throughout onboarding. */}
      <h1 className="text-3xl font-semibold">{screen.title}</h1>
      <p className="my-4 text-muted-foreground">
        This setup screen is not available yet. Retry after Gantry has been
        updated.
      </p>
      <Button
        disabled={status.isFetching}
        onClick={() => {
          navigate(controller.status.step);
          void status.refetch();
        }}
      >
        {status.isFetching ? 'Loading…' : 'Reload saved progress'}
      </Button>
    </div>
  );

  return screen.railStep ? (
    <OnboardingShell
      step={screen.railStep}
      reached={onboardingScreens[controller.status.step].railStep ?? 1}
      onStepChange={
        stepsLocked
          ? undefined
          : (step: OnboardingStep) =>
              navigate(
                (['model', 'workspace', 'assignment', 'verification'] as const)[
                  step - 1
                ],
              )
      }
    >
      {content}
    </OnboardingShell>
  ) : (
    <main>{content}</main>
  );
}
