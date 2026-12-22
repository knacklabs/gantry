import type { ServerResponse } from 'node:http';

import { getRuntimeStorage } from '../../../adapters/storage/postgres/runtime-store.js';
import { channelAppManifest } from '../../../channels/control-provider-catalog.js';
import type { AgentId } from '../../../domain/agent/agent.js';
import type { AppId } from '../../../domain/app/app.js';
import { sendError, sendJson } from '../http.js';

// An employee's conversation installs, or the app-creation link for one channel provider.
const AGENT_CHANNEL_READ_PATH =
  /^\/ui\/api\/agents\/([^/]+)\/(?:conversation-installs|channel-app-manifests\/([^/]+))$/;

export function isBrowserAgentChannelReadPath(pathname: string): boolean {
  return AGENT_CHANNEL_READ_PATH.test(pathname);
}

/** Answers an agent channel read; the caller has already checked `agents:admin`. */
export async function sendBrowserAgentChannelRead(
  res: ServerResponse,
  appId: AppId,
  pathname: string,
): Promise<boolean> {
  const match = pathname.match(AGENT_CHANNEL_READ_PATH);
  if (!match) return false;
  const storage = getRuntimeStorage();
  const agentId = decodeURIComponent(match[1]!) as AgentId;
  const agent = await storage.repositories.agents.getAgent(agentId);
  if (!agent || agent.appId !== appId) {
    sendError(res, 404, 'NOT_FOUND', 'Agent not found.');
    return true;
  }
  if (match[2] !== undefined) {
    const manifest = channelAppManifest(
      decodeURIComponent(match[2]),
      agent.name,
    );
    if (manifest) sendJson(res, 200, manifest);
    else
      sendError(
        res,
        404,
        'NOT_FOUND',
        'This channel provider has no app setup link.',
      );
    return true;
  }
  const installs =
    await storage.repositories.providerAccounts.listConversationInstalls(
      appId,
      agentId,
    );
  sendJson(res, 200, {
    installs: installs.map((install) => ({
      id: install.id,
      providerAccountId: install.providerAccountId,
      conversationId: install.conversationId,
      threadId: install.threadId ?? null,
      displayName: install.displayName,
      status: install.status,
      memoryScope: install.memoryScope,
      createdAt: install.createdAt,
      updatedAt: install.updatedAt,
    })),
  });
  return true;
}
