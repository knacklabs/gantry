import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CloudUpload } from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';

import { Button } from '../../../ui/primitives/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../../ui/primitives/dialog';
import { agentQueryKeys } from '../../agents/agents-queries';
import { navigationSummaryQuery } from '../../navigation/navigation-summary-query';
import {
  installSkillZip,
  skillInventoryQuery,
  type BrowserSkill,
} from '../skills-queries';
import { messageFor, returnFocus } from './skill-attachments-dialog';
import { InstallAttachments } from './skill-install-attachments';

export {
  MAX_SELECTED_AGENTS,
  SkillAttachmentsDialog,
  toggleAgentSelection,
} from './skill-attachments-dialog';

const MAX_ZIP_BYTES = 5 * 1024 * 1024;

export function SkillInstallDialog({
  onOpenChange,
  open,
  returnFocusRef,
}: {
  onAttachAgents: (skill: BrowserSkill) => void;
  onOpenChange: (open: boolean) => void;
  onViewSkill: (skill: BrowserSkill) => void;
  open: boolean;
  returnFocusRef: RefObject<HTMLElement | null>;
}) {
  const browseRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [installed, setInstalled] = useState<BrowserSkill>();

  useEffect(() => {
    if (!open) setInstalled(undefined);
  }, [open]);

  function changeOpen(next: boolean) {
    if (next || !busy) onOpenChange(next);
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent
        className="max-h-[calc(100dvh-32px)] w-[min(560px,calc(100vw-32px))] max-w-none overflow-y-auto sm:max-w-none sm:py-7 max-sm:[&>[data-slot=dialog-close]]:size-[44px]"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus(returnFocusRef);
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          browseRef.current?.focus();
        }}
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (busy) event.preventDefault();
        }}
        showCloseButton={!busy}
      >
        {installed ? (
          <InstallAttachments
            busy={busy}
            onBusyChange={setBusy}
            onClose={() => onOpenChange(false)}
            skill={installed}
          />
        ) : (
          <UploadSkill
            browseRef={browseRef}
            busy={busy}
            onBusyChange={setBusy}
            onCancel={() => changeOpen(false)}
            onInstalled={setInstalled}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function UploadSkill({
  browseRef,
  busy,
  onBusyChange,
  onCancel,
  onInstalled,
}: {
  browseRef: RefObject<HTMLButtonElement | null>;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onCancel: () => void;
  onInstalled: (skill: BrowserSkill) => void;
}) {
  const queryClient = useQueryClient();
  const inventory = useQuery(skillInventoryQuery);
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>();
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string>();
  const fileName = file?.name.slice(0, -4).trim().toLowerCase();
  const matchingName = inventory.data?.skills.find((skill) =>
    [skill.id.toLowerCase(), skill.name.toLowerCase()].includes(fileName ?? ''),
  )?.name;

  function choose(files: FileList | null) {
    const chosen = files?.[0];
    if (!chosen || busy) return;
    if (files?.length !== 1 || !chosen.name.toLowerCase().endsWith('.zip')) {
      setFile(undefined);
      setError('Choose one ZIP skill package.');
    } else if (chosen.size > MAX_ZIP_BYTES) {
      setFile(undefined);
      setError('The ZIP must be 5 MB or smaller. Choose a smaller file.');
    } else {
      setFile(chosen);
      setError(undefined);
    }
  }

  async function install() {
    if (!file || busy) return;
    onBusyChange(true);
    setError(undefined);
    try {
      const skill = await installSkillZip(file);
      queryClient.setQueryData(
        skillInventoryQuery.queryKey,
        (inventory) =>
          inventory && {
            ...inventory,
            skills: [
              skill,
              ...inventory.skills.filter(({ id }) => id !== skill.id),
            ],
          },
      );
      void queryClient.invalidateQueries({
        queryKey: skillInventoryQuery.queryKey,
      });
      void queryClient.invalidateQueries({
        queryKey: navigationSummaryQuery.queryKey,
      });
      for (const agent of skill.attachedAgents) {
        void queryClient.invalidateQueries({
          queryKey: [...agentQueryKeys.all, 'sources', agent.id],
        });
      }
      onInstalled(skill);
    } catch (caught) {
      void queryClient.invalidateQueries({
        queryKey: skillInventoryQuery.queryKey,
      });
      void queryClient.invalidateQueries({
        queryKey: navigationSummaryQuery.queryKey,
      });
      void queryClient.invalidateQueries({ queryKey: agentQueryKeys.all });
      setError(
        !navigator.onLine
          ? 'You’re offline. Reconnect, then try installing again.'
          : caught instanceof TypeError
            ? 'The skill ZIP could not be uploaded. Try again.'
            : messageFor(
                caught,
                'The skill ZIP could not be installed. Try again.',
              ),
      );
    } finally {
      onBusyChange(false);
    }
  }

  return (
    <>
      <div className="grid gap-1 pr-7 max-sm:pr-9">
        <DialogTitle className="text-lg">Install skill</DialogTitle>
        <DialogDescription className="text-text-secondary">
          Add a ZIP package to Gantry’s skill inventory, then choose which AI
          employees receive it.
        </DialogDescription>
      </div>
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void install();
        }}
      >
        <div className="grid gap-1.5">
          <label className="text-xs text-text" htmlFor="skill-zip">
            Choose a skill ZIP
          </label>
          <input
            accept=".zip,application/zip"
            disabled={busy}
            hidden
            id="skill-zip"
            onChange={(event) => {
              choose(event.currentTarget.files);
              event.currentTarget.value = '';
            }}
            ref={input}
            type="file"
          />
          <div
            className="grid justify-items-center gap-3 rounded-xl border-2 border-dashed border-border-strong bg-surface-muted p-6 text-center data-[dragging=true]:border-ring data-[dragging=true]:bg-surface-strong"
            data-dragging={dragging}
            onDragLeave={(event) => {
              if (
                !(event.relatedTarget instanceof Node) ||
                !event.currentTarget.contains(event.relatedTarget)
              ) {
                setDragging(false);
              }
            }}
            onDragOver={(event) => {
              event.preventDefault();
              if (!busy) setDragging(true);
            }}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              choose(event.dataTransfer.files);
            }}
          >
            <span className="grid size-10 place-items-center rounded-full bg-surface text-text-secondary">
              <CloudUpload aria-hidden="true" className="size-5" />
            </span>
            <div className="grid min-w-0 max-w-full gap-1">
              <p
                aria-live="polite"
                className="m-0 text-sm wrap-anywhere text-text"
              >
                {file?.name ?? 'Drag and drop your file here'}
              </p>
              <p
                className="m-0 text-xs text-text-secondary"
                id="skill-zip-hint"
              >
                ZIP only · Maximum 5 MB
              </p>
            </div>
            <Button
              aria-describedby="skill-zip-hint skill-update-warning"
              className="max-sm:min-h-[44px]"
              disabled={busy}
              onClick={() => input.current?.click()}
              ref={browseRef}
              size="sm"
              type="button"
              variant="secondary"
            >
              {file ? 'Choose a different file' : 'Browse files'}
            </Button>
          </div>
        </div>
        <p
          aria-live="polite"
          className={`m-0 text-xs leading-5 wrap-anywhere ${matchingName ? 'text-status-attention' : 'text-text-secondary'}`}
          id="skill-update-warning"
        >
          {matchingName ? `This filename matches “${matchingName}”. ` : ''}
          Installing a package with the same skill name updates it in place.
          Attached AI employees receive the updated instructions on their next
          run.
        </p>
        {error ? (
          <p className="m-0 text-sm text-danger" role="alert">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2 max-sm:[&_button]:min-h-[44px]">
          <Button
            disabled={busy}
            onClick={onCancel}
            type="button"
            variant="secondary"
          >
            Cancel
          </Button>
          <Button disabled={!file || busy} type="submit">
            {busy ? 'Installing…' : 'Install skill'}
          </Button>
        </div>
      </form>
    </>
  );
}
