import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { DeepAgentsLangChainExecutionAdapter } from '@core/adapters/llm/deepagents-langchain/execution-adapter.js';

// Fix: slack-installs-do-not-request-permission
it('reports the missing runner path and recovery for source and npm installs', async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'gantry-runner-recovery-'),
  );
  try {
    const preparation = new DeepAgentsLangChainExecutionAdapter().prepare({
      group: {
        name: 'Test Agent',
        folder: 'test-agent',
        added_at: '2026-06-12T00:00:00.000Z',
      },
      input: {
        prompt: 'hello',
        chatJid: 'test:recovery',
        permissionMode: 'auto',
      },
      groupDir: path.join(root, 'agent'),
      hostRuntime: {
        groupDir: path.join(root, 'agent'),
        workspaceIpcDir: path.join(root, 'ipc'),
        runnerDistDir: path.join(root, 'dist', 'runner'),
      },
      modelCredentialProjection: {
        env: {},
        credentialProviders: {},
        brokerProfile: 'gantry',
        brokerApplied: false,
      },
      browserIpcEnabled: false,
      packageRootFromRunner: () => root,
    });
    await expect(preparation).rejects.toThrow(
      path.join(
        root,
        'dist',
        'adapters',
        'llm',
        'deepagents-langchain',
        'runner',
        'index.js',
      ),
    );
    await expect(preparation).rejects.toThrow(
      /source checkout.*npm run build:core/i,
    );
    await expect(preparation).rejects.toThrow(
      /npm install.*reinstall Gantry from npm/i,
    );
    await expect(preparation).rejects.toThrow(/restart/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
