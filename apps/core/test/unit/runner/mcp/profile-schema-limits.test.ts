import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

vi.mock('@core/runner/mcp/context.js', () => ({
  agentId: 'agent:main_agent',
  appId: 'default',
  chatJid: 'tg:test',
  providerAccountId: 'telegram_default',
  workspaceFolder: 'main_agent',
  IPC_AUTH_TOKEN: 'profile-schema-test-token',
  IPC_DIR: '/tmp/gantry-profile-schema-test',
  IPC_RESPONSE_KEY_ID: 'test-response-key',
  MESSAGES_DIR: '/tmp/gantry-profile-schema-test/messages',
  TASKS_DIR: '/tmp/gantry-profile-schema-test/tasks',
  threadId: undefined,
  jobId: undefined,
  permissionLane: 'autonomous',
  jobRunId: undefined,
  jobRunLeaseToken: undefined,
  jobRunLeaseFencingVersion: undefined,
}));

const PROVIDER_MAX_STRING_LENGTH = 1_000_000;

type JsonSchema = Record<string, unknown>;
type ZodShape = Record<string, z.ZodType>;

function collectStringMaxLengthViolations(
  value: unknown,
  path = '$',
): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) =>
      collectStringMaxLengthViolations(entry, `${path}[${index}]`),
    );
  }
  if (!value || typeof value !== 'object') return [];

  const schema = value as JsonSchema;
  const violations =
    schema.type === 'string' &&
    typeof schema.maxLength === 'number' &&
    schema.maxLength > PROVIDER_MAX_STRING_LENGTH
      ? [`${path}.maxLength=${schema.maxLength}`]
      : [];

  for (const [key, child] of Object.entries(schema)) {
    violations.push(
      ...collectStringMaxLengthViolations(child, `${path}.${key}`),
    );
  }
  return violations;
}

async function registeredToolSchemas(): Promise<Map<string, JsonSchema>> {
  const schemas = new Map<string, JsonSchema>();
  const server = {
    tool: (name: string, _description: string, shape: ZodShape) => {
      schemas.set(name, z.toJSONSchema(z.object(shape)) as JsonSchema);
    },
  };
  const [{ registerMessagingTools }, { registerProfileTools }] =
    await Promise.all([
      import('@core/runner/mcp/tools/messaging.js'),
      import('@core/runner/mcp/tools/profile.js'),
    ]);

  registerMessagingTools(server as never);
  registerProfileTools(server as never);
  return schemas;
}

describe('runner MCP tool schema string limits', () => {
  it('caps request_agent_profile_update content for provider tool schemas', async () => {
    const schema = (await registeredToolSchemas()).get(
      'request_agent_profile_update',
    );
    const contentSchema = (schema?.properties as JsonSchema | undefined)
      ?.content as JsonSchema | undefined;

    expect(contentSchema?.maxLength).toBeLessThanOrEqual(
      PROVIDER_MAX_STRING_LENGTH,
    );
  });

  it('keeps every registered profile and messaging string schema within provider limits', async () => {
    const schemas = await registeredToolSchemas();
    const violations = [...schemas].flatMap(([toolName, schema]) =>
      collectStringMaxLengthViolations(schema, toolName),
    );

    expect(violations).toEqual([]);
  });
});
