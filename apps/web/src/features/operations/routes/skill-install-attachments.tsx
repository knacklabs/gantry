import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import { notify } from '../../../ui/compositions/notify';
import { Button } from '../../../ui/primitives/button';
import {
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../../../ui/primitives/dialog';
import { invalidateAgentAccessViews } from '../../agents/agents-queries';
import { navigationSummaryQuery } from '../../navigation/navigation-summary-query';
import {
  replaceSkillAttachments,
  skillAttachmentsQuery,
  skillInventoryQuery,
  type BrowserSkill,
} from '../skills-queries';
import {
  attachedIds,
  MAX_SELECTED_AGENTS,
  SkillEmployeePicker,
  toggleAgentSelection,
} from './skill-attachments-dialog';

export function InstallAttachments({
  busy,
  onBusyChange,
  onClose,
  skill,
}: {
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
  skill: BrowserSkill;
}) {
  const queryClient = useQueryClient();
  const options = skillAttachmentsQuery(skill.id, true);
  const query = useQuery({ ...options, networkMode: 'always', retry: false });
  const skipRef = useRef<HTMLButtonElement>(null);
  const actionRef = useRef<HTMLButtonElement>(null);
  const [requested, setRequested] = useState<Set<string>>(new Set());
  const [failed, setFailed] = useState(false);
  const agents = query.data?.agents ?? [];
  const confirmed = query.data ? attachedIds(query.data) : new Set<string>();
  const pending = new Set(
    agents
      .filter((agent) => requested.has(agent.id) && !agent.attached)
      .map((agent) => agent.id),
  );
  const desired = new Set([...confirmed, ...pending]);
  const canSave = !busy && query.isSuccess && !query.isFetching;

  useEffect(() => {
    skipRef.current?.focus();
  }, []);

  useEffect(() => {
    if (failed && !busy) actionRef.current?.focus();
  }, [failed, busy]);

  function toggle(agentId: string) {
    if (!pending.has(agentId) && desired.size >= MAX_SELECTED_AGENTS) return;
    setRequested((current) => toggleAgentSelection(current, agentId));
  }

  async function save() {
    if (!canSave) return;
    if (!pending.size) {
      onClose();
      return;
    }
    onBusyChange(true);
    try {
      // The step rechecks after a lost response, so no connection toast.
      const result = await replaceSkillAttachments(skill.id, [...desired], {
        reportNetworkFailure: false,
      });
      queryClient.setQueryData(options.queryKey, result);
      notify.success('Skill attachments saved');
      onClose();
    } catch {
      // A write can commit before its response is lost. Confirm before offering Retry.
      const checked = await query.refetch();
      const stillMissing = checked.data?.agents.some(
        (agent) => pending.has(agent.id) && !agent.attached,
      );
      if (checked.isSuccess && !stillMissing) {
        notify.success('Skill attachments saved');
        onClose();
        return;
      }
      setFailed(true);
    } finally {
      void queryClient.invalidateQueries({
        queryKey: skillInventoryQuery.queryKey,
        exact: true,
      });
      void queryClient.invalidateQueries({
        queryKey: navigationSummaryQuery.queryKey,
      });
      for (const agentId of pending) {
        void invalidateAgentAccessViews(queryClient, agentId);
      }
      onBusyChange(false);
    }
  }

  const loadError = query.isError && !query.isFetching;
  return (
    <>
      <div className="grid gap-1 pr-7 max-sm:pr-9">
        <DialogTitle className="text-lg">Attach AI employees</DialogTitle>
        <DialogDescription className="wrap-anywhere text-text-secondary">
          {skill.name} is installed. Choose which AI employees receive its
          instructions on their next run.
        </DialogDescription>
      </div>
      <div className="grid gap-3">
        <p className="m-0 rounded-lg border border-border bg-surface-muted p-3 text-xs leading-5 text-text-secondary">
          To enable any actions declared by this skill, use each AI employee’s
          Access tab.
        </p>
        {loadError ? (
          <p className="m-0 text-sm text-danger" role="alert">
            Attachments could not be checked. Refresh attachments to check who
            has this skill.
          </p>
        ) : query.isFetching && !query.data ? (
          <p className="m-0 text-sm text-text-secondary" role="status">
            Loading attachments…
          </p>
        ) : query.isSuccess ? (
          <>
            <SkillEmployeePicker
              agents={agents}
              disabled={busy || failed || query.isFetching}
              locked={confirmed}
              onToggle={toggle}
              pending={failed ? pending : undefined}
              selected={failed ? confirmed : desired}
              skillName={skill.name}
            />
            {failed && pending.size ? (
              <p className="m-0 text-sm text-danger" role="alert">
                Some AI employees are still missing this skill. Retry to attach
                them.
              </p>
            ) : null}
          </>
        ) : null}
      </div>
      <DialogFooter className="max-sm:[&_button]:min-h-[44px]">
        {!failed || pending.size > 0 || loadError ? (
          <Button
            disabled={busy}
            onClick={onClose}
            ref={skipRef}
            variant="secondary"
          >
            {failed ? 'Close step' : 'Skip'}
          </Button>
        ) : null}
        {loadError ? (
          <Button onClick={() => void query.refetch()} ref={actionRef}>
            Refresh attachments
          </Button>
        ) : (
          <Button
            disabled={!canSave}
            onClick={() => void save()}
            ref={actionRef}
          >
            {busy ? 'Saving…' : failed && pending.size > 0 ? 'Retry' : 'Done'}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
