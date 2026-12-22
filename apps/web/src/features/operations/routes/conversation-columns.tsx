import { Link } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';

import { ConversationKindIcon } from '../../../ui/compositions/conversation-kind-icon';
import { EmployeeChips } from '../../../ui/compositions/employee-chips';
import { ProviderMark } from '../../../ui/compositions/provider-mark';
import { StatusBadge } from '../../../ui/compositions/status-badge';
import type { ChannelConversation } from '../../channel-accounts/channel-account-queries';

/** The name shown and sorted by, so an untitled direct chat reads as one. */
export function conversationName({ title, kind }: ChannelConversation) {
  return (
    title || (kind === 'direct' ? 'Direct message' : 'Untitled conversation')
  );
}

export const conversationColumns: ColumnDef<ChannelConversation>[] = [
  {
    id: 'title',
    accessorFn: conversationName,
    header: 'Conversation',
    cell: ({ row, getValue }) => (
      <div className="flex min-w-0 items-center gap-2">
        <ConversationKindIcon kind={row.original.kind} />
        <Link
          className="grid min-h-9 content-center text-text no-underline hover:underline"
          params={{ conversationId: row.original.id }}
          to="/conversations/$conversationId"
        >
          <span className="font-medium wrap-anywhere">
            {String(getValue())}
          </span>
        </Link>
      </div>
    ),
  },
  {
    id: 'chatApp',
    header: 'Chat app',
    enableSorting: false,
    cell: ({ row: { original } }) =>
      original.chatApp ? (
        <ProviderMark
          providerId={original.chatApp.id}
          label={original.chatApp.label}
        />
      ) : (
        <span className="text-text-secondary">Unknown chat app</span>
      ),
  },
  {
    id: 'workspace',
    header: 'Workspace',
    enableSorting: false,
    cell: ({ row: { original } }) =>
      original.workspace ? (
        <span className="wrap-anywhere">{original.workspace}</span>
      ) : null,
  },
  {
    id: 'employees',
    header: 'AI employees',
    enableSorting: false,
    cell: ({ row: { original } }) => (
      <EmployeeChips
        variant="plain"
        emptyLabel="No AI employee"
        employees={original.employees}
      />
    ),
  },
  {
    accessorKey: 'status',
    header: 'Status',
    cell: ({ getValue }) => <StatusBadge status={String(getValue())} />,
  },
  {
    id: 'updated',
    accessorFn: (item) => Date.parse(item.updatedAt),
    header: 'Updated',
    cell: ({ row }) => (
      <time dateTime={row.original.updatedAt}>
        {new Date(row.original.updatedAt).toLocaleString()}
      </time>
    ),
  },
];
