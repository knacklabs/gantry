import { randomBytes } from 'node:crypto';
import {
  configurePendingInteractionDurability,
  configurePendingInteractionPermissionPersistence,
} from '@core/application/interactions/pending-interaction-durability.js';
import type { PermissionClassifierInput } from '@core/runtime/permission-classifier.js';
import { classifierUserPayload } from '@core/runtime/permission-classifier-prompt.js';
import { GANTRY_HOME, RUNTIME_SETTINGS_PATH } from '@core/config/index.js';
import {
  ensureConfiguredAgent,
  loadRuntimeSettings,
  saveRuntimeSettings,
} from '@core/config/settings/runtime-settings.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createIpcAuthEnvelope } from '@core/runtime/ipc-auth.js';
import {
  registerPermissionRunRestriction,
  unregisterPermissionRunRestriction,
} from '@core/runtime/permission-decision-coordinator.js';
import { FilesystemRunnerControlPort } from '@core/runtime/filesystem-runner-control-port.js';
import { parsePermissionIpcRequest } from '@core/runtime/ipc-parsing.js';
import { processPermissionInteractionIpc } from '@core/runtime/ipc-interaction-processing.js';
import { requestPermissionApprovalViaIpc } from '@core/runner/permission-ipc-client.js';
import { createPostgresIntegrationRuntime } from '../harness/postgres-integration-runtime.js';

it('piped-command-judge-allow', async () => {
  const runtime = await createPostgresIntegrationRuntime({
    schemaPrefix: 'pipe_judge',
  });
  const ipcBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipe-judge-'));
  const folder = 'main_agent';
  const identity = { appId: 'default', agentId: 'agent:main_agent' };
  const chatJid = 'tg:pipe';
  const port = new FilesystemRunnerControlPort(ipcBaseDir);
  port.ensureRoot();
  port.ensureWorkspaceLayout(folder);
  const auth = createIpcAuthEnvelope(folder, undefined, identity);
  const binding = {
    sourceAgentFolder: folder,
    responseKeyId: auth.responseKeyId,
  };
  registerPermissionRunRestriction({
    ...binding,
    hideAuthorityTools: false,
    runKind: 'interactive',
  });
  const originalSettings = fs.readFileSync(RUNTIME_SETTINGS_PATH);
  const controller = new AbortController();
  let decision: ReturnType<typeof requestPermissionApprovalViaIpc> | undefined;
  try {
    const now = new Date().toISOString();
    await runtime.repositories.providerAccounts.saveProviderAccount({
      id: 'provider-account:pipe' as never,
      appId: identity.appId as never,
      agentId: identity.agentId as never,
      providerId: 'telegram' as never,
      externalIdentityRef: {
        kind: 'provider_account',
        value: 'permission-chain',
      },
      label: 'Permission chain integration',
      status: 'active',
      config: {},
      runtimeSecretRefs: {},
      createdAt: now,
      updatedAt: now,
    });
    await runtime.repositories.conversations.saveConversation({
      id: `conversation:${chatJid}` as never,
      appId: identity.appId as never,
      providerAccountId: 'provider-account:pipe' as never,
      externalRef: { kind: 'conversation', value: chatJid },
      kind: 'channel',
      title: 'Permission chain integration',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });

    vi.stubEnv('GANTRY_DATABASE_URL', process.env.GANTRY_TEST_DATABASE_URL);
    vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
    const settings = loadRuntimeSettings(GANTRY_HOME);
    settings.desiredState.authoritative = true;
    ensureConfiguredAgent(settings, {
      agentId: folder,
      agentName: 'Main Agent',
      agentFolder: folder,
    });
    saveRuntimeSettings(GANTRY_HOME, settings);

    configurePendingInteractionDurability({
      repository: runtime.repositories.workerCoordination,
      warn: (context, message) =>
        console.error(message, context.err ?? context),
    });
    configurePendingInteractionPermissionPersistence({
      opsRepository: runtime.ops,
      getToolRepository: () => runtime.repositories.tools,
      getPermissionRepository: () => runtime.repositories.permissions,
    });

    const command = `printf ${'x'.repeat(17000)} | wc -c && cat ./reports/tail.txt`;
    decision = requestPermissionApprovalViaIpc(
      {
        ...identity,
        chatJid,
        jobId: '',
        jobName: '',
        jobRunId: '',
        jobRunLeaseToken: '',
        jobRunLeaseFencingVersion: '',
        ipcAuthToken: auth.authToken,
        ipcResponseVerifyKey: auth.responseVerifyKey,
        ipcResponseKeyId: auth.responseKeyId,
        permissionRequestTimeoutMs: 10000,
        permissionLane: 'interactive',
        resolveWorkspaceIpcDir: (name) => path.join(ipcBaseDir, name),
      },
      {
        signal: controller.signal,
        agentFolder: folder,
        toolName: 'RunCommand',
        toolInput: { command },
      },
    );
    const directory = path.join(ipcBaseDir, folder, 'permission-requests');
    const file = await vi.waitFor(
      () => {
        const name = fs
          .readdirSync(directory)
          .find((entry) => entry.endsWith('.json'));
        if (!name) throw new Error('Waiting for a signed permission request');
        return name;
      },
      { timeout: 5000 },
    );
    const claimed = port.claimRequest(folder, 'permission-requests', file);
    const request = parsePermissionIpcRequest(claimed.raw, folder);
    const judge = vi.fn(async (_input: PermissionClassifierInput) => ({
      status: 'answered',
      risk_level: 'low' as const,
      risk_category: 'benign' as const,
      reason: 'Local report',
      latencyMs: 1,
    }));
    const prompt = vi.fn(async () => ({
      kind: 'decision' as const,
      decision: {
        approved: false,
        mode: 'cancel' as const,
        decidedBy: 'owner',
      },
    }));
    await processPermissionInteractionIpc({
      request,
      sourceAgentFolder: folder,
      ipcBaseDir,
      file,
      claimedPath: claimed.claimedPath,
      logger: console,
      deps: {
        conversationRoutes: () => ({
          [chatJid]: {
            folder,
            name: 'Reports',
            trigger: '',
            added_at: new Date(0).toISOString(),
          },
        }),
        getPermissionRuntimeSettings: () => ({
          agents: { [folder]: {} },
          permissions: { autoMode: {}, trustedRoots: [] },
          memory: { llm: { models: { extractor: 'sonnet' } } },
        }),
        getPermissionDecisionMemoryRepository: () =>
          runtime.repositories.permissionDecisionMemory,
        getToolRepository: () => runtime.repositories.tools,
        getPermissionRepository: () => runtime.repositories.permissions,
        opsRepository: runtime.ops,
        publishRuntimeEvent: async (
          event: Parameters<
            typeof runtime.storageRuntime.runtimeEvents.publish
          >[0],
        ) => {
          await runtime.storageRuntime.runtimeEvents.publish(event);
        },
        requestPermissionApproval: prompt,
        classifierConsult: judge,
      } as never,
    });
    await expect(decision).resolves.toMatchObject({
      approved: true,
      decidedBy: 'auto_classifier',
    });
    expect(prompt).not.toHaveBeenCalled();
    expect(judge).toHaveBeenCalledOnce();
    const payload = classifierUserPayload(judge.mock.calls[0]![0]);
    const summary = JSON.parse(payload).commandSummary;
    for (const name of ['printf', 'wc', 'cat', './reports/tail.txt'])
      expect(summary).toContain(name);
    expect(payload).not.toContain('x'.repeat(17000));
  } finally {
    controller.abort();
    await decision;
    configurePendingInteractionDurability(null);
    configurePendingInteractionPermissionPersistence(null);
    fs.writeFileSync(RUNTIME_SETTINGS_PATH, originalSettings);
    vi.unstubAllEnvs();
    unregisterPermissionRunRestriction(binding);
    fs.rmSync(ipcBaseDir, { recursive: true, force: true });
    await runtime.cleanup();
  }
}, 60000);
