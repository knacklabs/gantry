import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { Boxes, Lock } from 'lucide-react';
import { useState } from 'react';

import { ConsoleSearch } from '../../../ui/compositions/console-search';
import { DataTable } from '../../../ui/compositions/data-table';

import { PageContainer } from '../../../ui/compositions/page-container';
import {
  PageHeader,
  PageHeaderActions,
} from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { SelectField } from '../../../ui/compositions/select-field';
import { Badge } from '../../../ui/primitives/badge';
import { AgentDetailReadState } from '../../agents/detail/agent-detail-read-state';
import { modelsQuery, type CatalogModel } from '../runtime-queries';

export function ModelsRoute() {
  const search = useSearch({ from: '/runtime/models' });
  const navigate = useNavigate({ from: '/runtime/models' });
  const query = useQuery(modelsQuery);
  const models = query.data?.models ?? [];
  const providers = [
    ...new Set(models.map((model) => model.routeLabel)),
  ].sort();
  const provider = providers.includes(search.family) ? search.family : 'all';
  // The options come from the loaded catalog, so the dropdown waits for it.
  const ready = query.isSuccess && query.fetchStatus !== 'paused';

  return (
    <PageContainer>
      <PageHeader
        title="Models"
        description="Models your employees can use."
        action={
          ready && models.length ? (
            <PageHeaderActions>
              <SelectField
                size="compact"
                label="Provider"
                value={provider}
                options={[
                  { label: 'All providers', value: 'all' },
                  ...providers.map((label) => ({ label, value: label })),
                ]}
                onValueChange={(family) =>
                  void navigate({ search: { family } })
                }
              />
            </PageHeaderActions>
          ) : null
        }
      />
      <ModelCatalog query={query} provider={provider} />
    </PageContainer>
  );
}

function ModelCatalog({
  query,
  provider,
}: {
  query: UseQueryResult<{ models: CatalogModel[] } | null>;
  provider: string;
}) {
  if (!query.isSuccess || query.fetchStatus === 'paused') {
    return <AgentDetailReadState label="models" query={query} />;
  }
  if (!query.data) {
    return (
      <PageState
        kind="error"
        icon={<Lock aria-hidden="true" />}
        title="Access restricted"
        description="Ask your administrator for access to models."
      />
    );
  }
  if (!query.data.models.length) {
    return (
      <PageState
        kind="empty"
        icon={<Boxes aria-hidden="true" />}
        title="No models in the catalog"
        description="Ask your administrator to check the model catalog."
      />
    );
  }
  return <ModelTable models={query.data.models} provider={provider} />;
}

const columns: ColumnDef<CatalogModel>[] = [
  {
    accessorKey: 'displayName',
    header: 'Model',
    enableSorting: false,
    cell: ({ row: { original } }) => (
      <span className="font-medium wrap-anywhere text-text">
        {original.displayName}
      </span>
    ),
  },
  {
    accessorKey: 'routeLabel',
    header: 'Provider',
    enableSorting: false,
    cell: ({ row: { original } }) => (
      <span className="wrap-anywhere">{original.routeLabel}</span>
    ),
  },
  {
    accessorKey: 'available',
    header: 'Status',
    enableSorting: false,
    cell: ({ row: { original } }) => (
      <Badge
        className="text-text"
        variant={original.available ? 'success' : 'neutral'}
      >
        {original.available ? 'Configured' : 'Not configured'}
      </Badge>
    ),
  },
];

function ModelTable({
  models,
  provider,
}: {
  models: CatalogModel[];
  provider: string;
}) {
  const [q, setQ] = useState('');
  const term = q.trim().toLowerCase();
  const visible = models.filter(
    (model) =>
      (provider === 'all' || model.routeLabel === provider) &&
      `${model.displayName} ${model.routeLabel}`.toLowerCase().includes(term),
  );

  return (
    <>
      <ConsoleSearch
        id="model-search"
        label="Search models"
        placeholder="Model or provider"
        value={q}
        onChange={setQ}
      />
      <Panel className="min-w-0">
        <DataTable
          label="Models"
          columns={columns}
          data={visible}
          emptyMessage="No models match this search or provider. Try a different name or provider."
          filters={[provider, term]}
          onSortChange={() => undefined}
        />
      </Panel>
    </>
  );
}
