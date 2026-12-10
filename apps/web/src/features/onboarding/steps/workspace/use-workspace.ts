import { zodResolver } from '@hookform/resolvers/zod';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';

import { onboardingApi, OnboardingApiError } from '../../api';
import type { OnboardingScreenProps } from '../registry';

const credentialsSchema = z.object({
  label: z.string().trim().min(1, 'Name the workspace.'),
  appToken: z
    .string()
    .trim()
    .min(1, 'Enter the app token or its named reference.'),
  botToken: z
    .string()
    .trim()
    .min(1, 'Enter the bot token or its named reference.'),
});
export function workspaceError(error: unknown) {
  return error instanceof OnboardingApiError
    ? error.message
    : 'This request could not finish. Please retry.';
}

export function useWorkspace({
  status,
  refresh,
  navigate,
}: OnboardingScreenProps) {
  const accountId = status.setup?.providerAccountId ?? '';
  const form = useForm<z.infer<typeof credentialsSchema>>({
    resolver: zodResolver(credentialsSchema),
    defaultValues: {
      label: status.workspace?.label ?? 'My workspace',
      appToken: '',
      botToken: '',
    },
  });
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState<'connect' | string | null>(null);
  const [failedJoin, setFailedJoin] = useState<string | null>(null);
  const [failedConfirmation, setFailedConfirmation] = useState(false);
  const [joined, setJoined] = useState<Set<string>>(new Set());
  const connectKey = useRef<string | null>(null);
  const joinKeys = useRef(new Map<string, { key: string; version: number }>());
  const busy = useRef(false);
  const channels = useInfiniteQuery({
    queryKey: [
      'onboarding',
      'workspace-channels',
      accountId,
      status.setup?.version,
    ],
    queryFn: ({ pageParam, signal }) =>
      onboardingApi.channels(
        { providerAccountId: accountId, cursor: pageParam, limit: 50 },
        { signal },
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: Boolean(accountId),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const choices = [
    ...new Map(
      channels.data?.pages
        .flatMap((page) => page.items)
        .map((item) => [
          item.id,
          { ...item, joined: item.joined || joined.has(item.id) },
        ]),
    ).values(),
  ];
  const dirty = form.formState.isDirty;
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  useEffect(
    () => () => {
      toast.dismiss('onboarding-workspace-error');
    },
    [],
  );
  const report = (failure: unknown) => {
    setError(failure);
    toast.error(workspaceError(failure), { id: 'onboarding-workspace-error' });
  };
  const edit = () => {
    connectKey.current = null;
    if (!failedJoin) setError(null);
    toast.dismiss('onboarding-workspace-error');
  };
  const connect = form.handleSubmit(async (values) => {
    if (busy.current || !status.setup) return;
    busy.current = true;
    setPending('connect');
    setError(null);
    connectKey.current ??= crypto.randomUUID();
    try {
      const result = await onboardingApi.connectWorkspace(
        { ...values, expectedVersion: status.setup.version },
        { idempotencyKey: connectKey.current },
      );
      // No raw credentials survive a successful save, even if reloading fails.
      form.reset({ label: values.label, appToken: '', botToken: '' });
      connectKey.current = null;
      setFailedJoin(null);
      setJoined(new Set());
      await refresh();
      navigate('workspace');
      if (
        result.providerAccountId === accountId &&
        result.setupVersion === status.setup.version
      )
        await channels.refetch();
      toast.success(
        'Slack workspace connected. Check its channels to continue.',
      );
    } catch (failure) {
      report(failure);
    } finally {
      busy.current = false;
      setPending(null);
    }
  });
  const join = async (id: string, confirmOnly = false) => {
    if (busy.current || !status.setup) return;
    busy.current = true;
    setPending(id);
    setError(null);
    const intent = `${confirmOnly ? 'confirm' : 'join'}:${id}`;
    const request = joinKeys.current.get(intent) ?? {
      key: crypto.randomUUID(),
      version: status.setup.version,
    };
    joinKeys.current.set(intent, request);
    try {
      await onboardingApi.joinChannel(
        {
          expectedVersion: request.version,
          providerAccountId: accountId,
          externalConversationId: id,
          ...(confirmOnly ? { confirmOnly: true } : {}),
        },
        { idempotencyKey: request.key },
      );
      await refresh();
      navigate(confirmOnly ? 'assignment' : 'workspace');
      joinKeys.current.delete(intent);
      setJoined((previous) => new Set([...previous, id]));
      setFailedJoin(null);
      if (!confirmOnly)
        toast.success('Channel joined. Continue to choose its approver.');
    } catch (failure) {
      setFailedJoin(id);
      setFailedConfirmation(confirmOnly);
      report(failure);
    } finally {
      busy.current = false;
      setPending(null);
    }
  };
  const reload = async () => {
    if (busy.current) return;
    try {
      await refresh();
      navigate('workspace');
      form.reset();
      connectKey.current = null;
      setError(null);
    } catch (failure) {
      report(failure);
    }
  };
  const refreshChannels = async () => {
    const result = await channels.refetch();
    if (result.isSuccess) setJoined(new Set());
    if (
      result.isSuccess &&
      (!failedJoin ||
        result.data.pages.some((page) =>
          page.items.some((item) => item.id === failedJoin && item.joined),
        ))
    ) {
      setFailedJoin(null);
      setError(null);
    }
  };
  return {
    form,
    dirty,
    edit,
    error,
    pending,
    connect,
    join,
    reload,
    channels,
    choices,
    refreshChannels,
    continue: () => {
      const item = choices.find((choice) => choice.joined);
      if (item) return join(item.id, true);
    },
    retryLast: () =>
      failedJoin ? join(failedJoin, failedConfirmation) : connect(),
    retryLabel: failedJoin
      ? failedConfirmation
        ? 'Retry confirmation'
        : 'Retry join'
      : 'Retry connect',
    canContinue: Boolean(
      accountId &&
      !pending &&
      !dirty &&
      !failedJoin &&
      !channels.isFetching &&
      !channels.isError &&
      choices.some((item) => item.joined),
    ),
    reauth:
      error instanceof OnboardingApiError &&
      error.code === 'REAUTHENTICATION_REQUIRED',
  };
}
