import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';

import {
  agentCapabilitiesQuery,
  agentSourcesQuery,
  agentWorkflowMapQuery,
  invalidateAgentAccessViews,
} from './agents-queries';

describe('refreshing an employee after an attach or detach', () => {
  it('marks the sources, capabilities and workflow map of that employee stale', async () => {
    const client = new QueryClient();
    const views = [
      agentSourcesQuery,
      agentCapabilitiesQuery,
      agentWorkflowMapQuery,
    ];
    for (const view of views) {
      for (const agentId of ['changed', 'untouched']) {
        client.setQueryData<unknown>(view(agentId).queryKey, {});
      }
    }

    await invalidateAgentAccessViews(client, 'changed');

    for (const view of views) {
      expect(
        client.getQueryState(view('changed').queryKey)?.isInvalidated,
      ).toBe(true);
      expect(
        client.getQueryState(view('untouched').queryKey)?.isInvalidated,
      ).toBe(false);
    }
  });
});
