import {
  handleBrowserArchiveRoutes,
  isBrowserArchivesPath,
} from './routes/browser-archives.js';
import type http from 'node:http';

import type { ControlRouteContext } from './handler-context.js';
import {
  browserRequestHasBearer,
  setNoStore,
} from './browser-auth-boundary.js';
import { sendControlError } from './control-server-errors.js';
import {
  handleBrowserAgentRoutes,
  isBrowserAgentsPath,
} from './routes/browser-agents.js';
import {
  handleBrowserAgentProfileRoutes,
  isBrowserAgentProfilesPath,
} from './routes/browser-agent-profiles.js';
import { handleBrowserAuthRoutes } from './routes/browser-auth.js';
import {
  handleBrowserChannelAccountRoutes,
  isBrowserChannelAccountsPath,
} from './routes/browser-channel-accounts.js';
import {
  handleBrowserAttentionRoutes,
  isBrowserAttentionPath,
} from './routes/browser-attention.js';
import {
  activityPath,
  handleBrowserActivity,
} from './routes/browser-activity.js';
import {
  capacityPath,
  handleBrowserCapacity,
} from './routes/browser-capacity.js';
import {
  handleBrowserMemory,
  isBrowserMemoryPath,
} from './routes/browser-memory.js';
import { handleBrowserModels, modelsPath } from './routes/browser-models.js';
import {
  handleBrowserGuardrails,
  guardrailsPath,
} from './routes/browser-guardrails.js';
import {
  diagnosticsPath,
  handleBrowserDiagnostics,
} from './routes/browser-diagnostics.js';
import {
  handleBrowserJobRoutes,
  isBrowserJobPath,
} from './routes/browser-jobs.js';
import {
  handleBrowserMcpServerRoutes,
  isBrowserMcpServerPath,
} from './routes/browser-mcp-servers.js';
import {
  handleBrowserOnboardingRoutes,
  isBrowserOnboardingPath,
} from './routes/browser-onboarding.js';
import { handleBrowserModelProviderRoutes } from './routes/browser-model-providers.js';
import {
  handleBrowserNavigationSummary,
  isBrowserNavigationSummaryPath,
} from './routes/browser-navigation-summary.js';
import {
  handleBrowserPeopleRoutes,
  isBrowserPeoplePath,
} from './routes/browser-people.js';
import {
  handleBrowserQuestionRoutes,
  isBrowserQuestionPath,
} from './routes/browser-questions.js';
import {
  handleBrowserRuntimeStatus,
  isBrowserRuntimeStatusPath,
} from './routes/browser-runtime-status.js';
import {
  handleBrowserSkillRoutes,
  isBrowserSkillsPath,
} from './routes/browser-skills.controller.js';

type BrowserSettings = Parameters<typeof handleBrowserOnboardingRoutes>[4] &
  Parameters<typeof handleBrowserAgentRoutes>[5] &
  Parameters<typeof handleBrowserModels>[3] &
  Parameters<typeof handleBrowserMemory>[3] &
  Parameters<typeof handleBrowserCapacity>[3] &
  Parameters<typeof handleBrowserActivity>[4] &
  Parameters<typeof handleBrowserGuardrails>[3] &
  Parameters<typeof handleBrowserDiagnostics>[4] &
  Parameters<typeof handleBrowserChannelAccountRoutes>[4] &
  Parameters<typeof handleBrowserMcpServerRoutes>[4] &
  Parameters<typeof handleBrowserModelProviderRoutes>[3] &
  Parameters<typeof handleBrowserNavigationSummary>[4] &
  Parameters<typeof handleBrowserPeopleRoutes>[3] &
  Parameters<typeof handleBrowserQuestionRoutes>[3] &
  Parameters<typeof handleBrowserAttentionRoutes>[3] &
  Parameters<typeof handleBrowserRuntimeStatus>[4] &
  Parameters<typeof handleBrowserSkillRoutes>[4];

function isBrowserControlPath(pathname: string): boolean {
  return (
    isBrowserOnboardingPath(pathname) ||
    pathname.startsWith('/auth/') ||
    pathname.startsWith('/ui/api/auth/') ||
    isBrowserRuntimeStatusPath(pathname) ||
    isBrowserNavigationSummaryPath(pathname) ||
    isBrowserAgentsPath(pathname) ||
    isBrowserArchivesPath(pathname) ||
    isBrowserChannelAccountsPath(pathname) ||
    isBrowserPeoplePath(pathname) ||
    pathname === modelsPath ||
    pathname === activityPath ||
    pathname === capacityPath ||
    isBrowserMemoryPath(pathname) ||
    pathname === guardrailsPath ||
    pathname === diagnosticsPath ||
    isBrowserJobPath(pathname) ||
    isBrowserQuestionPath(pathname) ||
    isBrowserAttentionPath(pathname) ||
    pathname.startsWith('/ui/api/model-providers') ||
    isBrowserMcpServerPath(pathname) ||
    isBrowserSkillsPath(pathname)
  );
}

export async function handleBrowserControlRoutes(input: {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  ctx: ControlRouteContext;
  url: URL;
  pathname: string;
  getSettings: () => BrowserSettings;
}): Promise<boolean> {
  if (isBrowserControlPath(input.pathname)) {
    setNoStore(input.res);
    if (browserRequestHasBearer(input.req)) {
      sendControlError(
        input.res,
        401,
        'UNAUTHORIZED',
        'Bearer credentials are not accepted for browser routes.',
      );
      return true;
    }
  }
  const settings = input.getSettings();
  if (
    await handleBrowserArchiveRoutes(
      input.req,
      input.res,
      input.ctx,
      input.pathname,
      settings,
    )
  )
    return true;
  if (
    await handleBrowserOnboardingRoutes(
      input.req,
      input.res,
      input.ctx,
      input.pathname,
      settings,
    )
  )
    return true;
  if (
    isBrowserRuntimeStatusPath(input.pathname) &&
    (await handleBrowserRuntimeStatus(
      input.req,
      input.res,
      input.ctx,
      input.pathname,
      settings,
    ))
  )
    return true;
  if (
    isBrowserNavigationSummaryPath(input.pathname) &&
    (await handleBrowserNavigationSummary(
      input.req,
      input.res,
      input.ctx,
      input.pathname,
      settings,
    ))
  )
    return true;
  if (
    isBrowserChannelAccountsPath(input.pathname) &&
    (await handleBrowserChannelAccountRoutes(
      input.req,
      input.res,
      input.ctx,
      input.pathname,
      settings,
    ))
  )
    return true;
  if (
    isBrowserAgentProfilesPath(input.pathname) &&
    (await handleBrowserAgentProfileRoutes(
      input.req,
      input.res,
      input.ctx,
      input.pathname,
      settings,
    ))
  )
    return true;
  if (
    isBrowserAgentsPath(input.pathname) &&
    (await handleBrowserAgentRoutes(
      input.req,
      input.res,
      input.ctx,
      input.pathname,
      input.url,
      settings,
    ))
  )
    return true;
  if (
    await handleBrowserActivity(
      input.req,
      input.res,
      input.pathname,
      input.url,
      settings,
    )
  )
    return true;
  if (
    await handleBrowserCapacity(input.req, input.res, input.pathname, settings)
  )
    return true;
  if (await handleBrowserMemory(input.req, input.res, input.pathname, settings))
    return true;
  if (await handleBrowserModels(input.req, input.res, input.pathname, settings))
    return true;
  if (
    await handleBrowserGuardrails(
      input.req,
      input.res,
      input.pathname,
      settings,
    )
  )
    return true;
  if (
    await handleBrowserDiagnostics(
      input.req,
      input.res,
      input.ctx,
      input.pathname,
      settings,
    )
  )
    return true;
  if (
    await handleBrowserJobRoutes(
      input.req,
      input.res,
      input.ctx,
      input.pathname,
      settings,
    )
  )
    return true;
  if (
    await handleBrowserQuestionRoutes(
      input.req,
      input.res,
      input.pathname,
      settings,
    )
  )
    return true;
  if (
    isBrowserAttentionPath(input.pathname) &&
    (await handleBrowserAttentionRoutes(
      input.req,
      input.res,
      input.pathname,
      settings,
    ))
  )
    return true;
  if (
    isBrowserPeoplePath(input.pathname) &&
    (await handleBrowserPeopleRoutes(
      input.req,
      input.res,
      input.pathname,
      settings,
      input.url,
    ))
  )
    return true;
  if (
    isBrowserMcpServerPath(input.pathname) &&
    (await handleBrowserMcpServerRoutes(
      input.req,
      input.res,
      input.ctx,
      input.pathname,
      settings,
    ))
  )
    return true;
  if (
    input.pathname.startsWith('/ui/api/model-providers') &&
    (await handleBrowserModelProviderRoutes(
      input.req,
      input.res,
      input.pathname,
      settings,
    ))
  )
    return true;
  if (
    await handleBrowserSkillRoutes(
      input.req,
      input.res,
      input.ctx,
      input.pathname,
      settings,
    )
  )
    return true;
  if (
    await handleBrowserAuthRoutes(
      input.req,
      input.res,
      input.ctx,
      input.pathname,
    )
  )
    return true;
  if (input.pathname.startsWith('/ui/api/auth/')) {
    sendControlError(input.res, 404, 'NOT_FOUND', 'Route not found');
    return true;
  }
  return false;
}
