import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { AlertTriangle, FileBox, PackageCheck, WifiOff } from 'lucide-react';
import { useState } from 'react';

import { titleCaseLabel } from '../../../lib/utils';
import { PageState } from '../../../ui/compositions/page-state';
import { Badge } from '../../../ui/primitives/badge';
import { Button } from '../../../ui/primitives/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../../ui/primitives/dialog';
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '../../../ui/primitives/tabs';
import { skillTabs, type SkillTab } from '../operations-search';
import {
  skillFileQuery,
  skillFilesQuery,
  type BrowserSkill,
  type BrowserSkillFileMetadata,
} from '../skills-queries';

const dateTimeFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function SkillDetailDialog({
  canManage,
  onClose,
  onManageAttachments,
  onReturnFocus,
  onTabChange,
  receipt,
  skill,
  sourceLabel,
  tab,
}: {
  canManage: boolean;
  onClose: () => void;
  onManageAttachments: (trigger: HTMLButtonElement) => void;
  onReturnFocus: () => void;
  onTabChange: (tab: SkillTab) => void;
  receipt?: string;
  skill: BrowserSkill;
  sourceLabel: string;
  tab: SkillTab;
}) {
  const [requestedFilePath, setRequestedFilePath] = useState<string>();
  const filesQuery = useQuery(skillFilesQuery(skill.id, tab === 'files'));
  const selectedFile =
    filesQuery.data?.files.find((file) => file.path === requestedFilePath) ??
    filesQuery.data?.files[0];
  const fileQuery = useQuery(
    skillFileQuery(skill.id, selectedFile?.path, tab === 'files'),
  );

  const tabs = {
    overview: { label: 'Overview' },
    files: { label: 'Files', count: filesQuery.data?.files.length },
    actions: { label: 'Actions', count: skill.actions.length },
    agents: { label: 'AI employees', count: skill.attachedAgents.length },
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="max-h-[calc(100dvh-32px)] w-[min(760px,calc(100%-2rem))] max-w-none gap-0 overflow-y-auto p-0 sm:max-w-none"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onReturnFocus();
        }}
      >
        <DialogHeader className="gap-1.5 border-b border-border px-5 py-4">
          <div className="flex flex-wrap items-center gap-2 pr-8">
            <DialogTitle className="text-sm leading-snug wrap-anywhere">
              {titleCaseLabel(skill.name)}
            </DialogTitle>
            <Badge
              className={
                skill.status === 'installed'
                  ? 'text-status-attention'
                  : undefined
              }
              variant={skill.status === 'installed' ? 'success' : 'neutral'}
            >
              {titleCaseLabel(skill.status)}
            </Badge>
          </div>
          <DialogDescription className="wrap-anywhere text-text-secondary">
            {skill.description ?? 'No description provided.'}
          </DialogDescription>
        </DialogHeader>
        <Tabs
          className="min-w-0 flex-col gap-0"
          value={tab}
          onValueChange={(value) => {
            const next = skillTabs.find((candidate) => candidate === value);
            if (next) onTabChange(next);
          }}
        >
          <TabsList
            aria-label="Skill details"
            className="flex h-auto min-h-14 max-w-full flex-wrap justify-start gap-0 border-b border-border px-1 py-1"
            variant="line"
          >
            {Object.entries(tabs).map(([value, option]) => (
              <TabsTrigger
                className="h-auto min-h-9 flex-none px-2.5 text-text-secondary transition-none after:inset-x-0 after:bottom-0 after:h-0.5 after:transition-none aria-selected:text-text aria-selected:after:opacity-100 dark:text-text-secondary dark:aria-selected:text-text sm:px-3"
                key={value}
                value={value}
              >
                {option.label}
                {'count' in option && option.count !== undefined ? (
                  <span aria-hidden="true" className="font-mono text-xs">
                    {option.count}
                  </span>
                ) : null}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent
            className="p-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            value="overview"
          >
            <OverviewTab skill={skill} sourceLabel={sourceLabel} />
          </TabsContent>
          <TabsContent
            className="p-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            value="files"
          >
            <FilesTab
              fileQuery={fileQuery}
              filesQuery={filesQuery}
              onFileSelect={setRequestedFilePath}
              selectedFilePath={selectedFile?.path}
            />
          </TabsContent>
          <TabsContent
            className="p-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            value="actions"
          >
            <ActionsTab skill={skill} />
          </TabsContent>
          <TabsContent
            className="grid gap-3 p-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            value="agents"
          >
            {canManage && skill.status === 'installed' ? (
              <Button
                className="justify-self-start"
                onClick={(event) => onManageAttachments(event.currentTarget)}
                size="sm"
                variant="secondary"
              >
                Manage attachments
              </Button>
            ) : null}
            <p
              aria-atomic="true"
              aria-live="polite"
              className={
                receipt
                  ? 'm-0 rounded-lg border border-status-success/40 bg-status-success-soft p-3 text-text'
                  : 'sr-only'
              }
            >
              {receipt ?? ''}
            </p>
            <AgentsTab skill={skill} />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function OverviewTab({
  skill,
  sourceLabel,
}: {
  skill: BrowserSkill;
  sourceLabel: string;
}) {
  const facts = [
    ['Source', sourceLabel],
    ['Package size', `${skill.sizeBytes.toLocaleString()} bytes`],
    ['Installed', dateTimeFormatter.format(new Date(skill.createdAt))],
    ['Last updated', dateTimeFormatter.format(new Date(skill.updatedAt))],
  ];
  return (
    <div className="grid gap-5">
      <div>
        <h3 className="m-0 text-sm font-medium text-text">Package overview</h3>
        <p className="mt-1 mb-0 text-sm leading-6 text-text-secondary">
          Open AI employees to see where the skill is attached.
        </p>
      </div>
      <dl className="m-0 grid gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-2">
        {facts.map(([label, value]) => (
          <div className="bg-surface-muted p-3" key={label}>
            <dt className="font-mono text-[10px] font-medium tracking-wide text-text-secondary">
              {label}
            </dt>
            <dd className="mt-1 mb-0 text-sm text-text">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function FilesTab({
  fileQuery,
  filesQuery,
  onFileSelect,
  selectedFilePath,
}: {
  fileQuery: UseQueryResult<{
    file: BrowserSkillFileMetadata & { content: string | null };
  }>;
  filesQuery: UseQueryResult<{ files: BrowserSkillFileMetadata[] }>;
  onFileSelect: (path: string) => void;
  selectedFilePath?: string;
}) {
  const files = filesQuery.data?.files;

  if (filesQuery.isPaused || fileQuery.isPaused) {
    return (
      <PageState
        description="Reconnect to load the skill files."
        icon={<WifiOff aria-hidden="true" />}
        kind="offline"
        title="Skill files are offline"
      />
    );
  }
  if (filesQuery.isPending) {
    return (
      <PageState
        description="Reading package file metadata."
        icon={<FileBox aria-hidden="true" />}
        kind="loading"
        title="Loading files"
      />
    );
  }
  if (filesQuery.isError) {
    return (
      <PageState
        action={
          <Button onClick={() => void filesQuery.refetch()}>Retry</Button>
        }
        description="Select Retry to load the file list again."
        icon={<AlertTriangle aria-hidden="true" />}
        kind="error"
        title="Files could not be loaded"
      />
    );
  }
  if (!files?.length) {
    return (
      <PageState
        description="This package has no inspectable files."
        icon={<FileBox aria-hidden="true" />}
        kind="empty"
        title="No files"
      />
    );
  }
  return (
    <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      <div className="overflow-hidden rounded-lg border border-border">
        <ul className="m-0 grid max-h-[28rem] list-none divide-y divide-border overflow-y-auto p-0">
          {files.map((item) => (
            <li key={item.path}>
              <button
                aria-current={
                  selectedFilePath === item.path ? 'true' : undefined
                }
                className={`grid w-full gap-1 px-3 py-2.5 text-left focus-visible:outline-offset-[-2px] active:bg-surface-strong ${
                  selectedFilePath === item.path
                    ? 'bg-surface-strong'
                    : 'hover:bg-surface-muted'
                }`}
                onClick={() => onFileSelect(item.path)}
                type="button"
              >
                <span className="break-all font-mono text-xs text-text">
                  {item.path}
                </span>
                <span className="text-[11px] text-text-secondary">
                  {item.isText ? 'Text' : 'Binary'} ·{' '}
                  {item.sizeBytes.toLocaleString()} bytes
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <FilePreview
        error={fileQuery.isError}
        file={fileQuery.data?.file}
        loading={fileQuery.isPending}
        onRetry={() => void fileQuery.refetch()}
      />
    </div>
  );
}

function FilePreview({
  error,
  file,
  loading,
  onRetry,
}: {
  error: boolean;
  file?: BrowserSkillFileMetadata & { content: string | null };
  loading: boolean;
  onRetry: () => void;
}) {
  if (loading) {
    return (
      <PageState
        description="Reading the selected file."
        icon={<FileBox aria-hidden="true" />}
        kind="loading"
        title="Loading preview"
      />
    );
  }
  if (error || !file) {
    return (
      <PageState
        action={
          <Button onClick={onRetry} size="sm" variant="secondary">
            Retry
          </Button>
        }
        description="Select Retry to load the file again or choose another file."
        icon={<AlertTriangle aria-hidden="true" />}
        kind="error"
        title="Preview could not be loaded"
      />
    );
  }
  if (!file.isText) {
    return (
      <div className="min-h-48 rounded-lg border border-border bg-surface-muted p-4">
        <p className="m-0 text-sm font-medium text-text">Binary file</p>
        <p className="mt-1 mb-4 text-sm text-text-secondary">
          Binary contents are not displayed.
        </p>
        <dl className="m-0 grid gap-2 text-xs">
          <div>
            <dt className="text-text-secondary">Content type</dt>
            <dd className="m-0 text-text">{file.contentType ?? 'Unknown'}</dd>
          </div>
          <div>
            <dt className="text-text-secondary">Size</dt>
            <dd className="m-0 text-text">
              {file.sizeBytes.toLocaleString()} bytes
            </dd>
          </div>
        </dl>
      </div>
    );
  }
  return (
    <pre
      aria-label={`${file.path} text preview`}
      tabIndex={0}
      className="m-0 max-h-[28rem] min-h-48 overflow-auto rounded-lg border border-border bg-surface-muted p-4 font-mono text-xs leading-5 wrap-anywhere whitespace-pre-wrap text-text"
    >
      {file.content}
    </pre>
  );
}

function ActionsTab({ skill }: { skill: BrowserSkill }) {
  if (!skill.actions.length) {
    return (
      <PageState
        description="This skill does not declare any actions."
        icon={<PackageCheck aria-hidden="true" />}
        kind="empty"
        title="No declared actions"
      />
    );
  }
  return (
    <div className="grid gap-3">
      <p className="m-0 rounded-md border border-status-attention/40 bg-status-attention-soft px-3 py-2.5 text-xs leading-5 text-status-attention">
        Review permissions for these actions in the AI employee’s Access tab.
      </p>
      {skill.actions.map((action) => (
        <article
          className="grid gap-4 rounded-lg border border-border bg-surface-muted p-4 wrap-anywhere"
          key={action.id}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="m-0 text-sm font-medium text-text">
                {action.displayName}
              </h3>
              <p className="mt-1 mb-0 font-mono text-[11px] text-text-secondary">
                {action.capabilityId}
              </p>
            </div>
            <Badge
              className="text-text"
              variant={
                action.risk === 'admin'
                  ? 'danger'
                  : action.risk === 'write'
                    ? 'attention'
                    : 'neutral'
              }
            >
              {action.risk} risk
            </Badge>
          </div>
          <dl className="m-0 grid gap-3 sm:grid-cols-2">
            <div>
              <dt className="text-xs font-medium text-text">Can</dt>
              <dd className="mt-1 mb-0 text-sm leading-6 text-text-secondary">
                {action.can}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-text">Cannot</dt>
              <dd className="mt-1 mb-0 text-sm leading-6 text-text-secondary">
                {action.cannot}
              </dd>
            </div>
          </dl>
          <MetadataList
            empty="No credentials required"
            items={action.requiredCredentialNames}
            label="Required credentials"
          />
          <MetadataList
            empty="No network hosts declared"
            items={action.networkHosts}
            label="Network hosts"
          />
        </article>
      ))}
    </div>
  );
}

function MetadataList({
  empty,
  items,
  label,
}: {
  empty: string;
  items: readonly string[];
  label: string;
}) {
  return (
    <div>
      <h4 className="m-0 text-xs font-medium text-text">{label}</h4>
      {items.length ? (
        <ul className="mt-2 mb-0 flex list-none flex-wrap gap-1.5 p-0">
          {items.map((item) => (
            <li key={item}>
              <Badge className="font-mono" variant="outline">
                {item}
              </Badge>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 mb-0 text-xs text-text-secondary">{empty}</p>
      )}
    </div>
  );
}

function AgentsTab({ skill }: { skill: BrowserSkill }) {
  if (!skill.attachedAgents.length) {
    return (
      <PageState
        description="Attach this skill to an AI employee to make it available to them."
        icon={<PackageCheck aria-hidden="true" />}
        kind="empty"
        title="No attached AI employees"
      />
    );
  }
  return (
    <div className="grid gap-3">
      <p className="m-0 text-sm leading-6 text-text-secondary">
        Open an AI employee’s Access tab to review its permissions.
      </p>
      <ul className="m-0 grid list-none divide-y divide-border overflow-hidden rounded-lg border border-border p-0">
        {skill.attachedAgents.map((agent) => (
          <li
            className="flex flex-wrap items-center justify-between gap-3 bg-surface-muted px-4 py-3"
            key={agent.id}
          >
            <div className="flex min-w-0 items-center gap-2">
              <span className="text-sm font-medium wrap-anywhere text-text">
                {agent.name}
              </span>
              <Badge
                className={
                  agent.status === 'active'
                    ? 'text-status-attention'
                    : undefined
                }
                variant={agent.status === 'active' ? 'success' : 'neutral'}
              >
                {titleCaseLabel(agent.status)}
              </Badge>
            </div>
            <Link
              className="text-xs font-medium text-text underline-offset-4 hover:underline"
              params={{ agentId: agent.id }}
              search={{ tab: 'access' }}
              to="/agents/$agentId"
            >
              Open AI employee access
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
