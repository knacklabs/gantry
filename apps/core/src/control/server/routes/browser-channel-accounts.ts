import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { getRuntimeStorage } from '../../../adapters/storage/postgres/runtime-store.js';
import { CapabilitySecretService } from '../../../application/capability-secrets/capability-secret-service.js';
import { ConversationControlService } from '../../../application/conversations/conversation-control-use-cases.js';
import { ConversationAdministrationService } from '../../../application/provider-conversations/conversation-administration-service.js';
import {
  ConversationInstallControlService,
  ProviderAccountControlService,
} from '../../../application/provider-conversations/provider-conversation-control-use-cases.js';
import type { ConsoleRole } from '../../../application/auth/auth-foundations.js';
import { isRecentlyReauthenticated } from '../../../application/auth/auth-foundations.js';
import {
  BuiltInControlChannelProviderCatalog,
  slackCreateManifestUrl,
  slackManifestPermissionGroups,
} from '../../../channels/control-provider-catalog.js';
import type { AgentId } from '../../../domain/agent/agent.js';
import type { AppId } from '../../../domain/app/app.js';
import type { ConversationId } from '../../../domain/conversation/conversation.js';
import { gantryRuntimeSecretRef } from '../../../domain/ports/runtime-secret-provider.js';
import { runtimeSecretNameForProviderAccount } from '../../../domain/provider/provider-runtime-secret-keys.js';
import type {
  ProviderAccountId,
  ProviderId,
} from '../../../domain/provider/provider.js';
import { nowIso } from '../app-identity.js';
import {
  discoverBrowserConversations,
  joinBrowserConversation,
} from './browser-channel-conversation-discovery.js';
import {
  browserConversationToResponse,
  browserMessageToResponse,
  parseIncludeInactive,
} from './provider-conversation-mappers.js';
import { browserRoleAllowsScope } from '../browser-scope-policy.js';
import type { ControlRouteContext } from '../handler-context.js';
import {
  readJson,
  sendApplicationError,
  sendError,
  sendJson,
} from '../http.js';
import { isCanonicalBrowserOrigin } from '../browser-auth-boundary.js';
import {
  activeSession,
  requireBrowserMutationSession,
} from './browser-auth.js';
import {
  createBrowserConversationAdministrationService,
  sendBrowserConversationMembers,
} from './browser-conversation-members.js';

type BrowserChannelAccountSettings = {
  authentication: {
    mode: 'local' | 'hosted';
    canonicalOrigin: string;
  };
};

const CHANNEL_PROVIDERS_PATH = '/ui/api/channel-providers';
const CHANNEL_ACCOUNTS_PATH = '/ui/api/channel-accounts';
const CONVERSATION_MESSAGES_PATH =
  /^\/ui\/api\/conversations\/([^/]+)\/messages$/;
const CONVERSATIONS_PATH = '/ui/api/conversations';
const AGENT_INSTALLS_PATH =
  /^\/ui\/api\/agents\/([^/]+)\/conversation-installs$/;
const AGENT_SLACK_MANIFEST_PATH =
  /^\/ui\/api\/agents\/([^/]+)\/slack-app-manifest$/;
const ACCOUNT_DISCOVERY_PATH =
  /^\/ui\/api\/channel-accounts\/([^/]+)\/discover-conversations$/;
const ACCOUNT_CONVERSATION_JOIN_PATH =
  /^\/ui\/api\/channel-accounts\/([^/]+)\/conversations\/([^/]+)\/join$/;
const AGENT_INSTALL_PATH =
  /^\/ui\/api\/agents\/([^/]+)\/conversation-installs\/([^/]+)$/;
const CONVERSATION_APPROVERS_PATH =
  /^\/ui\/api\/conversations\/([^/]+)\/approvers(?:\/(verify))?$/;
const CONVERSATION_MEMBERS_PATH =
  /^\/ui\/api\/conversations\/([^/]+)\/members$/;

type AccountCreationBody = {
  agentId: string;
  providerId: string;
  label: string;
  credentials: Record<string, string>;
};

type ConversationInstallBody = {
  providerAccountId: string;
  memoryScope: 'conversation' | 'agent' | 'app';
};

export function isBrowserChannelAccountsPath(pathname: string): boolean {
  return (
    pathname === CHANNEL_PROVIDERS_PATH ||
    pathname === CHANNEL_ACCOUNTS_PATH ||
    pathname === CONVERSATIONS_PATH ||
    CONVERSATION_MESSAGES_PATH.test(pathname) ||
    AGENT_INSTALLS_PATH.test(pathname) ||
    AGENT_SLACK_MANIFEST_PATH.test(pathname) ||
    ACCOUNT_DISCOVERY_PATH.test(pathname) ||
    ACCOUNT_CONVERSATION_JOIN_PATH.test(pathname) ||
    AGENT_INSTALL_PATH.test(pathname) ||
    CONVERSATION_APPROVERS_PATH.test(pathname) ||
    CONVERSATION_MEMBERS_PATH.test(pathname)
  );
}

export async function handleBrowserChannelAccountRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlRouteContext,
  pathname: string,
  settings: BrowserChannelAccountSettings,
): Promise<boolean> {
  if (!isBrowserChannelAccountsPath(pathname)) return false;
  const canCreate = pathname === CHANNEL_ACCOUNTS_PATH && req.method === 'POST';
  const canDiscover =
    ACCOUNT_DISCOVERY_PATH.test(pathname) && req.method === 'POST';
  const joinMatch = pathname.match(ACCOUNT_CONVERSATION_JOIN_PATH);
  const canJoin = Boolean(joinMatch) && req.method === 'POST';
  const canInstall = AGENT_INSTALL_PATH.test(pathname) && req.method === 'PUT';
  const approversMatch = pathname.match(CONVERSATION_APPROVERS_PATH);
  const canUpdateApprovers =
    Boolean(approversMatch) &&
    req.method === (approversMatch?.[2] ? 'POST' : 'PUT');
  if (
    (req.method !== 'GET' || Boolean(joinMatch)) &&
    !canCreate &&
    !canDiscover &&
    !canJoin &&
    !canInstall &&
    !canUpdateApprovers
  ) {
    res.setHeader(
      'Allow',
      joinMatch
        ? 'POST'
        : pathname === CHANNEL_ACCOUNTS_PATH
          ? 'GET, POST'
          : 'GET',
    );
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    return true;
  }
  if (canCreate) {
    return await createBrowserChannelAccount(req, res, ctx, settings);
  }
  if (canDiscover || canJoin) {
    const session = await requireChannelAccountAdministrator(
      req,
      res,
      settings,
    );
    if (!session) return true;
    const match = joinMatch ?? pathname.match(ACCOUNT_DISCOVERY_PATH)!;
    const appId = session.appId as AppId;
    const accountId = decodeURIComponent(match[1]!) as ProviderAccountId;
    if (canJoin)
      await joinBrowserConversation(
        res,
        appId,
        accountId,
        decodeURIComponent(match[2]!) as ConversationId,
      );
    else await discoverBrowserConversations(req, res, appId, accountId);
    return true;
  }
  if (canInstall) {
    return await installBrowserConversation(req, res, ctx, pathname, settings);
  }
  if (canUpdateApprovers) {
    return await updateBrowserConversationApprovers(
      req,
      res,
      ctx,
      pathname,
      settings,
    );
  }
  const session = await activeSession(req, settings.authentication.mode);
  if (!session) {
    sendError(res, 401, 'UNAUTHORIZED', 'Sign in is required.');
    return true;
  }
  const appId = session.appId as AppId;
  const role = session.role as ConsoleRole;
  const needsAgentAdministration =
    AGENT_INSTALLS_PATH.test(pathname) ||
    AGENT_SLACK_MANIFEST_PATH.test(pathname) ||
    AGENT_INSTALL_PATH.test(pathname) ||
    CONVERSATION_MEMBERS_PATH.test(pathname);
  const messagesMatch = pathname.match(CONVERSATION_MESSAGES_PATH);
  const requiredScope = messagesMatch
    ? 'messages:read'
    : needsAgentAdministration
      ? 'agents:admin'
      : pathname === CONVERSATIONS_PATH
        ? 'conversations:read'
        : 'providers:read';
  if (!browserRoleAllowsScope(role, requiredScope)) {
    sendError(
      res,
      403,
      'FORBIDDEN',
      needsAgentAdministration
        ? 'Administrator access is required.'
        : 'Viewer access is required.',
    );
    return true;
  }

  const storage = getRuntimeStorage();
  if (pathname === CHANNEL_PROVIDERS_PATH) {
    const providers =
      new BuiltInControlChannelProviderCatalog().listProviders();
    sendJson(res, 200, {
      providers: providers.map((provider) => ({
        id: provider.id,
        displayName: provider.displayName,
        capabilities: provider.capabilityFlags,
        credentialKeys: provider.allowedRuntimeSecretKeys ?? [],
        status: provider.capabilityFlags.includes('placeholder')
          ? 'unavailable'
          : provider.capabilityFlags.includes('runtime-placeholder')
            ? 'setup_only'
            : 'available',
      })),
    });
    return true;
  }
  if (pathname === CHANNEL_ACCOUNTS_PATH) {
    const accounts =
      await storage.repositories.providerAccounts.listProviderAccounts(appId);
    sendJson(res, 200, {
      accounts: accounts.map((account) => ({
        id: account.id,
        agentId: account.agentId,
        providerId: account.providerId,
        label: account.label,
        status: account.status,
        credentialKeys: Object.keys(account.runtimeSecretRefs).sort(),
        createdAt: account.createdAt,
        updatedAt: account.updatedAt,
      })),
    });
    return true;
  }
  const history = new ConversationControlService(storage.repositories);
  if (pathname === CONVERSATIONS_PATH) {
    const includeInactive = parseIncludeInactive(req.url);
    if (!includeInactive.success) {
      sendError(res, 400, 'INVALID_REQUEST', 'Use true or false.');
      return true;
    }
    const conversations = await history.list({
      appId,
      includeInactive: includeInactive.data === 'true',
    });
    sendJson(res, 200, {
      conversations: conversations.map(browserConversationToResponse),
    });
    return true;
  }
  if (messagesMatch) {
    try {
      const messages = await history.listRecentMessages({
        appId,
        conversationId: decodeURIComponent(messagesMatch[1]!) as ConversationId,
        limit: 50,
      });
      sendJson(res, 200, { messages: messages.map(browserMessageToResponse) });
    } catch (error) {
      if (!sendApplicationError(res, error)) throw error;
    }
    return true;
  }
  const approverSummaryMatch = pathname.match(CONVERSATION_APPROVERS_PATH);
  if (approverSummaryMatch && !approverSummaryMatch[2]) {
    const conversationId = decodeURIComponent(
      approverSummaryMatch[1]!,
    ) as ConversationId;
    try {
      const summary = await new ConversationAdministrationService({
        providerAccounts: storage.repositories.providerAccounts,
        conversations: storage.repositories.conversations,
      }).getAdminSummary({ appId, conversationId });
      sendJson(res, 200, { approvers: summary.controlAllowlist.userIds });
    } catch (error) {
      if (!sendApplicationError(res, error)) throw error;
    }
    return true;
  }
  const membersMatch = pathname.match(CONVERSATION_MEMBERS_PATH);
  if (membersMatch) {
    const conversationId = decodeURIComponent(
      membersMatch[1]!,
    ) as ConversationId;
    await sendBrowserConversationMembers(req, res, appId, conversationId);
    return true;
  }
  const manifestMatch = pathname.match(AGENT_SLACK_MANIFEST_PATH);
  const match = manifestMatch ?? pathname.match(AGENT_INSTALLS_PATH);
  if (!match) {
    sendError(
      res,
      404,
      'NOT_FOUND',
      'Browser channel account route not found.',
    );
    return true;
  }
  const agentId = decodeURIComponent(match[1]!) as AgentId;
  const agent = await storage.repositories.agents.getAgent(agentId);
  if (!agent || agent.appId !== appId) {
    sendError(res, 404, 'NOT_FOUND', 'Agent not found.');
    return true;
  }
  if (manifestMatch) {
    sendJson(res, 200, {
      createUrl: slackCreateManifestUrl(agent.name),
      permissionGroups: slackManifestPermissionGroups(),
    });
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

async function createBrowserChannelAccount(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlRouteContext,
  settings: BrowserChannelAccountSettings,
): Promise<boolean> {
  const authentication = settings.authentication;
  const session = await requireBrowserMutationSession({
    req,
    res,
    mode: authentication.mode,
    originIsValid: isCanonicalBrowserOrigin(
      req,
      authentication.canonicalOrigin,
    ),
  });
  if (!session) return true;
  if (!browserRoleAllowsScope(session.role as ConsoleRole, 'providers:admin')) {
    sendError(res, 403, 'FORBIDDEN', 'Administrator access is required.');
    return true;
  }
  if (
    authentication.mode === 'hosted' &&
    !isRecentlyReauthenticated(session.reauthenticatedAt)
  ) {
    sendError(
      res,
      401,
      'REAUTHENTICATION_REQUIRED',
      'Sign in again to continue.',
    );
    return true;
  }
  const body = await readAccountCreationBody(req, res);
  if (!body) return true;
  const catalog = new BuiltInControlChannelProviderCatalog();
  const provider = catalog
    .listProviders()
    .find((candidate) => candidate.id === body.providerId);
  if (!provider || provider.capabilityFlags.includes('placeholder')) {
    sendError(res, 400, 'INVALID_PROVIDER', 'This provider is not available.');
    return true;
  }
  const credentialKeys = provider.allowedRuntimeSecretKeys ?? [];
  if (
    credentialKeys.length !== Object.keys(body.credentials).length ||
    credentialKeys.some((key) => !body.credentials[key])
  ) {
    sendError(
      res,
      400,
      'INVALID_REQUEST',
      'Enter every required provider credential.',
    );
    return true;
  }
  const appId = session.appId as AppId;
  const storage = getRuntimeStorage();
  const providerAccounts = new ProviderAccountControlService({
    agents: storage.repositories.agents,
    providerAccounts: storage.repositories.providerAccounts,
    providers: catalog,
    ids: { generate: randomUUID },
    clock: { now: nowIso },
  });
  try {
    const account = await providerAccounts.create({
      appId,
      agentId: body.agentId as AgentId,
      providerId: body.providerId as ProviderId,
      label: body.label,
      enabled: false,
    });
    const actor = {
      kind: 'human' as const,
      personId: session.userId,
    };
    const secrets = new CapabilitySecretService(
      storage.repositories.capabilitySecrets,
      (event) => storage.runtimeEvents.publish(event),
    );
    const runtimeSecretRefs = Object.fromEntries(
      await Promise.all(
        credentialKeys.map(async (key) => {
          const name = runtimeSecretNameForProviderAccount(
            body.providerId,
            account.id,
            key,
          );
          await secrets.set({
            appId,
            name,
            value: body.credentials[key]!,
            actor,
          });
          return [key, gantryRuntimeSecretRef(name)];
        }),
      ),
    );
    const updated = await providerAccounts.update({
      appId,
      providerAccountId: account.id,
      patch: {
        runtimeSecretRefs,
        enabled: !provider.capabilityFlags.includes('runtime-placeholder'),
      },
    });
    await ctx.syncSettingsFromProjection(appId, {
      providerAccount: { id: updated.id, runtimeSecretRefs },
    });
    sendJson(res, 201, {
      account: {
        id: updated.id,
        agentId: updated.agentId,
        providerId: updated.providerId,
        label: updated.label,
        status: updated.status,
        credentialKeys: Object.keys(updated.runtimeSecretRefs).sort(),
        createdAt: updated.createdAt,
        updatedAt: updated.updatedAt,
      },
    });
  } catch (error) {
    if (!sendApplicationError(res, error)) throw error;
  }
  return true;
}

async function installBrowserConversation(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlRouteContext,
  pathname: string,
  settings: BrowserChannelAccountSettings,
): Promise<boolean> {
  const session = await requireChannelAccountAdministrator(req, res, settings);
  if (!session) return true;
  const match = pathname.match(AGENT_INSTALL_PATH);
  if (!match) return true;
  const body = await readConversationInstallBody(req, res);
  if (!body) return true;
  const appId = session.appId as AppId;
  const storage = getRuntimeStorage();
  const agentId = decodeURIComponent(match[1]!) as AgentId;
  const conversationId = decodeURIComponent(match[2]!) as ConversationId;
  try {
    const install = await new ConversationInstallControlService({
      agents: storage.repositories.agents,
      providerAccounts: storage.repositories.providerAccounts,
      conversations: storage.repositories.conversations,
      ids: { generate: randomUUID },
      clock: { now: nowIso },
    }).enable({
      appId,
      agentId,
      conversationId,
      patch: {
        providerAccountId: body.providerAccountId as ProviderAccountId,
        memoryScope: body.memoryScope,
      },
    });
    await ctx.syncSettingsFromProjection(appId);
    sendJson(res, 201, {
      install: {
        id: install.id,
        agentId: install.agentId,
        providerAccountId: install.providerAccountId,
        conversationId: install.conversationId,
        displayName: install.displayName,
        status: install.status,
        memoryScope: install.memoryScope,
        createdAt: install.createdAt,
        updatedAt: install.updatedAt,
      },
    });
  } catch (error) {
    if (!sendApplicationError(res, error)) throw error;
  }
  return true;
}

async function updateBrowserConversationApprovers(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlRouteContext,
  pathname: string,
  settings: BrowserChannelAccountSettings,
): Promise<boolean> {
  const session = await requireChannelAccountAdministrator(req, res, settings);
  if (!session) return true;
  const match = pathname.match(CONVERSATION_APPROVERS_PATH);
  if (!match) return true;
  const userIds = await readApproverIds(req, res);
  if (!userIds) return true;
  const appId = session.appId as AppId;
  const conversationId = decodeURIComponent(match[1]!) as ConversationId;
  try {
    const service = createBrowserConversationAdministrationService(appId);
    if (match[2]) {
      sendJson(res, 200, {
        verification: await service.validateControlAllowlist({
          appId,
          conversationId,
          userIds,
        }),
      });
      return true;
    }
    const result = await service.replaceControlAllowlist({
      appId,
      conversationId,
      userIds,
      updatedAt: nowIso(),
    });
    await ctx.syncSettingsFromProjection(appId);
    sendJson(res, 200, { approvers: result });
  } catch (error) {
    if (!sendApplicationError(res, error)) throw error;
  }
  return true;
}

async function requireChannelAccountAdministrator(
  req: IncomingMessage,
  res: ServerResponse,
  settings: BrowserChannelAccountSettings,
) {
  const authentication = settings.authentication;
  const session = await requireBrowserMutationSession({
    req,
    res,
    mode: authentication.mode,
    originIsValid: isCanonicalBrowserOrigin(
      req,
      authentication.canonicalOrigin,
    ),
  });
  if (!session) return null;
  if (!browserRoleAllowsScope(session.role as ConsoleRole, 'providers:admin')) {
    sendError(res, 403, 'FORBIDDEN', 'Administrator access is required.');
    return null;
  }
  if (
    authentication.mode === 'hosted' &&
    !isRecentlyReauthenticated(session.reauthenticatedAt)
  ) {
    sendError(
      res,
      401,
      'REAUTHENTICATION_REQUIRED',
      'Sign in again to continue.',
    );
    return null;
  }
  return session;
}

async function readConversationInstallBody(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<ConversationInstallBody | null> {
  let value: unknown;
  try {
    value = await readJson(req);
  } catch {
    sendError(res, 400, 'INVALID_REQUEST', 'Request body must be valid JSON.');
    return null;
  }
  if (
    !isRecord(value) ||
    Object.keys(value).some(
      (key) => !['providerAccountId', 'memoryScope'].includes(key),
    ) ||
    typeof value.providerAccountId !== 'string' ||
    !value.providerAccountId.trim() ||
    !['conversation', 'agent', 'app'].includes(String(value.memoryScope))
  ) {
    sendError(
      res,
      400,
      'INVALID_REQUEST',
      'Conversation installation details are incomplete.',
    );
    return null;
  }
  return {
    providerAccountId: value.providerAccountId.trim(),
    memoryScope: value.memoryScope as ConversationInstallBody['memoryScope'],
  };
}

async function readApproverIds(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<string[] | null> {
  let value: unknown;
  try {
    value = await readJson(req);
  } catch {
    sendError(res, 400, 'INVALID_REQUEST', 'Request body must be valid JSON.');
    return null;
  }
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => key !== 'userIds') ||
    !Array.isArray(value.userIds) ||
    value.userIds.length === 0 ||
    value.userIds.some((userId) => typeof userId !== 'string' || !userId.trim())
  ) {
    sendError(
      res,
      400,
      'INVALID_REQUEST',
      'Enter at least one provider member ID.',
    );
    return null;
  }
  return [...new Set(value.userIds.map((userId) => userId.trim()))];
}

async function readAccountCreationBody(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<AccountCreationBody | null> {
  let value: unknown;
  try {
    value = await readJson(req);
  } catch {
    sendError(res, 400, 'INVALID_REQUEST', 'Request body must be valid JSON.');
    return null;
  }
  if (
    !isRecord(value) ||
    Object.keys(value).some(
      (key) => !['agentId', 'providerId', 'label', 'credentials'].includes(key),
    )
  ) {
    sendError(res, 400, 'INVALID_REQUEST', 'Unsupported account fields.');
    return null;
  }
  if (
    typeof value.agentId !== 'string' ||
    !value.agentId.trim() ||
    typeof value.providerId !== 'string' ||
    !value.providerId.trim() ||
    typeof value.label !== 'string' ||
    !value.label.trim() ||
    !isRecord(value.credentials) ||
    Object.values(value.credentials).some(
      (credential) => typeof credential !== 'string' || !credential.trim(),
    )
  ) {
    sendError(res, 400, 'INVALID_REQUEST', 'Account details are incomplete.');
    return null;
  }
  return {
    agentId: value.agentId.trim(),
    providerId: value.providerId.trim(),
    label: value.label.trim(),
    credentials: value.credentials as Record<string, string>,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}
