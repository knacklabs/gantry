import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const tempRoots: string[] = [];

async function removeTempRoot(root: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      fs.rmSync(root, { recursive: true, force: true });
      return;
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error
          ? String((error as { code?: string }).code)
          : '';
      if (code !== 'ENOTEMPTY' || attempt === 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

afterEach(async () => {
  vi.doUnmock('@core/config/index.js');
  vi.doUnmock('@core/infrastructure/logging/logger.js');
  vi.doUnmock('@core/runtime/agent-spawn-host.js');
  vi.doUnmock('@core/runtime/agent-spawn-layout.js');
  vi.doUnmock('@core/application/agents/prompt-profile-service.js');
  vi.doUnmock('@core/adapters/storage/postgres/runtime-store.js');
  vi.doUnmock('@core/platform/workspace-folder.js');
  vi.resetModules();

  for (const root of tempRoots.splice(0)) {
    await removeTempRoot(root);
  }
});

function makeTempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gantry-host-smoke-'));
  tempRoots.push(root);
  return root;
}

function writeHostRunner(runnerDistDir: string, recordPath: string): void {
  const claudeRunnerDir = path.join(
    runnerDistDir,
    '..',
    'adapters',
    'llm',
    'anthropic-claude-agent',
    'runner',
  );
  const mcpRunnerDir = path.join(runnerDistDir, 'mcp');
  fs.mkdirSync(claudeRunnerDir, { recursive: true });
  fs.mkdirSync(mcpRunnerDir, { recursive: true });
  fs.writeFileSync(
    path.join(claudeRunnerDir, 'index.js'),
    `
import fs from 'node:fs';
import path from 'node:path';

let stdin = '';
process.stdin.on('data', (chunk) => {
  stdin += chunk.toString();
});
process.stdin.on('end', () => {
  const input = JSON.parse(stdin);
  const dir = process.env.GANTRY_IPC_INPUT_DIR;
  const messages = fs.readdirSync(dir).filter(name => name.endsWith('.json'))
    .map(name => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')));

  fs.writeFileSync(
    ${JSON.stringify(recordPath)},
    JSON.stringify({
      input, messages,
      env: {
        groupDir: process.env.GANTRY_WORKSPACE_GROUP_DIR,
        ipcDir: process.env.GANTRY_IPC_DIR,
        ipcInputDir: process.env.GANTRY_IPC_INPUT_DIR,
        authTokenPresent: Boolean(process.env.GANTRY_IPC_AUTH_TOKEN),
        brokerBaseUrlPresent: Boolean(process.env.ANTHROPIC_BASE_URL),
      },
    }, null, 2),
  );
  if (messages.length) {
    console.log('---GANTRY_OUTPUT_START---');
    console.log(JSON.stringify({
      status: 'success', result: null, deliveredCommandIds: [messages[0].commandId],
    }));
    console.log('---GANTRY_OUTPUT_END---');
  }
  console.log('---GANTRY_OUTPUT_START---');
  console.log(JSON.stringify({
    status: 'success',
    result: 'host child saw: ' + input.prompt,
    newSessionId: 'host-child-session',
  }));
  console.log('---GANTRY_OUTPUT_END---');
});
`,
  );
  fs.writeFileSync(path.join(mcpRunnerDir, 'stdio.js'), '');
}

describe('host child-process runtime smoke', () => {
  it('spawns a real runner child process through spawnAgent and exchanges stdin/stdout', async () => {
    const root = makeTempRoot();
    const dataDir = path.join(root, 'data');
    const agentRoot = path.join(root, 'agents');
    const runnerDistDir = path.join(root, 'dist', 'runner');
    const groupDir = path.join(agentRoot, 'main');
    const groupIpcDir = path.join(dataDir, 'ipc', 'main');
    const recordPath = path.join(root, 'child-record.json');
    writeHostRunner(runnerDistDir, recordPath);

    vi.doMock('@core/config/index.js', async () => {
      const actual = await vi.importActual<
        typeof import('@core/config/index.js')
      >('@core/config/index.js');
      return {
        ...actual,
        AGENT_MAX_OUTPUT_SIZE: 1024 * 1024,
        AGENT_TIMEOUT: 5_000,
        DATA_DIR: dataDir,
        AGENTS_DIR: agentRoot,
        IDLE_TIMEOUT: 5_000,
        GANTRY_HOME: agentRoot,
        GANTRY_HOME: agentRoot,
        GANTRY_MODEL_GATEWAY_URL: '',
        PERMISSION_APPROVAL_TIMEOUT_MS: 5_000,
        TIMEZONE: 'UTC',
        getEffectiveModelConfig: () => ({ source: 'unset' }),
      };
    });
    vi.doMock('@core/infrastructure/logging/logger.js', () => ({
      logger: {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      },
      redactString: (value: string) => value,
      withLogContext: (_context: unknown, callback: () => unknown) =>
        callback(),
      updateLogContext: vi.fn(),
    }));
    vi.doMock('@core/runtime/agent-spawn-host.js', () => ({
      getHostRuntimeCredentialEnv: async () => ({
        env: { ANTHROPIC_BASE_URL: 'https://broker.example.com/anthropic' },
        credentialProviders: {},
        brokerApplied: true,
        brokerProfile: 'gantry',
      }),
      prepareHostRuntimeContext: () => ({
        groupDir,
        workspaceIpcDir: groupIpcDir,
        runnerDistDir,
      }),
      withControls: (input: unknown) => input,
    }));
    vi.doMock('@core/runtime/agent-spawn-layout.js', () => ({
      ensureWorkspaceIpcLayout: (dir: string) => {
        for (const subdir of [
          'messages',
          'tasks',
          'input',
          'permission-requests',
          'permission-responses',
          'rich-interactions',
          'user-questions',
          'user-answers',
          'memory-requests',
          'memory-responses',
          'browser-requests',
          'browser-responses',
        ]) {
          fs.mkdirSync(path.join(dir, subdir), { recursive: true });
        }
      },
    }));
    vi.doMock('@core/application/agents/prompt-profile-service.js', () => {
      function MockPromptProfileService(this: {
        compileSystemPrompt: () => Promise<string>;
      }) {
        this.compileSystemPrompt = async () => 'compiled host smoke prompt';
      }
      return {
        registerChannelPromptPresentationRenderer: vi.fn(),
        renderChannelPromptPresentationLine: vi.fn(() => undefined),
        PromptProfileService: MockPromptProfileService,
        promptProfileAgentIdForFolder: (folder: string) => `agent:${folder}`,
      };
    });
    vi.doMock('@core/adapters/storage/postgres/runtime-store.js', () => ({
      getConfiguredModelProvidersForApp: vi.fn(async () => new Set<string>()),
      getRuntimeFileArtifactStore: vi.fn(() => ({})),
      getRuntimeStorage: vi.fn(() => ({
        repositories: {
          agents: { getAgent: vi.fn(async () => null) },
          agentConfigs: { getConfigVersion: vi.fn(async () => null) },
        },
      })),
    }));
    vi.doMock('@core/platform/workspace-folder.js', () => ({
      resolveWorkspaceFolderPath: () => groupDir,
    }));

    const { spawnAgent } = await import('@core/runtime/agent-spawn.js');
    const { DirectRunnerSandboxProvider } =
      await import('@core/adapters/sandbox/runner-sandbox-provider.js');
    const onOutput = vi.fn(async () => {});
    const { runPort } = await import('@core/runtime/group-queue-stop.js');
    const commitInput = vi.fn(async () => {});
    const onProcess = vi.fn((proc) => {
      runPort(proc)?.writeContinuationInput({
        workspaceFolder: 'main',
        sequence: 1,
        text: 'current follow-up',
        commandId: 'current',
        commitInput,
      });
    });
    const inputRoot = path.join(groupIpcDir, 'input');
    fs.mkdirSync(inputRoot, { recursive: true });
    // A previous process died before cleanup. This turn must never read its file.
    fs.writeFileSync(
      path.join(inputRoot, 'earlier.json'),
      JSON.stringify({
        type: 'message',
        text: 'earlier follow-up',
        commandId: 'earlier',
      }),
    );

    const result = await spawnAgent(
      {
        jid: 'tg:main',
        name: 'Main',
        folder: 'main',
        trigger: 'Andy',
        added_at: new Date().toISOString(),
      },
      {
        prompt: 'real child smoke prompt',
        workspaceFolder: 'main',
        chatJid: 'tg:main',
        memoryContextBlock: 'host smoke memory context',
      },
      onProcess,
      onOutput,
      {
        timeoutMs: 5_000,
        runnerSandboxProvider: new DirectRunnerSandboxProvider(),
        executionAdapter: {
          id: 'anthropic:claude-agent-sdk',
          async prepare(input) {
            const runnerPath = path.join(
              input.hostRuntime.runnerDistDir,
              '..',
              'adapters',
              'llm',
              'anthropic-claude-agent',
              'runner',
              'index.js',
            );
            return {
              providerId: 'anthropic:claude-agent-sdk',
              runnerPath,
              runnerArgs: [runnerPath],
              runnerInputPatch: {
                modelCredentialEnv: {
                  ...input.modelCredentialProjection.env,
                },
              },
              env: {},
              protectedFilesystemPaths: [],
              runtimeDetails: ['executionProvider=anthropic:claude-agent-sdk'],
              cleanup: () => {},
            };
          },
        },
      },
    );

    expect(result).toEqual({
      status: 'success',
      result: null,
      providerSession: { externalSessionId: 'host-child-session' },
      newSessionId: 'host-child-session',
    });
    expect(onProcess).toHaveBeenCalledTimes(1);
    expect(onOutput).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'success',
        result: 'host child saw: real child smoke prompt',
        newSessionId: 'host-child-session',
      }),
    );

    const childRecord = JSON.parse(fs.readFileSync(recordPath, 'utf-8')) as {
      input: Record<string, unknown>;
      env: Record<string, unknown>;
    };
    expect(childRecord.input).toEqual(
      expect.objectContaining({
        prompt: 'real child smoke prompt',
        // The compiled profile is followed by this run's tool availability.
        compiledSystemPrompt: expect.stringMatching(
          /^compiled host smoke prompt\n\n## Gantry tools in this run\nAvailable: /,
        ),
      }),
    );
    expect(childRecord.env).toEqual(
      expect.objectContaining({
        groupDir,
        ipcDir: groupIpcDir,
        ipcInputDir: expect.any(String),
        authTokenPresent: true,
        brokerBaseUrlPresent: false,
      }),
    );
    // The child leaves its file on disk. The host owns cleanup even after a receipt.
    const turnDir = String(childRecord.env.ipcInputDir);
    expect(path.dirname(turnDir)).toBe(inputRoot);
    expect(childRecord).toMatchObject({
      messages: [{ text: 'current follow-up', commandId: 'current' }],
    });
    expect(fs.existsSync(turnDir)).toBe(false);
    expect(commitInput).toHaveBeenCalledTimes(1);
    expect(onOutput).toHaveBeenCalledTimes(1);
    expect(childRecord.input.modelCredentialEnv).toEqual(
      expect.objectContaining({
        ANTHROPIC_BASE_URL: 'https://broker.example.com/anthropic',
      }),
    );
    expect(childRecord.input.memoryContextBlock).toBe(
      'host smoke memory context',
    );
    expect(fs.existsSync(path.join(groupDir, 'logs'))).toBe(true);
    expect(fs.readdirSync(path.join(groupDir, 'logs')).length).toBeGreaterThan(
      0,
    );
  }, 30_000);
});
