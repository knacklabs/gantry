import { CircleHelp } from 'lucide-react';

import { SideDrawer } from '../../../../ui/compositions/side-drawer';
import { Button } from '../../../../ui/primitives/button';
import { CopyButton } from '../../../../ui/primitives/copy-button';
import type { OnboardingStatusResponse } from '../../api-types';

function helpButton(label: string) {
  return (
    <Button
      type="button"
      variant="link"
      className="h-[30px] gap-1.5 p-0 text-[12px] text-text-secondary underline"
    >
      <CircleHelp aria-hidden="true" />
      {label}
    </Button>
  );
}

export function SlackManifestDrawer({
  status,
}: {
  status: OnboardingStatusResponse;
}) {
  const {
    slackCreateManifestUrl,
    slackPermissionGroups: permissionGroups,
    agent,
  } = status;
  const encoded =
    slackCreateManifestUrl &&
    new URL(slackCreateManifestUrl).searchParams.get('manifest_json');
  if (!encoded) return null;
  const manifestJson = JSON.stringify(JSON.parse(encoded), null, 2);
  return (
    <SideDrawer
      trigger={helpButton('See what it sets up')}
      eyebrow="Slack app manifest"
      title="What the button sets up in Slack"
      description="Review the permissions before creating the app."
      actions={<CopyButton size="sm" variant="outline" value={manifestJson} />}
      closeLabel="Close Slack app manifest"
    >
      <section className="grid min-w-0 grid-cols-1 gap-3">
        <div className="grid gap-1">
          <h2 className="m-0 text-[15px] font-medium text-text">
            What {agent?.name || 'your employee'} will be allowed to do
          </h2>
          <p className="m-0 text-[13px] leading-5 text-text-secondary">
            These are the exact Slack permissions requested by the app.
          </p>
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-3">
          {permissionGroups.map((group) => (
            <article
              className="grid gap-2 rounded-[10px] border border-border bg-surface-muted p-3"
              key={group.title}
            >
              <div>
                <h3 className="m-0 text-[13px] font-medium text-text">
                  {group.title}
                </h3>
                <p className="m-0 mt-0.5 text-[12px] leading-[1.5] text-text-secondary">
                  {group.description}
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {group.scopes.map((scope) => (
                  <code
                    className="rounded-md border border-border bg-surface px-1.5 py-1 font-mono text-[10.5px] text-text-secondary"
                    key={scope}
                  >
                    {scope}
                  </code>
                ))}
              </div>
            </article>
          ))}
        </div>
      </section>
      <section className="grid min-w-0 grid-cols-1 gap-3">
        <div className="grid gap-1">
          <h2 className="m-0 text-[15px] font-medium text-text">
            What the button sets up in Slack
          </h2>
          <p className="m-0 text-[13px] leading-5 text-text-secondary">
            This JSON is URL-encoded onto the Slack app-creation link.
          </p>
        </div>
        <pre className="m-0 overflow-auto rounded-[10px] border border-border bg-surface-muted p-3 font-mono text-[11px] leading-[1.65] text-text-secondary">
          {manifestJson}
        </pre>
      </section>
    </SideDrawer>
  );
}

const TOKEN_GUIDES = [
  {
    title: 'App-level token',
    path: 'Basic Information → App-Level Tokens',
    field: 'Generate Token and Scopes · connections:write',
    sample: 'xapp-1-A0••••••••',
    note: 'Copy it when Slack creates it — the value is shown only once.',
    active: 'Basic Information',
  },
  {
    title: 'Bot user OAuth token',
    path: 'OAuth & Permissions → OAuth Tokens for Your Workspace',
    field: 'Bot User OAuth Token',
    sample: 'xoxb-2••••••••••',
    note: 'This appears after Install to Workspace is approved.',
    active: 'OAuth & Permissions',
  },
] as const;
const NAV_ITEMS = [
  'Basic Information',
  'Collaborators',
  'Socket Mode',
  'OAuth & Permissions',
  'Event Subscriptions',
];

export function SlackTokenGuideDrawer() {
  return (
    <SideDrawer
      trigger={helpButton('Where to find the tokens')}
      eyebrow="Slack setup"
      title="Where to find the tokens"
      description="Finish the Slack app setup, then copy these two values into Gantry."
      closeLabel="Close token guide"
    >
      {TOKEN_GUIDES.map((guide, index) => (
        <section className="grid min-w-0 grid-cols-1 gap-3" key={guide.title}>
          <div className="grid gap-1">
            <span className="font-mono text-[10px] tracking-[0.04em] text-text-secondary">
              {index + 1}. {guide.path}
            </span>
            <h2 className="m-0 text-[15px] font-medium text-text">
              {guide.title}
            </h2>
          </div>
          <div className="overflow-hidden rounded-[10px] border border-border-strong bg-surface">
            <div className="flex items-center gap-[5px] border-b border-border bg-surface-strong px-[9px] py-[7px]">
              <span className="size-1.5 rounded-full bg-border-strong" />
              <span className="size-1.5 rounded-full bg-border-strong" />
              <span className="ml-[5px] font-mono text-[9px] text-text-secondary">
                api.slack.com/apps
              </span>
            </div>
            <div className="grid grid-cols-[78px_minmax(0,1fr)]">
              <div className="grid content-start gap-[3px] border-r border-border bg-surface-muted p-[7px]">
                {NAV_ITEMS.map((item) => (
                  <span
                    className={`rounded-[5px] px-[6px] py-1 text-[8.5px] leading-[1.3] ${item === guide.active ? 'border border-status-attention bg-status-attention-soft text-text' : 'text-text-secondary'}`}
                    key={item}
                  >
                    {item}
                  </span>
                ))}
              </div>
              <div className="grid content-start gap-[7px] p-2.5">
                <span className="text-[10px] font-medium text-text">
                  {guide.active}
                </span>
                <span className="h-[5px] w-[70%] rounded-[3px] bg-surface-strong" />
                <div className="relative grid gap-1 rounded-[7px] bg-surface-muted p-2">
                  <span className="pointer-events-none absolute inset-[-3px] rounded-[9px] border-2 border-status-attention" />
                  <span className="relative text-[9px] text-text-secondary">
                    {guide.field}
                  </span>
                  <span className="relative flex items-center gap-[5px]">
                    <span className="flex h-[17px] flex-1 items-center overflow-hidden rounded-[5px] border border-border-strong bg-surface px-[6px] font-mono text-[9px] whitespace-nowrap text-text">
                      {guide.sample}
                    </span>
                    <span className="rounded-[5px] bg-surface-strong px-[6px] py-0.5 text-[8.5px] text-text-secondary">
                      Copy
                    </span>
                  </span>
                </div>
                <span className="h-[5px] w-[45%] rounded-[3px] bg-surface-strong" />
              </div>
            </div>
          </div>
          <p className="m-0 text-[12px] leading-[1.5] text-text-secondary">
            {guide.note}
          </p>
        </section>
      ))}
    </SideDrawer>
  );
}
