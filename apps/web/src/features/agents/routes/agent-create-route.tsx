// forge-ui-ignore bold-text: existing headings predate this fix; restyling the create page is outside this cleanup.
// forge-ui-ignore spacing-scale: the five padding values predate this fix and preserve the current layout.

import { zodResolver } from '@hookform/resolvers/zod';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ArrowRight, X } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useForm } from 'react-hook-form';

import {
  browserCsrfHeader,
  browserFetch,
} from '../../../lib/auth/browser-auth';
import { notify } from '../../../ui/compositions/notify';
import { ConsoleTitle } from '../../../ui/compositions/page-header';
import { TextField } from '../../../ui/compositions/text-field';
import { Button } from '../../../ui/primitives/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../../../ui/primitives/dialog';
import {
  agentCapabilitiesQuery,
  agentDetailQuery,
  agentQueryKeys,
  agentSourcesQuery,
  type AgentCapabilities,
  type AgentDirectoryItem,
  type AgentSource,
  type BrowserRole,
  type CapabilityCatalog,
} from '../agents-queries';
import { navigationSummaryQuery } from '../../navigation/navigation-summary-query';
import {
  channelAccountQueryKeys,
  channelAccountsQuery,
  channelConversationsQuery,
  channelProvidersQuery,
  conversationApproversQuery,
  createChannelAccount,
  joinChannelConversation,
  installAgentConversation,
  loadSlackConversationMembers,
  replaceConversationApprovers,
  slackAppManifestQuery,
  verifyConversationApprovers,
} from '../../channel-accounts/channel-account-queries';
import {
  SlackAppSetup,
  SlackTokenFields,
} from '../../channel-accounts/slack-setup/slack-app-setup';
import {
  slackCredentialsSchema,
  type SlackCredentials,
} from '../../channel-accounts/slack-setup/slack-tokens';
import { AgentConversationPicker } from '../components/agent-conversation-picker';
import { AgentRoleSelector } from '../components/agent-role-selector';
import { AgentModelSelect } from '../components/agent-model-select';
import { AgentSetupManager } from '../components/agent-setup-manager';
import {
  RoleEditorDialog,
  type RoleEditorTarget,
} from '../components/role-editor-dialog';

// This route stores tokens as new secrets, so secret names are refused.
const slackCredentials = slackCredentialsSchema({ allowSecretRefs: false });

export function AgentCreateRoute() {
  const navigate = useNavigate({ from: '/agents/new' });
  return (
    <>
      <ConsoleTitle>Onboard an AI employee</ConsoleTitle>
      <AgentCreateDialog
        onClose={() => void navigate({ to: '/agents', replace: true })}
      />
    </>
  );
}

type AgentCreateDialogProps = {
  existingAgent?: AgentDirectoryItem;
  onClose: () => void;
  startAt?: 'base' | 'account';
};

export function AgentCreateDialog({
  existingAgent,
  onClose,
  startAt = 'base',
}: AgentCreateDialogProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState(existingAgent?.name ?? '');
  const [modelAlias, setModelAlias] = useState<string | null>(
    existingAgent?.modelAlias ?? null,
  );
  const [selectedRole, setSelectedRole] = useState<BrowserRole>();
  const [baseErrors, setBaseErrors] = useState<{
    name?: string;
    role?: string;
  }>({});
  const [roleEditor, setRoleEditor] = useState<RoleEditorTarget>();
  const [agentId, setAgentId] = useState<string | undefined>(existingAgent?.id);
  const [setupPending, setSetupPending] = useState(false);
  const [step, setStep] = useState<
    | 'base'
    | 'sources'
    | 'capabilities'
    | 'account'
    | 'conversation'
    | 'approvals'
    | 'review'
  >(startAt);
  const [channelDeferred, setChannelDeferred] = useState(false);
  const [skippedSteps, setSkippedSteps] = useState<
    Set<'sources' | 'capabilities'>
  >(() => new Set());
  const [providerAccountId, setProviderAccountId] = useState('');
  // Null until someone picks a provider, so the default can follow the loaded accounts.
  const [providerId, setProviderId] = useState<string | null>(null);
  const [credentials, setCredentials] = useState<Record<string, string>>({});
  const slackForm = useForm<SlackCredentials>({
    mode: 'onChange',
    resolver: zodResolver(slackCredentials),
    defaultValues: { appToken: '', botToken: '' },
  });
  const [conversationId, setConversationId] = useState('');
  const [memoryScope, setMemoryScope] = useState<
    'conversation' | 'agent' | 'app'
  >('conversation');
  const [approverIds, setApproverIds] = useState('');
  const [slackMemberSearch, setSlackMemberSearch] = useState('');
  const accounts = useQuery(channelAccountsQuery());
  const providers = useQuery(channelProvidersQuery());
  const conversations = useQuery(channelConversationsQuery());
  const approvers = useQuery(conversationApproversQuery(conversationId));
  const savedAgent = useQuery({
    ...agentDetailQuery(agentId ?? ''),
    enabled: step === 'review' && !!agentId,
  });
  const savedSources = useQuery({
    ...agentSourcesQuery(agentId ?? ''),
    enabled: step === 'review' && !!agentId,
  });
  const savedCapabilities = useQuery({
    ...agentCapabilitiesQuery(agentId ?? ''),
    enabled: step === 'review' && !!agentId,
  });
  const saveAgent = useMutation({
    mutationFn: async () => {
      const response = await browserFetch(
        agentId
          ? `/ui/api/agents/${encodeURIComponent(agentId)}`
          : '/ui/api/agents',
        {
          method: agentId ? 'PATCH' : 'POST',
          credentials: 'same-origin',
          headers: {
            'content-type': 'application/json',
            ...browserCsrfHeader(),
          },
          body: JSON.stringify({ name, roleId: selectedRole?.id, modelAlias }),
        },
      );
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as {
          error?: { message?: unknown };
        } | null;
        const reason = payload?.error?.message;
        throw new Error(
          typeof reason === 'string' && reason.trim()
            ? reason
            : agentId
              ? 'AI employee changes could not be saved.'
              : 'The AI employee could not be created.',
        );
      }
      return response.json() as Promise<{ agent: { id: string } }>;
    },
    onSuccess: ({ agent }) => {
      // The roster keeps its list until told otherwise, so a draft shows up at once.
      void queryClient.invalidateQueries({ queryKey: agentQueryKeys.all });
      void queryClient.invalidateQueries({
        queryKey: navigationSummaryQuery.queryKey,
      });
      void queryClient.invalidateQueries({
        queryKey: slackAppManifestQuery(agent.id).queryKey,
      });
      setAgentId(agent.id);
      setStep('sources');
    },
  });
  const saveAccount = useMutation({
    mutationFn: (values: Record<string, string>) =>
      createChannelAccount({
        agentId: agentId!,
        providerId: chosenProviderId,
        label: name.trim(),
        credentials: values,
      }),
    onSuccess: ({ account }) => {
      void queryClient.invalidateQueries({
        queryKey: channelAccountQueryKeys.all,
      });
      setCredentials({});
      slackForm.reset();
      setProviderAccountId(account.id);
      setConversationId('');
      setStep('conversation');
    },
  });
  function currentApproverIds() {
    return parseMemberIds(
      approverIds || approvers.data?.approvers.join(',') || '',
    );
  }
  const verifyApprovers = useMutation({
    mutationFn: () =>
      verifyConversationApprovers(conversationId, currentApproverIds()),
  });
  const loadSlackMembers = useInfiniteQuery({
    queryKey: [
      ...channelAccountQueryKeys.all,
      'conversation-members',
      conversationId,
    ],
    queryFn: ({ pageParam }) =>
      loadSlackConversationMembers(conversationId, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    enabled: false,
    retry: false,
    gcTime: 0,
  });
  const finishSetup = useMutation({
    mutationFn: async () => {
      if (!agentId || !providerAccountId || !conversationId) {
        throw new Error('Choose an account and conversation before finishing.');
      }
      const userIds = currentApproverIds();
      if (!userIds.length) throw new Error('Enter at least one approver ID.');
      if (selectedAccount?.providerId === 'slack')
        await joinChannelConversation(providerAccountId, conversationId);
      await replaceConversationApprovers(conversationId, userIds);
      return await installAgentConversation({
        agentId,
        conversationId,
        providerAccountId,
        memoryScope,
      });
    },
    onSuccess: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: agentQueryKeys.all }),
        queryClient.invalidateQueries({
          queryKey: channelAccountQueryKeys.all,
        }),
        queryClient.invalidateQueries({
          queryKey: navigationSummaryQuery.queryKey,
        }),
      ]);
      if (agentId) {
        void navigate({
          to: '/agents/$agentId',
          params: { agentId },
          search: { tab: 'overview' },
        });
      }
      if (existingAgent) onClose();
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const errors = {
      name: name.trim() ? undefined : 'Enter an AI employee name.',
      role: selectedRole ? undefined : 'Select a role.',
    };
    setBaseErrors(errors);
    if (!errors.name && !errors.role) saveAgent.mutate();
  }

  const ownedAccounts = (accounts.data?.accounts ?? []).filter(
    (account) => account.agentId === agentId,
  );
  const selectedAccount = ownedAccounts.find(
    (account) => account.id === providerAccountId,
  );
  const providerList = providers.data?.providers ?? [];
  // Slack has the guided setup, so it is chosen when the employee has no account yet.
  const slackAvailable = providerList.some(
    (provider) => provider.id === 'slack' && provider.status === 'available',
  );
  const chosenProviderId =
    providerId ??
    (accounts.isSuccess && !ownedAccounts.length && slackAvailable
      ? 'slack'
      : '');
  const isSlack = chosenProviderId === 'slack';
  const selectedProvider = providerList.find(
    (provider) => provider.id === chosenProviderId,
  );
  const slackManifest = useQuery({
    ...slackAppManifestQuery(agentId ?? ''),
    enabled: step === 'account' && isSlack && Boolean(agentId),
  });
  const selectedAccountProvider = (providers.data?.providers ?? []).find(
    (provider) => provider.id === selectedAccount?.providerId,
  );
  const accountConversations = (conversations.data?.conversations ?? []).filter(
    (conversation) => conversation.providerAccountId === providerAccountId,
  );
  const isSlackConversation =
    selectedAccount?.providerId === 'slack' && Boolean(conversationId);
  const visibleSlackMemberIds = [
    ...new Set(
      loadSlackMembers.data?.pages.flatMap((page) => page.members) ?? [],
    ),
  ].filter((memberId) =>
    memberId.toLowerCase().includes(slackMemberSearch.trim().toLowerCase()),
  );
  const approvalsVerified =
    verifyApprovers.data?.verification.invalidUserIds.length === 0 &&
    sameMemberIds(
      verifyApprovers.data?.verification.validUserIds ?? [],
      currentApproverIds(),
    );
  const submitAccount = isSlack
    ? slackForm.handleSubmit(({ appToken, botToken }) =>
        saveAccount.mutate({
          app_token: appToken.trim(),
          bot_token: botToken.trim(),
        }),
      )
    : (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        saveAccount.mutate(credentials);
      };
  const stepOrder = [
    'base',
    'sources',
    'capabilities',
    'account',
    'conversation',
    'approvals',
    'review',
  ] as const;
  const stepNumber = stepOrder.indexOf(step) + 1;

  function skipStep(item: 'sources' | 'capabilities') {
    setSkippedSteps((current) => new Set(current).add(item));
    setStep(item === 'sources' ? 'capabilities' : 'account');
  }

  function continueFromStep(
    item: 'sources' | 'capabilities',
    next: 'capabilities' | 'account',
  ) {
    setSkippedSteps((current) => {
      const nextSteps = new Set(current);
      nextSteps.delete(item);
      return nextSteps;
    });
    setStep(next);
  }

  function deferChannelSetup() {
    setChannelDeferred(true);
    setStep('review');
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="editor"
        showCloseButton={false}
        className={`grid-rows-[auto_auto_minmax(5rem,1fr)_auto] gap-0 p-0 ${step === 'base' ? '' : 'h-[900px]'}`}
      >
        <header className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="grid gap-1">
            <DialogTitle className="text-lg font-semibold">
              Onboard an AI employee
            </DialogTitle>
            <DialogDescription className="text-sm text-text-secondary">
              {agentId
                ? `${name || existingAgent?.name || 'AI employee'} · employee saved`
                : 'Create the identity, configure access and connect a conversation.'}
            </DialogDescription>
          </div>
          <DialogClose asChild>
            <Button
              aria-label="Close onboarding"
              size="icon-sm"
              variant="ghost"
            >
              <X size={16} aria-hidden="true" />
            </Button>
          </DialogClose>
        </header>
        <ol
          className="grid grid-cols-[repeat(7,minmax(7rem,1fr))] overflow-x-auto border-b border-border bg-surface-muted text-[11px] font-semibold text-text-secondary"
          aria-label="Onboarding steps"
        >
          {(
            [
              ['base', 'Employee'],
              ['sources', 'Sources', 'optional'],
              ['capabilities', 'Capabilities', 'optional'],
              ['account', 'Channel account'],
              ['conversation', 'Conversation'],
              ['approvals', 'Approvals'],
              ['review', 'Review'],
            ] as const
          ).map(([item, label, optional], index) => (
            <li
              aria-current={item === step ? 'step' : undefined}
              className={
                item === step
                  ? 'border-r border-border bg-surface px-3 py-[11px] text-text last:border-r-0'
                  : stepOrder.indexOf(item) < stepNumber - 1 &&
                      !skippedSteps.has(item as 'sources' | 'capabilities') &&
                      !(
                        channelDeferred &&
                        ['account', 'conversation', 'approvals'].includes(item)
                      )
                    ? 'border-r border-border px-3 py-[11px] text-status-success last:border-r-0'
                    : 'border-r border-border px-3 py-[11px] last:border-r-0'
              }
              key={item}
            >
              <span className="block font-mono text-[10px] text-text-secondary">
                {String(index + 1).padStart(2, '0')}
                {skippedSteps.has(item as 'sources' | 'capabilities')
                  ? ' · skipped'
                  : optional
                    ? ' · optional'
                    : channelDeferred &&
                        ['account', 'conversation', 'approvals'].includes(item)
                      ? ' · deferred'
                      : ''}
              </span>
              <span className="mt-1 block">{label}</span>
            </li>
          ))}
        </ol>
        <div className="min-h-0 overflow-y-auto p-5">
          {step === 'sources' && agentId ? (
            <section className="grid min-h-0 gap-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="m-0 text-lg font-semibold">
                    Sources{' '}
                    <span className="text-sm font-normal text-text-secondary">
                      Optional
                    </span>
                  </h2>
                  <p className="mt-1 mb-0 text-sm text-text-secondary">
                    Attach instructions and integrations. Choose allowed actions
                    in the next step.
                  </p>
                </div>
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => skipStep('sources')}
                >
                  Skip for now
                </Button>
              </div>
              <AgentSetupManager
                agentId={agentId}
                agentName={name}
                formId="agent-sources-form"
                kind="sources"
                onSaved={() => continueFromStep('sources', 'capabilities')}
                onSavingChange={setSetupPending}
              />
            </section>
          ) : null}
          {step === 'capabilities' && agentId ? (
            <section className="grid gap-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="m-0 text-lg font-semibold">
                    Capabilities{' '}
                    <span className="text-sm font-normal text-text-secondary">
                      Optional
                    </span>
                  </h2>
                  <p className="mt-1 mb-0 text-sm text-text-secondary">
                    Choose explicit actions this employee may request.
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => skipStep('capabilities')}
                >
                  Skip for now
                </Button>
              </div>
              <AgentSetupManager
                agentId={agentId}
                agentName={name}
                formId="agent-capabilities-form"
                kind="capabilities"
                onSaved={() => continueFromStep('capabilities', 'account')}
                onSavingChange={setSetupPending}
              />
            </section>
          ) : null}
          {step === 'account' && agentId ? (
            <section className="grid gap-5">
              <div>
                <h2 className="m-0 text-lg font-semibold">Channel account</h2>
                <p className="mt-1 mb-0 text-sm text-text-secondary">
                  This identity will belong to {name || 'this AI employee'}.
                  Choose a provider and enter its connection details.
                </p>
              </div>
              {ownedAccounts.length ? (
                <div className="grid gap-2">
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="m-0 text-sm font-semibold">
                      Existing accounts
                    </h3>
                    <Button
                      size="sm"
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        setProviderAccountId('');
                        setConversationId('');
                        setProviderId(slackAvailable ? 'slack' : '');
                        setCredentials({});
                        slackForm.reset();
                      }}
                    >
                      Add another account
                    </Button>
                  </div>
                  {ownedAccounts.map((account) => (
                    <button
                      className={`grid w-full grid-cols-[auto_1fr_auto] items-center gap-3 rounded-lg border p-3 text-left transition-colors ${
                        providerAccountId === account.id
                          ? 'border-text bg-surface-muted shadow-[inset_0_0_0_1px_var(--text)]'
                          : 'border-border bg-surface hover:bg-surface-muted'
                      }`}
                      key={account.id}
                      type="button"
                      onClick={() => {
                        setProviderAccountId(account.id);
                        setConversationId('');
                      }}
                    >
                      <span className="grid size-8 place-items-center rounded-md bg-surface-strong font-mono text-[10px] font-semibold text-text-secondary">
                        {account.providerId.slice(0, 2).toUpperCase()}
                      </span>
                      <span>
                        <strong className="block text-sm">
                          {account.label}
                        </strong>
                        <span className="block text-xs text-text-secondary">
                          {account.providerId} · {account.status}
                        </span>
                      </span>
                      <span className="font-mono text-[10px] text-text-muted">
                        {account.credentialKeys.length} fields
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}
              {!providerAccountId ? (
                <form
                  aria-labelledby="channel-account-add-title"
                  className="grid gap-3 rounded-lg border border-border bg-surface-muted p-4"
                  noValidate
                  onSubmit={submitAccount}
                >
                  <h3
                    className="m-0 text-sm font-semibold"
                    id="channel-account-add-title"
                  >
                    Add a channel account for {name}
                  </h3>
                  <label className="grid content-start gap-1.5 text-xs font-semibold text-text">
                    Provider
                    <select
                      className="h-9 rounded-md border border-border bg-surface px-3 text-[13px] text-text"
                      value={chosenProviderId}
                      onChange={(event) => {
                        setProviderId(event.target.value);
                        setCredentials({});
                      }}
                    >
                      <option value="">Choose a provider</option>
                      {(providers.data?.providers ?? []).map((provider) => (
                        <option
                          disabled={provider.status === 'unavailable'}
                          key={provider.id}
                          value={provider.id}
                        >
                          {provider.displayName}
                          {provider.status === 'setup_only'
                            ? ' · setup only'
                            : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  {isSlack ? (
                    <SlackAppSetup
                      createUrl={slackManifest.data?.createUrl ?? null}
                      missingLinkMessage={
                        slackManifest.isError ? (
                          <div className="grid justify-items-start gap-2">
                            <p role="alert">{slackManifest.error.message}</p>
                            <Button
                              size="sm"
                              type="button"
                              variant="outline"
                              disabled={slackManifest.isFetching}
                              onClick={() => void slackManifest.refetch()}
                            >
                              Try again
                            </Button>
                          </div>
                        ) : undefined
                      }
                      permissionGroups={
                        slackManifest.data?.permissionGroups ?? []
                      }
                      employeeName={name}
                      botName={name}
                      connected={false}
                    >
                      <SlackTokenFields
                        form={slackForm}
                        idPrefix="channel-slack"
                      />
                    </SlackAppSetup>
                  ) : (
                    selectedProvider?.credentialKeys.map((key) => (
                      <TextField
                        id={`channel-credential-${key}`}
                        key={key}
                        label={formatCredentialLabel(key)}
                        placeholder="Enter value"
                        type="password"
                        value={credentials[key] ?? ''}
                        onChange={(event) =>
                          setCredentials((current) => ({
                            ...current,
                            [key]: event.target.value,
                          }))
                        }
                      />
                    ))
                  )}
                  {selectedProvider?.status === 'setup_only' ? (
                    <p className="m-0 rounded-md border border-status-attention/40 bg-status-attention-soft p-3 text-xs text-status-attention">
                      This provider supports setup and discovery only. It cannot
                      activate a conversation yet.
                    </p>
                  ) : null}
                  <Button
                    disabled={
                      saveAccount.isPending ||
                      !chosenProviderId ||
                      (isSlack
                        ? !slackForm.formState.isValid
                        : (selectedProvider?.credentialKeys ?? []).some(
                            (key) => !credentials[key]?.trim(),
                          ))
                    }
                    type="submit"
                    variant="secondary"
                  >
                    {saveAccount.isPending ? 'Saving account…' : 'Save account'}
                  </Button>
                  {saveAccount.isError ? (
                    <p className="m-0 text-xs text-danger" role="alert">
                      {saveAccount.error.message}
                    </p>
                  ) : null}
                </form>
              ) : (
                <p className="m-0 rounded-[7px] border border-border bg-surface-muted p-[13px] text-xs leading-[1.45] text-text-secondary">
                  <strong className="block text-text">
                    Saved account selected
                  </strong>
                  {selectedAccount?.label} · {selectedAccount?.providerId} ·
                  owned by {name || 'this AI employee'}
                </p>
              )}
              <p className="m-0 text-xs text-text-secondary">
                Credential values are write-only. Invite the bot to the
                destination conversation before discovery.
              </p>
            </section>
          ) : null}
          {step === 'conversation' && agentId ? (
            <section className="grid gap-5">
              <div>
                <h2 className="m-0 text-lg font-semibold">Conversation</h2>
                <p className="mt-1 mb-0 text-sm text-text-secondary">
                  Select a discovered conversation for this account. An AI
                  employee can be installed in more than one conversation.
                </p>
              </div>
              {!selectedAccount ? (
                <p className="m-0 rounded-md border border-status-attention/40 bg-status-attention-soft p-3 text-sm text-status-attention">
                  Choose a channel account first.
                </p>
              ) : selectedAccount.status !== 'active' ||
                selectedAccountProvider?.status !== 'available' ? (
                <p className="m-0 rounded-md border border-status-attention/40 bg-status-attention-soft p-3 text-sm text-status-attention">
                  This account is configured for setup only and cannot activate
                  a conversation.
                </p>
              ) : (
                <>
                  <AgentConversationPicker
                    key={providerAccountId}
                    providerAccountId={providerAccountId}
                    providerId={selectedAccount.providerId}
                    employee={name.trim() || 'your employee'}
                    conversations={accountConversations}
                    selectedId={conversationId}
                    onSelect={(id) => {
                      setConversationId(id);
                      setApproverIds('');
                      verifyApprovers.reset();
                      setSlackMemberSearch('');
                    }}
                  />
                  <label className="grid content-start gap-1.5 text-xs font-semibold text-text">
                    Memory scope
                    <select
                      className="h-9 rounded-md border border-border bg-surface px-3 text-[13px] text-text"
                      value={memoryScope}
                      onChange={(event) =>
                        setMemoryScope(
                          event.target.value as
                            | 'conversation'
                            | 'agent'
                            | 'app',
                        )
                      }
                    >
                      <option value="conversation">Conversation</option>
                      <option value="agent">AI employee</option>
                      <option value="app">Workspace</option>
                    </select>
                  </label>
                </>
              )}
            </section>
          ) : null}
          {step === 'approvals' ? (
            <section className="grid gap-4">
              <div>
                <h2 className="m-0 text-lg font-semibold">Approvals</h2>
                <p className="mt-1 mb-0 text-sm text-text-secondary">
                  Add provider member IDs for people who can approve risky
                  actions in this conversation, then verify them before
                  continuing.
                </p>
              </div>
              <TextField
                id="conversation-approver-ids"
                hint={
                  approvers.data?.approvers.length
                    ? `Current approvers: ${approvers.data.approvers.join(', ')}`
                    : 'Separate member IDs with commas.'
                }
                label="Provider member IDs"
                placeholder="U0123ABC, U0456DEF"
                value={approverIds}
                onChange={(event) => {
                  setApproverIds(event.target.value);
                  verifyApprovers.reset();
                }}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  disabled={
                    verifyApprovers.isPending || !currentApproverIds().length
                  }
                  size="sm"
                  type="button"
                  variant="secondary"
                  onClick={() => verifyApprovers.mutate()}
                >
                  {verifyApprovers.isPending
                    ? 'Verifying members…'
                    : 'Verify member IDs'}
                </Button>
                {verifyApprovers.isSuccess ? (
                  verifyApprovers.data.verification.invalidUserIds.length ? (
                    <span className="text-xs text-danger" role="alert">
                      Not in this conversation:{' '}
                      {verifyApprovers.data.verification.invalidUserIds.join(
                        ', ',
                      )}
                      {verifyApprovers.data.verification.reason
                        ? ` · ${verifyApprovers.data.verification.reason}`
                        : ''}
                    </span>
                  ) : (
                    <span className="text-xs text-status-success">
                      All member IDs are verified.
                    </span>
                  )
                ) : null}
                {verifyApprovers.isError ? (
                  <span className="text-xs text-danger" role="alert">
                    {verifyApprovers.error.message}
                  </span>
                ) : null}
              </div>
              {isSlackConversation ? (
                <section className="grid gap-3 rounded-md border border-border bg-surface-muted p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="m-0 text-sm font-semibold">
                        Slack members
                      </h3>
                      <p className="mt-1 mb-0 text-xs text-text-secondary">
                        Load Slack member IDs to add them above, or paste IDs
                        manually.
                      </p>
                    </div>
                    {!loadSlackMembers.data || loadSlackMembers.hasNextPage ? (
                      <Button
                        disabled={loadSlackMembers.isFetching}
                        size="sm"
                        type="button"
                        variant="secondary"
                        onClick={() => void loadSlackMembers.fetchNextPage()}
                      >
                        {loadSlackMembers.isFetching
                          ? 'Loading members…'
                          : loadSlackMembers.data
                            ? 'Load more'
                            : 'Load members'}
                      </Button>
                    ) : null}
                  </div>
                  {loadSlackMembers.data ? (
                    <>
                      <TextField
                        id="slack-member-search"
                        label="Search loaded member IDs"
                        placeholder="U0123ABC"
                        value={slackMemberSearch}
                        onChange={(event) =>
                          setSlackMemberSearch(event.target.value)
                        }
                      />
                      <div className="grid max-h-40 grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3">
                        {visibleSlackMemberIds.map((memberId) => (
                          <Button
                            className="justify-start font-mono text-xs"
                            key={memberId}
                            size="sm"
                            type="button"
                            variant="ghost"
                            onClick={() => {
                              setApproverIds((current) =>
                                appendMemberId(current, memberId),
                              );
                              verifyApprovers.reset();
                            }}
                          >
                            {memberId}
                          </Button>
                        ))}
                      </div>
                      {visibleSlackMemberIds.length === 0 ? (
                        <p className="m-0 text-xs text-text-secondary">
                          No loaded member IDs match this search.
                        </p>
                      ) : null}
                    </>
                  ) : null}
                  {loadSlackMembers.isError ? (
                    <p className="m-0 text-xs text-danger" role="alert">
                      {loadSlackMembers.error.message}
                    </p>
                  ) : null}
                </section>
              ) : null}
              <p className="m-0 rounded-md border border-border bg-surface-muted p-3 text-xs text-text-secondary">
                Directory recognition does not grant approval authority.
                Approval authority is checked per conversation.
              </p>
            </section>
          ) : null}
          {step === 'review' && agentId ? (
            <section className="grid gap-4 rounded-lg border border-border bg-surface p-6">
              <div>
                <h2 className="font-semibold">Review setup</h2>
                <p className="mt-1 text-sm text-text-secondary">
                  These are the saved settings that will apply on the AI
                  employee’s next run.
                </p>
              </div>
              {savedAgent.data &&
              savedSources.data &&
              savedCapabilities.data ? (
                <ReviewSummary
                  agent={savedAgent.data.agent}
                  capabilities={savedCapabilities.data}
                  sources={savedSources.data}
                  channelDeferred={channelDeferred}
                  conversation={accountConversations.find(
                    (conversation) => conversation.id === conversationId,
                  )}
                  providerAccount={selectedAccount}
                />
              ) : (
                <p className="text-sm text-text-secondary">
                  Loading saved setup…
                </p>
              )}
            </section>
          ) : null}
          {step === 'base' ? (
            <form id="agent-base-form" className="grid gap-4" onSubmit={submit}>
              <div>
                <h2 className="m-0 text-lg font-semibold">Employee</h2>
                <p className="mt-1 mb-0 text-sm text-text-secondary">
                  Give this employee a name, role and model.
                </p>
              </div>
              <div className="grid gap-3 md:grid-cols-[1.2fr_.8fr]">
                <TextField
                  id="agent-name"
                  aria-required="true"
                  label={
                    <>
                      AI employee name{' '}
                      <span className="text-danger" aria-hidden="true">
                        *
                      </span>
                    </>
                  }
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value);
                    setBaseErrors((errors) => ({ ...errors, name: undefined }));
                  }}
                  error={
                    baseErrors.name ??
                    (saveAgent.isError ? saveAgent.error.message : undefined)
                  }
                  placeholder="Customer research"
                  autoFocus
                />
                <AgentModelSelect
                  value={modelAlias}
                  onValueChange={setModelAlias}
                />
              </div>
              <AgentRoleSelector
                error={baseErrors.role}
                value={selectedRole}
                onChange={(role) => {
                  setSelectedRole(role);
                  setBaseErrors((errors) => ({ ...errors, role: undefined }));
                }}
                onCreateCustom={() => setRoleEditor({ mode: 'create' })}
              />
              <p className="m-0 rounded-[7px] border border-border bg-surface-muted p-[13px] text-xs leading-[1.45] text-text-secondary">
                <strong className="block text-text">Saved on Continue</strong>
                The employee identity is saved before account and conversation
                setup, matching Gantry’s current creation flow.
              </p>
            </form>
          ) : null}
          <RoleEditorDialog
            target={roleEditor}
            onOpenChange={(open) => !open && setRoleEditor(undefined)}
            onSaved={setSelectedRole}
          />
        </div>
        <DialogFooter layout="full">
          <span className="text-xs leading-5 text-text-secondary">
            Step {stepNumber} of 7
            <br />
            {agentId
              ? 'Close to save and resume later'
              : 'No employee saved yet'}
          </span>
          {step === 'base' ? (
            <div>
              <Button type="button" variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button
                disabled={saveAgent.isPending || !name.trim() || !selectedRole}
                form="agent-base-form"
                type="submit"
              >
                {saveAgent.isPending ? 'Saving…' : 'Continue & save'}
              </Button>
            </div>
          ) : null}
          {step === 'sources' ? (
            <div>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setStep('base')}
              >
                Back
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => skipStep('sources')}
              >
                Skip for now
              </Button>
              <Button
                disabled={setupPending}
                form="agent-sources-form"
                type="submit"
              >
                {setupPending ? 'Saving…' : 'Continue'}
              </Button>
            </div>
          ) : null}
          {step === 'capabilities' ? (
            <div>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setStep('sources')}
              >
                Back
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => skipStep('capabilities')}
              >
                Skip for now
              </Button>
              <Button
                disabled={setupPending}
                form="agent-capabilities-form"
                type="submit"
              >
                {setupPending ? 'Saving…' : 'Continue'}
              </Button>
            </div>
          ) : null}
          {step === 'account' ? (
            <div>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setStep('capabilities')}
              >
                Back
              </Button>
              <Button type="button" variant="ghost" onClick={deferChannelSetup}>
                Set up channels later
              </Button>
              <Button
                disabled={
                  !selectedAccount ||
                  selectedAccount.status !== 'active' ||
                  selectedAccountProvider?.status !== 'available'
                }
                type="button"
                onClick={() => {
                  setChannelDeferred(false);
                  setStep('conversation');
                }}
              >
                Continue <ArrowRight size={16} aria-hidden="true" />
              </Button>
            </div>
          ) : null}
          {step === 'conversation' ? (
            <div>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setStep('account')}
              >
                Back
              </Button>
              <Button type="button" variant="ghost" onClick={deferChannelSetup}>
                Set up channels later
              </Button>
              <Button
                disabled={!conversationId}
                type="button"
                onClick={() => setStep('approvals')}
              >
                Continue <ArrowRight size={16} aria-hidden="true" />
              </Button>
            </div>
          ) : null}
          {step === 'approvals' ? (
            <div>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setStep('conversation')}
              >
                Back
              </Button>
              <Button type="button" variant="ghost" onClick={deferChannelSetup}>
                Set up channels later
              </Button>
              <Button
                disabled={!approvalsVerified}
                type="button"
                onClick={() => setStep('review')}
              >
                Continue <ArrowRight size={16} aria-hidden="true" />
              </Button>
            </div>
          ) : null}
          {step === 'review' && agentId ? (
            <div>
              <Button
                type="button"
                variant="secondary"
                onClick={() =>
                  setStep(channelDeferred ? 'account' : 'approvals')
                }
              >
                Back
              </Button>
              <Button
                disabled={finishSetup.isPending}
                onClick={() => {
                  if (channelDeferred) {
                    // The employee is already saved; close wherever the dialog was opened.
                    notify.success('Draft saved');
                    onClose();
                    return;
                  }
                  finishSetup.mutate();
                }}
              >
                {finishSetup.isPending
                  ? 'Saving installation…'
                  : channelDeferred
                    ? 'Save draft'
                    : 'Save installation'}{' '}
                {channelDeferred ? null : (
                  <ArrowRight size={16} aria-hidden="true" />
                )}
              </Button>
              {finishSetup.isError ? (
                <span className="text-xs text-danger" role="alert">
                  {finishSetup.error.message}
                </span>
              ) : null}
            </div>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReviewSummary({
  agent,
  capabilities,
  channelDeferred,
  conversation,
  providerAccount,
  sources,
}: {
  agent: AgentDirectoryItem;
  capabilities: { capabilities: AgentCapabilities; catalog: CapabilityCatalog };
  channelDeferred: boolean;
  conversation?: { title: string | null; kind: string };
  providerAccount?: { label: string; providerId: string };
  sources: { sources: { sources: AgentSource } };
}) {
  const skills = sources.sources.sources.skills;
  const mcpServers = sources.sources.sources.mcpServers;
  const selectedCapabilities = capabilities.capabilities.capabilities;
  const capabilityLabels = new Map<string, string>(
    (capabilities.catalog.capabilities ?? []).map(
      (capability) =>
        [`${capability.id}:${capability.version}`, capability.label] as const,
    ),
  );
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <ReviewCard
        title="Identity & behavior"
        lines={[
          ['Name', agent.name],
          ['Role snapshot', agent.roleName ?? 'No role selected'],
          ['Model', agent.modelAlias ?? 'Deployment default'],
          ['Instructions', 'Not configured'],
        ]}
      />
      <ReviewCard
        title="Sources"
        lines={[
          [
            'Skills',
            skills.length
              ? skills.map((item) => item.name ?? item.id).join(', ')
              : 'None selected',
          ],
          [
            'MCP servers',
            mcpServers.length
              ? mcpServers.map((item) => item.name ?? item.id).join(', ')
              : 'None selected',
          ],
        ]}
      />
      <ReviewCard
        title="Allowed capabilities"
        lines={
          selectedCapabilities.length
            ? selectedCapabilities.map((capability) => [
                capabilityLabels.get(
                  `${capability.id}:${capability.version}`,
                ) ?? capability.id,
                capability.id.includes('write') ? 'Write' : 'Read',
              ])
            : [['Access', 'None selected']]
        }
      />
      <ReviewCard
        title="Channel deployment"
        lines={
          channelDeferred
            ? [['Channel setup', 'Deferred · add from this AI employee later']]
            : [
                ['Channel account', providerAccount?.label ?? 'Not selected'],
                [
                  'Conversation',
                  conversation
                    ? `${conversation.title ?? 'Untitled'} · ${conversation.kind}`
                    : 'Not selected',
                ],
              ]
        }
      />
      <section className="rounded-lg border border-border p-4">
        <h3 className="m-0 text-sm font-semibold">Activation</h3>
        <p className="mt-3 mb-0 rounded-lg border border-status-attention/40 bg-status-attention-soft p-3 text-sm">
          {channelDeferred ? (
            <>
              Source and capability changes are{' '}
              <strong>available next run</strong>. No conversation is installed
              yet.
            </>
          ) : (
            <>
              Saving installs this AI employee in the selected conversation.
              Send a real message afterward to verify a reply.
            </>
          )}
        </p>
        <div className="mt-3 grid grid-cols-[1fr_auto_1fr_auto_1fr] items-center gap-2 rounded-lg border border-border bg-surface-muted p-3 text-center text-xs">
          <span>
            <strong className="block">{agent.roleName ?? 'None'}</strong>
            <small className="text-text-secondary">Role snapshot</small>
          </span>
          <span>→</span>
          <span>
            <strong className="block">
              {skills.length + mcpServers.length} selected
            </strong>
            <small className="text-text-secondary">Sources</small>
          </span>
          <span>→</span>
          <span>
            <strong className="block">
              {selectedCapabilities.length} allowed
            </strong>
            <small className="text-text-secondary">Capabilities</small>
          </span>
        </div>
      </section>
    </div>
  );
}

function formatCredentialLabel(key: string): string {
  return key
    .replaceAll('_', ' ')
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

function parseMemberIds(value: string): string[] {
  return [
    ...new Set(
      value
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ].sort((left, right) => left.localeCompare(right));
}

function appendMemberId(value: string, memberId: string): string {
  return [...new Set([...parseMemberIds(value), memberId])].join(', ');
}

function sameMemberIds(left: string[], right: string[]): boolean {
  return (
    left.length === right.length &&
    left.every((memberId, index) => memberId === right[index])
  );
}

function ReviewCard({
  title,
  lines,
}: {
  title: string;
  lines: [string, string][];
}) {
  return (
    <section className="rounded-lg border border-border p-4">
      <h3 className="m-0 text-sm font-semibold">{title}</h3>
      <dl className="mt-3">
        {lines.map(([label, value]) => (
          <div
            className="flex min-h-8 items-center justify-between gap-4 border-t border-border py-2 text-sm first:border-t-0 first:pt-0"
            key={label}
          >
            <dt>{label}</dt>
            <dd className="m-0 text-right font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
