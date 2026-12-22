import { Check } from 'lucide-react';

import {
  SlackAppSetup,
  SlackTokenFields,
} from '../../../channel-accounts/slack-setup/slack-app-setup';
import { Button } from '../../../../ui/primitives/button';
import type { OnboardingStatusResponse } from '../../api-types';
import type { useWorkspace } from './use-workspace';

type WorkspaceState = ReturnType<typeof useWorkspace>;

function TokenForm({ state }: { state: WorkspaceState }) {
  const { form, pending, connect, edit } = state;
  return (
    <form noValidate onSubmit={connect} onChange={edit}>
      <fieldset disabled={Boolean(pending)}>
        <SlackTokenFields form={form} idPrefix="workspace" />
        <Button type="submit" className="workspace-primary">
          {pending === 'connect' ? 'Validating Slack…' : 'Connect'}
          <Check aria-hidden />
        </Button>
      </fieldset>
    </form>
  );
}

export function WorkspaceConnect({
  state,
  connected,
  status,
}: {
  state: WorkspaceState;
  connected: boolean;
  status: OnboardingStatusResponse;
}) {
  return (
    <SlackAppSetup
      createUrl={status.slackCreateManifestUrl}
      missingLinkMessage={
        <p role="alert">
          Reload saved progress to get your employee’s Slack app link.
        </p>
      }
      permissionGroups={status.slackPermissionGroups}
      employeeName={status.agent?.name}
      connected={connected}
    >
      {connected && !state.editing ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="workspace-connected">
            <Check aria-hidden />
            Slack connected
          </span>
          <Button
            type="button"
            variant="link"
            className="p-0 text-[12px] text-text-secondary underline"
            disabled={Boolean(state.pending)}
            onClick={state.reconnect}
          >
            Use different tokens
          </Button>
        </div>
      ) : (
        <TokenForm state={state} />
      )}
    </SlackAppSetup>
  );
}
