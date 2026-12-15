import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';

import { toast } from '../../../../ui/primitives/toast';
import { onboardingApi, OnboardingApiError } from '../../api';
import { useOnboardingError } from '../../errors';
import type { OnboardingScreenProps } from '../registry';

const REPLY_CHECK_INTERVAL_MS = 2_000;

export function useVerification({ status, refresh }: OnboardingScreenProps) {
  const setup = status.setup!;
  // Plaintext belongs only to this mounted screen, never the query cache.
  const [issued, setIssued] = useState<{
    id: string;
    code: string;
    expiresAt: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failedAction, setFailedAction] = useState<'create' | 'project' | null>(
    null,
  );
  const creating = useRef<{ reissue: boolean; key: string } | null>(null);
  const projecting = useRef<{ verificationId: string; key: string } | null>(
    null,
  );
  const working = useRef(false);
  const id = issued?.id ?? status.verification?.id;
  const check = useQuery({
    queryKey: ['onboarding', 'verification', setup.id, setup.version, id],
    queryFn: ({ signal }) => onboardingApi.verification({}, { signal }),
    enabled: !!id && status.step === 'verification',
    initialData: issued
      ? {
          id: issued.id,
          status: 'pending' as const,
          projectionStatus: 'pending' as const,
          expiresAt: issued.expiresAt,
        }
      : (status.verification ?? undefined),
    refetchInterval: (query) =>
      query.state.error ||
      ['satisfied', 'completed', 'expired', 'invalidated'].includes(
        query.state.data?.status ?? '',
      )
        ? false
        : REPLY_CHECK_INTERVAL_MS,
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
  const checkError = check.isError
    ? check.error instanceof OnboardingApiError
      ? check.error.message
      : 'Reply status could not load. Retry the status check before continuing.'
    : null;
  useOnboardingError('verification', message || checkError);
  const verification = check.data;
  const ready = verification?.status === 'satisfied';
  const expired =
    verification?.status === 'expired' ||
    verification?.status === 'invalidated';
  const code =
    !ready &&
    !expired &&
    verification?.status !== 'completed' &&
    issued?.id === verification?.id
      ? issued?.code
      : undefined;

  async function perform(
    action: 'create' | 'project',
    operation: () => Promise<void>,
  ) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setMessage('');
    setFailedAction(null);
    try {
      await operation();
    } catch (error) {
      const text =
        error instanceof OnboardingApiError
          ? error.message
          : 'Verification could not finish. Retry to check your saved progress.';
      setMessage(text);
      setFailedAction(action);
      // A lost response may already have saved the challenge or its satisfaction.
      await Promise.allSettled([refresh(), check.refetch()]);
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  async function create(reissue: boolean, retry = false) {
    if (working.current) return;
    if (!retry || !creating.current)
      creating.current = { reissue, key: crypto.randomUUID() };
    const attempt = creating.current;
    await perform('create', async () => {
      setIssued(null);
      const result = await onboardingApi.createChallenge(
        { expectedVersion: setup.version, reissue: attempt.reissue },
        { idempotencyKey: attempt.key },
      );
      if (result.verificationId && result.expiresAt && result.challenge)
        setIssued({
          id: result.verificationId,
          code: result.challenge,
          expiresAt: result.expiresAt,
        });
      toast.success('Verification code created. Send it in Slack.');
      await refresh();
    });
  }

  async function project() {
    if (!verification || working.current) return;
    if (projecting.current?.verificationId !== verification.id)
      projecting.current = {
        verificationId: verification.id,
        key: crypto.randomUUID(),
      };
    const attempt = projecting.current;
    await perform('project', async () => {
      await onboardingApi.project(
        {
          expectedVersion: setup.version,
          verificationId: attempt.verificationId,
        },
        { idempotencyKey: attempt.key },
      );
      setIssued(null);
      await refresh();
      await check.refetch();
    });
  }

  return {
    verification,
    ready,
    expired,
    code,
    busy,
    message,
    failedAction,
    check,
    checkError,
    create,
    project,
  };
}
