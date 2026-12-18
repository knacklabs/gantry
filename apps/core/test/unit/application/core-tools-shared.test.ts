import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { configurePendingInteractionDurability } from '@core/application/interactions/pending-interaction-durability.js';
import { inMemoryPermissionDurability } from '../runtime/askfloor-tap-budget-harness.js';
import { permissionDecisionResult } from '../channels/permission-approval-result-helpers.js';
const sendCoreMessageSpy = vi.hoisted(() => vi.fn());

vi.mock(
  '@core/application/core-tools/send-message.js',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@core/application/core-tools/send-message.js')
      >();
    sendCoreMessageSpy.mockImplementation(actual.sendCoreMessage);
    return { ...actual, sendCoreMessage: sendCoreMessageSpy };
  },
);

import { createCoreToolRegistry } from '@core/runtime/core-tools/registry.js';
import { AppMemoryService } from '@core/memory/app-memory-service.js';
import { sendCoreMessage } from '@core/application/core-tools/send-message.js';
import { createCoreToolSchemas } from '@core/runtime/core-tools/schemas.js';
import {
  evaluateNeutralToolPolicy,
  evaluateNeutralToolPreChecks,
} from '@core/runner/tool-gate-core.js';
import {
  formatMemoryToolResponse,
  formatMemoryWriteResponse,
} from '@core/runner/mcp/formatting.js';

afterEach(() => {
  configurePendingInteractionDurability(null);
  vi.restoreAllMocks();
  sendCoreMessageSpy.mockClear();
});

describe('shared core tool handlers', () => {
  it('uses the same send_message application handler for IPC and direct calls', async () => {
    const sendMessage = vi.fn(async () => undefined);

    await sendCoreMessage({
      deps: { sendMessage } as never,
      context: {
        sourceAgentFolder: 'main_agent',
        targetJid: 'conversation:test',
      },
      message: { text: 'from IPC' },
    });

    await createCoreToolRegistry({
      context: {
        sourceAgentFolder: 'main_agent',
        conversationId: 'conversation:test',
        permissionMode: 'ask',
      },
      sendMessage,
      permissionGate: { routeRefusal: () => undefined },
      requestUserAnswer: vi.fn(),
      evaluateToolPreChecks: evaluateNeutralToolPreChecks,
      evaluateToolPolicy: evaluateNeutralToolPolicy,
      formatMemorySearchResponse: formatMemoryToolResponse,
      formatMemoryWriteResponse,
      schemas: createCoreToolSchemas(z),
    }).execute('send_message', { text: 'direct' });

    expect(sendCoreMessageSpy).toHaveBeenCalledTimes(2);
    expect(
      sendCoreMessageSpy.mock.calls.map(([input]) => input.message.text),
    ).toEqual(['from IPC', 'direct']);
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it('returns model-visible retry metadata for a failing core tool', async () => {
    sendCoreMessageSpy.mockRejectedValueOnce(new Error('Delivery unavailable'));

    const result = await createCoreToolRegistry({
      context: {
        sourceAgentFolder: 'main_agent',
        conversationId: 'conversation:test',
        permissionMode: 'ask',
      },
      sendMessage: vi.fn(),
      permissionGate: { routeRefusal: () => undefined },
      requestUserAnswer: vi.fn(),
      evaluateToolPreChecks: evaluateNeutralToolPreChecks,
      evaluateToolPolicy: evaluateNeutralToolPolicy,
      formatMemorySearchResponse: formatMemoryToolResponse,
      formatMemoryWriteResponse,
      schemas: createCoreToolSchemas(z),
    }).execute('send_message', { text: 'direct' });

    expect(result).toEqual({
      content: [{ type: 'text', text: 'Delivery unavailable' }],
      isError: true,
      error: {
        category: 'transient',
        isRetryable: true,
        message: 'Delivery unavailable',
      },
    });
  });

  it('round-trips approved memory_save and memory_search through the host gate and AppMemoryService', async () => {
    const { repository } = inMemoryPermissionDurability();
    configurePendingInteractionDurability({ repository: repository as never });
    const requestPermissionApproval = vi.fn(async () =>
      permissionDecisionResult({ approved: true, mode: 'allow_once' }),
    );
    const memory = {
      save: vi.fn(async (input) => ({
        id: 'mem-1',
        appId: input.appId,
        agentId: input.agentId,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        kind: input.kind ?? 'fact',
        key: input.key,
        value: input.value,
        confidence: input.confidence ?? 1,
        isPinned: false,
        version: 1,
        source: input.source ?? 'mcp-tool',
        evidenceIds: [],
        createdAt: '2026-07-10T00:00:00.000Z',
        updatedAt: '2026-07-10T00:00:00.000Z',
      })),
      searchReadOnly: vi.fn(async () => [
        {
          item: {
            id: 'mem-1',
            subjectType: 'group',
            subjectId: 'main_agent',
            kind: 'fact',
            key: 'timezone',
            value: 'Asia/Kolkata',
            confidence: 1,
            isPinned: false,
            version: 1,
            source: 'mcp-tool',
            evidenceIds: [],
            createdAt: '2026-07-10T00:00:00.000Z',
            updatedAt: '2026-07-10T00:00:00.000Z',
          },
          score: 1,
          lexicalScore: 1,
          vectorScore: 0,
          reasons: ['key_match'],
        },
      ]),
    };
    vi.spyOn(AppMemoryService, 'getInstance').mockReturnValue(memory as never);
    const registry = createCoreToolRegistry({
      context: {
        appId: 'default',
        agentId: 'agent:main_agent',
        sourceAgentFolder: 'main_agent',
        conversationId: 'conversation:test',
        permissionMode: 'ask',
      },
      sendMessage: vi.fn(),
      permissionGate: { routeRefusal: () => undefined },
      requestUserAnswer: vi.fn(),
      requestPermissionApproval,
      requestId: (prefix) => `${prefix}-1`,
      evaluateToolPreChecks: evaluateNeutralToolPreChecks,
      evaluateToolPolicy: evaluateNeutralToolPolicy,
      formatMemorySearchResponse: formatMemoryToolResponse,
      formatMemoryWriteResponse,
      schemas: createCoreToolSchemas(z),
    });

    const saved = await registry.execute('memory_save', {
      key: 'timezone',
      value: 'Asia/Kolkata',
    });
    const searched = await registry.execute('memory_search', {
      query: 'timezone',
    });

    expect(requestPermissionApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: 'mcp__gantry__memory_save',
        toolInput: { key: '[REDACTED]', value: 'Asia/Kolkata' },
      }),
    );
    expect(memory.save).toHaveBeenCalledOnce();
    expect(memory.save).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'timezone', value: 'Asia/Kolkata' }),
    );
    expect(memory.searchReadOnly).toHaveBeenCalledOnce();
    expect(saved.content.map((part) => part.text).join('\n')).toContain(
      'Memory saved: fact:timezone = Asia/Kolkata',
    );
    expect(searched.content[0]?.text).toContain('1. timezone: Asia/Kolkata');
  });
});
