import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowRight } from 'lucide-react';
import { useForm } from 'react-hook-form';

import { knacklabsMark } from '../../../assets/onboarding';
import { TextField } from '../../../ui/compositions/text-field';
import { Button } from '../../../ui/primitives/button';
import type { OnboardingScreenProps } from '../steps/registry';
import { identitySchema, type EmployeeIdentity } from './identity';
import './splash.css';

const roles = [
  'HR assistant',
  'support desk',
  'research analyst',
  'ops watchdog',
  'note taker',
  'executive assistant',
  'HR assistant',
];

export function SplashScreen({ identity, onIdentity }: OnboardingScreenProps) {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<EmployeeIdentity>({
    resolver: zodResolver(identitySchema),
    defaultValues: identity ?? { name: '', jobTitle: '' },
  });
  return (
    <section className="onboarding-splash" aria-labelledby="splash-title">
      <div className="splash-content">
        <div className="splash-brand">
          <div className="splash-mark" aria-hidden="true">
            {Array.from({ length: 9 }, (_, index) => (
              <span key={index} data-lit={[2, 4, 6, 8].includes(index)} />
            ))}
          </div>
          <span>Gantry</span>
        </div>
        <h1 id="splash-title">Create your first AI employee</h1>
        <div className="splash-roles">
          <span>Your organisation’s new</span>
          <div className="splash-role-window" aria-hidden="true">
            <div className="splash-role-roll">
              {roles.map((role, index) => (
                <span key={index}>{role}</span>
              ))}
            </div>
          </div>
          <span className="sr-only">assistant</span>
        </div>
        <p>
          Hire one, tell it what it should handle, and it starts working where
          your team already talks.
        </p>
        <form
          className="splash-form"
          noValidate
          onSubmit={(event) => void handleSubmit(onIdentity)(event)}
        >
          <TextField
            id="employee-name"
            label="Employee name"
            autoComplete="off"
            maxLength={100}
            placeholder="Name your employee"
            error={errors.name?.message}
            {...register('name')}
          />
          <TextField
            id="employee-job-title"
            label="Job title"
            autoComplete="organization-title"
            maxLength={100}
            placeholder="e.g. Support specialist"
            error={errors.jobTitle?.message}
            {...register('jobTitle')}
          />
          <Button type="submit" className="splash-cta">
            Hire your first employee <ArrowRight aria-hidden="true" />
          </Button>
        </form>
      </div>
      <footer className="splash-footer">
        <a href="https://www.knacklabs.ai" target="_blank" rel="noreferrer">
          <span>Powered by</span>
          <img src={knacklabsMark} width={20} height={20} alt="" />
          KnackLabs
        </a>
      </footer>
    </section>
  );
}
