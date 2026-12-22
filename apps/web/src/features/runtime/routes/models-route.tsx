// forge-ui-ignore all-caps: the approved roster uses uppercase DM Mono column headings.
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { Boxes, Lock } from 'lucide-react';

import { PageContainer } from '../../../ui/compositions/page-container';
import { PageHeader } from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { SelectField } from '../../../ui/compositions/select-field';
import { TableFrame } from '../../../ui/compositions/table-frame';
import { TablePager } from '../../../ui/compositions/table-pager';
import { useLocalTablePage } from '../../../ui/compositions/use-local-table-page';
import { Badge } from '../../../ui/primitives/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../../ui/primitives/table';
import { AgentDetailReadState } from '../../agents/detail/agent-detail-read-state';
import { modelsQuery, type CatalogModel } from '../runtime-queries';

export function ModelsRoute() {
  return (
    <PageContainer>
      <PageHeader title="Models" description="Models your employees can use." />
      <ModelCatalog />
    </PageContainer>
  );
}

function ModelCatalog() {
  const search = useSearch({ from: '/runtime/models' });
  const navigate = useNavigate({ from: '/runtime/models' });
  const query = useQuery(modelsQuery);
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
  const { models } = query.data;
  if (!models.length) {
    return (
      <PageState
        kind="empty"
        icon={<Boxes aria-hidden="true" />}
        title="No models in the catalog"
        description="Ask your administrator to check the model catalog."
      />
    );
  }
  const providers = [
    ...new Set(models.map((model) => model.routeLabel)),
  ].sort();
  const provider = providers.includes(search.family) ? search.family : 'all';

  return (
    <ModelTable
      models={models}
      providers={providers}
      provider={provider}
      onProviderChange={(family) => void navigate({ search: { family } })}
    />
  );
}

const columnHeading =
  'px-2 font-medium text-text-secondary h-[var(--table-header-height)] sm:px-4 lg:px-7';
const modelCell =
  'h-[var(--table-row-height)] px-2 py-1 whitespace-normal wrap-anywhere sm:px-4 lg:px-7';

function ModelTable({
  models,
  providers,
  provider,
  onProviderChange,
}: {
  models: CatalogModel[];
  providers: string[];
  provider: string;
  onProviderChange: (provider: string) => void;
}) {
  const { rows, frame, pager } = useLocalTablePage(
    'Models',
    models.filter(
      (model) => provider === 'all' || model.routeLabel === provider,
    ),
  );

  return (
    <>
      <div className="w-full sm:w-56">
        <SelectField
          label="Provider"
          value={provider}
          options={[
            { label: 'All providers', value: 'all' },
            ...providers.map((label) => ({ label, value: label })),
          ]}
          onValueChange={(family) => {
            pager.onPageChange(1);
            onProviderChange(family);
          }}
        />
      </div>
      <Panel className="min-w-0 bg-surface-muted">
        <TableFrame
          {...frame}
          scrollResetKey={frame.scrollResetKey + provider}
          pager={<TablePager {...pager} />}
        >
          <Table aria-label="Models" className="min-w-[600px] table-fixed">
            <TableHeader className="bg-surface font-mono text-micro tracking-[0.1em] uppercase">
              <TableRow className="border-border transition-none hover:bg-transparent">
                <TableHead className={`${columnHeading} w-[40%]`} scope="col">
                  Model
                </TableHead>
                <TableHead className={`${columnHeading} w-[35%]`} scope="col">
                  Provider
                </TableHead>
                <TableHead className={columnHeading} scope="col">
                  Status
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows?.map((model) => (
                <TableRow
                  className="border-border transition-none hover:bg-surface-strong"
                  key={model.id}
                >
                  <TableCell
                    className={`${modelCell} text-entity font-semibold text-text`}
                  >
                    {model.displayName}
                  </TableCell>
                  <TableCell
                    className={`${modelCell} text-ui text-text-secondary`}
                  >
                    {model.routeLabel}
                  </TableCell>
                  <TableCell className={modelCell}>
                    <Badge
                      className="text-text"
                      variant={model.available ? 'success' : 'neutral'}
                    >
                      {model.available ? 'Configured' : 'Not configured'}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableFrame>
      </Panel>
    </>
  );
}
