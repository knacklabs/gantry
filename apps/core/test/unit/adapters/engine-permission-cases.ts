import { vi, expect } from 'vitest';
import { z } from 'zod';
import {
  createInlineCoreTools,
  wireInlineAgentLoopTools,
} from '@core/app/bootstrap/inline-agent-loop-tools.js';
import { makeAgentThreadQueueKey } from '@core/shared/thread-queue-key.js';
import { PermissionClassifierStatus } from '@core/domain/permission-classifier-status.js';
import {
  evaluateNeutralToolPolicy,
  evaluateNeutralToolPreChecks,
} from '@core/runner/tool-gate-core.js';
import { permissionDecisionResult } from '../channels/permission-approval-result-helpers.js';

export const engineCases = (['auto', 'auto_strict', 'ask'] as const).flatMap(
  (mode) =>
    [false, true].flatMap((job) =>
      ['message', 'removed route', 'remote'].map((action) => ({
        mode,
        job,
        action,
        allowed: action === 'message',
        invocationId: 'call-matrix',
        name:
          action === 'remote' ? 'mcp__crm__read' : 'mcp__gantry__send_message',
        args: action === 'remote' ? { id: 'one' } : { text: 'hello' },
      })),
    ),
);
type Scenario = (typeof engineCases)[number];

export function engineHost({ mode, job, action }: Scenario) {
  const agentId = 'agent:main_agent';
  const chatJid = 'conversation:test';
  const run = {
    agentId,
    appId: 'default',
    chatJid,
    runId: `run-matrix-${mode}-${job}-${action.replace(' ', '-')}`,
    permissionMode: mode,
    isScheduledJob: job,
    ...(job ? { jobId: 'job-matrix' } : {}),
  };
  const conversationRoutes = () =>
    action === 'removed route'
      ? {}
      : {
          [makeAgentThreadQueueKey(chatJid, agentId)]: {
            agentId,
            folder: 'main_agent',
            name: 'Main',
            trigger: '',
            added_at: new Date(0).toISOString(),
            agentConfig: { permissionMode: mode },
          },
        };
  const requestPermissionApproval = vi.fn(async (_request: unknown) =>
    permissionDecisionResult({
      approved: false,
      mode: 'cancel',
      decidedBy: 'owner',
      reason: 'Denied by the owner.',
    }),
  );
  const classifierConsult = vi.fn(async () => ({
    status: PermissionClassifierStatus.Answered,
    risk_level: 'high',
    risk_category: 'network',
    reason: 'Review this remote operation.',
    latencyMs: 1,
  }));
  const deps = {
    conversationRoutes,
    requestPermissionApproval,
    classifierConsult,
    publishRuntimeEvent: vi.fn(async () => undefined),
    getPermissionRuntimeSettings: () => ({
      agents: { main_agent: { permissionMode: mode } },
      permissions: { autoMode: {}, trustedRoots: [] },
      memory: { llm: { models: { extractor: 'sonnet' } } },
    }),
  };
  return {
    run,
    deps,
    verify() {
      expect(requestPermissionApproval).toHaveBeenCalledTimes(
        action === 'remote' ? 1 : 0,
      );
      if (action === 'remote')
        expect(requestPermissionApproval.mock.calls[0]?.at(0)).toMatchObject({
          toolName: 'mcp__crm__read',
          invocationId: 'call-matrix',
          ...(job ? { jobId: run.jobId } : {}),
        });
      if (mode === 'ask' || action !== 'remote')
        expect(classifierConsult).not.toHaveBeenCalled();
      else if (mode === 'auto')
        expect(classifierConsult).toHaveBeenCalledOnce();
    },
  };
}

export function inlineEngineHost(
  scenario: Scenario,
  lane: Parameters<typeof createInlineCoreTools>[0],
) {
  const { run, deps, verify } = engineHost(scenario);
  const sendMessage = vi.fn(async () => undefined);
  wireInlineAgentLoopTools({
    ...deps,
    app: { getConversationRoutes: deps.conversationRoutes },
    channelWiring: {
      getRuntimeAppId: () => run.appId,
      sendMessage,
      requestPermissionApproval: deps.requestPermissionApproval,
    },
    interactionsEnabled: true,
    getAgentAccessPreset: () => 'full',
    recordDecision: vi.fn(),
    warn: vi.fn(),
  } as never);
  const input = {
    ...lane,
    input: { ...lane.input, ...run },
    mcpServers: lane.mcpServers.map((server) => ({
      ...server,
      autoApproveToolNames: [],
      autoApproveToolPatterns: [],
    })),
    jobActivity: {
      beginPermissionRequest: vi.fn(),
      finishPermissionRequest: vi.fn(),
    },
  };
  const coreTools = createInlineCoreTools(input as never, {
    schemaFactory: z,
    evaluateToolPreChecks: evaluateNeutralToolPreChecks,
    evaluateToolPolicy: evaluateNeutralToolPolicy,
    formatMemorySearchResponse: String,
    formatMemoryWriteResponse: String,
  });
  return {
    input: { ...input, coreTools } as never,
    verify() {
      verify();
      expect(sendMessage).toHaveBeenCalledTimes(
        scenario.allowed && !scenario.job ? 1 : 0,
      );
    },
  };
}
