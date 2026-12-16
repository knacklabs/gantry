import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { Archive } from 'lucide-react';
import { useRef } from 'react';

import { DataTable } from '../../ui/compositions/data-table';
import { PageContainer } from '../../ui/compositions/page-container';
import { PageHeader } from '../../ui/compositions/page-header';
import { PageState } from '../../ui/compositions/page-state';
import { Panel } from '../../ui/compositions/panel';
import { Dialog, DialogContent, DialogTitle } from '../../ui/primitives/dialog';
import { ArchiveDetails } from './archive-details';
import { archivesQuery, type Summary } from './archive-queries';
import { ArchiveState, ArchiveTime, countLabel } from './archive-state';

const route = '/settings/archives';
const columns: ColumnDef<Summary>[] = [
  {
    accessorKey: 'name',
    header: 'AI employee',
    cell: ({ row: { original } }) => (
      <Link
        className="grid min-h-11 content-center rounded-sm font-medium wrap-anywhere text-text hover:underline"
        data-archive-id={original.id}
        from={route}
        to={route}
        search={(prev) => ({ ...prev, archive: original.id })}
      >
        {original.name}
      </Link>
    ),
  },
  {
    accessorKey: 'deletedAt',
    header: 'Deleted',
    cell: ({ row }) => <ArchiveTime date={row.original.deletedAt} />,
  },
  {
    id: 'conversations',
    header: 'Conversations and messages',
    cell: ({ row: { original: a } }) =>
      a.kindsKept.includes('conversations') ? (
        <span className="tabular-nums">
          {countLabel(a.counts.conversations, 'conversation')} ·{' '}
          {countLabel(a.counts.messages, 'message')}
        </span>
      ) : (
        'Not kept'
      ),
  },
  {
    id: 'memory',
    header: 'Memory',
    cell: ({ row: { original: a } }) =>
      a.kindsKept.includes('memory') ? (
        <span className="tabular-nums">
          {countLabel(a.counts.memory, 'memory item')}
        </span>
      ) : (
        'Not kept'
      ),
  },
];

export function ArchivesRoute() {
  const { archive, page, sort, desc } = useSearch({ from: route });
  const navigate = useNavigate({ from: route });
  const query = useQuery(archivesQuery);
  const links = () =>
    Array.from(
      document.querySelectorAll<HTMLAnchorElement>('a[data-archive-id]'),
    );
  const position = useRef(0);
  const rememberPosition = () => {
    const rows = links();
    position.current = rows.findIndex(
      (link) => link.dataset.archiveId === archive,
    );
    return rows.length;
  };
  const remove = async () => {
    // Removing the only row on a later page takes us to the previous page.
    const goBack = rememberPosition() === 1 && (page ?? 1) > 1;
    if (goBack) position.current = -1;
    await query.refetch();
    close(goBack);
  };
  const close = (goBack = false) =>
    void navigate({
      search: (prev) => ({
        ...prev,
        page: goBack ? (prev.page ?? 1) - 1 : prev.page,
        archive: undefined,
      }),
      replace: true,
    });
  return (
    <PageContainer>
      <PageHeader
        id="archives-title"
        eyebrow="Settings"
        title="Archives"
        description="Review or permanently delete data kept from deleted AI employees. You cannot restore it."
      />
      {query.isPaused || query.isError ? <ArchiveState query={query} /> : null}
      {query.data?.length || (!query.isError && !query.isPaused) ? (
        <Panel className="min-w-0">
          <DataTable
            label="Archives"
            loadingLabel={query.isPending ? 'Loading archived data' : undefined}
            isBusy={query.isFetching}
            columns={columns}
            data={query.data ?? []}
            emptyMessage={
              <PageState
                kind="empty"
                icon={<Archive />}
                title="No archived data"
                description="When you delete an AI employee, untick conversations or memory to keep them here."
              />
            }
            page={page ?? 1}
            sort={sort ?? 'deletedAt'}
            descending={desc ?? true}
            onPageChange={(page) =>
              void navigate({ search: (prev) => ({ ...prev, page }) })
            }
            onSortChange={(column, desc) =>
              void navigate({
                search: {
                  sort: column === 'name' ? 'name' : 'deletedAt',
                  desc,
                },
              })
            }
            onRowClick={(row) =>
              void navigate({
                search: (prev) => ({ ...prev, archive: row.id }),
              })
            }
          />
        </Panel>
      ) : null}
      <Dialog
        open={!!archive}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogContent
          drawer
          aria-describedby={undefined}
          className="top-0 right-0 left-auto flex h-dvh w-full max-w-xl translate-x-0 translate-y-0 flex-col gap-5 overflow-y-auto rounded-none bg-surface wrap-anywhere text-text sm:p-6"
          onOpenAutoFocus={rememberPosition}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const rows = links();
            const row = rows[position.current] ?? rows.at(-1);
            if (row) row.focus();
            else {
              const heading = document.getElementById('archives-title');
              if (heading) {
                heading.tabIndex = -1;
                heading.focus();
              }
            }
          }}
        >
          <DialogTitle className="sr-only">Archived data</DialogTitle>
          {archive && (
            <ArchiveDetails key={archive} id={archive} onDeleted={remove} />
          )}
        </DialogContent>
      </Dialog>
    </PageContainer>
  );
}
