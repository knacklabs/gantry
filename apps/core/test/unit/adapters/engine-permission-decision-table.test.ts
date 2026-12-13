import { z } from 'zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { engineCases, engineHost } from './engine-permission-cases.js';

const permissionIpc = vi.hoisted(() => ({
  requestPermissionApproval: vi.fn(),
  requestPermissionApprovalViaIpc: vi.fn(),
}));

vi.mock('@core/runner/permission-ipc-client.js', () => permissionIpc);

import { createCanUseToolCallback } from '@core/adapters/llm/anthropic-claude-agent/runner/tool-permission-gate.js';
import { wrapThirdPartyMcpToolsWithGate } from '@core/adapters/llm/deepagents-langchain/runner/third-party-mcp-gate.js';

import { createIpcAuthEnvelope } from '@core/runtime/ipc-auth.js';
import { parsePermissionIpcRequest } from '@core/runtime/ipc-parsing.js';
import { resolvePermissionIpcDecision } from '@core/runtime/ipc-permission-classifier-decision.js';
import { registerWorkerPermissionRunRestriction } from '@core/runtime/agent-spawn-permission-run-restriction.js';
import { unregisterPermissionRunRestriction } from '@core/runtime/permission-decision-coordinator.js';
import { createSignedIpcRequestEnvelope } from '@core/shared/ipc-signing.js';

afterEach(() => vi.clearAllMocks());
describe.each(['Claude', 'DeepAgents'])(
  '%s runner permission decisions',
  (engine) => {
    it.each(engineCases)('$mode job=$job $action', async (scenario) => {
      const { run, deps, verify } = engineHost(scenario);
      const sourceAgentFolder = 'main_agent';
      const { appId, agentId, chatJid, jobId, runId } = run;
      const auth = createIpcAuthEnvelope(sourceAgentFolder, undefined, {
        appId,
        agentId,
        origin: { chatJid },
      });
      const { responseKeyId } = auth;
      registerWorkerPermissionRunRestriction({
        sourceAgentFolder,
        responseKeyId,
        hideAuthorityTools: false,
        runKind: scenario.job ? 'scheduled' : 'interactive',
        jobId,
        runId,
      });
      try {
        const decide = vi.fn(async ({ toolName, toolInput, invocationId }) => {
          const payload = createSignedIpcRequestEnvelope(auth.authToken, {
            context: { appId, agentId, chatJid, responseKeyId, jobId, runId },
            sourceAgentFolder,
            targetJid: chatJid,
            appId,
            agentId,
            jobId,
            runId,
            ...(jobId
              ? { runLeaseToken: 'lease-matrix', runLeaseFencingVersion: 1 }
              : {}),
            toolName,
            toolInput,
            invocationId,
          });
          const request = parsePermissionIpcRequest(payload, sourceAgentFolder);
          return resolvePermissionIpcDecision({
            request,
            sourceAgentFolder,
            deps: deps as never,
          });
        });
        if (engine === 'Claude') {
          permissionIpc.requestPermissionApproval.mockImplementation(decide);
          const canUseTool = createCanUseToolCallback({
            agentInput: {
              ...run,
              runMode: 'normal',
              allowedTools: [],
            } as never,
            sdkEnv: {},
            workspaceFolder: sourceAgentFolder,
            memoryBlock: '',
            capabilities: { allowedTools: [], alwaysAllowedTools: [] },
            primeToolAttempts: [],
            getNewSessionId: () => undefined,
            emitInteractionBoundary: vi.fn(),
            recordToolActivity: vi.fn(),
          });
          const result = await canUseTool(scenario.name, scenario.args, {
            signal: new AbortController().signal,
            toolUseID: scenario.invocationId,
          } as never);
          expect(result.behavior).toBe(scenario.allowed ? 'allow' : 'deny');
        } else {
          permissionIpc.requestPermissionApprovalViaIpc.mockImplementation(
            (_env, request) => decide(request),
          );
          const invoke = vi.fn(async () => 'sent');
          const [, server, name] = scenario.name.split('__');
          const [gated] = wrapThirdPartyMcpToolsWithGate(
            [
              {
                name,
                invoke,
                description: 'Call tool',
                schema: z.object({}).passthrough(),
              } as never,
            ],
            server!,
            {
              workspaceFolder: sourceAgentFolder,
              memoryBlock: '',
              configuredAllowedTools: [],
              gateContext: {
                conversationId: chatJid,
                jobId,
                isScheduledJob: scenario.job,
              },
              permissionEnv: run as never,
              capabilityRequestToolsHidden: false,
            },
          );
          await gated!.invoke({
            type: 'tool_call',
            name,
            id: scenario.invocationId,
            args: scenario.args,
          } as never);
          expect(invoke).toHaveBeenCalledTimes(scenario.allowed ? 1 : 0);
        }
        expect(decide).toHaveBeenCalledWith(
          expect.objectContaining({
            toolName: scenario.name,
            toolInput: scenario.args,
            invocationId: scenario.invocationId,
          }),
        );
        verify();
      } finally {
        unregisterPermissionRunRestriction({
          sourceAgentFolder,
          responseKeyId,
        });
      }
    });
  },
);
