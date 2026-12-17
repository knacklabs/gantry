import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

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
  const arrived = useRef(false);
  const projecting = useRef<{ verificationId: string; key: string } | null>(
    null,
  );
  const working = useRef(false);
  // Read the latest on arrival, then track our own ID so another tab's
  // replacement shows as invalidated instead of silently switching codes.
  const issuedId = issued?.id;
  const id = issuedId ?? status.verification?.id;
  const check = useQuery({
    queryKey: [
      'onboarding',
      'verification',
      setup.id,
      setup.version,
      issuedId,
      id,
    ],
    queryFn: ({ signal }) =>
      onboardingApi.verification(issuedId ? { verificationId: issuedId } : {}, {
        signal,
      }),
    enabled: !!id && status.step === 'verification',
    initialData: issued
      ? {
          id: issued.id,
          status: 'pending' as const,
          projectionStatus: 'pending' as const,
          expiresAt: issued.expiresAt,
        }
      : undefined,
    refetchInterval: (query) =>
      !query.state.error &&
      ['completed', 'expired', 'invalidated'].includes(
        query.state.data?.status ?? '',
      )
        ? false
        : REPLY_CHECK_INTERVAL_MS,
    // Keep reporting connection failures inline while the browser is offline.
    networkMode: 'always',
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
  const verification = check.data;
  const checkError =
    check.error instanceof OnboardingApiError && check.error.status
      ? check.error.message
      : check.isError
        ? 'Gantry could not check for your message. Check your connection. Gantry will try again.'
        : null;
  useOnboardingError('verification', message || checkError);

  useEffect(() => {
    if (
      busy ||
      working.current ||
      status.step !== 'verification' ||
      check.isError
    )
      return;
    if (!arrived.current) {
      if (id && !check.isFetchedAfterMount) return;
      arrived.current = true;
      if (
        !verification ||
        verification.status === 'pending' ||
        verification.status === 'invalidated'
      ) {
        void create();
        return;
      }
    }
    if (
      verification?.status === 'satisfied' &&
      verification.projectionStatus === 'pending' &&
      projecting.current?.verificationId !== verification.id
    )
      void project();
    // The parent renders status refresh failures with its own retry control.
    if (verification?.status === 'completed') void refresh().catch(() => {});
  }, [
    busy,
    status.step,
    check.isError,
    check.isFetchedAfterMount,
    id,
    verification,
  ]);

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
        error instanceof OnboardingApiError && error.status
          ? error.message
          : action === 'create'
            ? 'Gantry could not prepare your Slack message. Retry with a new challenge.'
            : 'Gantry could not finish setup. Retry runtime update.';
      setMessage(text);
      setFailedAction(action);
      // Recheck a lost response without replacing this step with a page load error.
      if (id) await check.refetch();
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  async function create(retry = false) {
    await perform('create', async () => {
      // Another tab may have sent a newer message while ours was stale.
      // Reissuing would cancel even an inbound message awaiting its reply.
      if (retry && id) {
        const latest = await onboardingApi.verification();
        if (
          ['inbound_received', 'satisfied', 'completed'].includes(latest.status)
        ) {
          setIssued(null);
          // Without an issued ID the query already follows the latest check.
          if (!issuedId) await check.refetch();
          return;
        }
      }
      const result = await onboardingApi.createChallenge(
        { expectedVersion: setup.version, reissue: true },
        { idempotencyKey: crypto.randomUUID() },
      );
      if (!result.verificationId || !result.expiresAt || !result.challenge)
        throw new Error('Incomplete challenge');
      setIssued({
        id: result.verificationId,
        code: result.challenge,
        expiresAt: result.expiresAt,
      });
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
      await refresh();
      await check.refetch();
    });
  }

  return {
    verification,
    slackMessage: issued
      ? `@${status.agent!.name} are you there? · ${issued.code}`
      : null,
    busy,
    error: message || checkError,
    failedAction,
    create: () => create(true),
    project,
  };
}
