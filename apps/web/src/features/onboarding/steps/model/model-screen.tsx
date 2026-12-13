import { ArrowRight, Check, Cpu, LockKeyhole } from 'lucide-react';

import { SelectField } from '../../../../ui/compositions/select-field';
import { TextField } from '../../../../ui/compositions/text-field';
import { Button } from '../../../../ui/primitives/button';
import { Field, FieldLabel, FieldError } from '../../../../ui/primitives/field';
import { Textarea } from '../../../../ui/primitives/textarea';
import type { OnboardingScreenProps } from '../registry';
import { useModelSetup } from './use-model-setup';
import './model.css';

const harnesses = [
  { value: 'auto', label: 'Automatic' },
  { value: 'anthropic_sdk', label: 'Anthropic SDK' },
  { value: 'deepagents', label: 'Deep Agents' },
] as const;
export function ModelScreen(props: OnboardingScreenProps) {
  const { status, navigate } = props;
  const {
    catalog,
    saved,
    providerId,
    setProviderId,
    agentHarness,
    setHarness,
    credentials,
    setCredentials,
    aliases,
    modelAlias,
    setAlias,
    message,
    busy,
    register,
    handleSubmit,
    errors,
    provider,
    modeId,
    mode,
    employee,
    validated,
    invalidate,
    check,
    save,
    setAuthMode,
    resume,
  } = useModelSetup(props);

  return (
    <section className="model-step" aria-labelledby="model-step-title">
      <header className="model-step-heading">
        <h1 id="model-step-title">Create Employee</h1>
        <p>Choose the model your employee thinks with.</p>
        {status.setup && status.step !== 'model' && (
          <Button variant="ghost" onClick={() => void resume()}>
            Reload saved progress
          </Button>
        )}
      </header>
      {catalog.isPending ? (
        <p role="status">Loading model providers…</p>
      ) : catalog.isError ? (
        <div role="alert">
          <p>Model providers could not load. Retry to choose a model.</p>
          <Button onClick={() => void catalog.refetch()}>
            Retry model providers
          </Button>
        </div>
      ) : !provider ? (
        <p role="alert">
          No model providers are available. Ask your administrator to configure
          Model Access, then reload.
        </p>
      ) : !employee ? (
        <div>
          <p>Enter your employee’s details to continue.</p>
          <Button onClick={() => navigate('identity')}>
            Enter employee details
          </Button>
        </div>
      ) : (
        <form
          className="model-card"
          noValidate
          onSubmit={(event) => void handleSubmit(save)(event)}
        >
          <header className="model-card-summary">
            <span>
              {employee.name} · {employee.jobTitle}
            </span>
            {!status.setup && (
              <Button
                type="button"
                variant="outline"
                disabled={!!busy}
                onClick={() => navigate('identity')}
              >
                Edit details
              </Button>
            )}
          </header>
          <div className="model-card-band">
            <h2>Which model should it think with?</h2>
            <span className="model-status" data-validated={validated}>
              {validated ? (
                <Check aria-hidden="true" />
              ) : (
                <LockKeyhole aria-hidden="true" />
              )}
              {validated ? 'Configuration validated' : 'Needs validation'}
            </span>
          </div>
          <fieldset className="model-card-scroll" disabled={!!busy}>
            <Field>
              <FieldLabel htmlFor="employee-duties">
                What should it handle?
              </FieldLabel>
              <Textarea
                id="employee-duties"
                rows={3}
                readOnly={!!status.setup}
                maxLength={20000}
                aria-invalid={!!errors.rolePrompt}
                aria-describedby={
                  errors.rolePrompt ? 'duties-error' : undefined
                }
                placeholder="Write it like you would for a new hire — one line per thing it owns."
                {...register('rolePrompt')}
              />
              {errors.rolePrompt && (
                <FieldError id="duties-error">
                  {errors.rolePrompt.message}
                </FieldError>
              )}
            </Field>
            <fieldset className="model-providers">
              <legend>Model provider</legend>
              <div>
                {catalog.data?.providers.map((entry) => (
                  <Button
                    key={entry.id}
                    type="button"
                    variant="outline"
                    aria-pressed={providerId === entry.id}
                    disabled={!!status.setup && entry.id !== saved?.providerId}
                    onClick={() => {
                      if (entry.id === providerId) return;
                      setProviderId(entry.id);
                      setAuthMode('');
                      setCredentials({});
                      invalidate();
                    }}
                  >
                    <Cpu aria-hidden="true" />
                    {entry.label}
                  </Button>
                ))}
              </div>
            </fieldset>
            <SelectField
              label="Authentication method"
              value={modeId}
              disabled={!!status.setup}
              placeholder="Choose authentication method"
              options={provider.authModes.map((item) => ({
                value: item.id,
                label: item.label,
              }))}
              onValueChange={(value) => {
                setAuthMode(value);
                setCredentials({});
                invalidate();
              }}
            />
            <SelectField
              label="Agent harness"
              value={agentHarness}
              disabled={!!status.setup}
              options={harnesses}
              onValueChange={(value) => {
                setHarness(value);
                invalidate();
              }}
            />
            {mode?.fields.map((field) => (
              <TextField
                key={`${mode.id}-${field.name}`}
                id={`credential-${field.name}`}
                label={field.label}
                type={field.secret ? 'password' : 'text'}
                autoComplete="off"
                spellCheck={false}
                value={credentials[field.name] ?? ''}
                onChange={(event) => {
                  setCredentials({
                    ...credentials,
                    [field.name]: event.target.value,
                  });
                  invalidate();
                }}
                hint={
                  field.multiline
                    ? 'Paste the complete JSON credential.'
                    : undefined
                }
              />
            ))}
            <p className="model-help">
              Enter credentials to configure this provider, or leave the fields
              empty to check its saved configuration. Secrets are cleared after
              each check.
            </p>
            <Button
              type="button"
              variant="outline"
              onClick={() => void check()}
              disabled={!modeId}
            >
              {busy === 'check'
                ? 'Validating configuration'
                : 'Validate configuration'}
            </Button>
            {message && (
              <p role="alert" className="model-message">
                {message}
              </p>
            )}
            <SelectField
              label="Model"
              value={modelAlias}
              placeholder={
                validated
                  ? 'Choose a checked model'
                  : 'Validate configuration to unlock models'
              }
              disabled={!validated || !!status.setup}
              options={aliases.map((alias) => ({ value: alias, label: alias }))}
              onValueChange={(value) => {
                // The hidden form select emits an empty value when checked options mount.
                if (value) setAlias(value);
              }}
            />
            <p className="model-help">
              Validation checks the configuration. It does not claim the
              upstream service is reachable.
            </p>
          </fieldset>
          <footer className="model-card-footer">
            <Button
              type="submit"
              disabled={!!busy || !validated || !modelAlias}
            >
              {busy === 'save'
                ? 'Saving employee…'
                : status.setup
                  ? 'Continue to workspace'
                  : 'Create employee and continue'}
              <ArrowRight aria-hidden="true" />
            </Button>
          </footer>
        </form>
      )}
    </section>
  );
}
