export function formatAvailableNowMessage(input: {
  action: string;
  noun: string;
  name: string;
  /** Logins not stored yet; the owner has been told which ones. */
  missingSecretNames?: readonly string[];
}): string {
  const ready = `${input.action} ${input.noun} ${input.name}. It is available now.`;
  const secretLines = formatDeclaredGantrySecretLines(
    input.missingSecretNames ?? [],
  );
  return secretLines.length > 0 ? [ready, ...secretLines].join('\n') : ready;
}

export function formatDeclaredGantrySecretLines(
  names: readonly string[],
): string[] {
  const unique = uniqueNames(names);
  if (unique.length === 0) return [];
  return [
    'Some of its actions need a login the team has not added yet. I have let the team know.',
  ];
}

/** Never names the login: the owner gets the name in the Console. */
export function formatMissingGantrySecretsMessage(
  _names: readonly string[],
): string {
  return 'This needs a login the team has not added yet. I have let the team know.';
}

export function formatApprovalRequestedMessage(displayName: string): string {
  return `Approval requested for ${displayName}. An approver can allow it from this conversation.`;
}

export function formatNotApprovedMessage(input: {
  action: string;
  noun: string;
  name: string;
  reason?: string | null;
}): string {
  const reason = input.reason?.trim().replace(/\.+$/, '') || 'not approved';
  return `Did not ${input.action} ${input.noun} ${input.name}: ${reason}. To try again, ask me again and an approver can allow it.`;
}

export function humanizeTechnicalIdentifier(value: string | undefined): string {
  return (value ?? 'required access')
    .replace(/^capability:/, '')
    .replace(/^mcp__gantry__browser_[A-Za-z0-9_-]+$/, 'Browser')
    .replace(/^mcp__gantry__/, 'Gantry ')
    .replace(/^mcp__([^_]+)__(.+)$/, '$1 MCP $2')
    .replace(/^mcp:/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replaceAll(/[._:-]+/g, ' ')
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function uniqueNames(names: readonly string[]): string[] {
  return [
    ...new Set(
      names.map((name) => name.trim()).filter((name) => name.length > 0),
    ),
  ];
}
