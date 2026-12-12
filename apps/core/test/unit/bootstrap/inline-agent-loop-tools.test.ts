import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { permissionDecisionResult } from '../channels/permission-approval-result-helpers.js';
import {
  bindPendingPermissionInteractionMessage,
  claimPermissionInteractionCallback,
  configurePendingInteractionDurability,
  replayPersistedPermissionDecisionForRequest,
} from '@core/application/interactions/pending-interaction-durability.js';

const spawnAgent = vi.hoisted(() => vi.fn());

vi.mock('@core/runtime/agent-spawn.js', () => ({
  spawnAgent,
}));

import {
  createInlineCoreTools,
  createInlineCoreToolsForRun,
  wireInlineAgentLoopTools,
} from '@core/app/bootstrap/inline-agent-loop-tools.js';
import { createInlineAgentTaskLifecycle } from '@core/app/bootstrap/inline-agent-task-lifecycle.js';
import {
  evaluateNeutralToolPolicy,
  evaluateNeutralToolPreChecks,
} from '@core/runner/tool-gate-core.js';
import {
  formatMemoryToolResponse,
  formatMemoryWriteResponse,
} from '@core/runner/mcp/formatting.js';
import {
  HumanDecisionOutcome,
  type PermissionDecisionMemoryRepository,
} from '@core/domain/ports/permission-decision-memory.js';
import { PermissionClassifierStatus } from '@core/domain/permission-classifier-status.js';
import { judgeOutageLatch } from '@core/runtime/permission-judge-outage.js';
import * as permissionCoordinator from '@core/runtime/permission-decision-coordinator.js';
import { resolvePermissionIpcDecision } from '@core/runtime/ipc-permission-classifier-decision.js';
import type {
  AsyncTaskBacklogAdmissionInput,
  AsyncTaskClaimInput,
  AsyncTaskCreateInput,
  AsyncTaskRecord,
  AsyncTaskScopedAdmissionInput,
} from '@core/domain/ports/async-tasks.js';
import {
  loadAgentAccessSnapshot,
  resolveTurnSelectedMcpServerIdsFromSnapshot,
  resolveTurnSelectedSkillContextFromSnapshot,
  resolveTurnSemanticCapabilitiesFromSnapshot,
  resolveTurnToolPolicyFromSnapshot,
} from '@core/runtime/group-run-context.js';
import { makeAgentThreadQueueKey } from '@core/shared/thread-queue-key.js';
import { inMemoryPermissionDurability } from '../runtime/askfloor-tap-budget-harness.js';

const publishRuntimeEvent = vi.fn(async () => undefined);
const sendMessage = vi.fn(async () => undefined);
const requestPermissionApproval = vi.fn(async () =>
  permissionDecisionResult({
    approved: true,
    mode: 'allow_once' as const,
  }),
);
const requestUserAnswer = vi.fn(async (request) => ({
  requestId: request.requestId,
  answers: {},
}));

function wire(overrides: Record<string, unknown> = {}) {
  const repository = {
    listTasks: vi.fn(async () => []),
  };
  wireInlineAgentLoopTools({
    app: {
      executionAdapter: undefined,
      executionAdapters: undefined,
      runnerSandboxProvider: { enforcing: true },
      getCredentialBroker: vi.fn(async () => undefined),
      getConversationRoutes: vi.fn(() => ({
        [makeAgentThreadQueueKey(
          'conversation:test',
          'agent-1',
          undefined,
          'slack-main',
        )]: {
          name: 'Main',
          folder: 'main_agent',
          trigger: '',
          added_at: new Date(0).toISOString(),
          agentId: 'agent-1',
          providerAccountId: 'slack-main',
          conversationId: 'conversation:shared',
        },
        [makeAgentThreadQueueKey('conversation:test', 'agent:reviewer')]: {
          name: 'Reviewer',
          folder: 'reviewer',
          trigger: '',
          added_at: new Date(0).toISOString(),
          agentId: 'agent:reviewer',
          providerAccountId: 'slack-reviewer',
          conversationId: 'conversation:shared',
        },
      })),
      resolveExecutionProviderId: vi.fn(async () => 'test:inline'),
    },
    channelWiring: {
      getRuntimeAppId: () => 'default',
      sendMessage,
      requestPermissionApproval,
      requestUserAnswer,
    },
    interactionsEnabled: true,
    getAgentAccessPreset: () => 'full',
    getPermissionRuntimeSettings: () => ({
      permissions: {
        autoMode: {},
        yoloMode: { enabled: false },
      },
      memory: { llm: { models: { extractor: 'sonnet' } } },
    }),
    getAsyncTaskRepository: () => repository,
    publishRuntimeEvent,
    recordDecision: vi.fn(async () => undefined),
    warn: vi.fn(),
    ...overrides,
  } as never);
  return repository;
}

function laneInput() {
  return {
    group: {
      name: 'Test',
      folder: 'main_agent',
      providerAccountId: 'slack-main',
      trigger: '@test',
      added_at: new Date(0).toISOString(),
    },
    input: {
      prompt: 'hello',
      workspaceFolder: 'main_agent',
      chatJid: 'conversation:test',
      compiledSystemPrompt: 'system',
      appId: 'default',
      agentId: 'agent-1',
      runId: 'run-1',
      runtimeAccess: [
        {
          selectedCapabilityId: 'mcp.crm.access',
          sourceType: 'mcp_server',
          auditLabel: 'CRM read',
          reviewedServerId: 'crm',
          allowedTools: ['mcp__crm__read'],
          credentialRefs: [],
          networkHosts: [],
        },
      ],
      semanticCapabilities: [
        {
          capabilityId: 'mcp.crm.access',
          displayName: 'CRM read',
          category: 'CRM',
          risk: 'read',
          can: 'Read CRM records.',
          cannot: 'Mutate CRM records.',
          credentialSource: 'none',
          implementationBindings: [
            {
              kind: 'mcp_pattern',
              mcpServer: 'crm',
              mcpToolPatterns: ['read'],
            },
          ],
        },
      ],
    },
    signal: new AbortController().signal,
    controlPort: { subscribe: vi.fn(() => () => undefined) },
    resolvedModel: { ok: true },
    modelCredentialEnv: {},
    mcpServers: [],
    runtimeDataDir: '/tmp/inline-tools-test',
    jobActivity: {
      beginPermissionRequest: vi.fn(),
      finishPermissionRequest: vi.fn(),
    },
    emitOutput: vi.fn(async () => undefined),
  } as never;
}

function support(
  evaluateToolPolicy: typeof evaluateNeutralToolPolicy = evaluateNeutralToolPolicy,
) {
  return {
    schemaFactory: z,
    evaluateToolPreChecks: evaluateNeutralToolPreChecks,
    evaluateToolPolicy,
    formatMemorySearchResponse: formatMemoryToolResponse,
    formatMemoryWriteResponse,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  spawnAgent.mockImplementation(async (_group, _input, onProcess, onOutput) => {
    onProcess?.({
      pid: 12345,
      kill: vi.fn(() => true),
    } as never);
    await onOutput?.({ status: 'success', result: 'delegated done' });
    return { status: 'success', result: 'delegated done' };
  });
});

afterEach(() => {
  configurePendingInteractionDurability(null);
});

describe('inline core tool bootstrap', () => {
  it.each([
    { name: 'an approved live turn', allowed: true },
    { name: 'no notification grant', rules: [], allowed: false },
    {
      name: 'only the capability grant',
      rules: ['capability:notifications.send'],
      allowed: false,
    },
    {
      name: 'only the tool grant',
      rules: ['mcp__gantry__send_notification'],
      allowed: false,
    },
    { name: 'a scheduled turn', run: { isScheduledJob: true }, allowed: false },
    { name: 'a job run', run: { jobId: 'job-1' }, allowed: false },
    {
      name: 'a delegated turn',
      run: { parentTaskId: 'task-1' },
      allowed: false,
    },
    { name: 'disabled tools', run: { disableTools: true }, allowed: false },
    {
      name: 'hidden authority tools',
      run: { hideAuthorityTools: true },
      allowed: false,
    },
    { name: 'another app', run: { appId: 'other' }, allowed: false },
    { name: 'no run identity', run: { runId: undefined }, allowed: false },
    { name: 'locked access', locked: true, allowed: false },
    {
      name: 'no live interactions',
      interactionsEnabled: false,
      allowed: false,
    },
    { name: 'an ended turn', aborted: true, allowed: false },
  ])(
    'exposes notifications only for approved live chat conditions: $name',
    async (scenario) => {
      const sendNotification = vi.fn(async () => ({
        ok: true,
        channelId: 'C123',
        channelName: 'updates',
        messageRef: 'message-1',
        providerLabel: 'Slack',
      }));
      wire({
        channelWiring: {
          getRuntimeAppId: () => 'default',
          sendMessage,
          sendNotification,
          requestPermissionApproval,
          requestUserAnswer,
        },
        interactionsEnabled: scenario.interactionsEnabled ?? true,
        getAgentAccessPreset: () => (scenario.locked ? 'locked' : 'full'),
      });
      const lane = laneInput();
      lane.input.toolPolicyRules = scenario.rules ?? [
        'capability:notifications.send',
        'mcp__gantry__send_notification',
      ];
      Object.assign(lane.input, scenario.run);
      if (scenario.aborted) lane.signal = AbortSignal.abort();
      const tools = createInlineCoreTools(lane, support());
      expect(tools.tools.some(({ name }) => name === 'send_notification')).toBe(
        scenario.allowed,
      );
      const notification = { destination: 'updates', text: 'Ready.' };
      const result = await tools.execute('send_notification', notification);
      if (scenario.allowed) {
        expect(result.isError).not.toBe(true);
        expect(result.content[0].text).toContain(
          'Slack accepted the notification for #updates (C123)',
        );
        expect(sendNotification).toHaveBeenCalledWith(
          notification,
          expect.objectContaining({
            appId: 'default',
            agentId: 'agent-1',
            runId: 'run-1',
            providerAccountId: 'slack-main',
          }),
        );
      } else {
        expect(result).toMatchObject({
          isError: true,
          error: { category: 'permission', isRetryable: false },
        });
        expect(sendNotification).not.toHaveBeenCalled();
      }
    },
  );

  it('sends IPC calls, inline remote MCP calls and inline core tools through the one host ladder: each brings the judge in auto mode and each refuses once its conversation route is gone', async () => {
    const coordinate = vi.spyOn(
      permissionCoordinator,
      'coordinatePermissionDecision',
    );
    const classifierConsult = vi.fn(async () => ({
      risk_level: 'high' as const,
      reason: 'Needs a person.',
      latencyMs: 1,
    }));
    const inlineRoute = {
      [makeAgentThreadQueueKey(
        'conversation:test',
        'agent-1',
        undefined,
        'slack-main',
      )]: {
        name: 'Main',
        folder: 'main_agent',
        trigger: '',
        added_at: new Date(0).toISOString(),
        agentId: 'agent-1',
        providerAccountId: 'slack-main',
      },
    };
    let routes: Record<string, unknown> = inlineRoute;
    wire({
      classifierConsult,
      app: {
        executionAdapter: undefined,
        executionAdapters: undefined,
        runnerSandboxProvider: { enforcing: true },
        getCredentialBroker: vi.fn(async () => undefined),
        getConversationRoutes: () => routes,
        resolveExecutionProviderId: vi.fn(async () => 'test:inline'),
      },
    });
    const input = laneInput();
    input.input.permissionMode = 'auto';
    const tools = createInlineCoreTools(
      input,
      support((() => ({
        status: 'prompt',
        reason: 'Approval required.',
      })) as never),
    );
    const ipcRoutes = {
      'conversation:test': {
        name: 'Main',
        folder: 'main_agent',
        trigger: '',
        added_at: new Date(0).toISOString(),
      },
    };
    const ipc = () =>
      resolvePermissionIpcDecision({
        request: {
          requestId: `ipc-${coordinate.mock.calls.length}`,
          targetJid: 'conversation:test',
          sourceAgentFolder: 'main_agent',
          toolName: 'mcp__crm__lookup',
          toolInput: { id: 'crm-1' },
        },
        sourceAgentFolder: 'main_agent',
        deps: {
          conversationRoutes: () => (routes === inlineRoute ? ipcRoutes : {}),
          requestPermissionApproval,
          classifierConsult,
          publishRuntimeEvent: vi.fn(async () => undefined),
          getPermissionRuntimeSettings: () => ({
            agents: { main_agent: { permissionMode: 'auto' as const } },
            permissions: { autoMode: {} },
            memory: { llm: { models: { extractor: 'sonnet' } } },
          }),
        } as never,
      });

    try {
      await tools.authorizeThirdPartyMcpTool('mcp__crm__lookup', {
        id: 'crm-1',
      });
      await tools.execute('delegate_task', { objective: 'Investigate' });
      await ipc();
      expect(coordinate).toHaveBeenCalledTimes(3);
      for (const [gateInput] of coordinate.mock.calls) {
        expect(gateInput.routeRefusal?.()).toBeUndefined();
        expect(gateInput.consultClassifier).toEqual(expect.any(Function));
      }
      // The remote MCP call and the IPC call both reached the judge and,
      // when it asked, the person.
      expect(classifierConsult).toHaveBeenCalledTimes(2);
      const asked = requestPermissionApproval.mock.calls.length;

      routes = {};
      const gone =
        'no deliverable approver route, because this conversation' +
        "'s route or agent binding is gone. Reconnect this conversation's agent, then retry.";
      await expect(
        tools.authorizeThirdPartyMcpTool('mcp__crm__lookup', { id: 'crm-2' }),
      ).resolves.toMatchObject({
        allowed: false,
        reason: expect.stringContaining(gone),
      });
      await expect(
        tools.execute('delegate_task', { objective: 'Investigate again' }),
      ).resolves.toMatchObject({
        isError: true,
        error: { message: expect.stringContaining(gone) },
      });
      await expect(ipc()).resolves.toMatchObject({
        approved: false,
        decidedBy: 'route',
        reason: expect.stringContaining(gone),
      });
      expect(requestPermissionApproval).toHaveBeenCalledTimes(asked);
      expect(classifierConsult).toHaveBeenCalledTimes(2);
    } finally {
      coordinate.mockRestore();
    }
  });
  it('denies a new tool call after its AI employee is offboarded', async () => {
    wire({
      getAgentRepository: () => ({
        getAgent: vi.fn(async () => ({ status: 'offboarded' })),
      }),
    });
    const tools = createInlineCoreTools(laneInput(), support());

    await expect(tools.execute('task_list', {})).resolves.toMatchObject({
      isError: true,
      error: {
        category: 'permission',
        message:
          'This AI employee is offboarded and cannot start another tool call.',
      },
    });
  });

  it('uses the active correlation run for permission and question requests', async () => {
    wire();
    const input = laneInput();
    input.correlationRunId = 'run-active';
    input.input.runId = undefined;
    const tools = createInlineCoreTools(input, support());

    await tools.execute('delegate_task', { objective: 'Investigate' });
    await tools.execute('ask_user_question', {
      questions: [
        {
          question: 'Continue?',
          header: 'Continue',
          options: [
            { label: 'Yes', description: 'Continue.' },
            { label: 'No', description: 'Stop.' },
          ],
        },
      ],
    });

    expect(requestPermissionApproval).toHaveBeenCalledWith(
      expect.objectContaining({ runId: 'run-active' }),
    );
    expect(requestUserAnswer).toHaveBeenCalledWith(
      expect.objectContaining({ runId: 'run-active' }),
    );
  });

  it('returns the structured rule denial envelope on the inline lane', async () => {
    wire();
    const input = laneInput();
    input.input.toolRules = [
      { tool: 'task_list', action: 'block', reason: 'no task inventory' },
    ];
    const tools = createInlineCoreTools(input, support());

    await expect(tools.execute('task_list', {})).resolves.toMatchObject({
      isError: true,
      error: {
        category: 'permission',
        isRetryable: false,
        message: expect.stringContaining('no task inventory'),
      },
    });
  });

  it.each([
    {
      label: 'permission',
      rule: {
        tool: 'mcp__crm__read',
        action: 'block' as const,
        reason: 'CRM reads are blocked',
      },
      resultClass: 'denied',
      category: 'permission',
    },
    {
      label: 'validation',
      rule: {
        tool: 'mcp__crm__read',
        action: 'block' as const,
        reason: 'CRM id is required',
        when: { arg: 'id', matches: '.+' },
      },
      resultClass: 'invalid_request',
      category: 'validation',
    },
  ])(
    'persists the $label remote MCP denial envelope in tool activity audit',
    async ({ rule, resultClass, category }) => {
      const appendAuditEvent = vi.fn(async () => undefined);
      wire({
        getMcpServerRepository: () => ({ appendAuditEvent }),
      });
      const input = laneInput();
      input.input.toolRules = [rule];
      input.mcpServers = [
        {
          name: 'crm',
          allowedToolNames: ['mcp__crm__read'],
        },
      ] as never;
      const tools = createInlineCoreTools(input, support());

      const result = await tools.authorizeThirdPartyMcpTool(
        'mcp__crm__read',
        {},
      );
      expect(result.allowed).toBe(false);
      expect(JSON.parse(result.reason ?? '{}')).toMatchObject({
        category,
        isRetryable: false,
        message: expect.stringContaining(rule.reason),
      });
      expect(appendAuditEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            resultClass,
            error: expect.objectContaining({
              category,
              isRetryable: false,
              message: expect.stringContaining(rule.reason),
            }),
          }),
        }),
      );
    },
  );

  it.each([
    ['a genuine result', { content: [{ type: 'text', text: 'ok' }] }, true],
    [
      'an isError result',
      {
        isError: true,
        content: [{ type: 'text', text: 'CRM read failed.' }],
      },
      false,
    ],
    ['no result', undefined, false],
  ])(
    'records require_prior success for %s only with positive evidence',
    async (_label, result, expectedAllowed) => {
      const appendAuditEvent = vi.fn(async () => undefined);
      wire({
        getMcpServerRepository: () => ({ appendAuditEvent }),
      });
      const input = laneInput();
      input.input.toolRules = [
        {
          tool: 'mcp__crm__write',
          action: 'require_prior',
          prior: 'mcp__crm__read',
          reason: 'CRM writes require a successful read first',
        },
      ];
      input.mcpServers = [
        {
          name: 'crm',
          allowedToolNames: ['mcp__crm__read', 'mcp__crm__write'],
          autoApproveToolNames: ['mcp__crm__write'],
        },
      ] as never;
      const tools = createInlineCoreTools(input, support());

      await tools.recordThirdPartyMcpToolActivity({
        serverName: 'crm',
        toolName: 'read',
        toolInput: { id: 'crm-1' },
        outcome: 'success',
        latencyMs: 4,
        result,
      });

      const authorization = await tools.authorizeThirdPartyMcpTool(
        'mcp__crm__write',
        { id: 'crm-1' },
      );
      expect(authorization.allowed).toBe(expectedAllowed);
      expect(requestPermissionApproval).not.toHaveBeenCalled();
      if (!expectedAllowed) {
        expect(JSON.parse(authorization.reason ?? '{}')).toMatchObject({
          message: expect.stringContaining(
            'Required prior tool "mcp__crm__read" has not completed successfully',
          ),
        });
      }
      if (result && 'isError' in result) {
        expect(appendAuditEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            metadata: expect.objectContaining({ resultClass: 'failure' }),
          }),
        );
      }
    },
  );

  it('mounts the shared durable task lifecycle tools', async () => {
    const repository = wire();
    const tools = createInlineCoreTools(laneInput(), support());

    expect(tools.tools.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        'delegate_task',
        'task_get',
        'task_list',
        'task_cancel',
        'task_message',
      ]),
    );
    await expect(tools.execute('task_list', {})).resolves.toEqual(
      expect.objectContaining({
        content: [
          expect.objectContaining({
            text: expect.stringContaining('Listed 0 async task(s).'),
          }),
        ],
      }),
    );
    expect(repository.listTasks).toHaveBeenCalledOnce();
  });

  it('preloads a conversation-bound callable agent with its persona', async () => {
    const listAgents = vi.fn(async () => [
      {
        id: 'agent:main_agent',
        appId: 'default',
        name: 'Main',
        status: 'active',
      },
      {
        id: 'agent:reviewer',
        appId: 'default',
        name: 'Reviewer',
        status: 'active',
      },
    ]);
    wire({
      getAgentRepository: () => ({
        listAgents,
        getAgent: vi.fn(async () => ({ status: 'active' })),
      }),
      getPermissionRuntimeSettings: () => ({
        agents: {
          main_agent: { delegates: ['reviewer'] },
          reviewer: { persona: 'research' },
        },
        permissions: {
          autoMode: {},
          yoloMode: { enabled: false },
        },
        memory: { llm: { models: { extractor: 'sonnet' } } },
      }),
    });
    const input = laneInput();
    input.input.toolPolicyRules = ['AgentDelegation'];

    const tools = await createInlineCoreToolsForRun(input, support());
    const projected = tools.tools.find(({ name }) =>
      name.startsWith('delegate_to_'),
    );

    expect(projected).toMatchObject({
      description: 'Delegate to Reviewer (research).',
    });
    expect(projected?.name.length).toBeLessThanOrEqual(64);
    expect(listAgents).toHaveBeenCalledWith('default');
  });

  it('records AgentDelegation authority for inline callable-agent tasks', async () => {
    const tasks: AsyncTaskRecord[] = [];
    const repository = {
      createTask: vi.fn(async (taskInput: AsyncTaskCreateInput) => {
        const task: AsyncTaskRecord = {
          ...taskInput,
          conversationId: taskInput.conversationId ?? null,
          threadId: taskInput.threadId ?? null,
          parentRunId: taskInput.parentRunId ?? null,
          parentJobId: taskInput.parentJobId ?? null,
          parentJobRunId: taskInput.parentJobRunId ?? null,
          privateCorrelationJson: taskInput.privateCorrelationJson ?? {},
          createdAt: taskInput.now,
          updatedAt: taskInput.now,
        };
        tasks.push(task);
        return task;
      }),
      getTask: vi.fn(
        async (taskId: string) =>
          tasks.find((task) => task.id === taskId) ?? null,
      ),
      transitionTask: vi.fn(async (transition) => {
        const index = tasks.findIndex((task) => task.id === transition.taskId);
        const current = tasks[index];
        if (!current) return null;
        const updated = {
          ...current,
          status: transition.status,
          updatedAt: transition.now,
          privateCorrelationJson:
            transition.privateCorrelationJson ?? current.privateCorrelationJson,
        };
        tasks[index] = updated;
        return updated;
      }),
      listTasks: vi.fn(async () => []),
      countTasksByStatus: vi.fn(async () => []),
      createTaskWithBacklogAdmission: vi.fn(
        async (input: AsyncTaskBacklogAdmissionInput) =>
          repository.createTask(input.task),
      ),
      createTaskWithScopedAdmission: vi.fn(
        async (input: AsyncTaskScopedAdmissionInput) => ({
          task: await repository.createTask(input.task),
          admitted: true,
          staleTasks: [],
        }),
      ),
      claimQueuedTask: vi.fn(async (input: AsyncTaskClaimInput) => {
        const index = tasks.findIndex((task) => task.id === input.taskId);
        const current = tasks[index];
        if (!current || current.status !== 'queued') return null;
        const claimed: AsyncTaskRecord = {
          ...current,
          status: 'running',
          leaseToken: input.leaseToken,
          fencingVersion: current.fencingVersion + 1,
          heartbeatAt: input.now,
          startedAt: input.now,
          updatedAt: input.now,
        };
        tasks[index] = claimed;
        return claimed;
      }),
    };
    const listAgents = vi.fn(async () => [
      {
        id: 'agent:main_agent',
        appId: 'default',
        name: 'Main',
        status: 'active',
      },
      {
        id: 'agent:reviewer',
        appId: 'default',
        name: 'Reviewer',
        status: 'active',
      },
    ]);
    wire({
      getAsyncTaskRepository: () => repository,
      getAgentRepository: () => ({
        listAgents,
        getAgent: vi.fn(async () => ({ status: 'active' })),
      }),
      getPermissionRuntimeSettings: () => ({
        agents: {
          main_agent: { delegates: ['reviewer'] },
          reviewer: { persona: 'research' },
        },
        permissions: {
          autoMode: {},
          yoloMode: { enabled: false },
        },
        memory: { llm: { models: { extractor: 'sonnet' } } },
      }),
    });
    const input = laneInput();
    input.input.toolPolicyRules = ['AgentDelegation'];
    const tools = await createInlineCoreToolsForRun(input, support());
    const callableTool = tools.tools.find(({ name }) =>
      name.startsWith('delegate_to_'),
    );

    vi.stubEnv('SECRET_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
    const result = await tools.execute(callableTool!.name, {
      objective: 'Review the change',
      syncWaitTimeoutMs: 1,
    });
    vi.unstubAllEnvs();

    expect(result).not.toMatchObject({ isError: true });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.authoritySnapshotJson).toEqual({
      toolName: 'AgentDelegation',
      maxDepth: 1,
    });
    expect(tasks[0]?.authoritySnapshotJson.toolName).not.toBe('delegate_task');
  });

  it('reuses one target access snapshot for inline delegated input and run options', async () => {
    const tasks: AsyncTaskRecord[] = [];
    const repository = {
      createTask: vi.fn(async (taskInput: AsyncTaskCreateInput) => {
        const task: AsyncTaskRecord = {
          ...taskInput,
          conversationId: taskInput.conversationId ?? null,
          threadId: taskInput.threadId ?? null,
          parentRunId: taskInput.parentRunId ?? null,
          parentJobId: taskInput.parentJobId ?? null,
          parentJobRunId: taskInput.parentJobRunId ?? null,
          privateCorrelationJson: taskInput.privateCorrelationJson ?? {},
          createdAt: taskInput.now,
          updatedAt: taskInput.now,
        };
        tasks.push(task);
        return task;
      }),
      getTask: vi.fn(
        async (taskId: string) =>
          tasks.find((task) => task.id === taskId) ?? null,
      ),
      transitionTask: vi.fn(async (transition) => {
        const index = tasks.findIndex((task) => task.id === transition.taskId);
        const current = tasks[index];
        if (!current) return null;
        const updated = {
          ...current,
          status: transition.status,
          updatedAt: transition.now,
          privateCorrelationJson:
            transition.privateCorrelationJson ?? current.privateCorrelationJson,
          outputSummary: transition.outputSummary ?? current.outputSummary,
          errorSummary: transition.errorSummary ?? current.errorSummary,
          receiptJson: transition.receiptJson ?? current.receiptJson,
        };
        tasks[index] = updated;
        return updated;
      }),
      listTasks: vi.fn(async () => []),
      countTasksByStatus: vi.fn(async () => []),
      createTaskWithBacklogAdmission: vi.fn(
        async (input: AsyncTaskBacklogAdmissionInput) =>
          repository.createTask(input.task),
      ),
      createTaskWithScopedAdmission: vi.fn(
        async (input: AsyncTaskScopedAdmissionInput) => ({
          task: await repository.createTask(input.task),
          admitted: true,
          staleTasks: [],
        }),
      ),
      claimQueuedTask: vi.fn(async (input: AsyncTaskClaimInput) => {
        const index = tasks.findIndex((task) => task.id === input.taskId);
        const current = tasks[index];
        if (!current || current.status !== 'queued') return null;
        const claimed: AsyncTaskRecord = {
          ...current,
          status: 'running',
          leaseToken: input.leaseToken,
          fencingVersion: current.fencingVersion + 1,
          heartbeatAt: input.now,
          startedAt: input.now,
          updatedAt: input.now,
        };
        tasks[index] = claimed;
        return claimed;
      }),
    };
    const toolSnapshot = {
      activeBindings: [
        {
          binding: { status: 'active', toolId: 'tool:file-read' },
          definition: { appId: 'default', name: 'FileRead' },
        },
      ],
      appActiveDefinitions: [],
    };
    const skillSnapshot = {
      activeBindings: [],
      enabledDefinitions: [],
    };
    const mcpSnapshot = {
      activeBindings: [],
      materializedServers: [],
    };
    const listAgentToolAccessSnapshot = vi.fn(async () => toolSnapshot);
    const listAgentSkillAccessSnapshot = vi.fn(async () => skillSnapshot);
    const listAgentMcpAccessSnapshot = vi.fn(async () => mcpSnapshot);
    let resolvedAccessSnapshot: unknown;
    const input = laneInput();
    input.input.toolPolicyRules = ['AgentDelegation'];
    const snapshotDeps = {
      getToolRepository: () =>
        ({
          listAgentToolAccessSnapshot,
        }) as never,
      getSkillRepository: () =>
        ({
          listAgentSkillAccessSnapshot,
        }) as never,
      getMcpServerRepository: () =>
        ({
          listAgentMcpAccessSnapshot,
        }) as never,
    };
    const backend = createInlineAgentTaskLifecycle({
      laneInput: input,
      repository: repository as never,
      getConversationRoutes: () => ({
        [makeAgentThreadQueueKey(
          'conversation:test',
          'agent-1',
          undefined,
          'slack-main',
        )]: {
          name: 'Main',
          folder: 'main_agent',
          trigger: '',
          added_at: new Date(0).toISOString(),
          agentId: 'agent-1',
          providerAccountId: 'slack-main',
          conversationId: 'conversation:shared',
        },
        [makeAgentThreadQueueKey('conversation:test', 'agent:reviewer')]: {
          name: 'Reviewer',
          folder: 'reviewer',
          trigger: '',
          added_at: new Date(0).toISOString(),
          agentId: 'agent:reviewer',
          providerAccountId: 'slack-reviewer',
          conversationId: 'conversation:shared',
        },
      }),
      resolveExecutionProviderId: vi.fn(async () => 'test:inline'),
      resolveRunAccess: async (agentId) => {
        const accessSnapshot = await loadAgentAccessSnapshot(snapshotDeps, {
          appId: 'default',
          agentId,
        });
        resolvedAccessSnapshot = accessSnapshot;
        const toolPolicy = resolveTurnToolPolicyFromSnapshot(accessSnapshot);
        const selectedSkills =
          resolveTurnSelectedSkillContextFromSnapshot(accessSnapshot);
        return {
          toolPolicyRules: toolPolicy.toolPolicyRules,
          runtimeAccess: toolPolicy.runtimeAccess,
          attachedSkillSourceIds: selectedSkills.ids,
          selectedSkillDisplays: selectedSkills.displays,
          attachedMcpSourceIds:
            resolveTurnSelectedMcpServerIdsFromSnapshot(accessSnapshot),
          semanticCapabilities:
            resolveTurnSemanticCapabilitiesFromSnapshot(accessSnapshot),
          accessSnapshot,
        };
      },
      buildRunOptions: async (_agentId, runAccess) =>
        ({
          accessSnapshot: runAccess.accessSnapshot,
          runnerSandboxProvider: { enforcing: true },
        }) as never,
    });

    vi.stubEnv('SECRET_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
    const result = await backend!.delegate_task({
      objective: 'Review the change',
      targetAgentId: 'agent:reviewer',
    });
    vi.unstubAllEnvs();

    expect(result).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(spawnAgent).toHaveBeenCalledOnce());
    expect(listAgentToolAccessSnapshot).toHaveBeenCalledOnce();
    expect(listAgentSkillAccessSnapshot).toHaveBeenCalledOnce();
    expect(listAgentMcpAccessSnapshot).toHaveBeenCalledOnce();
    const delegatedInput = spawnAgent.mock.calls[0]?.[1];
    const delegatedOptions = spawnAgent.mock.calls[0]?.[4];
    expect(delegatedInput).toMatchObject({
      agentId: 'agent:reviewer',
      toolPolicyRules: ['FileRead'],
    });
    expect(delegatedInput).not.toHaveProperty('accessSnapshot');
    expect(delegatedOptions?.accessSnapshot).toMatchObject({
      appId: 'default',
      agentId: 'agent:reviewer',
    });
    expect(delegatedOptions?.accessSnapshot).toBe(resolvedAccessSnapshot);
  });

  it.each([
    { label: 'delegated child', parentTaskId: 'task-parent' },
    { label: 'locked access', locked: true },
    { label: 'authority-hidden run', hideAuthorityTools: true },
    { label: 'empty allowlist', emptyAllowlist: true },
    { label: 'missing AgentDelegation', noDelegation: true },
    { label: 'missing executor', noExecutor: true },
    { label: 'tools disabled', toolsDisabled: true },
  ])('suppresses callable-agent tools for $label', async (scenario) => {
    const listAgents = vi.fn(async () => {
      throw new Error('agent inventory unavailable');
    });
    wire({
      getAgentAccessPreset: () => (scenario.locked ? 'locked' : 'full'),
      getAsyncTaskRepository: () =>
        scenario.noExecutor ? undefined : { listTasks: vi.fn(async () => []) },
      getAgentRepository: () => ({ listAgents }),
      getPermissionRuntimeSettings: () => ({
        agents: {
          main_agent: {
            delegates: scenario.emptyAllowlist ? [] : ['reviewer'],
          },
        },
        permissions: {
          autoMode: {},
          yoloMode: { enabled: false },
        },
        memory: { llm: { models: { extractor: 'sonnet' } } },
      }),
    });
    const input = laneInput();
    input.input.toolPolicyRules = scenario.noDelegation
      ? []
      : ['AgentDelegation'];
    input.input.parentTaskId = scenario.parentTaskId;
    input.input.hideAuthorityTools = scenario.hideAuthorityTools;
    input.input.disableTools = scenario.toolsDisabled;

    const tools = await createInlineCoreToolsForRun(input, support());

    expect(
      tools.tools.some(({ name }) => name.startsWith('delegate_to_')),
    ).toBe(false);
    expect(listAgents).not.toHaveBeenCalled();
  });

  it('resolves send_message attachments from the runtime file store', async () => {
    const fileArtifacts = {
      listFileArtifacts: vi.fn(async () => [
        { virtualPath: 'reports/status.txt', version: 1, sizeBytes: 4 },
      ]),
      readFileArtifact: vi.fn(async () => ({
        artifact: {
          virtualPath: 'reports/status.txt',
          version: 1,
          contentType: 'text/plain',
          sizeBytes: 4,
        },
        content: 'done',
      })),
    };
    wire({ getFileArtifactStore: () => fileArtifacts });
    const tools = createInlineCoreTools(laneInput(), support());

    await expect(
      tools.execute('send_message', {
        text: 'Status attached.',
        files: [{ source: 'artifact', path: 'reports/status.txt' }],
      }),
    ).resolves.toEqual({
      content: [{ type: 'text', text: 'Message sent.' }],
    });

    expect(fileArtifacts.readFileArtifact).toHaveBeenCalledOnce();
    expect(sendMessage).toHaveBeenCalledWith(
      'conversation:test',
      expect.stringContaining('reports/status.txt'),
      expect.objectContaining({
        messageOptions: expect.objectContaining({
          files: [
            expect.objectContaining({
              filename: 'status.txt',
              contentType: 'text/plain',
              content: Buffer.from('done'),
            }),
          ],
        }),
      }),
    );
  });

  it('publishes permission lifecycle events for remote MCP prompts', async () => {
    wire();
    const input = laneInput();
    input.mcpServers = [
      {
        name: 'crm',
        allowedToolNames: ['mcp__crm__read'],
      },
    ] as never;
    const tools = createInlineCoreTools(
      input,
      support((() => ({
        status: 'prompt',
        reason: 'Approval required.',
      })) as never),
    );

    await expect(
      tools.authorizeThirdPartyMcpTool('mcp__crm__read', { id: 'crm-1' }),
    ).resolves.toEqual({ allowed: true });
    expect(input.emitOutput).toHaveBeenCalledWith(
      expect.objectContaining({ interactionBoundary: 'user_interaction' }),
    );
    expect(input.jobActivity.beginPermissionRequest).toHaveBeenCalledWith(
      expect.any(String),
      'mcp__crm__read',
    );
    expect(input.jobActivity.finishPermissionRequest).toHaveBeenCalledOnce();
    expect(
      publishRuntimeEvent.mock.calls.map(([event]) => event.eventType),
    ).toEqual([
      'permission.requested',
      'permission.allowed',
      'permission.resumed',
      'permission.final_outcome',
    ]);
  });

  it("persists an eligible remembered Allow once from the after-decision hook on a non-scheduled auto run with the person id and label from the run's host identity and an undefined label when the run has none, persists nothing on a scheduled run, and leaves the decision applied when the memory port fails", async () => {
    const runRememberScenario = async (options: {
      scheduled?: boolean;
      failWrite?: boolean;
      personLabel?: string;
    }) => {
      const { repository } = inMemoryPermissionDurability();
      configurePendingInteractionDurability({
        repository: repository as never,
      });
      const putHumanDecision = options.failWrite
        ? vi.fn(async () => {
            throw new Error('memory unavailable');
          })
        : vi.fn(async (input) => ({
            id: input.id,
            status: 'inserted' as const,
          }));
      const warn = vi.fn();
      const decisionMemory = {
        getClassifierVerdict: vi.fn(async () => null),
        putClassifierVerdict: vi.fn(async () => undefined),
        findHumanDecision: vi.fn(async () => null),
        putHumanDecision,
        listHumanDecisions: vi.fn(async () => []),
      } as never;
      if (!options.scheduled) {
        requestPermissionApproval.mockImplementationOnce(async (request) => {
          await bindPendingPermissionInteractionMessage({
            request,
            decisionOptions: ['remember_allow_exact'],
          });
          const claimed = await claimPermissionInteractionCallback({
            scope: {
              appId: request.appId || 'default',
              sourceAgentFolder: request.sourceAgentFolder,
              interactionId: request.requestId,
            },
            mode: 'remember_allow_exact',
            approverRef: 'person-one',
            matchKind: 'individual',
          });
          if (claimed.status !== 'claimed') throw new Error('claim failed');
          const recovered = await replayPersistedPermissionDecisionForRequest({
            appId: request.appId,
            sourceAgentFolder: request.sourceAgentFolder,
            requestId: request.requestId,
          });
          if (!recovered) throw new Error('decision recovery failed');
          return permissionDecisionResult(recovered);
        });
      }
      wire({
        classifierConsult: vi.fn(async () => ({
          risk_level: 'high' as const,
          reason: 'Ask the person.',
          latencyMs: 1,
        })),
        getPermissionDecisionMemoryRepository: () => decisionMemory,
        warn,
      });
      const input = laneInput();
      input.input.permissionMode = 'auto';
      input.input.memoryUserId = 'person-one';
      input.input.memoryUserLabel = options.personLabel;
      if (options.scheduled) {
        input.input.isScheduledJob = true;
        input.input.jobId = 'job-one';
      }
      input.mcpServers = [
        { name: 'crm', allowedToolNames: ['mcp__crm__read'] },
      ] as never;
      const result = await createInlineCoreTools(
        input,
        support((() => ({
          status: 'prompt',
          reason: 'Approval required.',
        })) as never),
      ).authorizeThirdPartyMcpTool('mcp__crm__read', { id: 'crm-1' });
      return { result, putHumanDecision, warn };
    };

    const eligible = await runRememberScenario({
      personLabel: 'Host Approver',
    });
    expect(eligible.result).toEqual({ allowed: true });
    expect(eligible.putHumanDecision).toHaveBeenCalledOnce();
    expect(eligible.putHumanDecision).toHaveBeenCalledWith(
      expect.objectContaining({
        actingPersonId: 'person-one',
        actingPersonLabel: 'Host Approver',
      }),
    );

    const scheduled = await runRememberScenario({ scheduled: true });
    expect(scheduled.putHumanDecision).not.toHaveBeenCalled();

    const failed = await runRememberScenario({ failWrite: true });
    expect(failed.result).toEqual({ allowed: true });
    expect(failed.warn).toHaveBeenCalledOnce();
  });

  it('prompts for allowed remote MCP tools that are not auto-approved', async () => {
    wire();
    const input = laneInput();
    input.mcpServers = [
      {
        name: 'crm',
        allowedToolNames: ['mcp__crm__read'],
        autoApproveToolNames: [],
      },
    ] as never;
    const tools = createInlineCoreTools(input, support());

    await expect(
      tools.authorizeThirdPartyMcpTool('mcp__crm__read', { id: 'crm-1' }),
    ).resolves.toEqual({ allowed: true });
    expect(requestPermissionApproval).toHaveBeenCalledOnce();
  });

  it('does not prompt for auto-approved remote MCP tools', async () => {
    wire();
    const input = laneInput();
    input.mcpServers = [
      {
        name: 'crm',
        allowedToolNames: ['mcp__crm__read'],
        autoApproveToolNames: ['mcp__crm__read'],
      },
    ] as never;
    const tools = createInlineCoreTools(input, support());

    await expect(
      tools.authorizeThirdPartyMcpTool('mcp__crm__read', { id: 'crm-1' }),
    ).resolves.toEqual({ allowed: true });
    expect(requestPermissionApproval).not.toHaveBeenCalled();
  });

  it('auto-allows a deterministic-safe remote MCP tool after classifier consultation', async () => {
    const classifierConsult = vi.fn(async () => ({
      risk_level: 'low' as const,
      reason: 'Read-only lookup matches the turn intent.',
      latencyMs: 4,
    }));
    wire({
      classifierConsult,
      getPermissionRuntimeSettings: () => ({
        agents: {
          main_agent: {
            capabilities: [{ id: 'mcp.crm.access', version: '1' }],
          },
        },
        permissions: {
          autoMode: {},
          yoloMode: { enabled: false },
        },
        memory: { llm: { models: { extractor: 'sonnet' } } },
      }),
    });
    const input = laneInput();
    input.input.permissionMode = 'auto';
    input.group.conversationKind = 'dm';
    input.input.memoryUserId = 'approver-1';
    input.input.memoryReviewerIsControlApprover = true;
    const tools = createInlineCoreTools(
      input,
      support((() => ({
        status: 'prompt',
        reason: 'Approval required.',
      })) as never),
    );

    await expect(
      tools.authorizeThirdPartyMcpTool('mcp__crm__read', { id: 'crm-1' }),
    ).resolves.toEqual({ allowed: true });
    // posture was removed in PERM-2 A (one empowered classifier); assert the
    // classifier was consulted, not the retired posture argument.
    expect(classifierConsult).toHaveBeenCalled();
    expect(requestPermissionApproval).not.toHaveBeenCalled();
    expect(input.emitOutput).not.toHaveBeenCalled();
    expect(publishRuntimeEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'permission.classifier_decision',
        payload: expect.objectContaining({
          decision: 'allow',
          intentSource: 'operator_message',
          toolName: 'mcp__crm__read',
        }),
      }),
    );
  });

  it('consults the projection for a scheduled run with the job owner before the classifier returns a projected match with zero classifier calls lets a no-projection scheduled request reach the classifier and run on its low allow audits the matched record id after the projection wins and projects nothing for a blank owner while the interactive auto lane is unchanged', async () => {
    const findHumanDecision: PermissionDecisionMemoryRepository['findHumanDecision'] =
      vi.fn(async ({ actingPersonId, candidates }) => {
        const candidate = candidates[0]!;
        return {
          id: `remembered-inline-allow-${actingPersonId}`,
          appId: 'default',
          agentFolder: 'main_agent',
          kind: 'human_decision',
          lookupIdentity: candidate.scopeKey,
          decision: HumanDecisionOutcome.Allow,
          outcome: HumanDecisionOutcome.Allow,
          scope: candidate.scope,
          scopeKey: candidate.scopeKey,
          actingPersonId,
          reason: 'remembered inline allow',
          effectSchemaVersion: 3,
          railVersion: 2,
          provenance: 'human_decision:test',
          createdAt: '2026-09-07T00:00:00.000Z',
        };
      });
    const getClassifierVerdict = vi.fn(async () => null);
    const decisionMemory = {
      findHumanDecision,
      getClassifierVerdict,
    } as never;
    const getPermissionDecisionMemoryRepository = vi.fn(() => decisionMemory);
    const settings = () => ({
      agents: {
        main_agent: {
          capabilities: [{ id: 'mcp.crm.access', version: '1' }],
        },
      },
      permissions: {
        autoMode: {},
        yoloMode: { enabled: false },
      },
      memory: { llm: { models: { extractor: 'sonnet' } } },
    });
    const promptPolicy = support((() => ({
      status: 'prompt',
      reason: 'Approval required.',
    })) as never);
    const classifierConsult = vi.fn(async () => ({
      risk_level: 'low' as const,
      reason: 'Read-only lookup.',
      latencyMs: 1,
    }));
    const recordDecision = vi.fn(async () => undefined);
    wire({
      classifierConsult,
      getPermissionDecisionMemoryRepository,
      getPermissionRuntimeSettings: settings,
      recordDecision,
    });
    const interactive = laneInput();
    interactive.input.permissionMode = 'auto';
    interactive.input.memoryUserId = 'approver-1';

    await expect(
      createInlineCoreTools(
        interactive,
        promptPolicy,
      ).authorizeThirdPartyMcpTool('mcp__crm__read', { id: 'crm-1' }),
    ).resolves.toEqual({ allowed: true });
    expect(getPermissionDecisionMemoryRepository).toHaveBeenCalledOnce();
    expect(findHumanDecision).toHaveBeenCalledTimes(2);
    expect(findHumanDecision).toHaveBeenCalledWith(
      expect.objectContaining({ actingPersonId: 'approver-1' }),
    );
    expect(classifierConsult).not.toHaveBeenCalled();
    expect(getClassifierVerdict).not.toHaveBeenCalled();
    expect(recordDecision).not.toHaveBeenCalled();

    findHumanDecision.mockClear();
    const scheduled = laneInput();
    scheduled.input.permissionMode = 'auto';
    scheduled.input.isScheduledJob = true;
    scheduled.input.jobId = 'job-1';
    scheduled.input.jobOwnerPersonId = 'person-owner';
    await expect(
      createInlineCoreTools(scheduled, promptPolicy).authorizeThirdPartyMcpTool(
        'mcp__crm__read',
        { id: 'crm-1' },
      ),
    ).resolves.toEqual({ allowed: true });
    expect(findHumanDecision).toHaveBeenCalledOnce();
    expect(findHumanDecision).toHaveBeenCalledWith(
      expect.objectContaining({ actingPersonId: 'person-owner' }),
    );
    expect(classifierConsult).not.toHaveBeenCalled();
    expect(recordDecision).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'job-1',
        auditMetadata: {
          humanDecisionRecordId: 'remembered-inline-allow-person-owner',
        },
      }),
    );

    const missFindHumanDecision = vi.fn(async () => null);
    const missClassifierConsult = vi.fn(async () => ({
      risk_level: 'low' as const,
      reason: 'Read-only lookup.',
      latencyMs: 1,
    }));
    const missRecordDecision = vi.fn(async () => undefined);
    wire({
      classifierConsult: missClassifierConsult,
      getPermissionDecisionMemoryRepository: () =>
        ({ findHumanDecision: missFindHumanDecision }) as never,
      getPermissionRuntimeSettings: settings,
      recordDecision: missRecordDecision,
    });
    const miss = laneInput();
    miss.input.permissionMode = 'auto';
    miss.input.isScheduledJob = true;
    miss.input.jobId = 'job-miss';
    miss.input.jobOwnerPersonId = 'person-owner';
    await expect(
      createInlineCoreTools(miss, promptPolicy).authorizeThirdPartyMcpTool(
        'mcp__crm__read',
        { id: 'crm-1' },
      ),
    ).resolves.toEqual({ allowed: true });
    expect(missFindHumanDecision).toHaveBeenCalledOnce();
    expect(missClassifierConsult).toHaveBeenCalledOnce();
    expect(missRecordDecision).not.toHaveBeenCalled();

    const blankOwnerFind = vi.fn();
    const blankOwnerClassifier = vi.fn(async () => ({
      risk_level: 'low' as const,
      reason: 'Read-only lookup.',
      latencyMs: 1,
    }));
    wire({
      classifierConsult: blankOwnerClassifier,
      getPermissionDecisionMemoryRepository: () =>
        ({ findHumanDecision: blankOwnerFind }) as never,
      getPermissionRuntimeSettings: settings,
    });
    const blankOwner = laneInput();
    blankOwner.input.permissionMode = 'auto';
    blankOwner.input.isScheduledJob = true;
    blankOwner.input.jobId = 'job-blank-owner';
    blankOwner.input.jobOwnerPersonId = ' ';
    await expect(
      createInlineCoreTools(
        blankOwner,
        promptPolicy,
      ).authorizeThirdPartyMcpTool('mcp__crm__read', { id: 'crm-1' }),
    ).resolves.toEqual({ allowed: true });
    expect(blankOwnerFind).not.toHaveBeenCalled();
    expect(blankOwnerClassifier).toHaveBeenCalledOnce();
    expect(getClassifierVerdict).not.toHaveBeenCalled();
  });

  it('audits an auto-classifier ask verdict before preserving the existing prompt flow', async () => {
    const classifierConsult = vi.fn(async () => ({
      risk_level: 'high' as const,
      reason: 'The requested scope is ambiguous.',
      latencyMs: 5,
      failureCode: 'parse_failure' as const,
    }));
    wire({
      classifierConsult,
      getPermissionRuntimeSettings: () => ({
        agents: {
          main_agent: {
            capabilities: [{ id: 'mcp.crm.access', version: '1' }],
          },
        },
        permissions: {
          autoMode: {},
          yoloMode: { enabled: false },
        },
        memory: { llm: { models: { extractor: 'sonnet' } } },
      }),
    });
    const input = laneInput();
    input.input.permissionMode = 'auto';
    input.group.conversationKind = 'dm';
    input.input.memoryUserId = 'approver-1';
    input.input.memoryReviewerIsControlApprover = true;
    const tools = createInlineCoreTools(
      input,
      support((() => ({
        status: 'prompt',
        reason: 'Approval required.',
      })) as never),
    );

    await expect(
      tools.authorizeThirdPartyMcpTool('mcp__crm__lookup', { id: 'crm-1' }),
    ).resolves.toEqual({ allowed: true });
    expect(classifierConsult).toHaveBeenCalledWith(
      expect.objectContaining({
        approvedCapabilityIds: ['mcp.crm.access'],
      }),
    );
    expect(requestPermissionApproval).toHaveBeenCalledOnce();
    expect(
      publishRuntimeEvent.mock.calls.map(([event]) => event.eventType),
    ).toContain('permission.classifier_decision');
    expect(publishRuntimeEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'permission.classifier_decision',
        payload: expect.objectContaining({ failureCode: 'parse_failure' }),
      }),
    );
  });

  // Contract change (PERMFLOW-1): a judge outage used to send a chat notice
  // before the first card. It is now only a log line and the prompt's reason.
  it('asks with the offline reason line and sends no chat message while the safety judge is offline', async () => {
    judgeOutageLatch.clearAll();
    let answered = false;
    requestPermissionApproval.mockImplementation(async () =>
      permissionDecisionResult({ approved: true, mode: 'allow_once' }),
    );
    const classifierConsult = vi.fn(async () => ({
      status: answered
        ? PermissionClassifierStatus.Answered
        : PermissionClassifierStatus.Unavailable,
      risk_level: answered ? ('high' as const) : ('high' as const),
      reason: answered ? 'Needs a person.' : 'Offline.',
      latencyMs: 1,
      ...(answered ? {} : { failureCode: 'query_error' as const }),
    }));
    wire({ classifierConsult });
    const input = laneInput();
    input.input.permissionMode = 'auto';
    const tools = createInlineCoreTools(
      input,
      support((() => ({
        status: 'prompt',
        reason: 'Approval required.',
      })) as never),
    );

    await tools.authorizeThirdPartyMcpTool('mcp__crm__lookup', { id: 'one' });
    await tools.authorizeThirdPartyMcpTool('mcp__crm__lookup', { id: 'two' });
    answered = true;
    await tools.authorizeThirdPartyMcpTool('mcp__crm__lookup', { id: 'three' });

    expect(
      requestPermissionApproval.mock.calls.map(
        ([request]) => request.decisionReason,
      ),
    ).toEqual([
      'Asking because my safety judge is offline.',
      'Asking because my safety judge is offline.',
      expect.not.stringContaining('offline'),
    ]);
    expect(sendMessage).not.toHaveBeenCalled();

    const missingConsult = vi.fn();
    wire({ publishRuntimeEvent: undefined, classifierConsult: missingConsult });
    const wiringMissingInput = laneInput();
    wiringMissingInput.input.permissionMode = 'auto';
    await expect(
      createInlineCoreTools(
        wiringMissingInput,
        support((() => ({
          status: 'prompt',
          reason: 'Approval required.',
        })) as never),
      ).authorizeThirdPartyMcpTool('mcp__crm__lookup', { id: 'wiring' }),
    ).resolves.toEqual({ allowed: true });
    expect(missingConsult).not.toHaveBeenCalled();
    expect(requestPermissionApproval.mock.calls.at(-1)?.[0]).toMatchObject({
      decisionReason: 'Asking because my safety judge is offline.',
    });
    expect(sendMessage).not.toHaveBeenCalled();
    judgeOutageLatch.clearAll();
  });

  it('routes sanitized inline input to human approval without classifier consultation', async () => {
    const classifierConsult = vi.fn();
    wire({
      classifierConsult,
      getPermissionRuntimeSettings: () => ({
        agents: {
          main_agent: {
            capabilities: [{ id: 'mcp.crm.access', version: '1' }],
          },
        },
        permissions: {
          autoMode: {},
          yoloMode: { enabled: false },
        },
        memory: { llm: { models: { extractor: 'sonnet' } } },
      }),
    });
    const input = laneInput();
    input.input.permissionMode = 'auto';
    input.input.memoryUserId = 'approver-1';
    input.input.memoryReviewerIsControlApprover = true;
    const tools = createInlineCoreTools(
      input,
      support((() => ({
        status: 'prompt',
        reason: 'Approval required.',
      })) as never),
    );

    await expect(
      tools.authorizeThirdPartyMcpTool('mcp__crm__read', {
        id: 'crm-1',
        password: 'do-not-classify',
      }),
    ).resolves.toEqual({ allowed: true });

    // A redacted or truncated action is a hard-rule ask: only a person
    // answers it, so the safety judge is never consulted.
    expect(classifierConsult).not.toHaveBeenCalled();
    expect(requestPermissionApproval).toHaveBeenCalledOnce();
    expect(publishRuntimeEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'permission.classifier_decision' }),
    );
  });

  it('routes display-sanitized inline input through the classifier tail', async () => {
    const classifierConsult = vi.fn(async () => ({
      risk_level: 'low' as const,
      reason: 'Benign lookup.',
      latencyMs: 1,
    }));
    wire({
      classifierConsult,
      getPermissionRuntimeSettings: () => ({
        agents: {},
        permissions: {
          autoMode: {},
          yoloMode: { enabled: false },
        },
        memory: { llm: { models: { extractor: 'sonnet' } } },
      }),
    });
    const input = laneInput();
    input.input.permissionMode = 'auto';
    const tools = createInlineCoreTools(
      input,
      support((() => ({
        status: 'prompt',
        reason: 'Approval required.',
      })) as never),
    );
    const query = 'x'.repeat(600);

    await expect(
      tools.authorizeThirdPartyMcpTool('mcp__crm__lookup', { query }),
    ).resolves.toEqual({ allowed: true });

    expect(classifierConsult).toHaveBeenCalledOnce();
    expect(requestPermissionApproval).not.toHaveBeenCalled();
    expect(publishRuntimeEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'permission.classifier_decision' }),
    );
  });

  it('routes classifier-truncated inline input to human approval', async () => {
    const classifierConsult = vi.fn(async () => ({
      risk_level: 'low' as const,
      reason: 'Only the prefix was visible.',
      latencyMs: 1,
    }));
    wire({
      classifierConsult,
      getPermissionRuntimeSettings: () => ({
        agents: {},
        permissions: {
          autoMode: {},
          yoloMode: { enabled: false },
        },
        memory: { llm: { models: { extractor: 'sonnet' } } },
      }),
    });
    const input = laneInput();
    input.input.permissionMode = 'auto';
    const tools = createInlineCoreTools(
      input,
      support((() => ({
        status: 'prompt',
        reason: 'Approval required.',
      })) as never),
    );

    await expect(
      tools.authorizeThirdPartyMcpTool('mcp__crm__lookup', {
        query: 'x'.repeat(16_001),
      }),
    ).resolves.toEqual({ allowed: true });

    // A redacted or truncated action is a hard-rule ask: only a person
    // answers it, so the safety judge is never consulted.
    expect(classifierConsult).not.toHaveBeenCalled();
    expect(requestPermissionApproval).toHaveBeenCalledOnce();
    expect(publishRuntimeEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'permission.classifier_decision' }),
    );
  });

  // Contract change (PERMFLOW-1): a scheduled inline run used to be cancelled
  // when the judge asked. It now asks a person, like chat and the IPC path.
  it('asks a person instead of cancelling when the classifier asks on a scheduled inline run', async () => {
    const classifierConsult = vi.fn(async () => ({
      risk_level: 'high' as const,
      reason: 'The requested scope needs human approval.',
      latencyMs: 2,
    }));
    wire({
      classifierConsult,
      getPermissionRuntimeSettings: () => ({
        agents: {
          main_agent: {
            capabilities: [{ id: 'mcp.crm.access', version: '1' }],
          },
        },
        permissions: {
          autoMode: {},
          yoloMode: { enabled: false },
        },
        memory: { llm: { models: { extractor: 'sonnet' } } },
      }),
    });
    const input = laneInput();
    input.input.permissionMode = 'auto';
    input.input.isScheduledJob = true;
    input.input.jobId = 'job-1';
    const tools = createInlineCoreTools(
      input,
      support((() => ({
        status: 'prompt',
        reason: 'Approval required.',
      })) as never),
    );

    await expect(
      tools.authorizeThirdPartyMcpTool('mcp__crm__lookup', { id: 'crm-1' }),
    ).resolves.toEqual({ allowed: true });
    expect(requestPermissionApproval).toHaveBeenCalledOnce();
    expect(requestPermissionApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'job-1',
        targetJid: 'conversation:test',
        decisionReason: 'The requested scope needs human approval.',
      }),
    );
    expect(input.emitOutput).toHaveBeenCalledWith(
      expect.objectContaining({ interactionBoundary: 'user_interaction' }),
    );
  });

  it('asks a person with the offline reason on a scheduled inline run while the judge is offline, with no chat message', async () => {
    judgeOutageLatch.clearAll();
    wire({
      classifierConsult: vi.fn(async () => ({
        status: PermissionClassifierStatus.Unavailable,
        risk_level: 'high' as const,
        reason: 'Offline.',
        latencyMs: 1,
        failureCode: 'query_error' as const,
      })),
    });
    const input = laneInput();
    input.input.permissionMode = 'auto';
    input.input.isScheduledJob = true;
    input.input.jobId = 'job-offline';

    await expect(
      createInlineCoreTools(
        input,
        support((() => ({
          status: 'prompt',
          reason: 'Approval required.',
        })) as never),
      ).authorizeThirdPartyMcpTool('mcp__crm__lookup', { id: 'offline' }),
    ).resolves.toEqual({ allowed: true });
    expect(requestPermissionApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'job-offline',
        decisionReason: 'Asking because my safety judge is offline.',
      }),
    );
    expect(sendMessage).not.toHaveBeenCalled();
    judgeOutageLatch.clearAll();
  });

  it.each([
    ['DM approver', 'dm', 'approver-1', true, false],
    ['DM non-approver', 'dm', 'member-1', false, false],
    ['DM missing approver config', 'dm', 'member-1', undefined, false],
    ['group approver', 'channel', 'approver-1', true, false],
    ['group non-approver', 'channel', 'member-1', false, false],
    ['scheduled DM job', 'dm', 'conversation:dm', false, true],
  ] as const)(
    'lets a no-projection request reach the classifier and run on its low allow for %s',
    async (_label, conversationKind, senderId, isApprover, isScheduledJob) => {
      const classifierConsult = vi.fn(async () => ({
        risk_level: 'low' as const,
        reason: 'Read-only lookup.',
        latencyMs: 1,
      }));
      wire({
        classifierConsult,
        getPermissionRuntimeSettings: () => ({
          agents: {
            main_agent: {
              capabilities: [{ id: 'mcp.crm.access', version: '1' }],
            },
          },
          permissions: {
            autoMode: {},
            yoloMode: { enabled: false },
          },
          memory: { llm: { models: { extractor: 'sonnet' } } },
        }),
      });
      const input = laneInput();
      input.group.conversationKind = conversationKind;
      input.input.permissionMode = 'auto';
      input.input.memoryUserId = senderId;
      input.input.memoryReviewerIsControlApprover = isApprover;
      input.input.isScheduledJob = isScheduledJob;
      input.input.jobId = isScheduledJob ? 'job-1' : undefined;
      const tools = createInlineCoreTools(
        input,
        support((() => ({
          status: 'prompt',
          reason: 'Approval required.',
        })) as never),
      );

      await tools.authorizeThirdPartyMcpTool('mcp__crm__lookup', {
        id: 'crm-1',
      });

      expect(classifierConsult).toHaveBeenCalledOnce();
      expect(
        publishRuntimeEvent.mock.calls.filter(
          ([event]) => event.eventType === 'permission.classifier_decision',
        ),
      ).toHaveLength(1);
      expect(requestPermissionApproval).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['ask', 'mcp__crm__read'],
    // request_access moved to input-gated birthright (0123); tool_consent
    // stays on the ladder (0052) and keeps this test's intent.
    ['auto', 'mcp__gantry__tool_consent'],
    ['auto_strict', 'mcp__gantry__tool_consent'],
  ] as const)(
    'does not consult in mode %s for ineligible/non-auto tool %s',
    async (permissionMode, toolName) => {
      const classifierConsult = vi.fn();
      wire({ classifierConsult });
      const input = laneInput();
      input.input.permissionMode = permissionMode;
      const tools = createInlineCoreTools(
        input,
        support((() => ({
          status: 'prompt',
          reason: 'Approval required.',
        })) as never),
      );

      await tools.authorizeThirdPartyMcpTool(toolName, {});
      expect(classifierConsult).not.toHaveBeenCalled();
      expect(requestPermissionApproval).toHaveBeenCalledOnce();
    },
  );
});
