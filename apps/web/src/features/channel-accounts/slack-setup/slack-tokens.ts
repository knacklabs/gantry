import { z } from 'zod';

export const TOKEN_GUIDES = [
  {
    key: 'appToken',
    prefix: 'xapp-',
    title: 'App-level token',
    path: 'Basic Information → App-Level Tokens',
    field: 'Generate Token and Scopes · connections:write',
    sample: 'xapp-1-A0••••••••',
    note: 'Copy it when Slack creates it — the value is shown only once.',
    active: 'Basic Information',
  },
  {
    key: 'botToken',
    prefix: 'xoxb-',
    title: 'Bot user OAuth token',
    path: 'OAuth & Permissions → OAuth Tokens for Your Workspace',
    field: 'Bot User OAuth Token',
    sample: 'xoxb-2••••••••••',
    note: 'This appears after Install to Workspace is approved.',
    active: 'OAuth & Permissions',
  },
] as const;

function slackToken(
  { title, prefix }: (typeof TOKEN_GUIDES)[number],
  allowSecretRefs: boolean,
) {
  return z
    .string()
    .trim()
    .min(1, title + ' is required.')
    .refine(
      (token) =>
        token.startsWith(prefix) ||
        (allowSecretRefs &&
          (token.startsWith('env:') || token.startsWith('aws-sm:'))),
      title + ' must start with ' + prefix + '.',
    );
}

/** Slack tokens; `allowSecretRefs` also accepts `env:` and `aws-sm:` secret names. */
export function slackCredentialsSchema({
  allowSecretRefs,
}: {
  allowSecretRefs: boolean;
}) {
  return z.object({
    appToken: slackToken(TOKEN_GUIDES[0], allowSecretRefs),
    botToken: slackToken(TOKEN_GUIDES[1], allowSecretRefs),
  });
}

export type SlackCredentials = z.infer<
  ReturnType<typeof slackCredentialsSchema>
>;
