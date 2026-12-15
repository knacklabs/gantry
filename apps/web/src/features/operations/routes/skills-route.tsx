import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import {
  AlertTriangle,
  ArrowRight,
  PackageCheck,
  PackageOpen,
  SearchX,
  WifiOff,
} from 'lucide-react';
import { useRef, useState } from 'react';

import { titleCaseLabel } from '../../../lib/utils';
import { PageContainer } from '../../../ui/compositions/page-container';
import { PageHeader } from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { TextField } from '../../../ui/compositions/text-field';
import { Button } from '../../../ui/primitives/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardTitle,
} from '../../../ui/primitives/card';
import { skillInventoryQuery, type BrowserSkill } from '../skills-queries';
import { SkillDetailDialog } from './skill-detail-dialog';
import {
  SkillAttachmentsDialog,
  SkillInstallDialog,
} from './skills-admin-dialogs';

const SOURCE_LABELS: Record<BrowserSkill['source'], string> = {
  bundled: 'Bundled',
  agent_created: 'Created by an AI employee',
  admin_uploaded: 'Admin uploaded',
};
const attachmentsSaved =
  'Attachments saved. Changes apply on each AI employee’s next run.';

export function SkillsRoute() {
  const search = useSearch({ from: '/skills' });
  const navigate = useNavigate({ from: '/skills' });
  const inventoryQuery = useQuery(skillInventoryQuery);
  const canManage = inventoryQuery.data?.role === 'administrator';
  const skills = inventoryQuery.data?.skills ?? [];
  const [searchDraft, setSearchDraft] = useState<string>();
  const searchNavigation = useRef(0);
  const searchText = searchDraft ?? search.q;
  const query = searchText.trim().toLowerCase();
  const visibleSkills = skills.filter((skill) =>
    [
      skill.name,
      titleCaseLabel(skill.name),
      skill.description,
      skill.id,
      SOURCE_LABELS[skill.source],
      skill.status,
    ].some((value) => value?.toLowerCase().includes(query)),
  );
  const selectedSkill = skills.find((skill) => skill.id === search.skill);
  const searchRef = useRef<HTMLInputElement>(null);
  const detailTriggerRef = useRef<HTMLAnchorElement>(null);
  const installTriggerRef = useRef<HTMLButtonElement>(null);
  const attachmentReturnFocusRef = useRef<HTMLElement | null>(null);
  const [installOpen, setInstallOpen] = useState(false);
  const [attachmentSkill, setAttachmentSkill] = useState<BrowserSkill>();
  const [attachmentOpen, setAttachmentOpen] = useState(false);
  const [receiptSkillId, setReceiptSkillId] = useState<string>();

  function changeSearch(q: string) {
    setSearchDraft(q);
    const request = ++searchNavigation.current;
    void navigate({
      replace: true,
      search: (previous) => ({ ...previous, q }),
    }).finally(() => {
      if (searchNavigation.current === request) setSearchDraft(undefined);
    });
  }

  function closeDetails() {
    void navigate({
      search: (previous) => ({
        ...previous,
        skill: undefined,
        tab: 'overview',
      }),
    });
  }

  return (
    <PageContainer>
      <PageHeader
        action={
          canManage ? (
            <Button
              onClick={() => setInstallOpen(true)}
              ref={installTriggerRef}
            >
              Install skill
            </Button>
          ) : null
        }
        eyebrow="Configure"
        title="Skills"
        description="Inspect installed skill packages, their declared actions, and where they are attached."
      />

      {selectedSkill ? null : (
        <p
          aria-atomic="true"
          aria-live="polite"
          className={
            receiptSkillId
              ? 'm-0 rounded-lg border border-status-success/40 bg-status-success-soft px-4 py-3 text-sm text-text'
              : 'sr-only'
          }
        >
          {receiptSkillId ? attachmentsSaved : ''}
        </p>
      )}

      <div className="max-w-[420px]">
        <TextField
          className="placeholder:text-text-secondary"
          disabled={!inventoryQuery.data}
          id="skills-search"
          label="Search skills"
          name="q"
          onChange={(event) => changeSearch(event.target.value)}
          placeholder="Name, description, ID, source, or status"
          ref={searchRef}
          type="search"
          value={searchText}
        />
      </div>

      {inventoryQuery.isPaused ? (
        <PageState
          description="Reconnect to load the latest skills."
          icon={<WifiOff aria-hidden="true" />}
          kind="offline"
          title="Skills are offline"
        />
      ) : inventoryQuery.isPending ? (
        <PageState
          description="Reading the installed skill inventory."
          icon={<PackageCheck aria-hidden="true" />}
          kind="loading"
          title="Loading skills"
        />
      ) : inventoryQuery.isError ? (
        <PageState
          action={
            <Button onClick={() => void inventoryQuery.refetch()}>Retry</Button>
          }
          description="Select Retry to load the skills again."
          icon={<AlertTriangle aria-hidden="true" />}
          kind="error"
          title="Skills could not be loaded"
        />
      ) : null}

      {inventoryQuery.isSuccess && search.skill && !selectedSkill ? (
        <PageState
          action={<Button onClick={closeDetails}>Dismiss</Button>}
          description="This skill is unavailable. Choose a skill from the list."
          icon={<PackageOpen aria-hidden="true" />}
          kind="empty"
          title="Skill not found"
        />
      ) : null}

      {inventoryQuery.isSuccess && !skills.length ? (
        <PageState
          description="Installed skills will appear here when an administrator adds them."
          icon={<PackageOpen aria-hidden="true" />}
          kind="empty"
          title="No skills installed"
        />
      ) : null}
      {inventoryQuery.isSuccess &&
      skills.length > 0 &&
      !visibleSkills.length ? (
        <PageState
          description="Try a different name, description, ID, source, or status."
          icon={<SearchX aria-hidden="true" />}
          kind="empty"
          title="No skills match this search"
        />
      ) : null}

      {visibleSkills.length ? (
        <ul
          aria-label="Installed skill inventory"
          className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-4 p-0"
        >
          {visibleSkills.map((skill) => {
            const name = titleCaseLabel(skill.name);
            return (
              <li className="min-w-0" key={skill.id}>
                <Card className="h-full min-h-[154px] gap-3 rounded-panel bg-surface-muted px-4 wrap-anywhere ring-border-strong">
                  <CardTitle className="text-sm">
                    <h2 className="m-0">{name}</h2>
                  </CardTitle>
                  <CardContent className="flex flex-1 flex-col gap-3 px-0">
                    <CardDescription className="text-text-secondary">
                      {skill.description ?? 'No description provided.'}
                    </CardDescription>
                    <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs text-text-secondary">
                        {SOURCE_LABELS[skill.source]}
                      </span>
                      <Link
                        aria-label={`Manage ${name}`}
                        className="inline-flex items-center gap-1.5 text-sm text-status-attention underline-offset-4 hover:underline"
                        onClick={(event) => {
                          detailTriggerRef.current = event.currentTarget;
                        }}
                        search={{
                          q: searchText,
                          skill: skill.id,
                          tab: 'overview',
                        }}
                        to="/skills"
                      >
                        Manage{' '}
                        <ArrowRight aria-hidden="true" className="size-3.5" />
                      </Link>
                    </div>
                  </CardContent>
                </Card>
              </li>
            );
          })}
        </ul>
      ) : null}

      {selectedSkill ? (
        <SkillDetailDialog
          canManage={canManage}
          key={selectedSkill.id}
          onClose={closeDetails}
          onManageAttachments={(trigger) => {
            attachmentReturnFocusRef.current = trigger;
            setAttachmentSkill(selectedSkill);
            setAttachmentOpen(true);
          }}
          onReturnFocus={() => {
            const trigger = detailTriggerRef.current;
            detailTriggerRef.current = null;
            (trigger?.isConnected ? trigger : searchRef.current)?.focus();
          }}
          onTabChange={(tab) => {
            void navigate({ search: (previous) => ({ ...previous, tab }) });
          }}
          receipt={
            receiptSkillId === selectedSkill.id ? attachmentsSaved : undefined
          }
          skill={selectedSkill}
          sourceLabel={SOURCE_LABELS[selectedSkill.source]}
          tab={search.tab}
        />
      ) : null}

      {canManage ? (
        <>
          <SkillInstallDialog
            onAttachAgents={(skill) => {
              attachmentReturnFocusRef.current = installTriggerRef.current;
              setAttachmentSkill(skill);
              setAttachmentOpen(true);
            }}
            onOpenChange={setInstallOpen}
            onViewSkill={(skill) =>
              void navigate({
                search: (previous) => ({
                  ...previous,
                  q: '',
                  skill: skill.id,
                  tab: 'overview',
                }),
              })
            }
            open={installOpen}
            returnFocusRef={installTriggerRef}
          />
          <SkillAttachmentsDialog
            onOpenChange={setAttachmentOpen}
            onSaved={(skill) => setReceiptSkillId(skill.id)}
            open={attachmentOpen}
            returnFocusRef={attachmentReturnFocusRef}
            skill={attachmentSkill}
          />
        </>
      ) : null}
    </PageContainer>
  );
}
