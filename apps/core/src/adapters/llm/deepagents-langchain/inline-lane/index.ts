import { randomUUID } from 'node:crypto';

import type { BaseMessage } from '@langchain/core/messages';
import {
  tool as createLangChainTool,
  type StructuredToolInterface,
} from '@langchain/core/tools';
import type { BaseStore } from '@langchain/langgraph-checkpoint';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import { createDeepAgent, StateBackend } from 'deepagents';
import type { FileData, FilesystemPermission } from 'deepagents';
import { ProviderStrategy, ToolStrategy } from 'langchain';
import pg from 'pg';
import { logger } from '../../../../infrastructure/logging/logger.js';

import type { NormalizedCacheProvider } from '../../../../shared/model-catalog.js';
import type { OpenRouterProviderRouting } from '../../../../shared/model-catalog-provider-metadata.js';
import type { RunnerOutputFrame } from '../../../../runner/runner-frame.js';
import { buildGantryAgentSystemPrompt } from '../../../../runner/gantry-agent-system-prompt.js';
import {
  DEFAULT_INLINE_AGENT_MAX_TURNS,
  inlineAgentMaxTurnsError,
  type ProviderInlineAgentLoopLane,
} from '../../inline-lane-dispatcher.js';
import {
  createInlineToolActivity,
  type InlineToolActivity,
} from '../../inline-lane-tool-activity.js';
import { ensureDeepAgentsCheckpointSchema } from '../checkpoint-setup.js';
import {
  reconcileDeepAgentSkillFiles,
  resolveDeepAgentSkillProjection,
} from '../skill-projection.js';
import { resolveDeepAgentsPromptCache } from '../prompt-cache.js';
import { createBuiltinToolExclusionMiddleware } from '../runner/builtin-tool-exclusion.js';
import { applyCachePromptControl } from '../runner/cache-control.js';
import { SteeringInbox } from '../../../../runner/steering-inbox.js';
import { createSteeringMiddleware } from '../runner/steering-middleware.js';
import { isAbortError, steeringInput } from '../runner/live-control.js';
import {
  buildRunnerModel,
  type OpenRouterProviderPreferences,
  type ResolvedRunnerModel,
} from '../runner/model-factory.js';
import {
  normalizeDeepAgentStream,
  type LangGraphStreamEvent,
} from '../runner/stream-normalizer.js';
import {
  deepAgentUsageEventIdForTurn,
  isDeepAgentPartialUsage,
} from '../runner/stream-normalizer-partial-usage.js';
import { runnableToolInvocationId } from '../runner/tool-invocation-id.js';
import * as memory from './gantry-memory-middleware.js';
import { createInlineSkillsMiddleware } from './skills.js';
import {
  abortedOutput,
  partialUsageError,
  structuredOutputError,
} from './inline-lane-output.js';
import { connectRemoteMcpTools } from './remote-mcp-startup.js';

const CHECKPOINT_POOL_MAX_CONNECTIONS = 1;
const DENY_ALL_FILESYSTEM: FilesystemPermission[] = [
  { operations: ['read', 'write'], paths: ['/**'], mode: 'deny' },
];
const READONLY_SKILLS_FILESYSTEM: FilesystemPermission[] = [
  { operations: ['read'], paths: ['/skills', '/skills/**'] },
  ...DENY_ALL_FILESYSTEM,
];

interface InlineDeepAgentGraph {
  streamEvents(
    input: { messages: BaseMessage[]; files?: Record<string, FileData | null> },
    options: {
      version: 'v2';
      signal: AbortSignal;
      configurable: { thread_id: string };
      recursionLimit: number;
    },
  ): AsyncIterable<LangGraphStreamEvent>;
}

export function createDeepAgentsInlineAgentLoopLane(input: {
  databaseUrl: string | null;
  schema: string;
}): ProviderInlineAgentLoopLane {
  return async (laneInput) => {
    if (!laneInput.resolvedModel.ok) {
      return {
        status: 'error',
        result: null,
        error: laneInput.resolvedModel.message,
      };
    }
    if (laneInput.signal.aborted) return abortedOutput();
    const maxTurns = laneInput.maxTurns ?? DEFAULT_INLINE_AGENT_MAX_TURNS;
    const toolsDisabled = laneInput.input.disableTools === true;
    const skillProjection = await resolveDeepAgentSkillProjection({
      selectedSkillIds: laneInput.input.attachedSkillSourceIds,
      skillRepository: laneInput.skillRepository,
      skillArtifactStore: laneInput.skillArtifactStore,
      skillContext: laneInput.skillContext,
      accessSnapshot: laneInput.accessSnapshot,
    });
    const hasProjectedSkills = Boolean(skillProjection);
    const backend = (config: { state: unknown; store?: BaseStore }) =>
      new StateBackend(config);
    const sessionId = laneInput.input.sessionId ?? randomUUID();
    const runNonce = randomUUID();
    const promptCache = resolveDeepAgentsPromptCache({
      modelEntry: laneInput.resolvedModel.value.modelEntry,
      conversationId: laneInput.input.chatJid,
      threadId: laneInput.input.threadId,
      accessFingerprint: laneInput.input.providerSessionAccessFingerprint,
    });
    const stop = new AbortController();
    const inbox = new SteeringInbox();
    const interactive =
      !laneInput.input.isScheduledJob && !laneInput.input.parentTaskId;
    const commits = new Map<string, () => Promise<void>>();
    const unsubscribe = laneInput.controlPort.subscribe({
      onContinuation(continuation) {
        if (
          laneInput.input.isScheduledJob ||
          (!interactive && continuation.commandId)
        )
          return;
        const item = steeringInput(continuation);
        if (inbox.accept(item) === 'buffered' && continuation.commitInput) {
          commits.set(item.commandId, continuation.commitInput);
        }
      },
      onClose({ reason }) {
        inbox.close(reason);
        stop.abort();
      },
    });
    const signal = AbortSignal.any([laneInput.signal, stop.signal]);
    const toolActivity = createInlineToolActivity(laneInput);
    let currentMemoryQuery = '';
    const memoryMiddleware = memory.createGantryScopedMemoryMiddleware({
      currentQuery: () => currentMemoryQuery,
      searchMemory: (query) =>
        memory.searchGantryScopedMemory(laneInput, query, signal),
    });
    let saver: PostgresSaver | undefined;
    let remoteMcp:
      | Awaited<ReturnType<typeof connectRemoteMcpTools>>
      | undefined;
    let lastTerminal: RunnerOutputFrame | undefined;
    try {
      if (!laneInput.input.isScheduledJob) {
        saver = await openCheckpointer({
          databaseUrl: input.databaseUrl,
          schema: input.schema,
          resumeSessionId: laneInput.input.sessionId,
        });
        await laneInput.emitOutput({
          status: 'success',
          result: null,
          newSessionId: sessionId,
          sessionInit: true,
        });
      }

      const model = await buildInlineModel(
        laneInput,
        sessionId,
        promptCache.promptCacheKey,
      );
      if (signal.aborted) return abortedOutput(sessionId);
      remoteMcp = toolsDisabled
        ? { tools: [], close: () => Promise.resolve() }
        : await connectRemoteMcpTools(laneInput.mcpServers, {
            authorizeThirdPartyMcpTool:
              laneInput.coreTools.authorizeThirdPartyMcpTool,
            recordThirdPartyMcpToolActivity:
              laneInput.coreTools.recordThirdPartyMcpToolActivity,
            egressDenylist: laneInput.egressDenylist,
            lookupHostname: laneInput.mcpHostnameLookup,
            signal,
            toolActivity,
          });
      const tools = [
        ...buildCoreLangChainTools(laneInput, toolActivity),
        ...remoteMcp.tools,
      ];
      const skillFiles = reconcileDeepAgentSkillFiles({
        currentFiles: skillProjection?.files,
        checkpointTuple:
          saver && laneInput.input.sessionId
            ? await saver.getTuple({
                configurable: { thread_id: laneInput.input.sessionId },
              })
            : undefined,
      });
      const graph = createDeepAgent({
        model: model.model,
        ...(laneInput.input.responseSchema
          ? {
              responseFormat: responseFormatForSchema(
                laneInput.input.responseSchema,
                model.model,
              ),
            }
          : {}),
        backend,
        ...(saver ? { checkpointer: saver } : {}),
        permissions: hasProjectedSkills
          ? READONLY_SKILLS_FILESYSTEM
          : DENY_ALL_FILESYSTEM,
        subagents: [],
        tools: toolsDisabled
          ? []
          : (tools as StructuredToolInterface[] as never),
        middleware: [
          memoryMiddleware,
          ...(interactive ? [createSteeringMiddleware(inbox)] : []),
          ...(skillProjection
            ? [
                createInlineSkillsMiddleware({
                  backend,
                  sources: skillProjection.sources,
                }),
              ]
            : []),
          createBuiltinToolExclusionMiddleware({
            exposeSkillReadTools: hasProjectedSkills && !toolsDisabled,
          }),
        ] as never,
        systemPrompt: inlineSystemPrompt(laneInput),
      }) as unknown as InlineDeepAgentGraph;

      let firstTurn = true;
      let turnNumber = 0;
      let emitChain = Promise.resolve();
      let prompt = laneInput.input.prompt;
      for (;;) {
        if (!prompt) break;
        currentMemoryQuery = prompt;
        const messages = applyCachePromptControl(
          memory.buildInlineTurnMessages(
            prompt,
            firstTurn ? laneInput.input.memoryContextBlock : undefined,
          ),
          promptCache.cacheMode,
        );
        firstTurn = false;

        let normalized: Awaited<ReturnType<typeof normalizeDeepAgentStream>>;
        let structuredResponse: unknown;
        try {
          signal.throwIfAborted();
          normalized = await normalizeDeepAgentStream({
            events: captureStructuredResponse(
              graph.streamEvents(
                {
                  messages,
                  ...(skillFiles ? { files: skillFiles } : {}),
                },
                {
                  version: 'v2',
                  signal,
                  configurable: { thread_id: sessionId },
                  // Claude max_turns counts SDK turns; this bounds LangGraph steps.
                  recursionLimit: maxTurns,
                },
              ),
              (value) => {
                structuredResponse = value;
              },
            ),
            newSessionId: sessionId,
            usageEventId: deepAgentUsageEventIdForTurn(
              sessionId,
              ++turnNumber,
              runNonce,
            ),
            modelId: model.modelId,
            provider: laneInput.resolvedModel.value.modelEntry.modelRoute.id,
            modelRoute: laneInput.resolvedModel.value.modelEntry.modelRoute.id,
            modelProfile: readModelProfile(model.model),
            cacheProvider: cacheProvider(model),
            shouldEmitToolOutcome: (invocationId) =>
              !toolActivity.hasTerminal(invocationId),
            runtimeEventContext: {
              appId: laneInput.input.appId,
              agentId: laneInput.input.agentId,
              runId: laneInput.input.runId,
              jobId: laneInput.input.jobId,
              conversationId: laneInput.input.chatJid,
              threadId: laneInput.input.threadId,
              actor: 'deepagents',
              parentTaskId: laneInput.input.parentTaskId,
            },
            onModelStart: async () => {
              if (signal.aborted) return;
              const ids = inbox.confirmStep();
              if (!ids.length) return;
              await emitChain;
              for (const id of ids) {
                await commits.get(id)?.();
                commits.delete(id);
              }
              const deliveredCommandIds = ids.filter(Boolean);
              if (deliveredCommandIds.length) {
                await laneInput.emitOutput({
                  status: 'success',
                  result: null,
                  deliveredCommandIds,
                });
              }
            },
            emit: (output) => {
              if (laneInput.input.responseSchema && !output.runtimeEventOnly) {
                return;
              }
              emitChain = emitChain.then(() => laneInput.emitOutput(output));
            },
          });
          await emitChain;
        } catch (error) {
          const cause = isDeepAgentPartialUsage(error) ? error.cause : error;
          if (signal.aborted && isAbortError(cause)) break;
          // Recognised failures keep their named terminal shape AND the
          // partial usage the wrapper accumulated (review P2 on T1).
          const partialUsage = isDeepAgentPartialUsage(error)
            ? {
                usage: error.usage,
                usageEventId: error.usageEventId,
                contextUsage: error.contextUsage,
              }
            : {};
          if (isGraphRecursionLimitError(cause)) {
            await emitChain;
            const terminal = {
              ...inlineAgentMaxTurnsError(maxTurns, sessionId),
              ...partialUsage,
            };
            await laneInput.emitOutput(terminal);
            return terminal;
          }
          if (
            laneInput.input.responseSchema &&
            isStructuredOutputError(cause)
          ) {
            await emitChain;
            const terminal = {
              ...structuredOutputError(cause, sessionId),
              ...partialUsage,
            };
            await laneInput.emitOutput(terminal);
            return terminal;
          }
          if (isDeepAgentPartialUsage(error)) {
            await emitChain;
            const terminal = partialUsageError(error, sessionId);
            await laneInput.emitOutput(terminal);
            return terminal;
          }
          throw error;
        }
        if (signal.aborted) break;

        let terminalResult = normalized.terminalResult;
        if (laneInput.input.responseSchema) {
          try {
            terminalResult =
              structuredResponse === undefined
                ? null
                : JSON.stringify(structuredResponse);
          } catch (error) {
            const terminal = structuredOutputError(error, sessionId);
            await laneInput.emitOutput(terminal);
            return terminal;
          }
          if (terminalResult === null) {
            const terminal = structuredOutputError(undefined, sessionId);
            await laneInput.emitOutput(terminal);
            return terminal;
          }
        }

        let fallback = inbox.takeForNextTurn();
        lastTerminal = {
          status: 'success',
          result: terminalResult,
          newSessionId: sessionId,
          ...(fallback
            ? {
                continuedByFollowup: true,
                followupReplyTarget: fallback.followupReplyTarget,
              }
            : {}),
          usage: normalized.terminalUsage,
          usageEventId: normalized.usageEventId,
          contextUsage: normalized.terminalContextUsage,
        };
        await laneInput.emitOutput(lastTerminal);
        if (signal.aborted) break;
        // Inline delivery can yield to a continuation while the terminal frame is sent.
        if (!fallback) {
          fallback = inbox.takeForNextTurn();
          if (!fallback) break;
          await laneInput.emitOutput({
            status: 'success',
            result: null,
            newSessionId: sessionId,
            continuedByFollowup: true,
            followupReplyTarget: fallback.followupReplyTarget,
          });
        }
        prompt = fallback.items.map((item) => item.renderedText).join('\n');
      }

      if (laneInput.signal.aborted) return abortedOutput(sessionId);
      return (
        lastTerminal ?? {
          status: 'success',
          result: null,
          newSessionId: sessionId,
        }
      );
    } finally {
      if (!stop.signal.aborted) inbox.close('end');
      unsubscribe();
      toolActivity.close();
      await remoteMcp?.close().catch(() => undefined);
      await saver?.end().catch(() => undefined);
    }
  };
}

async function openCheckpointer(input: {
  databaseUrl: string | null;
  schema: string;
  resumeSessionId?: string;
}): Promise<PostgresSaver> {
  const databaseUrl = input.databaseUrl?.trim();
  const schema = input.schema.trim();
  if (!databaseUrl || !schema) {
    throw new Error(
      'DeepAgents inline lane requires Postgres checkpointer configuration.',
    );
  }
  await ensureDeepAgentsCheckpointSchema({ databaseUrl, schema });
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: CHECKPOINT_POOL_MAX_CONNECTIONS,
  });
  pool.on('error', (err) => {
    logger.warn({ err }, 'DeepAgents checkpoint pool connection lost');
  });
  pool.on('connect', (client) => {
    client.on('error', (err) => {
      logger.warn({ err }, 'DeepAgents checkpoint client connection lost');
    });
  });
  const saver = new PostgresSaver(pool, undefined, { schema });
  if (input.resumeSessionId) {
    try {
      const tuple = await saver.getTuple({
        configurable: { thread_id: input.resumeSessionId },
      });
      if (!tuple) {
        throw new Error(
          `No DeepAgents session found with session ID: ${input.resumeSessionId}`,
        );
      }
    } catch (error) {
      await saver.end().catch(() => undefined);
      throw error;
    }
  }
  return saver;
}

async function buildInlineModel(
  input: Parameters<ProviderInlineAgentLoopLane>[0],
  sessionId: string,
  promptCacheKey?: string,
): Promise<ResolvedRunnerModel> {
  if (!input.resolvedModel.ok) throw new Error(input.resolvedModel.message);
  const baseUrl = input.modelCredentialEnv.OPENAI_BASE_URL?.trim();
  const token = input.modelCredentialEnv.OPENAI_API_KEY?.trim();
  if (!baseUrl || !token) {
    throw new Error(
      'DeepAgents inline lane is missing loopback gateway model credentials.',
    );
  }
  const openRouterProviderRouting = toOpenRouterProviderPreferences(
    input.resolvedModel.value.modelEntry.providerRouting?.openrouter,
  );
  return buildRunnerModel({
    provider: input.resolvedModel.value.modelEntry.modelRoute.id,
    modelId: input.resolvedModel.value.runnerModel,
    gatewayBaseUrl: baseUrl,
    gatewayToken: token,
    sessionId,
    ...(promptCacheKey ? { promptCacheKey } : {}),
    effort: input.effort,
    configuredThinking: input.configuredThinking,
    maxOutputTokens: input.maxOutputTokens,
    ...(openRouterProviderRouting ? { openRouterProviderRouting } : {}),
    ...(input.resolvedModel.value.modelEntry.contextWindowTokens
      ? {
          maxInputTokens:
            input.resolvedModel.value.modelEntry.contextWindowTokens,
        }
      : {}),
  });
}
function toOpenRouterProviderPreferences(
  routing: OpenRouterProviderRouting | undefined,
): OpenRouterProviderPreferences | undefined {
  if (!routing) return undefined;
  return {
    ...(routing.only ? { only: [...routing.only] } : {}),
    ...(routing.ignore ? { ignore: [...routing.ignore] } : {}),
    ...(routing.order ? { order: [...routing.order] } : {}),
    ...(routing.allowFallbacks !== undefined
      ? { allow_fallbacks: routing.allowFallbacks }
      : {}),
    ...(routing.requireParameters !== undefined
      ? { require_parameters: routing.requireParameters }
      : {}),
    ...(routing.dataCollection !== undefined
      ? { data_collection: routing.dataCollection }
      : {}),
    ...(routing.zdr !== undefined ? { zdr: routing.zdr } : {}),
    ...(routing.enforceDistillableText !== undefined
      ? { enforce_distillable_text: routing.enforceDistillableText }
      : {}),
    ...(routing.quantizations
      ? { quantizations: [...routing.quantizations] }
      : {}),
    ...(routing.sort ? { sort: routing.sort } : {}),
  };
}

function buildCoreLangChainTools(
  input: Parameters<ProviderInlineAgentLoopLane>[0],
  toolActivity: InlineToolActivity,
): StructuredToolInterface[] {
  return input.coreTools.tools.map((definition) =>
    createLangChainTool(
      (args, config) => {
        const invocationId = runnableToolInvocationId(config);
        return toolActivity.run(
          definition.name,
          (activityId) =>
            input.coreTools.execute(definition.name, args, {
              signal: config?.signal ?? input.signal,
              invocationId: invocationId ?? activityId,
            }),
          invocationId,
          'gantry',
        );
      },
      {
        name: definition.name,
        description: definition.description,
        schema: definition.inputSchema as never,
      },
    ),
  );
}

function inlineSystemPrompt(
  input: Parameters<ProviderInlineAgentLoopLane>[0],
): string {
  return buildGantryAgentSystemPrompt({
    runtimeProjection: 'wrapped-tool-projection',
    assistantName: input.input.assistantName,
    persona: input.input.persona,
    compiledSystemPrompt: input.input.compiledSystemPrompt,
    hasMemoryContext: true,
    selectedToolRules: input.input.toolPolicyRules,
    workspaceFolder: input.input.workspaceFolder,
    conversationId: input.input.chatJid,
    threadId: input.input.threadId,
    isScheduledJob: input.input.isScheduledJob,
    currentDateTimeIso: new Date().toISOString(),
  }).prompt;
}

function readModelProfile(model: unknown): {
  maxInputTokens?: number;
  maxOutputTokens?: number;
} {
  try {
    const profile = (
      model as {
        profile?: { maxInputTokens?: number; maxOutputTokens?: number };
      }
    ).profile;
    return profile && typeof profile === 'object' ? profile : {};
  } catch {
    return {};
  }
}

function cacheProvider(model: ResolvedRunnerModel): NormalizedCacheProvider {
  return model.endpointFamily === 'openrouter'
    ? 'openrouter-provider'
    : 'openai';
}

function isGraphRecursionLimitError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const value = error as { name?: unknown; lc_error_code?: unknown };
  return (
    value.name === 'GraphRecursionError' ||
    value.lc_error_code === 'GRAPH_RECURSION_LIMIT'
  );
}

async function* captureStructuredResponse(
  events: AsyncIterable<LangGraphStreamEvent>,
  capture: (value: unknown) => void,
): AsyncIterable<LangGraphStreamEvent> {
  for await (const event of events) {
    const output = event.data?.output;
    if (
      output &&
      typeof output === 'object' &&
      'structuredResponse' in output &&
      output.structuredResponse !== undefined
    ) {
      capture(output.structuredResponse);
    }
    yield event;
  }
}

function isStructuredOutputError(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 3; depth += 1) {
    if (!current || typeof current !== 'object') return false;
    const value = current as {
      name?: unknown;
      message?: unknown;
      errors?: unknown;
      toolNames?: unknown;
      cause?: unknown;
    };
    if (
      [
        'StructuredOutputParsingError',
        'MultipleStructuredOutputsError',
      ].includes(String(value.name)) ||
      Array.isArray(value.errors) ||
      Array.isArray(value.toolNames) ||
      String(value.message).toLowerCase().includes('structured output')
    ) {
      return true;
    }
    current = value.cause;
  }
  return false;
}

function responseFormatForSchema(
  schema: Record<string, unknown>,
  { profile: { structuredOutput } }: ResolvedRunnerModel['model'],
) {
  const name = 'gantry_structured_output';
  const normalized = { ...schema, name, title: name };
  if (structuredOutput === true) return ProviderStrategy.fromSchema(normalized);
  return ToolStrategy.fromSchema(normalized);
}
