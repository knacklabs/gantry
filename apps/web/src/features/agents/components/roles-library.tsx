import type { UseQueryResult } from '@tanstack/react-query';
import { BookOpen, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';

import { PageState } from '../../../ui/compositions/page-state';
import { Button } from '../../../ui/primitives/button';
import { Input } from '../../../ui/primitives/input';
import { TableFrame } from '../../../ui/compositions/table-frame';
import { TablePager } from '../../../ui/compositions/table-pager';
import { AgentDetailReadState } from '../detail/agent-detail-read-state';
import type { BrowserPage, BrowserRole } from '../agents-queries';
import { BuiltInRoles } from './built-in-roles';
import { CustomRolesTable } from './custom-roles-table';
import { RoleEditorDialog, type RoleEditorTarget } from './role-editor-dialog';

export function RolesLibrary({
  builtIns,
  customRoles,
  page,
  pageSize,
  search,
  onPageChange,
  onPageSizeChange,
  onSearchChange,
}: {
  builtIns: UseQueryResult<BrowserPage<BrowserRole>>;
  customRoles: UseQueryResult<BrowserPage<BrowserRole>>;
  page: number;
  pageSize: number;
  search: string;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  onSearchChange: (search: string) => void;
}) {
  const [editor, setEditor] = useState<RoleEditorTarget>();
  const [query, setQuery] = useState(search);
  useEffect(() => setQuery(search), [search]);
  useEffect(() => {
    if (query === search) return;
    const timeout = window.setTimeout(() => onSearchChange(query), 350);
    return () => window.clearTimeout(timeout);
  }, [onSearchChange, query, search]);
  const duplicate = (role: BrowserRole) =>
    setEditor({
      mode: 'create',
      seed: {
        ...role,
        name: `${role.name} copy`,
        sourceRoleId: role.id,
      },
    });

  const data = customRoles.data;
  const filtered = Boolean(search.trim());
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3">
      <section className="grid min-w-0 grid-cols-1 gap-3">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="m-0 text-sm font-medium">Built-in roles</h2>
            <p className="mt-1 mb-0 text-xs text-text-secondary">
              Canonical Gantry role prompts. Visible, stable, and read-only.
            </p>
          </div>
          <Button size="sm" onClick={() => setEditor({ mode: 'create' })}>
            <Plus size={14} aria-hidden="true" />
            New custom role
          </Button>
        </div>
        {!builtIns.data || builtIns.isError ? (
          <AgentDetailReadState label="built-in roles" query={builtIns} />
        ) : (
          <BuiltInRoles
            roles={builtIns.data.data}
            onView={(role) => setEditor({ mode: 'view', role })}
          />
        )}
      </section>
      <section className="overflow-hidden rounded-lg border border-border bg-surface shadow-panel">
        <header className="flex min-h-[var(--table-panel-header-height)] flex-wrap items-center justify-between gap-4 border-b border-border px-[var(--table-panel-padding-inline)] py-3">
          <div>
            <h2 className="m-0 text-[13px] font-medium text-text">
              Custom roles
            </h2>
            <p className="mt-1 mb-0 text-[length:var(--table-meta-font-size)] text-text-secondary">
              Reusable templates · edits affect future AI employees only
            </p>
          </div>
          <div className="w-full sm:w-56">
            <label className="sr-only" htmlFor="role-search">
              Search custom roles
            </label>
            <Input
              id="role-search"
              className="h-9 bg-surface px-3 text-[13px]"
              placeholder="Search custom roles…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        </header>
        <TableFrame
          label="Custom roles"
          page={page}
          scrollResetKey={JSON.stringify([pageSize, search])}
          pager={
            <TablePager
              label="Custom roles"
              page={page}
              pageSize={pageSize}
              onPageChange={onPageChange}
              onPageSizeChange={onPageSizeChange}
              {...(data
                ? { total: data.total }
                : { hasNext: false, disabled: true })}
            />
          }
        >
          {!data || customRoles.isError ? (
            <AgentDetailReadState label="custom roles" query={customRoles} />
          ) : data.data.length ? (
            <CustomRolesTable
              roles={data.data}
              onView={(role) => setEditor({ mode: 'view', role })}
              onEdit={(role) => setEditor({ mode: 'edit', role })}
              onDuplicate={duplicate}
            />
          ) : page > 1 ? (
            <PageState kind="loading" title="Loading custom roles" />
          ) : (
            <PageState
              kind="empty"
              icon={<BookOpen aria-hidden="true" />}
              title={
                filtered ? 'No matching custom roles.' : 'No custom roles yet.'
              }
              description={
                filtered
                  ? 'Try a different search.'
                  : 'Create a custom role to reuse instructions for AI employees.'
              }
            />
          )}
        </TableFrame>
      </section>
      <RoleEditorDialog
        target={editor}
        onOpenChange={(open) => !open && setEditor(undefined)}
      />
    </div>
  );
}
