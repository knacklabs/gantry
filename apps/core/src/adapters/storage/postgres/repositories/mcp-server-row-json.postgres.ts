/** JSON column helpers for the MCP server repository rows. */

export function encodeJson(value: unknown): string {
  return JSON.stringify(value ?? null);
}

export function parseJsonArray(value: string | null | undefined): string[] {
  if (!value) return [];
  const parsed = JSON.parse(value);
  return Array.isArray(parsed) ? parsed.map(String) : [];
}

export function parseJsonRecord(
  value: string | null | undefined,
): Record<string, unknown> {
  if (!value) return {};
  const parsed = JSON.parse(value);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

export function jsonArray(value: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(value)) return value as Array<Record<string, unknown>>;
  if (typeof value !== 'string') return [];
  const parsed = JSON.parse(value);
  return Array.isArray(parsed)
    ? (parsed as Array<Record<string, unknown>>)
    : [];
}

export function fromDbJson(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const row = value as Record<string, unknown>;
  return {
    id: row.id,
    appId: row.app_id,
    agentId: row.agent_id,
    serverId: row.server_id,
    status: row.status,
    required: row.required,
    permissionPolicyIdsJson: row.permission_policy_ids_json,
    allowedToolPatternsJson: row.allowed_tool_patterns_json,
    conversationId: row.conversation_id,
    threadId: row.thread_id,
    name: row.name,
    displayName: row.display_name,
    description: row.description,
    createdSource: row.created_source,
    riskClass: row.risk_class,
    requestedBy: row.requested_by,
    requestedReason: row.requested_reason,
    transport: row.transport,
    configJson: row.config_json,
    autoApproveToolPatternsJson: row.auto_approve_tool_patterns_json,
    credentialRefsJson: row.credential_refs_json,
    networkHostsJson: row.network_hosts_json,
    sandboxProfileId: row.sandbox_profile_id,
    disabledBy: row.disabled_by,
    disabledAt: row.disabled_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
