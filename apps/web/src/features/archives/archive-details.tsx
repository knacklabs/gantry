import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Paperclip } from 'lucide-react';
import { useState } from 'react';

import { ConfirmDialog } from '../../ui/compositions/confirm-dialog';
import { Button } from '../../ui/primitives/button';
import { toast } from '../../ui/primitives/toast';
import {
  archivesQuery,
  conversationQuery,
  deleteArchive,
  detailQuery,
  type Details,
} from './archive-queries';
import { ArchiveState, ArchiveTime, countLabel } from './archive-state';

const labels = {
  conversations: 'Conversations and messages',
  memory: 'Memory',
  everything: 'Everything',
};

export function ArchiveDetails({
  id,
  onDeleted,
}: {
  id: string;
  onDeleted: () => Promise<void>;
}) {
  const query = useQuery(detailQuery(id));
  const archive = query.data;
  const client = useQueryClient();
  const [target, setTarget] = useState<keyof typeof labels>();
  const deletion = useMutation({
    networkMode: 'always',
    mutationFn: (kind: keyof typeof labels) => deleteArchive(id, kind),
    onSuccess: async ({ cleanupFailed }, kind) => {
      const result = labels[kind] + ' deleted';
      if (cleanupFailed.length) {
        toast.warning(result, {
          description: (
            <div className="wrap-anywhere">
              Gantry could not remove these files: {cleanupFailed.join(', ')}
            </div>
          ),
        });
      } else toast.success(result);
      if (kind === 'everything' || archive?.kindsKept.length === 1)
        return onDeleted();

      await client.invalidateQueries({
        queryKey: detailQuery(id).queryKey,
        exact: true,
      });
      setTarget(undefined);
      void client.invalidateQueries({
        queryKey: archivesQuery.queryKey,
        exact: true,
      });
    },
  });
  if (!archive || query.isError) return <ArchiveState query={query} />;
  return (
    <>
      <header className="pr-8">
        <h2 className="m-0 text-section font-medium">{archive.name}</h2>
        <p className="mt-1 mb-0 text-text-secondary">
          Deleted <ArchiveTime date={archive.deletedAt} />
        </p>
      </header>
      {archive.kindsKept.map((kind) => (
        <section className="border-t border-border pt-4" key={kind}>
          <div className="mb-2 flex items-center justify-between gap-4">
            <h3 className="m-0 text-base font-medium">{labels[kind]}</h3>
            <Button
              variant="ghost"
              className="min-h-11 text-text-secondary hover:text-danger"
              aria-label={'Delete ' + labels[kind].toLowerCase()}
              onClick={() => setTarget(kind)}
            >
              Delete
            </Button>
          </div>
          {kind === 'conversations' ? (
            <Conversations archive={archive} />
          ) : archive.memory.length ? (
            <dl className="m-0 divide-y divide-border">
              {archive.memory.map((item) => (
                <div key={item.id} className="py-3">
                  <dt className="flex flex-wrap items-baseline gap-x-2 font-medium">
                    <span>{item.key}</span>
                    <span className="text-meta font-normal text-text-secondary">
                      {item.kind}
                    </span>
                  </dt>
                  <dd className="mt-1 ml-0 whitespace-pre-wrap text-text-secondary">
                    {item.value}
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <p>No memory items were kept.</p>
          )}
        </section>
      ))}
      <footer className="mt-auto flex justify-end border-t border-border pt-4">
        <Button
          variant="destructive"
          className="min-h-11 text-[color-mix(in_srgb,var(--danger)_75%,var(--text))]"
          onClick={() => setTarget('everything')}
        >
          Delete everything
        </Button>
      </footer>
      {target && (
        <ConfirmDialog
          open
          size="form"
          variant="destructive"
          eyebrow="Archives"
          title={`Permanently delete ${labels[target].toLowerCase()} kept from ${archive.name}?`}
          description="You cannot undo this action."
          pending={deletion.isPending}
          error={deletion.error?.message}
          confirmLabel={
            deletion.isPending
              ? 'Deleting…'
              : target === 'everything'
                ? 'Delete everything'
                : 'Delete'
          }
          onConfirm={() => deletion.mutate(target)}
          onOpenChange={(open) => {
            if (!open) {
              deletion.reset();
              setTarget(undefined);
            }
          }}
        />
      )}
    </>
  );
}

function Conversations({ archive }: { archive: Details }) {
  const [selected, setSelected] = useState<string>();
  if (!archive.conversations.length) return <p>No conversations were kept.</p>;
  return (
    <ul className="m-0 list-none divide-y divide-border p-0">
      {archive.conversations.map(
        ({ conversationId, label, messageCount }, index) => {
          const expanded = selected === conversationId;
          return (
            <li key={conversationId}>
              <Button
                variant="ghost"
                className="h-auto min-h-11 w-full justify-start gap-3 px-0 py-2 text-left whitespace-normal"
                aria-expanded={expanded}
                onClick={() =>
                  setSelected(expanded ? undefined : conversationId)
                }
              >
                <ChevronDown
                  className={expanded ? '' : '-rotate-90'}
                  aria-hidden="true"
                />
                <span className="flex-1">
                  {label || 'Conversation ' + (index + 1)}
                </span>
                <span className="font-normal text-text-secondary tabular-nums">
                  {countLabel(messageCount, 'message')}
                </span>
              </Button>
              {expanded && (
                <Messages archive={archive} conversation={conversationId} />
              )}
            </li>
          );
        },
      )}
    </ul>
  );
}

const messageBatch = 100;

function Messages({
  archive,
  conversation,
}: {
  archive: Details;
  conversation: string;
}) {
  const [visible, setVisible] = useState(messageBatch);
  const query = useQuery(conversationQuery(archive.id, conversation));
  if (!query.data || query.isError) return <ArchiveState query={query} />;
  return (
    <>
      {query.data.length > visible && (
        <Button
          variant="ghost"
          className="min-h-11 w-full"
          onClick={() => setVisible((count) => count + messageBatch)}
        >
          Show earlier messages
        </Button>
      )}
      <ol className="m-0 list-none divide-y divide-border bg-surface-muted px-4">
        {query.data.slice(-visible).map((message) => (
          <li key={message.id} className="py-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-medium">
                {message.senderDisplayName ||
                  (message.direction === 'outbound'
                    ? archive.name
                    : 'Unknown sender')}
              </span>
              <span className="text-meta text-text-secondary">
                <ArchiveTime date={message.sentAt} />
              </span>
            </div>
            <p className="my-1 whitespace-pre-wrap">{message.text}</p>
            {message.attachments.map(({ name, type }, index) => (
              <div
                className="mt-2 flex items-center gap-2 text-text-secondary"
                key={index}
              >
                <Paperclip className="size-4 shrink-0" aria-hidden="true" />
                {name || type || 'Unnamed attachment'}
              </div>
            ))}
          </li>
        ))}
      </ol>
    </>
  );
}
