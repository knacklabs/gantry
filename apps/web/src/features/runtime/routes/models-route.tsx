import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { Boxes, Lock } from 'lucide-react';

import { PageContainer } from '../../../ui/compositions/page-container';
import { PageHeader } from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { SelectField } from '../../../ui/compositions/select-field';
import { StatusList } from '../../../ui/compositions/status-list';
import { Badge } from '../../../ui/primitives/badge';
import { AgentDetailReadState } from '../../agents/detail/agent-detail-read-state';
import { modelsQuery } from '../runtime-queries';

export function ModelsRoute() {
  return (
    <PageContainer>
      <PageHeader
        eyebrow="Runtime"
        title="Models"
        description="A model is configured when its provider has an active credential for this workspace."
      />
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
  const visible = models.filter(
    (model) => provider === 'all' || model.routeLabel === provider,
  );

  return (
    <Panel
      title="Model catalog"
      action={
        <div className="w-full sm:w-56">
          <SelectField
            label="Provider"
            value={provider}
            options={[
              { label: 'All providers', value: 'all' },
              ...providers.map((label) => ({ label, value: label })),
            ]}
            onValueChange={(family) => void navigate({ search: { family } })}
          />
        </div>
      }
    >
      <StatusList
        items={visible.map((model) => ({
          id: model.id,
          label: <span className="wrap-anywhere">{model.displayName}</span>,
          detail: <span className="wrap-anywhere">{model.routeLabel}</span>,
          tone: model.available ? 'success' : 'neutral',
          action: (
            <Badge
              className="text-text"
              variant={model.available ? 'success' : 'neutral'}
            >
              {model.available ? 'Configured' : 'Not configured'}
            </Badge>
          ),
        }))}
      />
    </Panel>
  );
}
