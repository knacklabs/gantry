import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';

import { Button } from '../../../../ui/primitives/button';
import { toast } from '../../../../ui/primitives/toast';
import {
  onboardingApi,
  OnboardingApiError,
  type OnboardingAssignmentRequest,
} from '../../api';
import { useOnboardingError } from '../../errors';
import type { OnboardingScreenProps } from '../registry';
import { ConversationPicker } from './conversation-picker';
import {
  useSlackChannels,
  type ConversationChoice,
} from '../../channels/use-slack-channels';
import { MemberFields } from './member-fields';
import './assignment.css';

function recovery(error: unknown) {
  return error instanceof OnboardingApiError
    ? error.message
    : 'This request could not finish. Please retry.';
}

export function AssignmentStep(props: OnboardingScreenProps) {
  return (
    <AssignmentForm
      key={`${props.status.setup?.id}:${props.status.setup?.version}`}
      {...props}
    />
  );
}

function AssignmentForm({ status, navigate, refresh }: OnboardingScreenProps) {
  const accountId = status.setup?.providerAccountId ?? '';
  const saved = status.conversation;
  const [conversation, setConversation] = useState<ConversationChoice | null>(
    saved
      ? {
          id: saved.externalConversationId,
          name: saved.title,
          kind: saved.kind,
          joined: true,
          isPrivate: false,
        }
      : null,
  );
  const [approver, setApprover] = useState(saved?.approverExternalUserId ?? '');
  const [restricted, setRestricted] = useState(
    Boolean(saved?.replyAllowedExternalUserIds.length),
  );
  const [replyIds, setReplyIds] = useState(
    saved?.replyAllowedExternalUserIds ?? [],
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<{ payload: string; key: string } | null>(null);
  const busy = useRef(false);
  const [search, setSearch] = useState('');
  const list = useSlackChannels(accountId, status.setup?.version, search);
  const { channels } = list;
  const direct = conversation?.kind === 'direct';
  const members = useInfiniteQuery({
    queryKey: ['onboarding', 'members', accountId, conversation?.id],
    queryFn: ({ pageParam, signal }) =>
      onboardingApi.members(
        {
          providerAccountId: accountId,
          externalConversationId: conversation!.id,
          cursor: pageParam,
          limit: 50,
        },
        { signal },
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: Boolean(accountId && conversation && !direct),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const channelError = channels.isError ? recovery(channels.error) : null;
  const memberError = members.isError ? recovery(members.error) : null;
  useOnboardingError('assignment', error ?? memberError ?? channelError);
  const people = [
    ...new Map(
      members.data?.pages
        .flatMap((page) => page.members)
        .map((member) => [member.externalUserId, member]),
    ).values(),
  ];
  const manual =
    !members.data &&
    members.isError &&
    members.error instanceof OnboardingApiError &&
    (members.error.status >= 500 || members.error.status === 0);
  const validApprover =
    direct ||
    (Boolean(approver) &&
      (manual
        ? /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/.test(approver)
        : people.some((member) => member.externalUserId === approver) ||
          approver === saved?.approverExternalUserId));
  const canSave = Boolean(accountId && conversation && validApprover);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canSave || !status.setup || !conversation || busy.current) return;
    const body: OnboardingAssignmentRequest = {
      expectedVersion: status.setup.version,
      providerAccountId: accountId,
      channels: [
        {
          externalConversationId: conversation.id,
          ...(direct ? {} : { approverExternalUserId: approver }),
          replyAllowedExternalUserIds:
            restricted && !direct
              ? [...new Set([...replyIds, approver])].sort()
              : [],
        },
      ],
    };
    const payload = JSON.stringify(body);
    if (request.current?.payload !== payload)
      request.current = { payload, key: crypto.randomUUID() };
    busy.current = true;
    setSaving(true);
    setError(null);
    try {
      await onboardingApi.assign(body, { idempotencyKey: request.current.key });
      await refresh();
      navigate('verification');
      toast.success('Conversation and reply access saved.');
    } catch (failure) {
      setError(recovery(failure));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return (
    <form
      className="assignment"
      onSubmit={(event) => void save(event)}
      onChange={() => setError(null)}
      aria-labelledby="assignment-title"
    >
      <header className="assignment-heading">
        <h1 id="assignment-title">
          Put {status.agent?.name ?? 'your employee'} to work
        </h1>
        <p className="assignment-workspace">
          <Check aria-hidden="true" />
          {status.workspace?.label ?? 'Slack workspace'} connected
        </p>
        <p>Choose its conversation and who signs off on anything risky.</p>
      </header>
      {!accountId ? (
        <p role="alert">Connect a Slack workspace before assigning work.</p>
      ) : (
        <fieldset className="assignment-panel" disabled={saving}>
          <legend className="sr-only">
            Conversation, approver and reply access
          </legend>
          <ConversationPicker
            list={list}
            search={search}
            setSearch={setSearch}
            selected={conversation}
            choose={(choice) => {
              if (conversation?.id === choice.id) return;
              setConversation(choice);
              setApprover('');
              setReplyIds([]);
              setRestricted(false);
              setError(null);
            }}
            error={channelError}
          />
          <div className="assignment-settings">
            {conversation ? (
              <MemberFields
                key={conversation.id}
                direct={direct}
                members={people}
                loading={!direct && members.isPending}
                error={memberError}
                manual={manual}
                retry={() => void members.refetch()}
                more={Boolean(members.hasNextPage)}
                loadingMore={members.isFetchingNextPage}
                loadMore={() => void members.fetchNextPage()}
                approver={approver}
                setApprover={setApprover}
                restricted={restricted}
                setRestricted={setRestricted}
                replyIds={replyIds}
                setReplyIds={setReplyIds}
              />
            ) : (
              <section className="assignment-section">
                <h2>Channel settings</h2>
                <p className="assignment-help">
                  Choose a joined channel to set its approver and who can get
                  replies.
                </p>
              </section>
            )}
          </div>
        </fieldset>
      )}
      {error && (
        <div className="assignment-error">
          <p role="alert">{error}</p>
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={() =>
              void refresh().catch((failure: unknown) =>
                setError(recovery(failure)),
              )
            }
          >
            Reload saved progress
          </Button>
        </div>
      )}
      <footer className="assignment-navigation">
        <Button
          type="button"
          variant="outline"
          disabled={saving}
          onClick={() => navigate('workspace')}
        >
          <ArrowLeft aria-hidden="true" />
          Back
        </Button>
        <Button type="submit" disabled={!canSave || saving}>
          {saving ? 'Saving…' : 'Continue'}
          <ArrowRight aria-hidden="true" />
        </Button>
      </footer>
    </form>
  );
}
