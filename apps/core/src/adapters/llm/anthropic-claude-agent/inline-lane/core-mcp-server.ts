import { isDeepStrictEqual } from 'node:util';
import {
  createSdkMcpServer,
  tool as createSdkTool,
  type McpServerConfig,
  type SdkMcpToolDefinition,
} from '@anthropic-ai/claude-agent-sdk';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z, type ZodRawShape } from 'zod';
import type { ProviderInlineAgentLoopLane } from '../../inline-lane-dispatcher.js';
import {
  INLINE_PROVIDER_INVOCATION_BINDING_KEY,
  type InlineToolActivity,
} from '../../inline-lane-tool-activity.js';

export const CORE_MCP_SERVER_NAME = 'gantry';

// The SDK authorizes and invokes separately. Consume the prepared action
// exactly once, even when identical calls arrive out of order.
export type PreparedCalls = Map<
  string,
  {
    name: string;
    args: unknown;
    execute: () => ReturnType<
      Parameters<ProviderInlineAgentLoopLane>[0]['coreTools']['execute']
    >;
  }
>;
export function createCoreSdkMcpServer(
  input: Parameters<ProviderInlineAgentLoopLane>[0],
  toolActivity: InlineToolActivity,
  preparedCalls: PreparedCalls,
): McpServerConfig {
  return createSdkMcpServer({
    name: CORE_MCP_SERVER_NAME,
    version: '1.0.0',
    tools: input.coreTools.tools.map((definition) => {
      const shape = (
        definition.inputSchema as unknown as { shape?: ZodRawShape }
      ).shape;
      if (!shape) {
        throw new Error(`Core tool ${definition.name} is missing a Zod shape.`);
      }
      return createSdkTool(
        definition.name,
        definition.description,
        {
          ...shape,
          [INLINE_PROVIDER_INVOCATION_BINDING_KEY]: z.string().optional(),
        },
        async (args) => {
          const {
            [INLINE_PROVIDER_INVOCATION_BINDING_KEY]: bindingToken,
            ...toolInput
          } = args as Record<string, unknown>;
          const invocationId =
            typeof bindingToken === 'string'
              ? toolActivity.takeProviderInvocation(bindingToken)
              : undefined;
          if (typeof bindingToken === 'string') {
            const prepared = preparedCalls.get(bindingToken);
            preparedCalls.delete(bindingToken);
            if (
              !invocationId ||
              !prepared ||
              prepared.name !== definition.name ||
              !isDeepStrictEqual(prepared.args, toolInput)
            ) {
              return {
                isError: true,
                content: [
                  {
                    type: 'text',
                    text: 'Tool input changed. Request permission again.',
                  },
                ],
              };
            }
            return toolActivity.run(
              definition.name,
              async () => (await prepared.execute()) as CallToolResult,
              invocationId,
              'gantry',
            );
          }
          return toolActivity.run(
            definition.name,
            async (boundInvocationId) =>
              (await input.coreTools.execute(definition.name, toolInput, {
                signal: input.signal,
                invocationId: boundInvocationId,
              })) as CallToolResult,
            invocationId,
            'gantry',
          );
        },
      ) as SdkMcpToolDefinition<any>;
    }),
    alwaysLoad: true,
  });
}
