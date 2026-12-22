import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { McpServerService } from '@core/application/mcp/mcp-server-service.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import { createDefaultRuntimeSettings } from '@core/config/settings/runtime-settings-defaults.js';
import type { RuntimeSettings } from '@core/config/settings/runtime-settings.js';
import type { PostgresIntegrationRuntime } from '../harness/postgres-integration-runtime.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
} from '../harness/postgres-integration-runtime.js';

function settingsWithMcpSources(serverIds: string[]): RuntimeSettings {
  const settings = createDefaultRuntimeSettings();
  settings.agents.main_agent = {
    name: 'Main',
    folder: 'main_agent',
    bindings: {},
    sources: {
      skills: [],
      mcpServers: serverIds.map((id) => ({ id })),
      tools: [],
    },
    capabilities: [],
  };
  return settings;
}

describe.runIf(hasPostgresIntegrationDatabase)(
  'settings with a disabled MCP server',
  () => {
    let runtime: PostgresIntegrationRuntime;

    beforeEach(async () => {
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'mcpdisabled',
      });
      const now = new Date().toISOString();
      await runtime.repositories.apps.saveApp({
        id: 'default' as never,
        slug: 'default',
        name: 'Default',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });
      await runtime.repositories.agents.saveAgent({
        id: 'agent:main_agent' as never,
        appId: 'default' as never,
        name: 'Main',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });
    }, 30_000);

    afterEach(async () => {
      if (runtime) await runtime.cleanup();
    });

    async function attachThenDisableServer() {
      const service = new McpServerService(
        runtime.repositories.mcpServers,
        runtime.repositories.agents,
      );
      const server = await service.connectServer({
        appId: 'default' as never,
        name: 'deepwiki',
        transportConfig: {
          transport: 'http',
          url: 'https://93.184.216.34/mcp',
        },
      });
      await service.bindToAgent({
        appId: 'default' as never,
        agentId: 'agent:main_agent' as never,
        serverId: server.id,
      });
      await service.disableServer({
        appId: 'default' as never,
        serverId: server.id,
        reason: 'not needed now',
      });
      return server;
    }

    function desiredState() {
      return new SettingsDesiredStateService({
        ops: runtime.ops as never,
        repositories: runtime.repositories as never,
      });
    }

    it('starts and saves settings while the employee keeps the disabled server attached as inactive', async () => {
      const server = await attachThenDisableServer();
      const settings = settingsWithMcpSources([String(server.id)]);

      const startup = await desiredState().reconcile(settings);
      expect(startup.invalidReferences).toEqual([]);
      const save = await desiredState().reconcile(settings);
      expect(save.invalidReferences).toEqual([]);

      const bindings = await runtime.repositories.mcpServers.listAgentBindings({
        appId: 'default' as never,
        agentId: 'agent:main_agent' as never,
      });
      expect(
        bindings.map((binding) => [String(binding.serverId), binding.status]),
      ).toEqual([[String(server.id), 'active']]);
      const stored = await runtime.repositories.mcpServers.getServer(server.id);
      expect(stored?.status).toBe('disabled');
      const materialized = await new McpServerService(
        runtime.repositories.mcpServers,
        runtime.repositories.agents,
      ).materializeForAgent({
        appId: 'default' as never,
        agentId: 'agent:main_agent' as never,
        credentialEnv: {},
      });
      expect(materialized).toEqual([]);
    }, 30_000);

    it('still rejects settings that name an MCP server that does not exist', async () => {
      await attachThenDisableServer();
      const result = await desiredState().reconcile(
        settingsWithMcpSources(['mcp:does-not-exist']),
      );
      expect(result.invalidReferences).toEqual([
        'agents.main_agent.sources.mcp_servers contains unavailable MCP server: mcp:does-not-exist',
      ]);
    }, 30_000);
  },
);
