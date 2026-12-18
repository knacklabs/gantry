// Feature scopes are advisory: join, canvas, file and reaction calls name the missing
// scope, so existing installations can still connect and use messaging.
export const SLACK_FEATURE_BOT_SCOPES = [
  'channels:join',
  'files:read',
  'files:write',
  'canvases:read',
  'canvases:write',
  'reactions:write',
] as const;

export const SLACK_PEOPLE_BOT_SCOPES = ['users:read'] as const;

// Slack's thread status method documents `chat:write` as enough and accepts
// this scope only for now, so it stays advisory and never blocks connecting.
export const SLACK_ASSISTANT_BOT_SCOPES = ['assistant:write'] as const;

export const SLACK_OPTIONAL_BOT_SCOPES = [
  ...SLACK_FEATURE_BOT_SCOPES,
  ...SLACK_PEOPLE_BOT_SCOPES,
  ...SLACK_ASSISTANT_BOT_SCOPES,
] as const;

export const SLACK_REQUIRED_BOT_SCOPES = [
  'chat:write',
  'app_mentions:read',
  'channels:read',
  'channels:history',
  'groups:read',
  'groups:history',
  'im:read',
  'im:history',
  'mpim:read',
  'mpim:history',
] as const;

export const SLACK_APP_MANIFEST = {
  oauth_config: {
    scopes: {
      bot: [...SLACK_REQUIRED_BOT_SCOPES, ...SLACK_OPTIONAL_BOT_SCOPES],
    },
  },
} as const;

export function slackManifestPermissionGroups() {
  return [
    {
      title: 'Core messaging',
      description:
        'Read invited conversations, receive mentions, and send replies.',
      scopes: [...SLACK_REQUIRED_BOT_SCOPES],
    },
    {
      title: 'Files and canvases',
      description:
        'Read and create files or canvases when your employee needs them.',
      scopes: [...SLACK_FEATURE_BOT_SCOPES],
    },
    {
      title: "People's names and photos",
      description:
        'See the names and photos of people in your channels, so you can choose an approver by name.',
      scopes: [...SLACK_PEOPLE_BOT_SCOPES],
    },
    {
      title: 'Show when your employee is thinking',
      description:
        'Show an "is thinking…" line in Slack while your employee works on a reply.',
      scopes: [...SLACK_ASSISTANT_BOT_SCOPES],
    },
  ];
}

export function missingSlackBotScopes(grantedScopes: readonly string[]): {
  core: string[];
  feature: string[];
} {
  const granted = new Set(grantedScopes.map((scope) => scope.trim()));
  return {
    core: SLACK_REQUIRED_BOT_SCOPES.filter((scope) => !granted.has(scope)),
    feature: SLACK_OPTIONAL_BOT_SCOPES.filter((scope) => !granted.has(scope)),
  };
}

export function formatSlackBotScopes(): string {
  return SLACK_APP_MANIFEST.oauth_config.scopes.bot.join(', ');
}

export function slackBotScopeFailure(rawHeader: string | null):
  | {
      message: string;
      nextAction: string;
      missingScopes: string[];
    }
  | undefined {
  const grantedScopes = (rawHeader || '')
    .split(',')
    .map((scope) => scope.trim())
    .filter(Boolean);
  if (grantedScopes.length === 0) return undefined;
  const { core } = missingSlackBotScopes(grantedScopes);
  if (core.length === 0) return undefined;
  return {
    missingScopes: core,
    message: `Slack bot token is missing required scopes: ${core.join(', ')}.`,
    nextAction:
      'Add the missing bot scopes in the Slack app settings, reinstall the app to this workspace to reauthorize it, copy the new Bot User OAuth token, and retry.',
  };
}

export function slackBotScopeWarning(
  rawHeader: string | null,
): string | undefined {
  const grantedScopes = (rawHeader || '')
    .split(',')
    .map((scope) => scope.trim())
    .filter(Boolean);
  if (grantedScopes.length === 0) return undefined;
  const { feature } = missingSlackBotScopes(grantedScopes);
  if (feature.length === 0) return undefined;
  return `Optional Slack features need scopes this token lacks: ${feature.join(', ')}. Add them and reinstall the app to this workspace when you want those features; messaging works without them. See docs/operations/slack-app-install.md.`;
}

export function validateSlackBotScopeHeader(
  headers: Headers,
  identity: { team_id?: string; team?: string; user_id?: string },
) {
  const failure = slackBotScopeFailure(headers.get('x-oauth-scopes'));
  return failure
    ? {
        ok: false as const,
        teamId: identity.team_id,
        teamName: identity.team,
        userId: identity.user_id,
        ...failure,
      }
    : undefined;
}

export const slackInstallScopes = {
  text: formatSlackBotScopes,
  validateHeader: validateSlackBotScopeHeader,
  featureWarning: slackBotScopeWarning,
  setupNote: slackSetupNoteText,
};

export function slackSetupNoteText(): string {
  return [
    'Create the Slack app first: create an app in the target workspace, add a bot user, then install it.',
    `Required bot scopes: ${SLACK_REQUIRED_BOT_SCOPES.join(', ')}.`,
    `Optional bot scopes: ${SLACK_OPTIONAL_BOT_SCOPES.join(', ')}.`,
    'Enable Socket Mode and generate an app-level xapp token with connections:write.',
    'For Slack DMs, enable App Home > Messages Tab and allow users to send messages from the tab.',
    'After changing any scope or App Home setting, reinstall the app so existing workspace installations receive the new access, then invite it to the target channel or DM it once before discovery.',
    'Docs: https://docs.slack.dev/apis/events-api/using-socket-mode/',
  ].join('\n');
}
