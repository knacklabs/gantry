import { Check, Moon, Sun } from 'lucide-react';
import type { ReactNode } from 'react';

import { knacklabsMark } from '../../../assets/onboarding';
import { Button } from '../../../ui/primitives/button';
import { usePreferences } from '../../preferences/preferences-provider';

const steps = [
  {
    title: 'Create Employee',
    description: 'Pick the model your employee thinks with.',
  },
  {
    title: 'Connect Workspace',
    description: 'Connect Slack so your team can reach it.',
  },
  {
    title: 'Assign Work',
    description: 'Choose its channels and approver.',
  },
  {
    title: 'Say Hello',
    description: 'Send a message and see a real reply.',
  },
];

export type OnboardingStep = 1 | 2 | 3 | 4;

export function OnboardingShell({
  children,
  step,
  reached,
  onStepChange,
}: {
  children: ReactNode;
  step: OnboardingStep;
  reached: OnboardingStep;
  onStepChange?: (step: OnboardingStep) => void;
}) {
  const { effectiveTheme, setTheme } = usePreferences();
  const nextTheme = effectiveTheme === 'dark' ? 'light' : 'dark';
  return (
    <div className="onboarding-shell">
      <a className="onboarding-skip" href="#onboarding-content">
        Skip to content
      </a>
      <header className="onboarding-header">
        <div className="onboarding-brand" aria-label="Gantry">
          <span className="onboarding-brand-mark" aria-hidden="true" />
          <span>Gantry</span>
        </div>
        <span className="onboarding-header-divider" aria-hidden="true" />
        <Button
          variant="outline"
          size="icon"
          className="onboarding-theme"
          aria-label={`Switch to ${nextTheme} theme`}
          onClick={() => setTheme(nextTheme)}
        >
          <span className="onboarding-theme-track" data-theme={effectiveTheme}>
            <span className="onboarding-theme-thumb">
              {effectiveTheme === 'dark' ? (
                <Moon aria-hidden="true" />
              ) : (
                <Sun aria-hidden="true" />
              )}
            </span>
          </span>
        </Button>
      </header>
      <div className="onboarding-body">
        <aside className="onboarding-rail" aria-label="Setup progress">
          <div className="onboarding-progress-mark" aria-hidden="true">
            {Array.from({ length: 9 }, (_, index) => {
              const markStep = [2, 4, 6, 8].indexOf(index) + 1;
              return (
                <span
                  key={index}
                  data-state={
                    !markStep
                      ? 'empty'
                      : markStep === step
                        ? 'current'
                        : markStep < reached
                          ? 'complete'
                          : 'pending'
                  }
                />
              );
            })}
          </div>
          <nav aria-label="Onboarding steps">
            <ol className="onboarding-steps">
              {steps.map((item, index) => {
                const number = (index + 1) as OnboardingStep;
                return (
                  <li key={item.title} data-complete={number < reached}>
                    <Button
                      variant="ghost"
                      className="onboarding-step"
                      aria-current={number === step ? 'step' : undefined}
                      disabled={
                        !onStepChange || number === step || number > reached
                      }
                      onClick={() => onStepChange?.(number)}
                    >
                      <span className="onboarding-step-number">
                        {number < reached ? (
                          <Check aria-hidden="true" />
                        ) : (
                          number
                        )}
                      </span>
                      <span className="onboarding-step-copy">
                        <span>{item.title}</span>
                        <span>{item.description}</span>
                      </span>
                    </Button>
                  </li>
                );
              })}
            </ol>
          </nav>
          <footer className="onboarding-footer">
            <a href="https://www.knacklabs.ai" target="_blank" rel="noreferrer">
              <img src={knacklabsMark} width={20} height={20} alt="" />
              KnackLabs
            </a>
          </footer>
        </aside>
        <main
          id="onboarding-content"
          className="onboarding-content"
          tabIndex={-1}
        >
          {children}
        </main>
      </div>
    </div>
  );
}
