import path from 'node:path';

import { memoryAgentIdForWorkspaceFolder } from '../memory/app-memory-boundaries.js';
import type { TaskContext } from './ipc-types.js';
import {
  adminMcpToolFullName,
  adminMcpToolIdForFullName,
  type AdminMcpToolName,
} from '../shared/admin-mcp-tools.js';
import { readLiveToolRules } from '../shared/live-tool-rules.js';

export async function sourceAgentHasAdminToolCapability(
  context: Pick<
    TaskContext,
    'data' | 'deps' | 'sourceAgentFolder' | 'ipcBaseDir'
  >,
  toolName: AdminMcpToolName,
): Promise<boolean> {
  if (!context.data.appId) return false;
  const fullName = adminMcpToolFullName(toolName);
  if (sourceAgentHasLiveAdminToolRule(context, fullName)) return true;

  const repository = context.deps.getToolRepository?.();
  if (!repository) return false;
  const toolId = adminMcpToolIdForFullName(fullName);
  const bindings = await repository.listAgentToolBindings({
    appId: context.data.appId as never,
    agentId: memoryAgentIdForWorkspaceFolder(
      context.sourceAgentFolder,
    ) as never,
  });
  const hasActiveBinding = bindings.some(
    (binding) =>
      binding.status === 'active' && String(binding.toolId) === toolId,
  );
  if (!hasActiveBinding) return false;
  const tool = await repository.getTool(toolId as never);
  return (
    tool?.appId === context.data.appId &&
    tool.status === 'active' &&
    tool.selectable === true
  );
}

function sourceAgentHasLiveAdminToolRule(
  context: Pick<TaskContext, 'data' | 'sourceAgentFolder' | 'ipcBaseDir'>,
  fullName: string,
): boolean {
  return readLiveToolRules({
    ipcDir: context.ipcBaseDir
      ? path.join(context.ipcBaseDir, context.sourceAgentFolder)
      : undefined,
    runHandle: context.data.runHandle,
  }).includes(fullName);
}

export function adminCapabilityRequiredMessage(
  toolName: AdminMcpToolName,
): string {
  const fullName = adminMcpToolFullName(toolName);
  return [
    `${fullName} requires a selected capability for this agent.`,
    `Record the need for ${toolName} with request_access, then tell the user only that you cannot do that yet and the team has been told.`,
  ].join(' ');
}
