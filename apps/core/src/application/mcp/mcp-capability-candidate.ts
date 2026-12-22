import type { AgentId } from '../../domain/agent/agent.js';
import type { AppId } from '../../domain/app/app.js';
import type { McpAccessRefusalReason } from '../../domain/attention/owner-attention.js';
import type { McpServerRepository } from '../../domain/ports/repositories.js';
import {
  mcpToolPatternCovers,
  normalizeMcpToolScope,
  reviewedMcpToolPatterns,
} from '../../shared/mcp-tool-scope.js';
import {
  type SemanticCapabilityDefinition,
  type SemanticCapabilityRisk,
  validateSemanticCapabilityDefinition,
} from '../../shared/semantic-capabilities.js';
import { stableSha256Json } from '../../shared/stable-hash.js';
import { assertMcpCapabilityScopeReviewable } from './mcp-capability-review-scope.js';
import { mcpServerDefinitionFingerprint } from './mcp-server-definition-fingerprint.js';
import { mcpBindingMatchesRouteScope } from './mcp-authorized-servers.js';

/**
 * A refusal the owner can fix in the Console (attach the server, allow its
 * tools). Raised before the shared scope check so the caller can record it.
 */
export class McpCapabilityRefusal extends Error {
  readonly reason: McpAccessRefusalReason;
  readonly serverId?: string;
  readonly serverName: string;
  readonly tools: string[];

  constructor(input: {
    reason: McpAccessRefusalReason;
    serverId?: string;
    serverName: string;
    tools: readonly string[];
    message: string;
  }) {
    super(input.message);
    this.name = 'McpCapabilityRefusal';
    this.reason = input.reason;
    this.serverId = input.serverId;
    this.serverName = input.serverName;
    this.tools = [...input.tools];
  }
}

export interface ReviewedMcpCapabilityCandidate {
  definition: SemanticCapabilityDefinition;
  serverName: string;
  patterns: string[];
  resolvedTools: string[];
}

export async function buildReviewedMcpCapabilityCandidate(input: {
  mcpServers: McpServerRepository;
  appId: AppId;
  agentId: AgentId;
  serverName: string;
  tools: readonly string[];
  displayName: string;
  conversationId?: string;
  threadId?: string;
}): Promise<ReviewedMcpCapabilityCandidate> {
  const serverName = input.serverName.trim();
  const server = await input.mcpServers.getServerByName({
    appId: input.appId,
    name: serverName,
  });
  const bindings = await input.mcpServers.listAgentBindings({
    appId: input.appId,
    agentId: input.agentId,
  });
  const activeBinding = server
    ? bindings.find(
        (binding) =>
          binding.status === 'active' &&
          binding.serverId === server.id &&
          mcpBindingMatchesRouteScope(binding, input),
      )
    : undefined;
  const requestedTools = [
    ...new Set(input.tools.map((tool) => tool.trim()).filter(Boolean)),
  ];
  if (!server || server.status !== 'active' || !activeBinding) {
    throw new McpCapabilityRefusal({
      reason: 'server_not_attached',
      serverId: server?.id,
      serverName,
      tools: requestedTools,
      message: `MCP source ${serverName || '(missing)'} is not active for this agent.`,
    });
  }

  const definitionPatterns = reviewedMcpToolPatterns(server);
  if (definitionPatterns.length === 0) {
    throw new McpCapabilityRefusal({
      reason: 'no_allowed_tools',
      serverId: server.id,
      serverName: server.name,
      tools: requestedTools,
      message: `MCP tool scope cannot be narrowed for ${server.name} because the server definition has no reviewed tools.`,
    });
  }
  const effectiveSourcePatterns =
    activeBinding.allowedToolPatterns.length > 0
      ? normalizeMcpToolScope({
          serverName: server.name,
          requested: activeBinding.allowedToolPatterns,
          definitionPatterns,
        })
      : definitionPatterns;
  // Same cover rule as normalizeMcpToolScope, checked first so the refusal
  // keeps the server id and the tools the owner would need to allow.
  const notAllowed = requestedTools.filter(
    (tool) =>
      !effectiveSourcePatterns.some(
        (allowed) =>
          allowed === tool ||
          (allowed.endsWith('*') && tool.startsWith(allowed.slice(0, -1))),
      ),
  );
  if (notAllowed.length > 0) {
    throw new McpCapabilityRefusal({
      reason: 'tool_not_allowed',
      serverId: server.id,
      serverName: server.name,
      tools: notAllowed,
      message: `MCP tool scope ${notAllowed[0]} is not within the reviewed tools for ${server.name}.`,
    });
  }
  const patterns = normalizeMcpToolScope({
    serverName: server.name,
    requested: input.tools,
    definitionPatterns: effectiveSourcePatterns,
  }).sort();
  const risk = reviewedMcpCapabilityRisk(server.riskClass, patterns);
  const displayName = input.displayName.trim();
  const serverDefinitionFingerprint = mcpServerDefinitionFingerprint(server);
  const capabilityId = mcpCapabilityCandidateId({
    appId: input.appId,
    serverName: server.name,
    serverDefinitionFingerprint,
    risk,
    patterns,
  });
  const definition: SemanticCapabilityDefinition = {
    capabilityId,
    displayName,
    category: 'MCP',
    risk,
    can: `Call reviewed ${server.name} MCP tools matching: ${patterns.join(', ')}.`,
    cannot: `Call other ${server.name} MCP tools or bypass the connected source scope.`,
    credentialSource: 'none',
    implementationBindings: [
      {
        kind: 'mcp_pattern',
        mcpServer: server.name,
        mcpToolPatterns: patterns,
      },
    ],
    preflight: { kind: 'none' },
    source: {
      kind: 'mcp_capability_proposal',
      serverId: server.id,
      serverName: server.name,
      serverDefinitionFingerprint,
    },
  };
  const validation = validateSemanticCapabilityDefinition(definition);
  if (!validation.ok) throw new Error(validation.reason);

  const resolvedTools = [
    ...new Set([
      ...patterns.filter((pattern) => !pattern.endsWith('*')),
      ...effectiveSourcePatterns
        .map((pattern) => pattern.trim())
        .filter(
          (toolName) =>
            toolName &&
            !toolName.endsWith('*') &&
            patterns.some((pattern) => mcpToolPatternCovers(pattern, toolName)),
        ),
    ]),
  ].sort();
  assertMcpCapabilityScopeReviewable({
    displayName,
    serverName: server.name,
    risk,
    patterns,
    resolvedTools,
  });
  return { definition, serverName: server.name, patterns, resolvedTools };
}

const READ_ONLY_MCP_TOOL_PREFIX =
  /^(?:get|list|read|search|find|describe|query|fetch|lookup|check|status|view|inspect)(?:[_ .-]|$)/i;

function reviewedMcpCapabilityRisk(
  serverRisk: 'low' | 'medium' | 'high' | 'critical',
  patterns: readonly string[],
): Extract<SemanticCapabilityRisk, 'read' | 'write'> {
  // Agent input is not risk authority. Unknown or broad operations are writes;
  // only a low-risk reviewed server plus an explicitly read-shaped scope is read.
  if (serverRisk !== 'low') return 'write';
  return patterns.every((pattern) => READ_ONLY_MCP_TOOL_PREFIX.test(pattern))
    ? 'read'
    : 'write';
}

function mcpCapabilityCandidateId(input: {
  appId: AppId;
  serverName: string;
  serverDefinitionFingerprint: string;
  risk: 'read' | 'write';
  patterns: readonly string[];
}): string {
  const serverSegment = input.serverName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const digest = stableSha256Json({
    appId: input.appId,
    serverName: input.serverName,
    serverDefinitionFingerprint: input.serverDefinitionFingerprint,
    risk: input.risk,
    patterns: [...input.patterns].sort(),
  }).slice(0, 12);
  return `mcp.${serverSegment}.${input.risk}.${digest}`;
}
