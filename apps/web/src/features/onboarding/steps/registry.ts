import type { ComponentType } from 'react';

import type { OnboardingStatusResponse } from '../api';
import type { OnboardingStage } from '../state';
import type { OnboardingStep } from '../shell/onboarding-shell';
import { AssignmentStep } from './assignment/assignment-step';

export type OnboardingScreenProps = {
  status: OnboardingStatusResponse;
  navigate: (step: OnboardingStage) => void;
  refresh: () => Promise<void>;
};

type OnboardingScreen = {
  title: string;
  railStep: OnboardingStep | null;
  component?: ComponentType<OnboardingScreenProps>;
};

// Each screen task supplies its own component and reviewed pixel baselines here.
export const onboardingScreens: Record<OnboardingStage, OnboardingScreen> = {
  identity: { title: 'Create your first AI employee', railStep: null },
  model: { title: 'Create Employee', railStep: 1 },
  workspace: { title: 'Connect Workspace', railStep: 2 },
  assignment: { title: 'Assign Work', railStep: 3, component: AssignmentStep },
  verification: { title: 'Say Hello', railStep: 4 },
  complete: { title: 'Setup complete', railStep: 4 },
};
