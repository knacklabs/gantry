import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';

import { toast } from '../../../../ui/primitives/toast';
import { useOnboardingError } from '../../errors';
import { onboardingApi, OnboardingApiError } from '../../api';
import type { OnboardingScreenProps } from '../registry';

import {
  slackCredentialsSchema,
  type SlackCredentials,
} from '../../../channel-accounts/slack-setup/slack-tokens';

const credentialsSchema = slackCredentialsSchema({ allowSecretRefs: true });

export function revealWorkspaceError(element: HTMLElement | null) {
  element?.scrollIntoView({ block: 'nearest' });
}

function workspaceError(error: unknown) {
  if (!(error instanceof OnboardingApiError))
    return 'This request could not finish. Please retry.';
  if (error.status === 0 && !navigator.onLine)
    return 'You’re offline. Reconnect and try again.';
  return error.message;
}

export function useWorkspace({ status, refresh }: OnboardingScreenProps) {
  const form = useForm<SlackCredentials>({
    mode: 'onTouched',
    resolver: zodResolver(credentialsSchema),
    defaultValues: {
      appToken: '',
      botToken: '',
    },
  });
  const [failure, setFailure] = useState<{
    error: unknown;
    retry?: boolean;
  } | null>(null);
  const error = failure?.error;
  const retry = failure?.retry;
  const reauth =
    error instanceof OnboardingApiError &&
    error.code === 'REAUTHENTICATION_REQUIRED';
  useEffect(() => {
    if (!reauth) return;
    const onReturn = () => {
      if (document.visibilityState !== 'visible') return;
      setFailure((current) =>
        current === failure ? { error: null, retry } : current,
      );
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [failure, reauth, retry]);
  const [pending, setPending] = useState<'connect' | 'reload' | null>(null);
  const [editing, setEditing] = useState(false);
  const connectKey = useRef<string | null>(null);
  const busy = useRef(false);
  const dirty = form.formState.isDirty;
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const message = error == null ? null : workspaceError(error);
  useOnboardingError('workspace', message);
  const edit = () => {
    connectKey.current = null;
    setFailure(null);
  };
  const connect = form.handleSubmit(async (values) => {
    if (busy.current || !status.setup) return;
    busy.current = true;
    setPending('connect');
    setFailure(null);
    connectKey.current ??= crypto.randomUUID();
    try {
      await onboardingApi.connectWorkspace(
        { ...values, expectedVersion: status.setup.version },
        { idempotencyKey: connectKey.current },
      );
      // No raw credentials survive a successful save, even if reloading fails.
      form.reset();
      connectKey.current = null;
      await refresh();
      setEditing(false);
      toast.success(
        'Slack workspace connected. Continue to choose its channels.',
      );
    } catch (failure) {
      setFailure({ error: failure, retry: true });
    } finally {
      busy.current = false;
      setPending(null);
    }
  });
  const reload = async () => {
    if (busy.current) return;
    busy.current = true;
    setPending('reload');
    try {
      await refresh();
      form.reset();
      setEditing(false);
      connectKey.current = null;
      setFailure(null);
    } catch (failure) {
      setFailure({ error: failure });
    } finally {
      busy.current = false;
      setPending(null);
    }
  };
  return {
    form,
    dirty,
    editing,
    reconnect: () => setEditing(true),
    edit,
    error: message,
    pending,
    connect,
    reload,
    retryLast: connect,
    retryLabel: 'Retry connect',
    canContinue: Boolean(
      status.setup?.providerAccountId &&
      !pending &&
      !dirty &&
      (status.step === 'assignment' ||
        status.step === 'verification' ||
        status.step === 'complete'),
    ),
    reauth,
    canRetry: reauth || (error === null && !!retry),
  };
}
