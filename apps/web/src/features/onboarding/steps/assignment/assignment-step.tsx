import { ArrowLeft, ArrowRight, Check } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';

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
  useJoinChannels,
  type Selection,
} from '../../channels/use-join-channels';
import { useSlackChannels } from '../../channels/use-slack-channels';
import { useChannelMembers } from './use-channel-members';
import { ChannelSettingsList } from './channel-settings-list';
import {
  assignmentChannel,
  restoredSettings,
  sameSettings,
  type ChannelSettings,
  validApprover,
} from './channel-settings';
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
  const employee = status.agent?.name ?? 'your employee';
  const accountId = status.setup?.providerAccountId ?? '';
  const [selection, setSelection] = useState<Selection[]>(() =>
    status.conversations.map((item) => ({
      id: item.externalConversationId,
      name: item.title,
      kind: item.kind,
      joined: true,
    })),
  );
  const [notice, setNotice] = useState('');
  const [settings, setSettings] = useState(() =>
    restoredSettings(status.conversations),
  );
  const [shared, setShared] = useState(() =>
    sameSettings(Object.values(settings)),
  );
  const [opened, setOpened] = useState<string>();
  const [refused, setRefused] = useState<OnboardingApiError>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<{ payload: string; key: string } | null>(null);
  const busy = useRef(false);
  const [search, setSearch] = useState('');
  const list = useSlackChannels(accountId, status.setup?.version, search);
  const { channels } = list;
  // Keep Slack's latest privacy and membership even after the search changes.
  useEffect(() => {
    if (!channels.data) return;
    setSelection((current) =>
      current.map((item) => list.byId.get(item.id) ?? item),
    );
  }, [channels.data]);
  const joins = useJoinChannels(accountId, status.setup?.version, selection);
  const conversation =
    joins.ready.find((item) => item.id === opened) ?? joins.ready[0];
  const current = conversation && settings[conversation.id];

  function edit(change: Partial<ChannelSettings>, copy = shared) {
    if (!current) return;
    const value = { ...current, ...change };
    setSettings(
      Object.fromEntries(
        selection.map(({ id }) => [
          id,
          copy || id === conversation.id ? value : settings[id],
        ]),
      ),
    );
    const rejected = refused?.externalConversationId;
    if (
      rejected &&
      (copy || rejected === conversation.id) &&
      value.approver !== settings[rejected].approver
    )
      setRefused(undefined);
    setError(null);
  }

  function choose(choice: Selection) {
    const removing = selection.some((item) => item.id === choice.id);
    const next = removing
      ? selection.filter((item) => item.id !== choice.id)
      : choice.kind === 'direct' || selection[0]?.kind === 'direct'
        ? [choice]
        : [...selection, choice];
    if (next.length > 10) {
      setNotice('Choose up to 10 channels.');
      return;
    }
    setNotice('');
    setSelection(next);
    joins.forgetRemoved(next);
    const reset =
      !next.length ||
      next[0].kind === 'direct' ||
      selection[0]?.kind === 'direct';
    if (reset) setShared(false);
    setSettings(
      Object.fromEntries(
        next.map(({ id }) => [
          id,
          settings[id] ??
            (!reset && shared ? settings[selection[0].id] : undefined) ?? {
              approver: '',
              restricted: false,
              replyIds: [],
            },
        ]),
      ),
    );
    if (!next.some((item) => item.id === opened)) setOpened(undefined);
    if (!next.some((item) => item.id === refused?.externalConversationId))
      setRefused(undefined);
    setError(null);
  }
  const selectedConversationIds = new Set(selection.map(({ id }) => id));
  const savedPeopleIds = status.conversations
    .filter((item) => selectedConversationIds.has(item.externalConversationId))
    .flatMap((item) => [
      item.approverExternalUserId ?? '',
      ...item.replyAllowedExternalUserIds,
    ])
    .filter(Boolean);
  const members = useChannelMembers(accountId, conversation, savedPeopleIds);
  useEffect(() => {
    if (!members.filteredIds?.length) return;
    const filtered = new Set(members.filteredIds);
    setSettings((rows) =>
      Object.fromEntries(
        Object.entries(rows).map(([id, row]) => [
          id,
          {
            ...row,
            replyIds: row.replyIds.filter(
              (personId) => !filtered.has(personId),
            ),
          },
        ]),
      ),
    );
  }, [members.filteredIds]);
  const channelError = channels.isError ? recovery(channels.error) : null;
  const memberError = members.error ? recovery(members.error) : null;
  useOnboardingError('assignment', error ?? memberError ?? channelError);
  const canSave = Boolean(
    accountId &&
    !members.resolving &&
    conversation &&
    joins.ready.every(
      (item) =>
        item.kind === 'direct' ||
        (validApprover(settings[item.id]) &&
          refused?.externalConversationId !== item.id),
    ),
  );

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canSave || !status.setup || !conversation || busy.current) return;
    const body: OnboardingAssignmentRequest = {
      expectedVersion: status.setup.version,
      providerAccountId: accountId,
      channels: joins.ready.map((item) =>
        assignmentChannel(item, settings[item.id]),
      ),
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
      toast.success('Channels and reply access saved.');
    } catch (failure) {
      if (
        failure instanceof OnboardingApiError &&
        failure.externalConversationId
      ) {
        setOpened(failure.externalConversationId);
        setRefused(failure);
      } else setError(recovery(failure));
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
        <h1 id="assignment-title">Put {employee} to work</h1>
        <p className="assignment-workspace">
          <Check aria-hidden="true" />
          {status.workspace?.label ?? 'Slack workspace'} connected
        </p>
        <p>
          Choose the Slack channels it works in and who signs off on anything
          risky.
        </p>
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
            selected={selection}
            choose={choose}
            joins={joins}
            employee={employee}
            notice={notice}
            error={channelError}
          />
          <ChannelSettingsList
            selection={selection}
            ready={joins.ready}
            opened={conversation?.id}
            open={setOpened}
            settings={settings}
            people={members.people}
            refused={refused}
            shared={shared}
            onShare={(checked) => {
              if (checked) edit({}, true);
              setShared(checked);
            }}
          >
            {conversation && current && (
              <MemberFields
                key={conversation.id}
                employee={employee}
                people={members.people}
                {...members.fields}
                error={memberError}
                {...current}
                setApprover={(approver) => edit({ approver })}
                setRestricted={(restricted) => edit({ restricted })}
                setReplyIds={(replyIds) => edit({ replyIds })}
              />
            )}
          </ChannelSettingsList>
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
        {joins.count > 0 && (
          <p className="assignment-help">
            {joins.count} selected{' '}
            {joins.count === 1 ? 'channel is' : 'channels are'} not joined and
            will not be saved.
          </p>
        )}
        <Button type="submit" disabled={!canSave || saving}>
          {saving ? 'Saving…' : 'Continue'}
          <ArrowRight aria-hidden="true" />
        </Button>
      </footer>
    </form>
  );
}
