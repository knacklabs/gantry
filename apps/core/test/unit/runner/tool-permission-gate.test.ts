import dns from 'node:dns/promises';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DURABLE_GRANT_EXCLUDED_DISPATCHERS,
  HOST_AUTHORIZED_MCP_PROXY_DISPATCHERS,
} from '@core/shared/admin-mcp-tools.js';
import { gantryToolRisk } from '@core/application/permissions/gantry-tool-risk.js';

const permissionMock = vi.hoisted(() => ({
  requestPermissionApproval: vi.fn(),
}));

vi.mock('@core/runner/permission-ipc-client.js', () => ({
  requestPermissionApproval: permissionMock.requestPermissionApproval,
}));

const { createCanUseToolCallback } =
  await import('@core/adapters/llm/anthropic-claude-agent/runner/tool-permission-gate.js');
const { evaluatePermissionDeterministicRails } =
  await import('@core/domain/permission-deterministic-rails.js');
const { stripShellCommandEnvPrefix } =
  await import('@core/runtime/ipc-shell-command-prefix.js');

function makePermissionOptions(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Run command',
    displayName: 'Bash',
    description: 'Run a command',
    decisionReason: 'Needs approval',
    suggestions: [],
    toolUseID: 'tool-use-1',
    signal: new AbortController().signal,
    ...overrides,
  };
}

function makeCallback(
  overrides: Partial<Parameters<typeof createCanUseToolCallback>[0]> = {},
) {
  return createCanUseToolCallback({
    agentInput: {
      runMode: 'normal',
      isScheduledJob: false,
      appId: 'default',
      agentId: 'agent:test',
      runId: 'run-1',
      jobId: undefined,
      chatJid: 'tg:test',
      threadId: undefined,
      allowedTools: [],
      yoloMode: {
        enabled: true,
        denylist: [],
        denylistPaths: [],
      },
    } as never,
    sdkEnv: {},
    workspaceFolder: '/repo',
    memoryBlock: '',
    capabilities: {
      allowedTools: [],
      alwaysAllowedTools: [],
    },
    primeToolAttempts: [],
    getNewSessionId: () => undefined,
    emitInteractionBoundary: vi.fn(),
    recordToolActivity: vi.fn(),
    recordPermissionApprovalContext: vi.fn(),
    ...overrides,
  });
}

function combinedConsoleOutput(): string {
  return [
    ...vi.mocked(console.log).mock.calls,
    ...vi.mocked(console.error).mock.calls,
  ]
    .map((call) => String(call[0]))
    .join('');
}

function decideWrappedReadOnlyRequest(request: {
  toolInput?: unknown;
  hostInjectedCommandPrefix?: string;
}) {
  const toolInput = stripShellCommandEnvPrefix(
    'RunCommand',
    request.toolInput,
    request.hostInjectedCommandPrefix,
  );
  const decision = evaluatePermissionDeterministicRails({
    request: {
      requestId: 'permission-test',
      sourceAgentFolder: 'main_agent',
      toolName: 'RunCommand',
      toolInput,
    },
    approvedCapabilityIds: ['filesystem.read'],
  });
  return decision?.railOutcome === 'allow'
    ? decision
    : {
        approved: false,
        mode: 'cancel' as const,
        reason: 'wrapped command was not deterministically read-only',
        decidedBy: 'deterministic_rails',
      };
}

describe('tool permission gate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    permissionMock.requestPermissionApproval.mockResolvedValue({
      approved: true,
      mode: 'allow_once',
    });
    vi.spyOn(dns, 'lookup').mockResolvedValue([
      { address: '104.16.30.34', family: 4 },
    ]);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('allows direct-mode SDK network access to a public host through the egress gateway', async () => {
    const host = 'registry.npmjs.org';
    const canUseTool = makeCallback({
      agentInput: {
        runMode: 'normal',
        isScheduledJob: false,
        appId: 'default',
        agentId: 'agent:test',
        runId: 'run-1',
        chatJid: 'tg:test',
        allowedTools: [],
        egressDenylist: ['blocked.example'],
        yoloMode: {
          enabled: true,
          denylist: [],
          denylistPaths: [],
        },
      } as never,
    });

    const network = await canUseTool(
      'SandboxNetworkAccess',
      { host },
      makePermissionOptions({
        toolUseID: 'toolu_network_1',
        agentID: 'agent:test',
      }) as never,
    );

    expect(network).toEqual({
      behavior: 'allow',
      updatedInput: { host },
    });
    expect(permissionMock.requestPermissionApproval).toHaveBeenCalledTimes(1);
    expect(dns.lookup).toHaveBeenCalledWith(host, {
      all: true,
      verbatim: true,
    });
  });

  it('denies direct-mode SDK network access to localhost by name', async () => {
    const network = await makeCallback()(
      'SandboxNetworkAccess',
      { host: 'LOCALHOST.' },
      makePermissionOptions({ toolUseID: 'toolu_network_localhost' }) as never,
    );

    expect(network).toEqual({
      behavior: 'deny',
      message: 'Host localhost is a loopback hostname.',
      interrupt: false,
    });
    expect(dns.lookup).not.toHaveBeenCalled();
  });

  it.each(['127.0.0.1', '10.20.30.40', '169.254.169.254'])(
    'denies direct-mode SDK network access when DNS resolves to %s',
    async (address) => {
      vi.mocked(dns.lookup).mockResolvedValueOnce([{ address, family: 4 }]);

      const network = await makeCallback()(
        'SandboxNetworkAccess',
        { host: 'private-target.example' },
        makePermissionOptions({
          toolUseID: 'toolu_network_resolved_private',
        }) as never,
      );

      expect(network).toEqual({
        behavior: 'deny',
        message: `Host private-target.example resolved to non-public address ${address}.`,
        interrupt: false,
      });
    },
  );

  it('strips an authority port before resolving and denies a private destination', async () => {
    vi.mocked(dns.lookup).mockResolvedValueOnce([
      { address: '10.20.30.40', family: 4 },
    ]);

    const network = await makeCallback()(
      'SandboxNetworkAccess',
      { host: 'private-target.example:8443' },
      makePermissionOptions({ toolUseID: 'toolu_network_authority' }) as never,
    );

    expect(network).toEqual({
      behavior: 'deny',
      message:
        'Host private-target.example resolved to non-public address 10.20.30.40.',
      interrupt: false,
    });
    expect(dns.lookup).toHaveBeenCalledWith('private-target.example', {
      all: true,
      verbatim: true,
    });
  });

  it('denies direct-mode SDK network access when DNS resolution fails', async () => {
    vi.mocked(dns.lookup).mockRejectedValueOnce(new Error('lookup failed'));

    const network = await makeCallback()(
      'SandboxNetworkAccess',
      { host: 'unresolvable.example' },
      makePermissionOptions({ toolUseID: 'toolu_network_unresolved' }) as never,
    );

    expect(network).toEqual({
      behavior: 'deny',
      message:
        'SDK sandbox network access could not safely resolve unresolvable.example.',
      interrupt: false,
    });
  });

  it('denies direct-mode SDK network access when the target cannot be resolved safely', async () => {
    const network = await makeCallback()(
      'SandboxNetworkAccess',
      { host: 'https://invalid.example/path' },
      makePermissionOptions({ toolUseID: 'toolu_network_invalid' }) as never,
    );

    expect(network).toEqual({
      behavior: 'deny',
      message:
        'SDK sandbox network access could not safely resolve https://invalid.example/path.',
      interrupt: false,
    });
    expect(dns.lookup).not.toHaveBeenCalled();
  });

  it('denies direct-mode SDK network access to a non-public address', async () => {
    const canUseTool = makeCallback({
      agentInput: {
        runMode: 'normal',
        isScheduledJob: false,
        appId: 'default',
        agentId: 'agent:test',
        runId: 'run-1',
        chatJid: 'tg:test',
        allowedTools: [],
        egressDenylist: [],
        yoloMode: { enabled: true, denylist: [], denylistPaths: [] },
      } as never,
    });

    const network = await canUseTool(
      'SandboxNetworkAccess',
      { host: '10.0.0.7' },
      makePermissionOptions({ toolUseID: 'toolu_network_private' }) as never,
    );

    expect(network).toEqual({
      behavior: 'deny',
      message: 'Host 10.0.0.7 resolved to non-public address 10.0.0.7.',
      interrupt: false,
    });
    expect(permissionMock.requestPermissionApproval).not.toHaveBeenCalled();
  });

  it('denies direct-mode SDK network access to a denylisted WebFetch host', async () => {
    const canUseTool = makeCallback({
      agentInput: {
        runMode: 'normal',
        isScheduledJob: false,
        appId: 'default',
        agentId: 'agent:test',
        runId: 'run-1',
        chatJid: 'tg:test',
        allowedTools: [],
        egressDenylist: ['blocked.example'],
        yoloMode: {
          enabled: true,
          denylist: [],
          denylistPaths: [],
        },
      } as never,
    });

    const network = await canUseTool(
      'SandboxNetworkAccess',
      { host: 'blocked.example', parentToolUseID: 'toolu_webfetch_1' },
      makePermissionOptions({
        toolUseID: 'toolu_network_1',
        parentToolUseID: 'toolu_webfetch_1',
      }) as never,
    );

    expect(network).toEqual({
      behavior: 'deny',
      message:
        'Host blocked.example matched permissions.egress.denylist pattern blocked.example.',
      interrupt: false,
    });
    expect(permissionMock.requestPermissionApproval).not.toHaveBeenCalled();
  });

  it('passes the runner conversation as the interactive permission target', async () => {
    permissionMock.requestPermissionApproval.mockResolvedValueOnce({
      approved: true,
      mode: 'allow_once',
      updatedPermissions: undefined,
      decidedBy: 'user',
    });

    const canUseTool = makeCallback();
    await canUseTool(
      'Bash',
      { command: 'npm test' },
      makePermissionOptions() as never,
    );

    expect(permissionMock.requestPermissionApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        targetJid: 'tg:test',
      }),
    );
  });

  it('passes the SDK tool-use abort signal into the permission wait', async () => {
    const controller = new AbortController();

    await makeCallback()(
      'Bash',
      { command: 'npm test' },
      makePermissionOptions({ signal: controller.signal }) as never,
    );

    expect(permissionMock.requestPermissionApproval).toHaveBeenCalledWith(
      expect.objectContaining({ signal: controller.signal }),
    );
  });

  it('passes the workspace folder and invocation identity to the shared client', async () => {
    permissionMock.requestPermissionApproval.mockResolvedValueOnce({
      approved: true,
      mode: 'allow_once',
      updatedPermissions: undefined,
      decidedBy: 'user',
    });

    const canUseTool = makeCallback({ workspaceFolder: '/repo' });
    await canUseTool(
      'Bash',
      { command: 'npm test' },
      makePermissionOptions() as never,
    );

    expect(permissionMock.requestPermissionApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        agentFolder: '/repo',
        invocationId: 'tool-use-1',
      }),
    );
  });

  it.each([
    {
      provenance: {},
      message: 'Permission denied: operator denied',
    },
    {
      provenance: { decidedBy: 'human' },
      message: 'Permission denied (decided by: human): operator denied',
    },
    {
      provenance: { decidedBy: 'human', risk_level: 'high' },
      message:
        'Permission denied (decided by: human; risk: high): operator denied',
    },
    {
      provenance: {
        decidedBy: 'human',
        risk_level: 'high',
        risk_category: 'secret',
      },
      message:
        'Permission denied (decided by: human; risk: high/secret): operator denied',
    },
  ])(
    'omits absent provenance from a denied tool result: $message',
    async ({ provenance, message }) => {
      permissionMock.requestPermissionApproval.mockResolvedValueOnce({
        approved: false,
        mode: 'cancel',
        reason: 'operator denied',
        ...provenance,
      });

      const result = await makeCallback()(
        'Bash',
        { command: 'npm test' },
        makePermissionOptions() as never,
      );

      expect(result).toEqual(
        expect.objectContaining({
          behavior: 'deny',
          message,
        }),
      );
    },
  );

  it.each(
    [
      { toolName: 'Bash', toolInput: { command: 'npm test --danger now' } },
      {
        toolName: 'Write',
        toolInput: {
          file_path: '/home/user/.gantry/settings.yaml',
          content: 'x',
        },
      },
      {
        toolName: 'Config',
        toolInput: { setting: 'permissions.defaultMode', value: 'acceptEdits' },
      },
    ].flatMap((call) =>
      [false, true].map((isScheduledJob) => ({ ...call, isScheduledJob })),
    ),
  )(
    'hands $toolName to the host with its invocation id (job: $isScheduledJob)',
    async ({ toolName, toolInput, isScheduledJob }) => {
      permissionMock.requestPermissionApproval.mockResolvedValueOnce({
        approved: true,
        mode: 'allow_once',
      });
      const canUseTool = makeCallback({
        agentInput: {
          runMode: 'normal',
          isScheduledJob,
          appId: 'default',
          agentId: 'agent:test',
          runId: 'run-1',
          jobId: isScheduledJob ? 'job-1' : undefined,
          chatJid: 'tg:test',
          allowedTools: ['RunCommand(npm test *)'],
          yoloMode: {
            enabled: true,
            denylist: ['npm test --danger *'],
            denylistPaths: [],
          },
        } as never,
      });
      await expect(
        canUseTool(toolName, toolInput, makePermissionOptions() as never),
      ).resolves.toMatchObject({ behavior: 'allow', updatedInput: toolInput });
      expect(permissionMock.requestPermissionApproval).toHaveBeenCalledWith(
        expect.objectContaining({
          toolInput,
          invocationId: 'tool-use-1',
          toolUseID: 'tool-use-1',
        }),
      );
    },
  );

  it('routes a non-denylisted matching rule through the host coordinator', async () => {
    const canUseTool = makeCallback({
      agentInput: {
        runMode: 'normal',
        isScheduledJob: false,
        appId: 'default',
        agentId: 'agent:test',
        runId: 'run-1',
        jobId: undefined,
        chatJid: 'tg:test',
        threadId: undefined,
        allowedTools: ['RunCommand(npm test *)'],
        yoloMode: {
          enabled: true,
          denylist: ['npm test --danger *'],
          denylistPaths: [],
        },
      } as never,
    });

    const result = await canUseTool(
      'Bash',
      { command: 'npm test --safe now' },
      makePermissionOptions() as never,
    );

    expect(result).toEqual(
      expect.objectContaining({
        behavior: 'allow',
        updatedInput: expect.objectContaining({
          command: expect.stringContaining('npm test --safe now'),
        }),
      }),
    );
    expect(permissionMock.requestPermissionApproval).toHaveBeenCalledTimes(1);
    expect(combinedConsoleOutput()).not.toContain(
      'permission.yolo_denylist_hit',
    );
  });

  it('wraps and declares a fresh command for permission and execution', async () => {
    const canUseTool = makeCallback({
      agentInput: {
        runMode: 'normal',
        isScheduledJob: false,
        appId: 'default',
        agentId: 'agent:test',
        runId: 'run-1',
        chatJid: 'tg:test',
        allowedTools: [],
        toolNetworkEnv: {
          HTTP_PROXY: 'http://127.0.0.1:18790/',
        },
        yoloMode: {
          enabled: true,
          denylist: [],
          denylistPaths: [],
        },
      } as never,
    });

    const result = await canUseTool(
      'Bash',
      { command: 'curl https://example.test' },
      makePermissionOptions() as never,
    );
    const hostInjectedCommandPrefix =
      "GODEBUG=netdns=go HTTP_PROXY='http://127.0.0.1:18790/'";

    const approvalRequest =
      permissionMock.requestPermissionApproval.mock.calls[0]?.[0];
    expect(approvalRequest).toMatchObject({
      toolInput: {
        command: `${hostInjectedCommandPrefix} curl https://example.test`,
      },
      hostInjectedCommandPrefix,
    });
    expect(result).toEqual(
      expect.objectContaining({
        behavior: 'allow',
        updatedInput: {
          command: `${hostInjectedCommandPrefix} curl https://example.test`,
        },
      }),
    );
  });

  it.each([
    {
      lane: 'job subagent lane',
      isScheduledJob: true,
      jobId: 'job-1',
      agentID: 'subagent-1',
    },
    {
      lane: 'interactive retry',
      isScheduledJob: false,
      jobId: undefined,
      agentID: undefined,
    },
  ])(
    'declares an already-wrapped read-only command on the $lane without double-wrapping',
    async ({ isScheduledJob, jobId, agentID }) => {
      const hostInjectedCommandPrefix =
        "GODEBUG=netdns=go HTTP_PROXY='http://127.0.0.1:18790/'";
      permissionMock.requestPermissionApproval.mockImplementationOnce(
        decideWrappedReadOnlyRequest,
      );
      const canUseTool = makeCallback({
        agentInput: {
          runMode: 'normal',
          isScheduledJob,
          appId: 'default',
          agentId: 'agent:test',
          runId: 'run-1',
          jobId,
          chatJid: 'tg:test',
          threadId: undefined,
          allowedTools: [],
          toolNetworkEnv: {
            HTTP_PROXY: 'http://127.0.0.1:18790/',
          },
          yoloMode: {
            enabled: true,
            denylist: [],
            denylistPaths: [],
          },
        } as never,
      });

      await expect(
        canUseTool(
          'Bash',
          { command: `${hostInjectedCommandPrefix} uname -s` },
          makePermissionOptions({ ...(agentID ? { agentID } : {}) }) as never,
        ),
      ).resolves.toEqual(
        expect.objectContaining({
          behavior: 'allow',
          updatedInput: {
            command: `${hostInjectedCommandPrefix} uname -s`,
          },
        }),
      );
      expect(permissionMock.requestPermissionApproval).toHaveBeenCalledWith(
        expect.objectContaining({
          toolInput: {
            command: `${hostInjectedCommandPrefix} uname -s`,
          },
          hostInjectedCommandPrefix,
          ...(agentID ? { agentID } : {}),
        }),
      );
    },
  );

  it('does not silently allow a tool listed in allowedTools — the coordinator still decides', async () => {
    // PERM-2 Task F: a rule on the agent's configured allowedTools must not
    // mint a worker-side `allow` that skips the host coordinator. Even with a
    // matching allowedTools rule, the operator's coordinator decision governs:
    // deny it and the tool is denied.
    permissionMock.requestPermissionApproval.mockResolvedValueOnce({
      approved: false,
      reason: 'operator denied',
      decidedBy: 'user',
    });
    const canUseTool = makeCallback({
      agentInput: {
        runMode: 'normal',
        isScheduledJob: false,
        appId: 'default',
        agentId: 'agent:test',
        runId: 'run-1',
        jobId: undefined,
        chatJid: 'tg:test',
        threadId: undefined,
        allowedTools: ['RunCommand(npm test *)'],
        yoloMode: { enabled: false, denylist: [], denylistPaths: [] },
      } as never,
      capabilities: {
        allowedTools: ['RunCommand(npm test *)'],
        alwaysAllowedTools: ['RunCommand(npm test *)'],
        permissionMode: 'default',
      } as never,
    });

    const result = await canUseTool(
      'Bash',
      { command: 'npm test --safe now' },
      makePermissionOptions() as never,
    );

    expect(result).toEqual(
      expect.objectContaining({
        behavior: 'deny',
        message: expect.stringContaining('operator denied'),
      }),
    );
    // The coordinator was consulted exactly once for this "pre-allowed" tool.
    expect(permissionMock.requestPermissionApproval).toHaveBeenCalledTimes(1);
  });

  it.each(['mcp__gantry__mcp_call_tool', 'mcp__gantry__async_mcp_call'])(
    'sends %s to the host for target authorization',
    async (toolName) => {
      permissionMock.requestPermissionApproval.mockResolvedValueOnce({
        approved: true,
        mode: 'allow_once',
      });
      const decision = await makeCallback()(
        toolName,
        {
          serverName: 'ats-mcp-bearer',
          toolName: 'ats_list_positions',
          arguments: {},
        },
        makePermissionOptions({ displayName: toolName }) as never,
      );

      expect(decision).toEqual({
        behavior: 'allow',
        updatedInput: {
          serverName: 'ats-mcp-bearer',
          toolName: 'ats_list_positions',
          arguments: {},
        },
      });
      expect(permissionMock.requestPermissionApproval).toHaveBeenCalledWith(
        expect.objectContaining({ invocationId: expect.any(String) }),
      );
    },
  );

  it('does not treat a non-Gantry MCP tool as a host-authorized dispatcher', async () => {
    permissionMock.requestPermissionApproval.mockResolvedValueOnce({
      approved: false,
      reason: 'Denied by operator',
    });
    const decision = await makeCallback()(
      'mcp__third_party__mcp_call_tool',
      { serverName: 'ats-mcp-bearer', toolName: 'ats_list_positions' },
      makePermissionOptions({ displayName: 'mcp_call_tool' }) as never,
    );

    expect(decision).toEqual(expect.objectContaining({ behavior: 'deny' }));
    expect(permissionMock.requestPermissionApproval).toHaveBeenCalledTimes(1);
  });

  it('denies wait-only Bash monitoring instead of asking for permission', async () => {
    const canUseTool = makeCallback();
    const result = await canUseTool(
      'Bash',
      {
        command:
          'echo "waiting for run completion..."; until_done() { while true; do sleep 30; done; }; echo "Will use scheduler tools to poll instead."',
      },
      makePermissionOptions() as never,
    );

    expect(result).toEqual(
      expect.objectContaining({
        behavior: 'deny',
        interrupt: false,
        message: expect.stringContaining('scheduler_wait_for_events'),
      }),
    );
    expect(permissionMock.requestPermissionApproval).not.toHaveBeenCalled();
  });

  it('does not deny Bash commands that perform work before sleeping', async () => {
    permissionMock.requestPermissionApproval.mockResolvedValueOnce({
      approved: true,
      mode: 'allow_once',
      updatedPermissions: undefined,
      decidedBy: 'user',
    });

    const canUseTool = makeCallback();
    const result = await canUseTool(
      'Bash',
      { command: 'npm test; sleep 1' },
      makePermissionOptions() as never,
    );

    expect(result.behavior).toBe('allow');
    expect(permissionMock.requestPermissionApproval).toHaveBeenCalledTimes(1);
  });

  it('interrupts autonomous runs when permission is denied', async () => {
    permissionMock.requestPermissionApproval.mockResolvedValueOnce({
      approved: false,
      reason: 'Autonomous permission approval is disabled for unattended jobs.',
      decisionClassification: 'user_reject',
    });
    const canUseTool = makeCallback({
      agentInput: {
        runMode: 'normal',
        isScheduledJob: true,
        appId: 'default',
        agentId: 'agent:test',
        runId: 'run-1',
        jobId: 'job-1',
        chatJid: 'tg:test',
        threadId: undefined,
        allowedTools: [],
      } as never,
    });

    await expect(
      canUseTool(
        'Bash',
        { command: 'npm test' },
        makePermissionOptions() as never,
      ),
    ).resolves.toEqual(
      expect.objectContaining({
        behavior: 'deny',
        interrupt: true,
        message: expect.stringContaining(
          'Permission denied: Autonomous permission approval',
        ),
      }),
    );

    const output = vi
      .mocked(console.log)
      .mock.calls.map((call) => String(call[0]))
      .join('');
    expect(output).toContain('"phase":"permission_denied"');
    expect(output).toContain('"jobId":"job-1"');
  });

  it('scheduled worker-local miss honors an explicit host-granted RunCommand', async () => {
    permissionMock.requestPermissionApproval.mockResolvedValueOnce({
      approved: true,
      mode: 'allow_once',
      decidedBy: 'reviewed_rule',
      reason: 'Allowed once by the host coordinator.',
    });
    const canUseTool = makeCallback({
      agentInput: {
        runMode: 'normal',
        isScheduledJob: true,
        appId: 'default',
        agentId: 'agent:test',
        runId: 'run-1',
        jobId: 'job-1',
        chatJid: 'tg:test',
        threadId: undefined,
        allowedTools: [],
      } as never,
    });
    const command =
      '/opt/homebrew/bin/gog sheets get sheet-1 "Bot Recommendation!A1800:K2000" --account operator@example.test';

    await expect(
      canUseTool(
        'RunCommand',
        { command },
        makePermissionOptions({ displayName: 'RunCommand' }) as never,
      ),
    ).resolves.toEqual({
      behavior: 'allow',
      updatedInput: {
        command: expect.stringContaining(command),
      },
    });
    expect(permissionMock.requestPermissionApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: 'RunCommand',
        toolInput: {
          command: expect.stringContaining(command),
        },
      }),
    );
  });

  it('AUTODET-1-1 > anthropic lane worker-local miss hands off and observes deterministic terminal outcome', async () => {
    const hostReason =
      'Autonomous runs decide deterministically: RunCommand has no declared grant.';
    permissionMock.requestPermissionApproval.mockResolvedValueOnce({
      approved: false,
      reason: hostReason,
      decidedBy: 'deterministic_rails',
    });
    const canUseTool = makeCallback({
      agentInput: {
        runMode: 'normal',
        isScheduledJob: true,
        appId: 'default',
        agentId: 'agent:test',
        runId: 'run-1',
        jobId: 'job-1',
        chatJid: 'tg:test',
        threadId: undefined,
        allowedTools: [],
      } as never,
    });

    await expect(
      canUseTool(
        'RunCommand',
        { command: '/opt/homebrew/bin/gog sheets delete sheet-1' },
        makePermissionOptions({
          displayName: 'RunCommand',
          decisionReason: undefined,
        }) as never,
      ),
    ).resolves.toEqual(
      expect.objectContaining({
        behavior: 'deny',
        interrupt: true,
        message: expect.stringContaining(hostReason),
      }),
    );
    expect(permissionMock.requestPermissionApproval).toHaveBeenCalledTimes(1);
    const approvalRequest =
      permissionMock.requestPermissionApproval.mock.calls[0]?.[0];
    expect(approvalRequest?.invocationId).toBe('tool-use-1');
  });

  it('allows scheduled jobs to read local time without a custom command grant', async () => {
    const canUseTool = makeCallback({
      agentInput: {
        runMode: 'normal',
        isScheduledJob: true,
        appId: 'default',
        agentId: 'agent:test',
        runId: 'run-1',
        jobId: 'job-1',
        chatJid: 'tg:test',
        threadId: undefined,
        allowedTools: [],
        yoloMode: {
          enabled: true,
          denylist: [],
          denylistPaths: [],
        },
      } as never,
    });

    await expect(
      canUseTool(
        'Bash',
        { command: 'TZ=Asia/Kolkata date +"%Y-%m-%d %H:%M"' },
        makePermissionOptions() as never,
      ),
    ).resolves.toEqual(
      expect.objectContaining({
        behavior: 'allow',
        updatedInput: expect.objectContaining({
          command: expect.stringContaining('date +"%Y-%m-%d %H:%M"'),
        }),
      }),
    );
    expect(permissionMock.requestPermissionApproval).toHaveBeenCalledTimes(1);
  });

  it('offers persistent access in autonomous job prompts with suggestions', async () => {
    permissionMock.requestPermissionApproval.mockResolvedValueOnce({
      approved: true,
      mode: 'allow_once',
      updatedPermissions: undefined,
      decidedBy: 'user',
    });
    const canUseTool = makeCallback({
      agentInput: {
        runMode: 'normal',
        isScheduledJob: true,
        appId: 'default',
        agentId: 'agent:test',
        runId: 'run-1',
        jobId: 'job-1',
        chatJid: 'tg:test',
        threadId: undefined,
        allowedTools: [],
      } as never,
    });

    await expect(
      canUseTool(
        'Bash',
        { command: 'npm test' },
        makePermissionOptions() as never,
      ),
    ).resolves.toEqual(expect.objectContaining({ behavior: 'allow' }));

    expect(permissionMock.requestPermissionApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        decisionOptions: ['allow_once', 'allow_persistent_rule', 'cancel'],
      }),
    );
  });

  it.each([
    [
      'classifier',
      {
        decidedBy: 'auto_classifier',
        risk_level: 'medium',
        risk_category: 'network',
      },
      'decided by: auto_classifier; risk: medium/network',
    ],
    ['human', { decidedBy: 'owner' }, 'decided by: owner'],
  ] as const)(
    'records %s approval provenance for model-visible post-tool context',
    async (_label, approval, expectedProvenance) => {
      permissionMock.requestPermissionApproval.mockResolvedValueOnce({
        approved: true,
        mode: 'allow_once',
        ...approval,
      });
      const recordPermissionApprovalContext = vi.fn();
      const canUseTool = makeCallback({
        agentInput: {
          runMode: 'normal',
          isScheduledJob: true,
          appId: 'default',
          agentId: 'agent:test',
          runId: 'run-1',
          jobId: 'job-1',
          chatJid: 'tg:test',
          threadId: undefined,
          allowedTools: [],
        } as never,
        recordPermissionApprovalContext,
      });

      await expect(
        canUseTool(
          'Bash',
          { command: 'npm test' },
          makePermissionOptions() as never,
        ),
      ).resolves.toEqual(expect.objectContaining({ behavior: 'allow' }));

      expect(recordPermissionApprovalContext).toHaveBeenCalledWith(
        'tool-use-1',
        `Permission allowed (${expectedProvenance})`,
      );
      expect(recordPermissionApprovalContext.mock.calls[0]?.[1]).not.toContain(
        'unknown',
      );
    },
  );

  it.each([
    ['birthright', 'birthright'],
    ['deterministic_read_only', 'deterministic_policy'],
  ] as const)(
    'keeps %s approvals silent in model-visible post-tool context',
    async (decidedBy, source) => {
      permissionMock.requestPermissionApproval.mockResolvedValueOnce({
        approved: true,
        mode: 'allow_once',
        decidedBy,
        source,
      });
      const recordPermissionApprovalContext = vi.fn();
      const canUseTool = makeCallback({ recordPermissionApprovalContext });

      await expect(
        canUseTool(
          'Bash',
          { command: 'npm test' },
          makePermissionOptions() as never,
        ),
      ).resolves.toEqual(expect.objectContaining({ behavior: 'allow' }));

      expect(recordPermissionApprovalContext).not.toHaveBeenCalled();
    },
  );

  it('does not silence a human approver whose name collides with a silent decider', async () => {
    permissionMock.requestPermissionApproval.mockResolvedValueOnce({
      approved: true,
      mode: 'allow_once',
      decidedBy: 'birthright',
      source: 'human_once',
      repeatableForFutureRuns: false,
    });
    const recordPermissionApprovalContext = vi.fn();
    const canUseTool = makeCallback({ recordPermissionApprovalContext });

    await expect(
      canUseTool(
        'Bash',
        { command: 'npm test' },
        makePermissionOptions() as never,
      ),
    ).resolves.toEqual(expect.objectContaining({ behavior: 'allow' }));

    expect(recordPermissionApprovalContext).toHaveBeenCalled();
  });

  it('allows a canonical tool in autonomous jobs when the host coordinator authorizes it', async () => {
    const canUseTool = makeCallback({
      agentInput: {
        runMode: 'normal',
        isScheduledJob: true,
        appId: 'default',
        agentId: 'agent:test',
        runId: 'run-1',
        jobId: 'job-1',
        chatJid: 'tg:test',
        threadId: undefined,
        allowedTools: [],
      } as never,
    });

    const decision = await canUseTool(
      'Read',
      { file_path: 'package.json' },
      makePermissionOptions({ displayName: 'Read' }) as never,
    );
    expect(decision).toEqual(expect.objectContaining({ behavior: 'allow' }));
    expect(permissionMock.requestPermissionApproval).toHaveBeenCalledTimes(1);
  });

  it('sends inline interpreter commands to the host before returning a denial', async () => {
    permissionMock.requestPermissionApproval.mockResolvedValueOnce({
      approved: false,
      mode: 'cancel',
      decidedBy: 'runtime',
      reason: 'Host denied inline interpreter execution.',
    });
    const canUseTool = makeCallback({
      agentInput: {
        runMode: 'normal',
        isScheduledJob: true,
        appId: 'default',
        agentId: 'agent:test',
        runId: 'run-1',
        jobId: 'job-1',
        chatJid: 'tg:test',
        threadId: undefined,
        allowedTools: [
          'RunCommand(/Users/example/runtime/scripts/append-lead.py *)',
        ],
      } as never,
    });

    await expect(
      canUseTool(
        'Bash',
        {
          command:
            'python3 -c "import subprocess; subprocess.run([\\"/Users/example/runtime/scripts/append-lead.py\\", \\"[]\\"])"',
        },
        makePermissionOptions() as never,
      ),
    ).resolves.toEqual(
      expect.objectContaining({
        behavior: 'deny',
        interrupt: true,
        message: expect.stringContaining(
          'Host denied inline interpreter execution.',
        ),
      }),
    );

    const output = vi
      .mocked(console.log)
      .mock.calls.map((call) => String(call[0]))
      .join('');
    expect(output).toContain('"phase":"permission_denied"');
    expect(output).toContain('"terminal":true');
    expect(output).toContain('"tool":"RunCommand"');
    expect(permissionMock.requestPermissionApproval).toHaveBeenCalledTimes(1);
  });

  it('does not end the interaction before a locked agent is auto-denied', async () => {
    permissionMock.requestPermissionApproval.mockResolvedValue({
      approved: false,
      reason: 'capability not provisioned: locked access preset',
    });
    const emitInteractionBoundary = vi.fn();
    const options = {
      capabilities: {
        allowedTools: [],
        alwaysAllowedTools: [],
        permissionMode: 'deny',
      } as never,
      emitInteractionBoundary,
    };
    try {
      vi.stubEnv('GANTRY_AGENT_ACCESS_PRESET', 'locked');
      await makeCallback(options)(
        'Bash',
        { command: 'npm install left-pad' },
        makePermissionOptions() as never,
      );
      expect(emitInteractionBoundary).not.toHaveBeenCalled();

      vi.stubEnv('GANTRY_AGENT_ACCESS_PRESET', 'full');
      await makeCallback(options)(
        'Bash',
        { command: 'npm install left-pad' },
        makePermissionOptions() as never,
      );
      expect(emitInteractionBoundary).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('auto-denies un-provisioned tools for a locked agent without prompting', async () => {
    permissionMock.requestPermissionApproval.mockResolvedValue({
      approved: false,
      reason: 'capability not provisioned: locked access preset',
    });
    const canUseTool = makeCallback({
      capabilities: {
        allowedTools: [],
        alwaysAllowedTools: [],
        permissionMode: 'deny',
      } as never,
    });

    const decision = await canUseTool(
      'Bash',
      { command: 'npm install left-pad' },
      makePermissionOptions() as never,
    );

    expect(decision).toEqual(
      expect.objectContaining({
        behavior: 'deny',
        interrupt: false,
        message: expect.stringContaining('capability not provisioned'),
      }),
    );
    expect(permissionMock.requestPermissionApproval).toHaveBeenCalledTimes(1);
  });

  it('auto-denies native Agent tools for a locked agent without prompting', async () => {
    permissionMock.requestPermissionApproval.mockResolvedValue({
      approved: false,
      reason: 'capability not provisioned: locked access preset',
    });
    const canUseTool = makeCallback({
      capabilities: {
        allowedTools: [],
        alwaysAllowedTools: [],
        permissionMode: 'deny',
      } as never,
    });

    const decision = await canUseTool(
      'Agent',
      { prompt: 'summarize this run' },
      makePermissionOptions({ displayName: 'Agent' }) as never,
    );

    expect(decision).toEqual(
      expect.objectContaining({
        behavior: 'deny',
        interrupt: false,
        message: expect.stringContaining('capability not provisioned'),
      }),
    );
    expect(permissionMock.requestPermissionApproval).toHaveBeenCalledTimes(1);
  });

  it('does not auto-allow native Agent without the Gantry wrapper path', async () => {
    permissionMock.requestPermissionApproval.mockResolvedValueOnce({
      approved: false,
      reason: 'Delegation executor unavailable.',
      decidedBy: 'user',
    });
    const canUseTool = makeCallback({
      agentInput: {
        runMode: 'normal',
        isScheduledJob: false,
        appId: 'default',
        agentId: 'agent:test',
        runId: 'run-1',
        jobId: undefined,
        chatJid: 'tg:test',
        threadId: undefined,
        allowedTools: ['AgentDelegation'],
        yoloMode: {
          enabled: true,
          denylist: [],
          denylistPaths: [],
        },
      } as never,
      capabilities: {
        allowedTools: ['AgentDelegation'],
        alwaysAllowedTools: [],
        permissionMode: 'default',
      } as never,
    });

    const decision = await canUseTool(
      'Agent',
      { prompt: 'summarize this run' },
      makePermissionOptions({ displayName: 'Agent' }) as never,
    );

    expect(decision).toEqual(
      expect.objectContaining({
        behavior: 'deny',
        message: expect.stringContaining('Delegation executor unavailable.'),
      }),
    );
    expect(permissionMock.requestPermissionApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: 'AgentDelegation',
        displayName: 'AgentDelegation',
      }),
    );
  });

  it('hard-denies native Task subagent aliases without approval fallback', async () => {
    const canUseTool = makeCallback({
      agentInput: {
        runMode: 'normal',
        isScheduledJob: false,
        appId: 'default',
        agentId: 'agent:test',
        runId: 'run-1',
        jobId: undefined,
        chatJid: 'tg:test',
        threadId: undefined,
        allowedTools: ['AgentDelegation'],
        yoloMode: {
          enabled: true,
          denylist: [],
          denylistPaths: [],
        },
      } as never,
      capabilities: {
        allowedTools: ['AgentDelegation'],
        alwaysAllowedTools: [],
        permissionMode: 'default',
      } as never,
    });

    const decision = await canUseTool(
      'Task',
      { prompt: 'summarize this run' },
      makePermissionOptions({ displayName: 'Task' }) as never,
    );

    expect(decision).toEqual(
      expect.objectContaining({
        behavior: 'deny',
        // Gantry owns delegation; the denied SDK tool is not a recovery path.
        message: expect.stringContaining('Use Gantry delegate_task'),
      }),
    );
    expect(permissionMock.requestPermissionApproval).not.toHaveBeenCalled();
  });

  it('lets locked authority beat a pre-provisioned rule', async () => {
    permissionMock.requestPermissionApproval.mockResolvedValue({
      approved: false,
      reason: 'capability not provisioned: locked access preset',
    });
    const canUseTool = makeCallback({
      agentInput: {
        runMode: 'normal',
        isScheduledJob: false,
        appId: 'default',
        agentId: 'agent:test',
        runId: 'run-1',
        jobId: undefined,
        chatJid: 'tg:test',
        threadId: undefined,
        allowedTools: ['mcp__provisioned__lookup'],
        yoloMode: {
          enabled: false,
          denylist: [],
          denylistPaths: [],
        },
      } as never,
      capabilities: {
        allowedTools: [],
        alwaysAllowedTools: [],
        permissionMode: 'deny',
      } as never,
    });

    const decision = await canUseTool(
      'mcp__provisioned__lookup',
      { query: 'order status' },
      makePermissionOptions({ displayName: 'lookup' }) as never,
    );

    expect(decision).toEqual(
      expect.objectContaining({
        behavior: 'deny',
        message: expect.stringContaining('locked access preset'),
      }),
    );
    expect(permissionMock.requestPermissionApproval).toHaveBeenCalledTimes(1);
  });
});

it('keeps capability_run high through the typed table for the CAPSAFE-1 boundary with no classifier-derived or cached allow', () => {
  // Decision 0130: the mcp__gantry__capability_run wrapper is DISPATCH-ONLY — the
  // runner may only hand a schema-valid envelope to the host, which re-authorizes
  // app/agent/person/capability/reviewed-template/executable before execution. The
  // bypass grants NO command authority: capability_run is a host-authorized proxy
  // dispatcher, is excluded from durable grants, and stays HIGH-risk with no
  // classifier-derived or cached auto-allow.
  expect(HOST_AUTHORIZED_MCP_PROXY_DISPATCHERS).toContain('capability_run');
  expect(DURABLE_GRANT_EXCLUDED_DISPATCHERS).toContain('capability_run');
  expect(
    gantryToolRisk({
      toolName: 'mcp__gantry__capability_run',
      toolInput: {},
    }).verdict,
  ).toBe('high');
});
