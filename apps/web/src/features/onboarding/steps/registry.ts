import type { ComponentType } from 'react';

import type { OnboardingStatusResponse } from '../api';
import type { OnboardingStage } from '../state';
import type { OnboardingStep } from '../shell/onboarding-shell';
import type { EmployeeIdentity } from '../splash/identity';
import { SplashScreen } from '../splash/splash-screen';
import { AssignmentStep } from './assignment/assignment-step';
import { ModelScreen } from './model/model-screen';
import { WorkspaceScreen } from './workspace/workspace-screen';
import { VerificationScreen } from './verification/verification-screen';

export type OnboardingScreenProps = {
  status: OnboardingStatusResponse;
  navigate: (step: OnboardingStage) => void;
  refresh: () => Promise<OnboardingStatusResponse>;
  identity: EmployeeIdentity | null;
  setStepsLocked: (locked: boolean) => void;
  onIdentity: (identity: EmployeeIdentity) => void;
};

type OnboardingScreen = {
  title: string;
  railStep: OnboardingStep | null;
  component?: ComponentType<OnboardingScreenProps>;
};

// Each screen task supplies its own component and reviewed pixel baselines here.
export const onboardingScreens: Record<OnboardingStage, OnboardingScreen> = {
  identity: {
    title: 'Create your first AI employee',
    railStep: null,
    component: SplashScreen,
  },
  model: { title: 'Create Employee', railStep: 1, component: ModelScreen },
  workspace: {
    title: 'Connect Workspace',
    railStep: 2,
    component: WorkspaceScreen,
  },
  assignment: { title: 'Assign Work', railStep: 3, component: AssignmentStep },
  verification: {
    title: 'Say Hello',
    railStep: 4,
    component: VerificationScreen,
  },
  complete: {
    title: 'Setup complete',
    railStep: 4,
    component: VerificationScreen,
  },
};
