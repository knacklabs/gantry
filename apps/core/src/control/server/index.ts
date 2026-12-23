import { RuntimeSecretConversationDiscovery } from '../../channels/control-provider-catalog.js';
import { createOnboardingWorkspaceService } from './routes/browser-onboarding-workspace.js';
import { OnboardingVerificationService } from '../../application/onboarding/verification-service.js';
import { PostgresOnboardingVerificationStore } from '../../adapters/storage/postgres/repositories/onboarding/verification-store.postgres.js';
import { ONBOARDING_CHANNEL_PROVIDER } from './routes/browser-onboarding-contract.js';
import { PostgresOnboardingAssignmentStore } from '../../adapters/storage/postgres/repositories/onboarding/assignment-store.postgres.js';
import { OnboardingAssignmentService } from '../../application/onboarding/assignment-service.js';
import { RuntimeSecretConversationMembershipValidator } from '../../channels/conversation-membership-validation.js';
import { createRepositoryRuntimeSecretProvider } from '../../adapters/credentials/repository-runtime-secret-provider.js';
import { PostgresOnboardingSetupStore } from '../../adapters/storage/postgres/repositories/onboarding/setup-store.postgres.js';
import { OnboardingSetupService } from '../../application/onboarding/setup-service.js';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

import type { RuntimeApp } from '../../app/bootstrap/runtime-app.js';
import type {
  ProcessRole,
  ReadinessRoleRequirements,
} from './system-health.js';
import type { JobManagementServiceDeps } from '../../application/jobs/job-management-types.js';
import {
  DEFAULT_JOB_RUNTIME_APP_ID,
  filterJobsByCanonicalAppSession,
} from '../../application/jobs/job-access.js';
import {
  GANTRY_HOME,
  editOnboardingAssignmentSettings,
  editOnboardingWorkspaceSettings,
  configureDesiredSettingsStorageProvider,
  getControlEnvValue,
  getDefaultModelConfig,
  getConfiguredAgentRuntime,
  getSelectedAgentHarness,
  getRuntimeSettingsForConfig,
  getRuntimeModelDefaults,
  getPublicRuntimeSettings,
  settingsToRevisionDocumentForWrite,
  currentSettingsReaderVersion,
  getTriggerPattern,
  patchRuntimeModelDefaults,
  syncRuntimeSettingsFromProjection,
  applySettingsRevisionWithMcpFenceRecovery,
  allowsOnboardingVerificationReply,
} from '../../config/index.js';
import {
  resolveRuntimeSecurityPosture,
  validateProductionSecurityGate,
} from '../../shared/security-posture.js';
import { logger } from '../../infrastructure/logging/logger.js';
import {
  getRuntimeControlRepository,
  getRuntimeEventExchange,
  getRuntimeRepositories,
  getRuntimeStorage,
  tryAcquireRuntimeAdvisoryLease,
} from '../../adapters/storage/postgres/runtime-store.js';
import { preflightModelProvider } from '../../adapters/llm/model-provider-preflight.js';
import type { AppId } from '../../domain/app/app.js';
import type { RuntimeLeasePort } from '../../domain/ports/runtime-lease.js';
import { withSettingsProjectorLease } from '../../domain/ports/settings-projector-lease.js';
import { canAccessApp, makeAppGroup } from './app-identity.js';
import {
  isValidControlId,
  parseControlApiKeys,
  parseControlApiKeysStrict,
} from './auth.js';
import type {
  ControlRouteContext,
  ControlServerState,
} from './handler-context.js';
import {
  apiRequestHasSessionCookie,
  isLoopbackHost,
} from './browser-auth-boundary.js';
import { createRateLimiter } from './rate-limit.js';
import { handleAgentRoutes } from './routes/agents.js';
import { handleBrainRoutes } from './routes/brain.js';
import { handleBrowserControlRoutes } from './browser-route-dispatch.js';
import { handleCapabilityCatalogRoutes } from './routes/capability-catalog.js';
import { handleCredentialRoutes } from './routes/credentials.js';
import { handleProviderConversationRoutes } from './routes/provider-conversation-routes.js';
import { handleExternalIngressRoutes } from './routes/external-ingress.js';
import { handleTeamsActivityRoutes } from './routes/teams-activities.js';
import { handleGuidedActionRoutes } from './routes/guided-actions.js';
import { createJobManagementService, handleJobRoutes } from './routes/jobs.js';
import { handleLlmRoutes } from './routes/llm.js';
import { handleMemoryRoutes } from './routes/memory.js';
import { handleObserverRoutes } from './routes/observer.js';
import { handleMcpServerRoutes } from './routes/mcp-servers.js';
import { handleModelRoutes } from './routes/models.js';
import { handlePeopleRoutes } from './routes/people.js';
import { handleOpenApiRoutes } from './routes/openapi.js';
import { handleRunRoutes } from './routes/runs.js';
import { handleSessionRoutes } from './routes/sessions.js';
import { handleSettingsRoutes } from './routes/settings.js';
import { handleSkillRoutes } from './routes/skills.js';
import { handleSystemRoutes } from './routes/system.js';
import { handleUsageRoutes } from './routes/usage.js';
import { handleWebhookRoutes } from './routes/webhooks.js';
import { defaultUiDistDir, handleUiStatic } from './ui-static.js';
import {
  deliverWebhookDelivery,
  flushWebhookDeliveries,
  logWebhookFlushFailure,
} from './webhook-delivery.js';
import { isPrivateAddress } from './webhook-target.js';
import { nowIso } from '../../shared/time/datetime.js';
import { subscribeWebhookDeliveryReady } from '../../application/runtime-events/webhook-delivery-wakeup.js';
import { SessionInteractionModule } from '../../application/sessions/session-interaction-module.js';
import { adaptSessionControlPort } from './session-control-port.js';
import {
  isControlClientDisconnectError,
  logControlStreamError,
  sendControlError,
  applyControlSocketMode,
} from './control-server-errors.js';

export interface ControlServerHandle {
  close: () => Promise<void>;
}

function createControlRequestHandler(
  ctx: ControlRouteContext,
  routeProfile: 'full' | 'ops',
  uiDistDir: string,
) {
  return async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;
    req.on('error', (error) => logControlStreamError(error, pathname));
    res.on('error', (error) => logControlStreamError(error, pathname));

    try {
      if (pathname.startsWith('/v1/') && apiRequestHasSessionCookie(req)) {
        sendControlError(
          res,
          401,
          'UNAUTHORIZED',
          'Browser sessions cannot authenticate this API.',
        );
        return;
      }
      if (await handleTeamsActivityRoutes(req, res, ctx, pathname)) return;
      // Ops profile (live-worker, job-worker) serves only operational and
      // read-only diagnostic routes; every admin/mutation route is unmounted and
      // falls through to the 404 fallback below.
      if (routeProfile === 'ops') {
        if (await handleSystemRoutes(req, res, ctx, pathname)) return;
        if (isLiveIngressRoute(pathname)) {
          if (await handleExternalIngressRoutes(req, res, ctx, pathname))
            return;
        }
        sendControlError(res, 404, 'NOT_FOUND', 'Route not found');
        return;
      }
      if (
        await handleBrowserControlRoutes({
          req,
          res,
          ctx,
          url,
          pathname,
          getSettings: getRuntimeSettingsForConfig,
        })
      )
        return;
      if (handleUiStatic(req, res, pathname, uiDistDir)) return;
      if (await handleOpenApiRoutes(req, res, pathname)) return;
      if (await handleSystemRoutes(req, res, ctx, pathname)) return;
      if (await handleGuidedActionRoutes(req, res, ctx, pathname)) return;
      if (await handleAgentRoutes(req, res, ctx, pathname)) return;
      if (await handleCapabilityCatalogRoutes(req, res, ctx, pathname)) return;
      if (await handleSessionRoutes(req, res, ctx, url, pathname)) return;
      if (await handleProviderConversationRoutes(req, res, ctx, url, pathname))
        return;
      if (await handlePeopleRoutes(req, res, ctx, url, pathname)) return;
      if (await handleMemoryRoutes(req, res, ctx, url, pathname)) return;
      if (await handleObserverRoutes(req, res, ctx, url, pathname)) return;
      if (await handleBrainRoutes(req, res, ctx, url, pathname)) return;
      if (await handleCredentialRoutes(req, res, ctx, pathname)) return;
      if (await handleModelRoutes(req, res, ctx, pathname)) return;
      if (await handleLlmRoutes(req, res, ctx, pathname)) return;
      if (await handleJobRoutes(req, res, ctx, url, pathname)) return;
      if (await handleExternalIngressRoutes(req, res, ctx, pathname)) return;
      if (await handleRunRoutes(req, res, ctx, url, pathname)) return;
      if (await handleUsageRoutes(req, res, ctx, url, pathname)) return;
      if (await handleSettingsRoutes(req, res, ctx, pathname)) return;
      if (await handleSkillRoutes(req, res, ctx, url, pathname)) return;
      if (await handleMcpServerRoutes(req, res, ctx, url, pathname)) return;
      if (await handleWebhookRoutes(req, res, ctx, pathname)) return;

      sendControlError(res, 404, 'NOT_FOUND', 'Route not found');
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'statusCode' in error &&
        typeof error.statusCode === 'number'
      ) {
        const errorCode =
          'code' in error && typeof error.code === 'string'
            ? error.code
            : 'INVALID_REQUEST';
        sendControlError(
          res,
          error.statusCode,
          errorCode,
          error instanceof Error ? error.message : 'Request failed',
        );
        return;
      }
      logger.error(
        { err: error, path: pathname },
        'Control server request failed',
      );
      sendControlError(
        res,
        500,
        'INTERNAL_ERROR',
        'Control server request failed',
      );
    }
  };
}

function isLiveIngressRoute(pathname: string): boolean {
  return /^\/webhooks\/[^/]+(?:\/wait)?$/.test(pathname);
}

function missingControlPort(name: string): never {
  throw new Error(`${name} was not composed at the app root`);
}

function unavailableControlAgentSettingsPort(): ControlRouteContext['agentSettings'] {
  return {
    deleteAgent: async () => missingControlPort('agentSettings'),
    removeStoredData: async () => missingControlPort('agentSettings'),
    decodeRevisionDocument: () => missingControlPort('agentSettings'),
    defaultSettings: () => missingControlPort('agentSettings'),
    serializeRevisionDocument: () => missingControlPort('agentSettings'),
    writeAgentHarnessSetting: async () => missingControlPort('agentSettings'),
    writeAgentModelSetting: async () => missingControlPort('agentSettings'),
  };
}

function unavailableControlSettingsImportPort(): ControlRouteContext['settingsImport'] {
  return {
    serializeRevisionDocument: () => missingControlPort('settingsImport'),
    importWorkstation: async () => missingControlPort('settingsImport'),
    importFleet: async () => missingControlPort('settingsImport'),
    classifyImportError: () => null,
  };
}

export function startControlServer(input: {
  app: RuntimeApp;
  getBrowserStatus?: JobManagementServiceDeps['getBrowserStatus'];
  /** Built SPA directory. Defaults to the package's bundled `dist/ui`. */
  uiDistDir?: string;
  sendConversationIngressProjection?: ControlRouteContext['sendConversationIngressProjection'];
  processTeamsActivity?: ControlRouteContext['processTeamsActivity'];
  addMessageReaction?: ControlRouteContext['addMessageReaction'];
  /**
   * Which control routes to mount. `'full'` (default) mounts every route, the
   * historical behaviour. `'ops'` mounts only operational + read-only diagnostic
   * routes for worker roles, 404ing all admin/mutation routes.
   */
  routeProfile?: 'full' | 'ops';
  /** Process role this server runs as; surfaced on /readyz, /metrics, /v1/health. */
  processRole?: ProcessRole;
  /** Whether this role runs live execution (live readiness + live gauges). */
  liveExecution?: boolean;
  /** Whether durable live-turn admission is enabled in runtime settings. */
  liveTurnsEnabled?: boolean;
  /** Role-specific readiness checks that apply (derived by the runtime caller). */
  roleReadinessRequirements?: ReadinessRoleRequirements;
  /** Runtime accessors injected from the runtime layer (DI; no cross-layer import here). */
  currentWorkerInstanceId?: () => string | null;
  isSchedulerReady?: () => boolean;
  oldestWaitingLiveAdmissionSeconds?: () => number;
  liveCapacityLimit?: () => number;
  /** Lifecycle-owned settings that are actually active in this process. */
  getEffectiveRuntimeSettings?: ControlRouteContext['getEffectiveRuntimeSettings'];
  getEffectiveMemoryState?: ControlRouteContext['getEffectiveMemoryState'];
  agentSettings?: ControlRouteContext['agentSettings'];
  settingsImport?: ControlRouteContext['settingsImport'];
  resolveObserverStatus?: ControlRouteContext['resolveObserverStatus'];
  leases?: RuntimeLeasePort;
}): ControlServerHandle {
  const leases = input.leases ?? {
    tryAcquire: tryAcquireRuntimeAdvisoryLease,
  };
  configureDesiredSettingsStorageProvider(async () => {
    const storage = getRuntimeStorage();
    return {
      ops: getRuntimeRepositories(),
      repositories: storage.repositories,
      settingsRevisions: storage.repositories.settingsRevisions,
      pool: storage.service.pool,
      leases,
    };
  });
  const socketPath =
    getControlEnvValue('GANTRY_CONTROL_SOCKET_PATH') ||
    path.join(GANTRY_HOME, 'run', 'control.sock');
  const port = Number(getControlEnvValue('GANTRY_CONTROL_PORT') || 0);
  const host = resolveControlHost();
  if (
    port > 0 &&
    (input.routeProfile ?? 'full') === 'full' &&
    !isLoopbackHost(host) &&
    getRuntimeSettingsForConfig().authentication.mode === 'local'
  ) {
    throw new Error(
      'Local browser authentication requires a loopback Control host.',
    );
  }
  const nodeEnv = getControlEnvValue('NODE_ENV');
  const securityPosture = getControlEnvValue('GANTRY_SECURITY_POSTURE');
  const runtimeEnv = getControlEnvValue('GANTRY_RUNTIME_ENV');
  const posture = resolveRuntimeSecurityPosture({
    NODE_ENV: nodeEnv,
    GANTRY_SECURITY_POSTURE: securityPosture,
    GANTRY_RUNTIME_ENV: runtimeEnv,
    GANTRY_CONTROL_HOST: host,
    GANTRY_CONTROL_PORT: String(port),
  });
  const rawControlKeys = getControlEnvValue('GANTRY_CONTROL_API_KEYS_JSON');
  const keys = parseControlApiKeysStrict({
    rawJson: rawControlKeys,
    requireStrongTokens: posture.requiresProductionSecrets,
    requireNonEmptyScopes: posture.requiresProductionSecrets,
  });
  const sandboxProvider = posture.requiresEnforcingSandbox
    ? getRuntimeSettingsForConfig().runtime.sandbox.provider
    : undefined;
  const productionFailures = validateProductionSecurityGate({
    env: {
      NODE_ENV: nodeEnv,
      GANTRY_SECURITY_POSTURE: securityPosture,
      GANTRY_RUNTIME_ENV: runtimeEnv,
      GANTRY_CONTROL_HOST: host,
      GANTRY_CONTROL_PORT: String(port),
      GANTRY_CONTROL_API_KEYS_JSON: rawControlKeys,
      GANTRY_IPC_AUTH_SECRET: getControlEnvValue('GANTRY_IPC_AUTH_SECRET'),
      REMOTE_CONTROL_AUTO_ACCEPT: getControlEnvValue(
        'REMOTE_CONTROL_AUTO_ACCEPT',
      ),
      SECRET_ENCRYPTION_KEY: getControlEnvValue('SECRET_ENCRYPTION_KEY'),
      SECRET_ENCRYPTION_KEYRING_JSON: getControlEnvValue(
        'SECRET_ENCRYPTION_KEYRING_JSON',
      ),
    },
    sandboxProvider,
  });
  if (productionFailures.length > 0) {
    throw new Error(
      ['Production security preflight failed.', ...productionFailures].join(
        '\n- ',
      ),
    );
  }
  const state: ControlServerState = {
    activeStreams: 0,
    activeWaits: 0,
    activeTriggerWaits: 0,
  };
  let webhookFlushInFlight = false;
  let effectiveRuntimeSettings:
    | ReturnType<typeof getRuntimeSettingsForConfig>
    | undefined;
  const getEffectiveRuntimeSettings =
    input.getEffectiveRuntimeSettings ??
    (() => (effectiveRuntimeSettings ??= getRuntimeSettingsForConfig()));
  const sessionInteraction = new SessionInteractionModule({
    get control() {
      return adaptSessionControlPort(getRuntimeControlRepository());
    },
    get ops() {
      return getRuntimeRepositories();
    },
    get repositories() {
      return getRuntimeStorage().repositories;
    },
    get runtimeEvents() {
      return getRuntimeEventExchange();
    },
    get getConfiguredAgentRuntime() {
      return getConfiguredAgentRuntime;
    },
    getTriggerPattern: (trigger) => getTriggerPattern(trigger),
    now: () => nowIso() as never,
    createId: randomUUID,
    stableHash: (input) => createHash('sha256').update(input).digest('hex'),
  });
  const applyOnboardingSettings = (appId: AppId): Promise<void> =>
    withSettingsProjectorLease(leases, appId, async () => {
      const storage = getRuntimeStorage();
      const settingsRevisions = storage.repositories.settingsRevisions;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const revision =
          await settingsRevisions.getLatestSettingsRevision(appId);
        if (!revision) {
          throw new Error(
            'No saved settings revision is available for onboarding.',
          );
        }
        const applied = await applySettingsRevisionWithMcpFenceRecovery({
          runtimeHome: GANTRY_HOME,
          ops: getRuntimeRepositories(),
          repositories: storage.repositories,
          appId,
          revision,
          reloadRuntimeState: () => input.app.loadState(),
          revisionMirror: {
            settingsRevisions,
            pool: storage.service.pool,
            createdBy: 'control-api:onboarding-projection',
          },
        });
        const latest = await settingsRevisions.getLatestSettingsRevision(appId);
        if (latest && latest.revision <= applied.revision) return;
      }
      throw new Error('Settings kept changing while applying onboarding.');
    });
  // The write is already committed; a failed apply must not turn it into an
  // error. The verification step applies again before it relies on the settings.
  const applyAfterOnboardingWrite = async <T>(
    appId: string,
    result: T,
  ): Promise<T> => {
    try {
      await applyOnboardingSettings(appId as AppId);
    } catch (err) {
      logger.warn({ err, appId }, 'Applying onboarding settings failed');
    }
    return result;
  };
  const ctx: ControlRouteContext = {
    processTeamsActivity: input.processTeamsActivity,
    app: input.app,
    sessionInteraction,
    getTriggerPattern: (trigger) => getTriggerPattern(trigger),
    jobManagement: createJobManagementService({
      app: input.app,
      getBrowserStatus: input.getBrowserStatus,
    }),
    runtimeHome: GANTRY_HOME,
    keys,
    processRole: input.processRole ?? 'all',
    liveExecution: input.liveExecution ?? true,
    liveTurnsEnabled: input.liveTurnsEnabled ?? true,
    roleReadinessRequirements: input.roleReadinessRequirements ?? {
      // Default (workstation `all`): the historical check set, no role checks.
      requiresApiAuthConfigured: false,
      requiresWorkerRegistration: false,
      requiresSchedulerClaiming: false,
      requiresLiveCapacitySignal: false,
    },
    currentWorkerInstanceId: input.currentWorkerInstanceId,
    isSchedulerReady: input.isSchedulerReady,
    oldestWaitingLiveAdmissionSeconds: input.oldestWaitingLiveAdmissionSeconds,
    liveCapacityLimit: input.liveCapacityLimit,
    socketPath,
    port,
    maxConcurrentStreams: 25,
    maxConcurrentWaits: 50,
    maxConcurrentTriggerWaits: 50,
    state,
    triggerRateLimiter: createRateLimiter(),
    getRuntimeSettings: () => getPublicRuntimeSettings(),
    getInternalRuntimeSettings: () => getRuntimeSettingsForConfig(),
    getEffectiveRuntimeSettings,
    getEffectiveMemoryState:
      input.getEffectiveMemoryState ??
      (() => ({
        enabled: getEffectiveRuntimeSettings().memory.enabled,
        dreamingEnabled:
          getEffectiveRuntimeSettings().memory.dreaming.enabled ?? false,
      })),
    agentSettings: input.agentSettings ?? unavailableControlAgentSettingsPort(),
    settingsImport:
      input.settingsImport ?? unavailableControlSettingsImportPort(),
    resolveObserverStatus:
      input.resolveObserverStatus ??
      (async () => missingControlPort('resolveObserverStatus')),
    getEgressSettings: () => getRuntimeSettingsForConfig().permissions.egress,
    getDefaultModelConfig,
    getModelDefaults: getRuntimeModelDefaults,
    patchModelDefaults: patchRuntimeModelDefaults,
    createOnboardingWorkspaceService: () => {
      const service = createOnboardingWorkspaceService(
        editOnboardingWorkspaceSettings,
      );
      // The store only appends a revision; apply it so settings.yaml changes
      // and the running process connects the newly enabled channel.
      const connect = service.connect.bind(service);
      const join = service.join.bind(service);
      service.connect = async (context, input) =>
        applyAfterOnboardingWrite(context.appId, await connect(context, input));
      service.join = async (context, input) =>
        applyAfterOnboardingWrite(context.appId, await join(context, input));
      return service;
    },
    saveOnboardingAssignment: (context, choices) => {
      const storage = getRuntimeStorage();
      const secrets = createRepositoryRuntimeSecretProvider({
        appId: context.appId as AppId,
        repository: storage.repositories.capabilitySecrets,
      });
      return new OnboardingAssignmentService(
        new PostgresOnboardingAssignmentStore(
          storage.service.db,
          new RuntimeSecretConversationMembershipValidator(secrets),
          editOnboardingAssignmentSettings,
          new RuntimeSecretConversationDiscovery(secrets),
        ),
      )
        .save(context, choices)
        .then((result) => applyAfterOnboardingWrite(context.appId, result));
    },
    createOnboardingSetup: async (context, choices) =>
      new OnboardingSetupService(
        new PostgresOnboardingSetupStore(
          getRuntimeStorage().service.db,
          await settingsToRevisionDocumentForWrite(
            getRuntimeSettingsForConfig(),
          ),
          await currentSettingsReaderVersion(),
        ),
      ).create(context, choices),
    preflightModelProvider: (providerId, appId, chatAlias, modelCredentials) =>
      preflightModelProvider({
        runtimeHome: GANTRY_HOME,
        providerId,
        chatAlias,
        settings: getRuntimeSettingsForConfig(),
        modelCredentials:
          modelCredentials ?? getRuntimeStorage().repositories.modelCredentials,
        appId,
      }),
    getActiveModelCredentialProviderIds: async (appId: AppId) => {
      try {
        const credentials =
          await getRuntimeStorage().repositories.modelCredentials.listModelCredentials(
            { appId },
          );
        return credentials
          .filter((credential) => credential.status === 'active')
          .map((credential) => credential.providerId);
      } catch {
        // Best-effort: availability reads (model catalog `available`, why/preview
        // badges) must never fail the response on a credential-store error;
        // degrade to "none configured".
        return [];
      }
    },
    countPendingAccessRequests: async (appId: AppId) =>
      getRuntimeStorage().repositories.pendingAccessRequests.countPendingAccessRequests(
        { appId },
      ),
    listControlPlaneJobs: async (appId: AppId) => {
      const jobs = await getRuntimeRepositories().listJobs({
        ...(appId === DEFAULT_JOB_RUNTIME_APP_ID ? {} : { appId }),
      });
      return filterJobsByCanonicalAppSession({
        control: getRuntimeStorage().control,
        jobs,
        appId,
      });
    },
    sendConversationIngressProjection: input.sendConversationIngressProjection,
    addMessageReaction: input.addMessageReaction,
    getBrowserStatus: input.getBrowserStatus,
    syncSettingsFromProjection: (appId: AppId, overrides) => {
      const storage = getRuntimeStorage();
      return syncRuntimeSettingsFromProjection({
        runtimeHome: GANTRY_HOME,
        ops: getRuntimeRepositories(),
        repositories: storage.repositories,
        appId,
        settingsRevisions: storage.repositories.settingsRevisions,
        pool: storage.service?.pool,
        createdBy: 'control-api:projection-sync',
        leases,
        reloadRuntimeState: () => input.app.loadState(),
        overrides,
      });
    },
    createOnboardingVerificationService: () =>
      new OnboardingVerificationService(
        new PostgresOnboardingVerificationStore(
          getRuntimeStorage().service.db,
          allowsOnboardingVerificationReply,
          ONBOARDING_CHANNEL_PROVIDER,
        ),
        (app) => applyOnboardingSettings(app as AppId),
      ),
    getSelectedAgentHarness: (agentFolder?: string) =>
      getSelectedAgentHarness(agentFolder),
    getConfiguredAgentRuntime: (agentFolder?: string) =>
      getConfiguredAgentRuntime(agentFolder),
  };

  const server = http.createServer(
    createControlRequestHandler(
      ctx,
      input.routeProfile ?? 'full',
      input.uiDistDir ?? defaultUiDistDir(),
    ),
  );
  server.on('clientError', (error, socket) => {
    if (isControlClientDisconnectError(error)) {
      logger.debug({ err: error }, 'Control client socket disconnected');
    } else {
      logger.warn({ err: error }, 'Control client socket error');
    }
    socket.destroy();
  });

  if (port > 0) {
    server.listen(port, host);
    logger.info({ host, port }, 'Control server listening on TCP');
  } else {
    fs.mkdirSync(path.dirname(socketPath), { recursive: true });
    if (fs.existsSync(socketPath)) {
      try {
        fs.unlinkSync(socketPath);
      } catch (error) {
        logger.warn(
          { err: error, socketPath },
          'Failed to remove stale control socket before listen',
        );
      }
    }
    server.listen(socketPath, () => applyControlSocketMode(socketPath, server));
    logger.info({ socketPath }, 'Control server listening on unix socket');
  }

  let webhookFlush: Promise<void> | undefined;
  const triggerWebhookFlush = () => {
    if (webhookFlushInFlight) return;
    webhookFlushInFlight = true;
    webhookFlush = flushWebhookDeliveries()
      .catch(logWebhookFlushFailure)
      .finally(() => {
        webhookFlushInFlight = false;
      });
  };
  const unsubscribeWebhookDeliveryReady =
    subscribeWebhookDeliveryReady(triggerWebhookFlush);
  const deliveryInterval = setInterval(triggerWebhookFlush, 1000);
  let ingressMaintenanceInFlight = false;
  let ingressMaintenance: Promise<unknown> | undefined;
  const ingressMaintenanceInterval = setInterval(() => {
    if (ingressMaintenanceInFlight) return;
    ingressMaintenanceInFlight = true;
    ingressMaintenance = getRuntimeControlRepository()
      .sweepExpiredExternalIngressState({
        now: nowIso(),
      })
      .catch((error) => {
        logger.warn(
          { err: error },
          'Failed sweeping expired external ingress state',
        );
      })
      .finally(() => {
        ingressMaintenanceInFlight = false;
      });
  }, 60_000);

  return {
    async close() {
      clearInterval(deliveryInterval);
      clearInterval(ingressMaintenanceInterval);
      unsubscribeWebhookDeliveryReady();
      // Let in-flight background work finish so callers can drop storage.
      await Promise.all([webhookFlush, ingressMaintenance]);
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
      if (port === 0) {
        if (fs.existsSync(socketPath)) {
          try {
            fs.unlinkSync(socketPath);
          } catch (error) {
            logger.warn(
              { err: error, socketPath },
              'Failed to remove control socket during close',
            );
          }
        }
      }
    },
  };
}

function resolveControlHost(): string {
  return getControlEnvValue('GANTRY_CONTROL_HOST') || '127.0.0.1';
}
export const _testControlServer = {
  parseControlApiKeys,
  parseControlApiKeysStrict,
  canAccessApp,
  applyControlSocketMode,
  isControlClientDisconnectError,
  isValidControlId,
  isPrivateAddress,
  makeAppGroup,
  resolveControlHost,
  isLoopbackHost,
  deliverWebhookDelivery,
  flushWebhookDeliveries,
};
