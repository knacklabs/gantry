import { zodResolver } from '@hookform/resolvers/zod';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';

import { toast } from '../../../../ui/primitives/toast';
import { useOnboardingError } from '../../errors';
import { onboardingApi, OnboardingApiError } from '../../api';
import type { OnboardingScreenProps } from '../registry';

import { credentialsSchema } from './slack-tokens';

type WorkspaceRetry = 'connect' | { id: string; confirmOnly: boolean };

export function revealWorkspaceError(element: HTMLElement | null) {
  element?.scrollIntoView({ block: 'nearest' });
}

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
    mode: 'onTouched',
    resolver: zodResolver(credentialsSchema),
    defaultValues: {
      appToken: '',
      botToken: '',
    },
  });
  const [failure, setFailure] = useState<{
    error: unknown;
    retry?: WorkspaceRetry;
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
  const [pending, setPending] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [failedJoin, setFailedJoin] = useState<string | null>(null);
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
  const message = error == null ? null : workspaceError(error);
  useOnboardingError(
    'workspace',
    message ?? (channels.isError ? workspaceError(channels.error) : null),
  );
  const report = (error: unknown, retry?: WorkspaceRetry) => {
    setFailure({ error, retry });
  };
  const edit = () => {
    connectKey.current = null;
    setFailure((current) =>
      !failedJoin || current?.retry === 'connect' ? null : current,
    );
  };
  const connect = form.handleSubmit(async (values) => {
    if (busy.current || !status.setup) return;
    busy.current = true;
    setPending('connect');
    setFailure(null);
    connectKey.current ??= crypto.randomUUID();
    try {
      const result = await onboardingApi.connectWorkspace(
        { ...values, expectedVersion: status.setup.version },
        { idempotencyKey: connectKey.current },
      );
      // No raw credentials survive a successful save, even if reloading fails.
      form.reset();
      connectKey.current = null;
      joinKeys.current.clear();
      setFailedJoin(null);
      setJoined(new Set());
      await refresh();
      if (
        result.providerAccountId === accountId &&
        result.setupVersion === status.setup.version
      )
        await channels.refetch();
      setEditing(false);
      toast.success(
        'Slack workspace connected. Check its channels to continue.',
      );
    } catch (failure) {
      report(failure, 'connect');
    } finally {
      busy.current = false;
      setPending(null);
    }
  });
  const join = async (id: string, confirmOnly = false) => {
    if (busy.current || !status.setup) return;
    busy.current = true;
    setPending(confirmOnly ? 'confirm' : id);
    setFailure(null);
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
      if (confirmOnly) navigate('assignment');
      joinKeys.current.delete(intent);
      setJoined((previous) => new Set([...previous, id]));
      setFailedJoin(null);
      if (!confirmOnly)
        toast.success('Channel joined. Continue to choose its approver.');
    } catch (failure) {
      setFailedJoin(id);
      report(failure, { id, confirmOnly });
    } finally {
      busy.current = false;
      setPending(null);
    }
  };
  const reload = async () => {
    if (busy.current) return;
    try {
      await refresh();
      form.reset();
      setEditing(false);
      connectKey.current = null;
      setFailure(null);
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
      setFailure((current) => (current?.retry === 'connect' ? current : null));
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
      retry && retry !== 'connect'
        ? join(retry.id, retry.confirmOnly)
        : connect(),
    retryLabel:
      retry && retry !== 'connect'
        ? retry.confirmOnly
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
    reauth,
    canRetry: reauth || (error === null && !!retry),
  };
}
