import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';

import { toast } from '../../../../ui/primitives/toast';
import {
  onboardingApi,
  OnboardingApiError,
  type OnboardingModelRequest,
} from '../../api';
import { useOnboardingError } from '../../errors';
import type { OnboardingScreenProps } from '../registry';
const dutiesSchema = z.object({
  rolePrompt: z
    .string()
    .trim()
    .min(1, 'Describe what your employee should handle.')
    .max(20000, 'Use 20,000 characters or fewer.'),
});
const failureMessage =
  'Gantry could not validate this configuration. Check the credential and authentication method, then try again.';

export function useModelSetup({
  status,
  identity,
  navigate,
  refresh,
}: OnboardingScreenProps) {
  const catalog = useQuery({
    queryKey: ['onboarding', 'models'],
    queryFn: ({ signal }) => onboardingApi.models({ signal }),
    retry: false,
  });
  const saved = status.agent;
  const [providerId, setProviderId] = useState<
    OnboardingModelRequest['providerId']
  >((saved?.providerId as OnboardingModelRequest['providerId']) ?? 'anthropic');
  const [authMode, setAuthMode] = useState(saved?.authMode ?? '');
  const [agentHarness, setHarness] = useState<
    OnboardingModelRequest['agentHarness']
  >(saved?.agentHarness ?? 'auto');
  const [credentials, setCredentials] = useState<Record<string, string>>({});
  const [aliases, setAliases] = useState<string[]>([]);
  const [modelAlias, setAlias] = useState('');
  const [message, setMessage] = useState('');
  const catalogError = catalog.isError
    ? catalog.error instanceof OnboardingApiError
      ? catalog.error.message
      : 'Model providers could not load. Retry to choose a model.'
    : null;
  useOnboardingError('model', catalogError ?? message);
  const [busy, setBusy] = useState<'check' | 'save' | null>(null);
  const running = useRef(false);
  const saveRequest = useRef<{ payload: string; key: string } | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<{ rolePrompt: string }>({
    resolver: zodResolver(dutiesSchema),
    defaultValues: { rolePrompt: saved?.rolePrompt ?? '' },
  });
  const provider = catalog.data?.providers.find(
    (entry) => entry.id === providerId,
  );
  const modeId =
    authMode ||
    (provider?.authModes.length === 1 ? provider.authModes[0].id : '');
  const mode = provider?.authModes.find((entry) => entry.id === modeId);
  const employee = saved ?? identity;
  const validated = aliases.length > 0;

  const invalidate = () => {
    setAliases([]);
    setAlias('');
    setMessage('');
  };
  const reportError = (error: unknown) => {
    const text =
      error instanceof OnboardingApiError
        ? error.message
        : 'Setup could not save this request. Please try again.';
    setMessage(text);
  };
  const check = async () => {
    if (running.current) return;
    if (!modeId) {
      setMessage(
        'Choose an authentication method, then validate the configuration.',
      );
      return;
    }
    running.current = true;
    setBusy('check');
    invalidate();
    try {
      const payload = Object.fromEntries(
        Object.entries(credentials).filter(([, value]) => value.trim()),
      );
      const result = await onboardingApi.checkModel(
        {
          providerId,
          authMode: modeId,
          agentHarness,
          ...(saved ? { modelAlias: saved.modelAlias } : {}),
          ...(Object.keys(payload).length
            ? { credentialPayload: payload }
            : {}),
        },
        { idempotencyKey: crypto.randomUUID() },
      );
      // Typed credentials are never returned to the form, on success or failure.
      setCredentials({});
      if (result.status === 'pass') {
        setAliases(result.aliases);
        setAlias(saved?.modelAlias ?? '');
      } else
        setMessage(
          result.status === 'deployment-deferred'
            ? 'This deployment manages model credentials outside the browser. Ask its administrator to configure them, then try again.'
            : failureMessage,
        );
    } catch (error) {
      setCredentials({});
      reportError(error);
    } finally {
      running.current = false;
      setBusy(null);
    }
  };
  const resume = async () => {
    try {
      navigate((await refresh()).step);
    } catch (error) {
      reportError(error);
    }
  };
  const save = async ({ rolePrompt }: { rolePrompt: string }) => {
    if (running.current || !employee || !validated || !modelAlias) return;
    running.current = true;
    setBusy('save');
    setMessage('');
    try {
      if (!status.setup) {
        const choices = {
          name: employee.name,
          jobTitle: employee.jobTitle,
          rolePrompt,
          providerId,
          authMode: modeId,
          agentHarness,
          modelAlias,
        };
        const payload = JSON.stringify(choices);
        if (saveRequest.current?.payload !== payload)
          saveRequest.current = { payload, key: crypto.randomUUID() };
        await onboardingApi.setup(choices, {
          idempotencyKey: saveRequest.current.key,
        });
      }
      await refresh();
      navigate('workspace');
      toast.success('Employee configuration saved. Connect Slack to continue.');
    } catch (error) {
      reportError(error);
    } finally {
      running.current = false;
      setBusy(null);
    }
  };

  return {
    catalog,
    catalogError,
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
  };
}
