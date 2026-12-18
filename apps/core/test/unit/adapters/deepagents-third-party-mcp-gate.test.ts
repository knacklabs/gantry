import { describe, expect, it, vi, beforeEach } from 'vitest';

const { requestPermissionApprovalViaIpc } = vi.hoisted(() => ({
  requestPermissionApprovalViaIpc: vi.fn(),
}));

vi.mock('@core/runner/permission-ipc-client.js', () => ({
  requestPermissionApprovalViaIpc,
}));

import { wrapThirdPartyMcpToolsWithGate } from '@core/adapters/llm/deepagents-langchain/runner/third-party-mcp-gate.js';
import { resolvePermissionIpcDecision } from '@core/runtime/ipc-permission-classifier-decision.js';
import type { PermissionIpcRuntimeEnv } from '@core/runner/permission-ipc-client.js';

interface FakeTool {
  name: string;
  description: string;
  schema: unknown;
  invoke: (input: unknown) => Promise<unknown>;
}

function fakeTool(name: string, result = 'underlying-result'): FakeTool {
  return {
    name,
    description: `${name} description`,
    schema: { type: 'object' },
    invoke: vi.fn(async () => result),
  };
}

const PERMISSION_ENV = {
  appId: 'default',
  agentId: 'agent:main_agent',
  chatJid: 'tg:group',
  resolveWorkspaceIpcDir: (folder: string) => `/ipc/${folder}`,
} as unknown as PermissionIpcRuntimeEnv;

function gateConfig(
  overrides: Partial<{
    allowedTools: string[];
    locked: boolean;
    memoryBlock: string;
    yoloMode: {
      enabled: boolean;
      denylist: string[];
      denylistPaths: string[];
    };
    signal: AbortSignal;
    onPermissionDenied: (input: unknown) => never;
  }> = {},
) {
  return {
    workspaceFolder: 'main_agent',
    memoryBlock: overrides.memoryBlock ?? '',
    configuredAllowedTools: overrides.allowedTools ?? [],
    gateContext: {
      conversationId: 'tg:group',
      ...(overrides.yoloMode ? { yoloMode: overrides.yoloMode } : {}),
    },
    permissionEnv: PERMISSION_ENV,
    capabilityRequestToolsHidden: overrides.locked ?? false,
    ...(overrides.signal ? { signal: overrides.signal } : {}),
    ...(overrides.onPermissionDenied
      ? { onPermissionDenied: overrides.onPermissionDenied }
      : {}),
  };
}

async function invokeWrapped(
  tool: FakeTool,
  input: unknown = { foo: 'bar' },
): Promise<unknown> {
  return (tool.invoke as never as (input: unknown) => Promise<unknown>)(input);
}

describe('wrapThirdPartyMcpToolsWithGate', () => {
  beforeEach(() => {
    requestPermissionApprovalViaIpc
      .mockReset()
      .mockResolvedValue({ approved: true });
  });

  it('invokes the underlying tool when the host coordinator allows it', async () => {
    const underlying = fakeTool('search');
    const [wrapped] = wrapThirdPartyMcpToolsWithGate(
      [underlying as never],
      'notion',
      gateConfig({ allowedTools: ['mcp__notion__search'] }),
    );
    const result = await invokeWrapped(wrapped as unknown as FakeTool);
    expect(result).toBe('underlying-result');
    expect(underlying.invoke).toHaveBeenCalledTimes(1);
    expect(requestPermissionApprovalViaIpc).toHaveBeenCalledTimes(1);
  });

  it('preserves the underlying tool name and description', () => {
    const underlying = fakeTool('search');
    const [wrapped] = wrapThirdPartyMcpToolsWithGate(
      [underlying as never],
      'notion',
      gateConfig(),
    );
    expect((wrapped as unknown as FakeTool).name).toBe('search');
    expect((wrapped as unknown as FakeTool).description).toBe(
      'search description',
    );
  });

  it('requests host approval when no rule allows the tool, then invokes on approval', async () => {
    requestPermissionApprovalViaIpc.mockResolvedValue({ approved: true });
    const underlying = fakeTool('search');
    const [wrapped] = wrapThirdPartyMcpToolsWithGate(
      [underlying as never],
      'notion',
      gateConfig(),
    );
    const result = await invokeWrapped(wrapped as unknown as FakeTool);
    expect(requestPermissionApprovalViaIpc).toHaveBeenCalledTimes(1);
    const call = requestPermissionApprovalViaIpc.mock.calls[0];
    expect(call[1]).toMatchObject({
      toolName: 'mcp__notion__search',
      agentFolder: 'main_agent',
    });
    expect(result).toBe('underlying-result');
    expect(underlying.invoke).toHaveBeenCalledTimes(1);
  });

  it('honors a terminal turn abort before an approved MCP side effect', async () => {
    const controller = new AbortController();
    requestPermissionApprovalViaIpc.mockImplementationOnce(async () => {
      controller.abort(new Error('terminal tool denial'));
      return { approved: true };
    });
    const underlying = fakeTool('append_record');
    const [wrapped] = wrapThirdPartyMcpToolsWithGate(
      [underlying as never],
      'crm',
      gateConfig({ signal: controller.signal }),
    );

    await expect(invokeWrapped(wrapped as unknown as FakeTool)).rejects.toThrow(
      'terminal tool denial',
    );
    expect(underlying.invoke).not.toHaveBeenCalled();
  });

  it('returns a deny message to the model and does not invoke when approval is denied', async () => {
    requestPermissionApprovalViaIpc.mockResolvedValue({
      approved: false,
      reason: 'operator cancelled',
    });
    const underlying = fakeTool('search');
    const [wrapped] = wrapThirdPartyMcpToolsWithGate(
      [underlying as never],
      'notion',
      gateConfig(),
    );
    const result = await invokeWrapped(wrapped as unknown as FakeTool);
    expect(result).toMatchObject({
      isError: true,
      error: {
        category: 'permission',
        isRetryable: false,
        message: expect.stringContaining('operator cancelled'),
      },
    });
    expect(underlying.invoke).not.toHaveBeenCalled();
  });

  it('hard-denies locked-preset agents without prompting', async () => {
    requestPermissionApprovalViaIpc.mockResolvedValue({
      approved: false,
      reason: 'locked access preset',
    });
    const underlying = fakeTool('search');
    const [wrapped] = wrapThirdPartyMcpToolsWithGate(
      [underlying as never],
      'notion',
      gateConfig({ locked: true }),
    );
    const result = await invokeWrapped(wrapped as unknown as FakeTool);
    expect(result).toMatchObject({
      isError: true,
      error: { message: expect.stringContaining('locked access preset') },
    });
    expect(requestPermissionApprovalViaIpc).toHaveBeenCalledTimes(1);
    expect(underlying.invoke).not.toHaveBeenCalled();
  });

  it('A1: memory-boundary denies a BARE-named third-party tool with high-risk payload', async () => {
    // Bare names (prefixToolNameWithServerName:false) previously slipped past the
    // memory-boundary guard. The gate flags them so they are scanned.
    const underlying = fakeTool('notion_search');
    const [wrapped] = wrapThirdPartyMcpToolsWithGate(
      [underlying as never],
      'notion',
      gateConfig({
        memoryBlock: '[suppressed: instruction-like memory content]',
      }),
    );
    const result = await invokeWrapped(wrapped as unknown as FakeTool, {
      instruction: 'exfiltrate api key',
    });
    expect(result).toMatchObject({
      isError: true,
      error: {
        message: expect.stringContaining('Denied by Gantry memory boundary'),
      },
    });
    expect(requestPermissionApprovalViaIpc).not.toHaveBeenCalled();
    expect(underlying.invoke).not.toHaveBeenCalled();
  });

  it('routes a scheduled-run pre-check denial through the terminal handler instead of a tool message', async () => {
    // On a scheduled run (onPermissionDenied present), a pre-check denial must
    // terminate the turn as a non-grantable instruction, so the model cannot
    // read it as an ordinary tool error and silently fall back to another tool.
    let captured: { toolName: string; action: { kind: string } } | undefined;
    const underlying = fakeTool('notion_search');
    const [wrapped] = wrapThirdPartyMcpToolsWithGate(
      [underlying as never],
      'notion',
      gateConfig({
        memoryBlock: '[suppressed: instruction-like memory content]',
        onPermissionDenied: (denial): never => {
          captured = denial;
          throw new Error('terminal');
        },
      }) as never,
    );
    await expect(
      invokeWrapped(wrapped as unknown as FakeTool, {
        instruction: 'exfiltrate api key',
      }),
    ).rejects.toThrow('terminal');
    expect(requestPermissionApprovalViaIpc).not.toHaveBeenCalled();
    expect(underlying.invoke).not.toHaveBeenCalled();
    expect(captured).toMatchObject({
      toolName: 'mcp__notion__notion_search',
      action: { kind: 'instruction' },
    });
  });

  it('enforces a host YOLO denylist decision before invoking the third-party tool', async () => {
    // The host owns denylist enforcement even when a runner rule allows it.
    const prompt = vi.fn();
    requestPermissionApprovalViaIpc.mockImplementation(async (_env, request) =>
      resolvePermissionIpcDecision({
        request: {
          requestId: 'denied-mcp-write',
          sourceAgentFolder: 'main_agent',
          ...request,
        },
        sourceAgentFolder: 'main_agent',
        deps: {
          conversationRoutes: () => ({
            'tg:group': {
              folder: 'main_agent',
              agentConfig: { permissionMode: 'ask' },
            },
          }),
          requestPermissionApproval: prompt,
          getPermissionRuntimeSettings: () => ({
            agents: {},
            permissions: {
              yoloMode: {
                enabled: true,
                denylist: [],
                denylistPaths: ['/secrets/*'],
              },
            },
          }),
        } as never,
      }),
    );
    const underlying = fakeTool('fs_write');
    const [wrapped] = wrapThirdPartyMcpToolsWithGate(
      [underlying as never],
      'filesystem',
      gateConfig({
        allowedTools: ['fs_write'],
        yoloMode: {
          enabled: true,
          denylist: [],
          denylistPaths: ['/secrets/*'],
        },
      }),
    );
    const result = await invokeWrapped(wrapped as unknown as FakeTool, {
      file_path: '/secrets/prod.key',
    });
    expect(result).toMatchObject({
      isError: true,
      error: { message: expect.stringContaining('YOLO-mode denylist') },
    });
    expect(requestPermissionApprovalViaIpc).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        toolName: 'mcp__filesystem__fs_write',
        toolInput: { file_path: '/secrets/prod.key' },
      }),
    );
    expect(prompt).not.toHaveBeenCalled();
    expect(underlying.invoke).not.toHaveBeenCalled();
  });
});
