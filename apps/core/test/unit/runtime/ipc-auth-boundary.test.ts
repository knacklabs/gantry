import { createHash, randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DATA_DIR } from '@core/config/index.js';
import {
  IPC_REQUEST_MAX_AGE_MS,
  signIpcRequestPayload,
} from '@core/infrastructure/ipc/request-signing.js';
import {
  computeAttachmentIpcAuthToken,
  computeBrowserIpcAuthToken,
  computeIpcAuthToken,
  computeMemoryIpcAuthToken,
  createIpcAuthEnvelope,
  getIpcResponseSigningPrivateKey,
  revokeIpcResponseSigningKey,
} from '@core/runtime/ipc-auth.js';
import { createAttachmentOpenProof } from '@core/shared/attachment-open-auth-proof.js';
import {
  signIpcResponsePayload,
  verifyIpcResponsePayload,
} from '@core/infrastructure/ipc/response-signing.js';
import {
  stopIpcWatcher,
  validateIpcAuthRequest,
  validatePermissionIpcJobExecutionTarget,
  validateUserQuestionIpcJobExecutionTarget,
} from '@core/runtime/ipc.js';
import {
  parseBrowserIpcRequest,
  parseIpcMessage,
  parseMemoryIpcRequest,
  parsePermissionIpcRequest,
  parseRichInteractionIpcRequest,
  parseUserQuestionIpcRequest,
} from '@core/runtime/ipc-parsing.js';
import { parseTaskIpcData } from '@core/runtime/ipc-task-parsing.js';
import { clearConsumedIpcRequestIds } from '@core/runtime/ipc-auth-validation.js';
import { sanitizeIpcToolInput } from '@core/runtime/ipc-tool-input-sanitization.js';
import { evaluatePermissionDeterministicRails } from '@core/domain/permission-deterministic-rails.js';
import { computePermissionEffectHash } from '@core/domain/permission-effect-key.js';
import {
  coordinatePermissionDecision,
  registerPermissionRunRestriction,
  unregisterPermissionRunRestriction,
} from '@core/runtime/permission-decision-coordinator.js';
import { INVOCATION_REUSED_REASON } from '@core/runtime/permission-invocation-id.js';
import type { PermissionApprovalRequest } from '@core/domain/types.js';
import { PERMISSION_CLASSIFIER_MAX_STRING_LENGTH } from '@core/runtime/permission-classifier-prompt.js';
import {
  appendOwnedFileArtifactDegradeText,
  resolveOwnedFileArtifactMessage,
} from '@core/runtime/ipc-message-files.js';

const TEST_RESPONSE_KEY_ID = 'test-response-key';
const REPLAY_MARKER_SWEEP_GRACE_MS = IPC_REQUEST_MAX_AGE_MS * 2;

function replayMarkerPath(replayKey: string): string {
  return path.join(
    DATA_DIR,
    'ipc-replay',
    `${createHash('sha256').update(replayKey).digest('hex')}.json`,
  );
}

function signedPayload(
  payload: Record<string, unknown>,
  sourceAgentFolder = 'team',
  threadId?: string,
): Record<string, unknown> {
  const context =
    payload.context &&
    typeof payload.context === 'object' &&
    !Array.isArray(payload.context)
      ? (payload.context as Record<string, unknown>)
      : {};
  const signingKey = computeIpcAuthToken(sourceAgentFolder, threadId, {
    appId:
      typeof context.appId === 'string'
        ? context.appId
        : typeof payload.appId === 'string'
          ? payload.appId
          : undefined,
    agentId:
      typeof context.agentId === 'string'
        ? context.agentId
        : typeof payload.agentId === 'string'
          ? payload.agentId
          : undefined,
  });
  return {
    ...payload,
    signature: signIpcRequestPayload(signingKey, payload),
  };
}

function signedBrowserPayload(
  payload: Record<string, unknown>,
  sourceAgentFolder = 'team',
  chatJid = 'tg:team',
  threadId?: string,
): Record<string, unknown> {
  const signingKey = computeBrowserIpcAuthToken(
    sourceAgentFolder,
    chatJid,
    threadId,
  );
  return {
    ...payload,
    signature: signIpcRequestPayload(signingKey, payload),
  };
}

function signedMemoryPayload(
  payload: Record<string, unknown>,
  sourceAgentFolder = 'team',
  input: {
    appId?: string;
    agentId?: string;
    chatJid?: string;
    personId?: string;
    defaultScope?: 'user' | 'group';
    threadId?: string;
    allowedActions?: readonly string[];
  } = {},
): Record<string, unknown> {
  const signingKey = computeMemoryIpcAuthToken(sourceAgentFolder, {
    appId: input.appId || 'default',
    agentId: input.agentId || 'agent:team',
    ...input,
  });
  return {
    ...payload,
    signature: signIpcRequestPayload(signingKey, payload),
  };
}

describe('validateIpcAuthRequest', () => {
  afterEach(() => {
    clearConsumedIpcRequestIds({ durable: 'consumed' });
    stopIpcWatcher();
  });

  it('accepts signed rich interaction IPC with required fallback text', () => {
    const payload = {
      requestId: 'rich-1',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      targetJid: 'tg:team',
      context: { threadId: 'thread-1', appId: 'app-1', agentId: 'agent-1' },
      interaction: {
        id: 'brief',
        title: 'Brief',
        fallbackText: 'Status: ready',
        rich: {
          kind: 'status',
          payload: { state: 'ready' },
        },
      },
    };

    expect(
      parseRichInteractionIpcRequest(
        signedPayload(payload, 'team', 'thread-1'),
        'team',
      ),
    ).toMatchObject({
      requestId: 'rich-1',
      appId: 'app-1',
      agentId: 'agent-1',
      targetJid: 'tg:team',
      threadId: 'thread-1',
      descriptor: {
        rich: {
          kind: 'status',
          fallbackText: 'Status: ready',
          payload: { state: 'ready' },
        },
      },
    });
  });

  it('rejects unsigned or malformed rich interaction IPC', () => {
    const payload = {
      requestId: 'rich-bad',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      interaction: {
        id: 'brief',
        title: 'Brief',
        rich: {
          kind: 'unknown',
          payload: {},
        },
      },
    };

    expect(() => parseRichInteractionIpcRequest(payload, 'team')).toThrow(
      /signature/i,
    );
    expect(() =>
      parseRichInteractionIpcRequest(signedPayload(payload), 'team'),
    ).toThrow('Invalid rich interaction kind');
  });

  it('accepts a signed fresh request and returns the trusted thread binding', () => {
    const payload = {
      requestId: 'perm-1',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      context: { threadId: 'thread-1' },
      threadId: 'thread-1',
    };

    const result = validateIpcAuthRequest(
      signedPayload(payload, 'team', 'thread-1'),
      'team',
      'permission IPC',
    );

    expect(result).toEqual({
      authThreadId: 'thread-1',
      payloadThreadId: 'thread-1',
    });
  });

  it('keeps authenticated thread context when scheduler payload uses executionContext thread routing', () => {
    const payload = {
      requestId: 'perm-clear-thread',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      type: 'scheduler_update_job',
      jobId: 'job-1',
      context: { threadId: 'thread-1', responseKeyId: TEST_RESPONSE_KEY_ID },
      executionContext: {
        conversationJid: 'tg:team',
        threadId: null,
        workspaceKey: 'team',
      },
    };

    const result = validateIpcAuthRequest(
      signedPayload(payload, 'team', 'thread-1'),
      'team',
      'permission IPC',
    );

    expect(result).toEqual({
      authThreadId: 'thread-1',
      responseKeyId: TEST_RESPONSE_KEY_ID,
    });
    expect(
      parseTaskIpcData(
        signedPayload(
          {
            ...payload,
            requestId: 'task-clear-thread',
            modelAlias: null,
          },
          'team',
          'thread-1',
        ),
        'team',
      ),
    ).toMatchObject({
      type: 'scheduler_update_job',
      jobId: 'job-1',
      authThreadId: 'thread-1',
      executionContext: {
        conversationJid: 'tg:team',
        threadId: null,
        workspaceKey: 'team',
      },
      modelAlias: null,
    });
  });

  it('parses signed scheduler source provenance and rejects field tampering', () => {
    const payload = {
      requestId: 'scheduler-source-provenance',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      type: 'scheduler_update_job',
      jobId: 'job-target',
      context: {
        responseKeyId: TEST_RESPONSE_KEY_ID,
        sourceJobId: 'job-source',
        sourceRunId: 'run-source',
        sourceRunKind: 'scheduled',
      },
    };
    const signed = signedPayload(payload);

    expect(parseTaskIpcData(signed, 'team')).toMatchObject({
      sourceJobId: 'job-source',
      sourceRunId: 'run-source',
      sourceRunKind: 'scheduled',
    });
    clearConsumedIpcRequestIds({ durable: 'consumed' });
    expect(() =>
      parseTaskIpcData(
        {
          ...signed,
          context: {
            ...payload.context,
            sourceRunKind: 'interactive',
          },
        },
        'team',
      ),
    ).toThrow('Invalid IPC task signature');
  });

  it('preserves scheduler notification route provider account scope', () => {
    const payload = signedPayload(
      {
        requestId: 'task-notification-provider-account',
        nonce: randomUUID(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        type: 'scheduler_upsert_job',
        context: { threadId: 'thread-1', responseKeyId: TEST_RESPONSE_KEY_ID },
        name: 'Job',
        prompt: 'Run it',
        scheduleType: 'interval',
        scheduleValue: '60000',
        notificationRoutes: [
          {
            conversationJid: 'tg:team',
            threadId: 'thread-1',
            providerAccountId: 'provider-account:telegram:main',
            label: 'primary',
          },
        ],
      },
      'team',
      'thread-1',
    );

    expect(parseTaskIpcData(payload, 'team')).toMatchObject({
      type: 'scheduler_upsert_job',
      notificationRoutes: [
        {
          conversationJid: 'tg:team',
          threadId: 'thread-1',
          providerAccountId: 'provider-account:telegram:main',
          label: 'primary',
        },
      ],
    });
  });

  it('rejects non-canonical scheduler job routing fields at task parsing boundary', () => {
    const basePayload = {
      requestId: 'task-non-canonical-job-fields',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      type: 'scheduler_upsert_job',
      context: { threadId: 'thread-1', responseKeyId: TEST_RESPONSE_KEY_ID },
      name: 'Job',
      prompt: 'Run it',
      scheduleType: 'interval',
      scheduleValue: '60000',
      executionContext: {
        conversationJid: 'tg:team',
        threadId: 'thread-1',
        workspaceKey: 'team',
      },
      notificationRoutes: [
        {
          conversationJid: 'tg:team',
          threadId: 'thread-1',
          label: 'primary',
        },
      ],
    };

    const assertRejected = (extra: Record<string, unknown>) => {
      const requestId = `task-non-canonical-job-fields-${Math.random().toString(36).slice(2)}`;
      expect(() =>
        parseTaskIpcData(
          signedPayload(
            {
              ...basePayload,
              requestId,
              nonce: randomUUID(),
              ...extra,
            },
            'team',
            'thread-1',
          ),
          'team',
        ),
      ).toThrow(
        /Unsupported (scheduler job fields|scheduler job field|IPC task fields|IPC task field)/,
      );
    };

    assertRejected({ linked_sessions: ['tg:team'] });
    assertRejected({ linkedSessions: ['tg:team'] });
    assertRejected({ deliver_to: ['tg:team'] });
    assertRejected({ deliverTo: ['tg:team'] });
    assertRejected({ notificationTarget: { linkedSessions: ['tg:team'] } });
    assertRejected({ thread_id: 'thread-1' });
    assertRejected({ threadId: 'thread-1' });
    assertRejected({ session_id: 'session-1' });
    assertRejected({ sessionId: 'session-1' });
    assertRejected({ required_mcp_servers: ['mcp:legacy'] });
    assertRejected({
      capability_requirements: [
        { capabilityId: 'acme.records.append', reason: 'required' },
      ],
    });
  });

  it('rejects scheduler job allowedTools because jobs inherit agent capabilities', () => {
    const createPayload = signedPayload({
      requestId: 'task-allowed-tools-create',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      type: 'scheduler_upsert_job',
      context: { responseKeyId: TEST_RESPONSE_KEY_ID },
      name: 'Job',
      prompt: 'Run',
      scheduleType: 'interval',
      scheduleValue: '60000',
      allowedTools: ['Read'],
    });
    const replacePayload = signedPayload({
      requestId: 'task-allowed-tools-replace',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      type: 'scheduler_update_job',
      context: { responseKeyId: TEST_RESPONSE_KEY_ID },
      jobId: 'job-1',
      allowedTools: ['Read', 'mcp__browser' + '_' + 'backend' + '__*'],
    });

    expect(() => parseTaskIpcData(createPayload, 'team')).toThrow(
      /Unsupported scheduler job fields: allowedTools/,
    );
    expect(() => parseTaskIpcData(replacePayload, 'team')).toThrow(
      /Unsupported scheduler job fields: allowedTools/,
    );
  });

  it('preserves scheduler required MCP server assertions at the IPC boundary', () => {
    const payload = signedPayload({
      requestId: 'task-required-mcp-servers',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      type: 'scheduler_upsert_job',
      context: { responseKeyId: TEST_RESPONSE_KEY_ID },
      name: 'Job',
      prompt: 'Run',
      scheduleType: 'interval',
      scheduleValue: '60000',
      accessRequirements: [
        { target: { kind: 'tool_rule', rule: 'Browser' } },
        { target: { kind: 'mcp_server', server: 'mcp:company-crm' } },
      ],
    });

    expect(parseTaskIpcData(payload, 'team')).toMatchObject({
      type: 'scheduler_upsert_job',
      accessRequirements: [
        { target: { kind: 'tool_rule', rule: 'Browser' } },
        { target: { kind: 'mcp_server', server: 'mcp:company-crm' } },
      ],
    });
  });

  it('preserves scheduler capability requirements at the IPC boundary', () => {
    const payload = signedPayload({
      requestId: 'task-capability-requirements',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      type: 'scheduler_upsert_job',
      context: { responseKeyId: TEST_RESPONSE_KEY_ID },
      name: 'Job',
      prompt: 'Run',
      scheduleType: 'interval',
      scheduleValue: '60000',
      accessRequirements: [
        {
          target: {
            kind: 'capability',
            capabilityId: 'acme.records.append',
            implementation: {
              kind: 'local_cli',
              name: 'Sheets CLI',
              executablePath: '/usr/local/bin/sheet-write',
              executableVersion: 'v0.9.0',
              executableHash: 'sha256:abc123',
              commandTemplate: '/usr/local/bin/sheet-write append *',
              protectedPaths: ['/tmp'],
              networkHosts: ['sheets.example.test'],
            },
          },
          reason: 'Need spreadsheet',
        },
      ],
    });

    expect(parseTaskIpcData(payload, 'team')).toMatchObject({
      type: 'scheduler_upsert_job',
      accessRequirements: [
        {
          target: {
            kind: 'capability',
            capabilityId: 'acme.records.append',
            implementation: {
              kind: 'local_cli',
              name: 'Sheets CLI',
              executablePath: '/usr/local/bin/sheet-write',
              executableVersion: 'v0.9.0',
              executableHash: 'sha256:abc123',
              commandTemplate: '/usr/local/bin/sheet-write append *',
              protectedPaths: ['/tmp'],
              networkHosts: ['sheets.example.test'],
            },
          },
          reason: 'Need spreadsheet',
        },
      ],
    });
  });

  it('rejects malformed scheduler accessRequirements at the IPC boundary', () => {
    const basePayload = {
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      type: 'scheduler_upsert_job',
      context: { responseKeyId: TEST_RESPONSE_KEY_ID },
      name: 'Job',
      prompt: 'Run',
      scheduleType: 'interval',
      scheduleValue: '60000',
    };

    expect(() =>
      parseTaskIpcData(
        signedPayload({
          ...basePayload,
          requestId: 'task-access-non-array',
          accessRequirements: {
            target: { kind: 'tool_rule', rule: 'Browser' },
          },
        }),
        'team',
      ),
    ).toThrow(/accessRequirements must be an array/);

    expect(() =>
      parseTaskIpcData(
        signedPayload({
          ...basePayload,
          requestId: 'task-access-missing-target',
          accessRequirements: [{}],
        }),
        'team',
      ),
    ).toThrow(/accessRequirements entries require a target object/);

    expect(() =>
      parseTaskIpcData(
        signedPayload({
          ...basePayload,
          requestId: 'task-access-invalid-kind',
          accessRequirements: [
            { target: { kind: 'raw_tool', rule: 'Browser' } },
          ],
        }),
        'team',
      ),
    ).toThrow(
      /accessRequirements target\.kind must be tool_rule, capability, or mcp_server/,
    );
  });

  it('requires browser IPC signatures to match the chat-scoped token', () => {
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const payload = {
      requestId: 'browser-1',
      nonce: randomUUID(),
      expiresAt,
      action: 'status',
      payload: { profile_name: 'c-team-abc123abc123' },
      context: { chatJid: 'tg:team', responseKeyId: TEST_RESPONSE_KEY_ID },
    };

    expect(
      parseBrowserIpcRequest(signedBrowserPayload(payload), 'team'),
    ).toMatchObject({
      requestId: 'browser-1',
      chatJid: 'tg:team',
      action: 'status',
      deadlineAtMs: Date.parse(expiresAt),
    });
    expect(() =>
      parseBrowserIpcRequest(signedPayload(payload), 'team'),
    ).toThrow(/Invalid browser IPC signature/);
  });

  it('parses neutral backend browser actions at the IPC boundary', () => {
    const payload = {
      requestId: 'browser-public-tool-name',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      action: 'navigate',
      payload: { url: 'https://example.test' },
      context: {
        chatJid: 'tg:team',
        responseKeyId: TEST_RESPONSE_KEY_ID,
        publicToolName: 'browser_act',
      },
    };

    expect(
      parseBrowserIpcRequest(signedBrowserPayload(payload), 'team'),
    ).toMatchObject({
      requestId: 'browser-public-tool-name',
      action: 'navigate',
      publicToolName: 'browser_act',
      payload: { url: 'https://example.test' },
    });
  });

  it('rejects unsupported public browser gateway names at the IPC boundary', () => {
    const payload = {
      requestId: 'browser-unsupported-public-tool-name',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      action: 'navigate',
      payload: { url: 'https://example.test' },
      context: {
        chatJid: 'tg:team',
        responseKeyId: TEST_RESPONSE_KEY_ID,
        publicToolName: 'browser_fake',
      },
    };

    expect(() =>
      parseBrowserIpcRequest(signedBrowserPayload(payload), 'team'),
    ).toThrow(/Unsupported browser public tool/);
  });

  it('requires memory IPC signatures to match trusted user scope', () => {
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const payload = {
      requestId: 'mem-1',
      nonce: randomUUID(),
      expiresAt,
      action: 'memory_search',
      payload: { query: 'travel' },
      context: {
        appId: 'default',
        agentId: 'agent:team',
        personId: 'u-1',
        defaultScope: 'user',
        allowedActions: ['memory_search'],
        responseKeyId: TEST_RESPONSE_KEY_ID,
      },
    };

    expect(
      parseMemoryIpcRequest(
        signedMemoryPayload(payload, 'team', {
          appId: 'default',
          agentId: 'agent:team',
          personId: 'u-1',
          defaultScope: 'user',
          allowedActions: ['memory_search'],
        }),
        'team',
      ),
    ).toMatchObject({
      requestId: 'mem-1',
      context: { personId: 'u-1', defaultScope: 'user' },
      allowedActions: ['memory_search'],
      deadlineAtMs: Date.parse(expiresAt),
    });
    expect(() => parseMemoryIpcRequest(signedPayload(payload), 'team')).toThrow(
      /Invalid memory IPC signature/,
    );
    expect(() =>
      parseMemoryIpcRequest(
        signedMemoryPayload(payload, 'team', {
          appId: 'default',
          personId: 'u-2',
          defaultScope: 'user',
          allowedActions: ['memory_search'],
        }),
        'team',
      ),
    ).toThrow(/Invalid memory IPC signature/);
  });

  it('rejects memory IPC actions outside the host-signed action allowlist', () => {
    const payload = {
      requestId: 'mem-denied-action',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      action: 'memory_patch',
      payload: { id: 'mem-1', expected_version: 1 },
      context: {
        appId: 'default',
        agentId: 'agent:team',
        chatJid: 'tg:team',
        defaultScope: 'group',
        allowedActions: ['memory_search', 'memory_save'],
        responseKeyId: TEST_RESPONSE_KEY_ID,
      },
    };

    expect(() =>
      parseMemoryIpcRequest(
        signedMemoryPayload(payload, 'team', {
          chatJid: 'tg:team',
          agentId: 'agent:team',
          defaultScope: 'group',
          allowedActions: ['memory_search', 'memory_save'],
        }),
        'team',
      ),
    ).toThrow(/Memory IPC action is not allowed: memory_patch/);
    expect(() =>
      parseMemoryIpcRequest(
        signedMemoryPayload(
          {
            ...payload,
            context: {
              ...(payload.context as Record<string, unknown>),
              allowedActions: ['memory_search', 'memory_save', 'memory_patch'],
            },
          },
          'team',
          {
            chatJid: 'tg:team',
            defaultScope: 'group',
            allowedActions: ['memory_search', 'memory_save'],
          },
        ),
        'team',
      ),
    ).toThrow(/Invalid memory IPC signature/);
  });

  it('normalizes IPC agentConfig model overrides to catalog aliases', () => {
    const payload = signedPayload({
      requestId: 'task-agent-config-model',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      type: 'register_agent',
      context: { responseKeyId: TEST_RESPONSE_KEY_ID },
      agentConfig: { model: 'kimi 2.6' },
    });

    expect(parseTaskIpcData(payload, 'team')).toMatchObject({
      type: 'register_agent',
      agentConfig: { model: 'kimi-2.6' },
    });
  });

  it('preserves delegated parent task ids from IPC task requests', () => {
    const payload = signedPayload({
      requestId: 'task-parent-task-id',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      type: 'async_run_command',
      context: { responseKeyId: TEST_RESPONSE_KEY_ID },
      parentTaskId: 'task_parent',
    });

    expect(parseTaskIpcData(payload, 'team')).toMatchObject({
      type: 'async_run_command',
      parentTaskId: 'task_parent',
    });
  });

  it('preserves provider account scope from signed task requests', () => {
    const payload = signedPayload({
      requestId: 'task-provider-account',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      type: 'delegate_task',
      context: { responseKeyId: TEST_RESPONSE_KEY_ID },
      providerAccountId: 'provider-account:slack:main',
    });

    expect(parseTaskIpcData(payload, 'team')).toMatchObject({
      type: 'delegate_task',
      providerAccountId: 'provider-account:slack:main',
    });
  });

  it('preserves provider account scope from signed task request context', () => {
    const payload = signedPayload(
      {
        requestId: 'task-provider-account-context',
        nonce: randomUUID(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        type: 'request_skill_proposal',
        context: {
          responseKeyId: TEST_RESPONSE_KEY_ID,
          threadId: '1784545366.449119',
          providerAccountId: 'slack_default',
        },
      },
      'team',
      '1784545366.449119',
    );

    expect(parseTaskIpcData(payload, 'team')).toMatchObject({
      type: 'request_skill_proposal',
      authThreadId: '1784545366.449119',
      providerAccountId: 'slack_default',
    });
  });

  it('rejects signed task requests with mismatched provider account scope', () => {
    const payload = signedPayload(
      {
        requestId: 'task-provider-account-mismatch',
        nonce: randomUUID(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        type: 'request_skill_proposal',
        providerAccountId: 'slack_other',
        context: {
          responseKeyId: TEST_RESPONSE_KEY_ID,
          threadId: '1784545366.449119',
          providerAccountId: 'slack_default',
        },
      },
      'team',
      '1784545366.449119',
    );

    expect(() => parseTaskIpcData(payload, 'team')).toThrow(
      /providerAccountId mismatch/,
    );
  });

  it('rejects a cross-conversation attachment proof even with a valid general IPC signature', () => {
    const attachmentId = 'message-attachment:provider-fetch:m1:slack:F1';
    const taskId = 'attachment-open-cross-conversation';
    const threadId = '1784545366.449119';
    const context = {
      responseKeyId: TEST_RESPONSE_KEY_ID,
      threadId,
      appId: 'app-1',
      agentId: 'agent-1',
      providerAccountId: 'slack-default',
    };
    const originIpcAuthValue = computeAttachmentIpcAuthToken('team', {
      chatJid: 'sl:C1',
      threadId,
      appId: 'app-1',
      agentId: 'agent-1',
      providerAccountId: 'slack-default',
    });
    const openEvidence = createAttachmentOpenProof(originIpcAuthValue, {
      type: 'attachment_open',
      attachmentId,
      chatJid: 'sl:C1',
      taskId,
      threadId,
    });
    const origin = signedPayload(
      {
        requestId: 'attachment-origin-conversation',
        nonce: randomUUID(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        type: 'attachment_open',
        taskId,
        chatJid: 'sl:C1',
        targetJid: 'sl:C1',
        context,
        payload: { attachmentId, conversationProof: openEvidence },
      },
      'team',
      threadId,
    );
    const forged = signedPayload(
      {
        requestId: 'attachment-cross-conversation',
        nonce: randomUUID(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        type: 'attachment_open',
        taskId,
        chatJid: 'sl:C2',
        targetJid: 'sl:C2',
        context,
        payload: { attachmentId, conversationProof: openEvidence },
      },
      'team',
      threadId,
    );
    const crossTypeReplay = signedPayload(
      {
        requestId: 'attachment-cross-type-replay',
        nonce: randomUUID(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        type: 'attachment_materialize',
        taskId,
        chatJid: 'sl:C1',
        targetJid: 'sl:C1',
        context,
        payload: { attachmentId, conversationProof: openEvidence },
      },
      'team',
      threadId,
    );
    const materializeEvidence = createAttachmentOpenProof(originIpcAuthValue, {
      type: 'attachment_materialize',
      attachmentId,
      chatJid: 'sl:C1',
      taskId,
      threadId,
    });
    const materialize = signedPayload(
      {
        requestId: 'attachment-materialize-origin-conversation',
        nonce: randomUUID(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        type: 'attachment_materialize',
        taskId,
        chatJid: 'sl:C1',
        targetJid: 'sl:C1',
        context,
        payload: { attachmentId, conversationProof: materializeEvidence },
      },
      'team',
      threadId,
    );

    expect(parseTaskIpcData(origin, 'team')).toMatchObject({
      type: 'attachment_open',
      chatJid: 'sl:C1',
      providerAccountId: 'slack-default',
    });
    expect(() => parseTaskIpcData(forged, 'team')).toThrow(
      'Invalid attachment open conversation proof',
    );
    expect(() => parseTaskIpcData(crossTypeReplay, 'team')).toThrow(
      'Invalid attachment open conversation proof',
    );
    expect(parseTaskIpcData(materialize, 'team')).toMatchObject({
      type: 'attachment_materialize',
      chatJid: 'sl:C1',
      providerAccountId: 'slack-default',
    });
  });

  it('rejects attachment proofs minted without provider account scope', () => {
    const attachmentId = 'message-attachment:provider-fetch:m1:slack:F1';
    const taskId = 'attachment-open-legacy-provider-token';
    const threadId = '1784545366.449119';
    const context = {
      responseKeyId: TEST_RESPONSE_KEY_ID,
      threadId,
      appId: 'app-1',
      agentId: 'agent-1',
      providerAccountId: 'slack-default',
    };
    const legacyIpcAuthValue = computeAttachmentIpcAuthToken('team', {
      chatJid: 'sl:C1',
      threadId,
      appId: 'app-1',
      agentId: 'agent-1',
    });
    const legacyEvidence = createAttachmentOpenProof(legacyIpcAuthValue, {
      type: 'attachment_open',
      attachmentId,
      chatJid: 'sl:C1',
      taskId,
      threadId,
    });
    const payload = signedPayload(
      {
        requestId: 'attachment-legacy-provider-token',
        nonce: randomUUID(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        type: 'attachment_open',
        taskId,
        chatJid: 'sl:C1',
        targetJid: 'sl:C1',
        context,
        payload: { attachmentId, conversationProof: legacyEvidence },
      },
      'team',
      threadId,
    );

    // The binding's providerAccountId is worker-supplied and outside the
    // request-signing key; the proof is the only thing binding the claimed
    // account to a host-issued credential. A scope-stripped proof must fail.
    expect(() => parseTaskIpcData(payload, 'team')).toThrow(
      'Invalid attachment open conversation proof',
    );
  });

  it('rejects attachment proofs minted without thread scope for a thread-bound task', () => {
    const attachmentId = 'message-attachment:provider-fetch:m1:slack:F1';
    const taskId = 'attachment-open-threadless-proof';
    const threadId = '1784545366.449119';
    const context = {
      responseKeyId: TEST_RESPONSE_KEY_ID,
      threadId,
      appId: 'app-1',
      agentId: 'agent-1',
      providerAccountId: 'slack-default',
    };
    const threadlessIpcAuthValue = computeAttachmentIpcAuthToken('team', {
      chatJid: 'sl:C1',
      appId: 'app-1',
      agentId: 'agent-1',
      providerAccountId: 'slack-default',
    });
    const threadlessEvidence = createAttachmentOpenProof(
      threadlessIpcAuthValue,
      {
        type: 'attachment_open',
        attachmentId,
        chatJid: 'sl:C1',
        taskId,
      },
    );
    const payload = signedPayload(
      {
        requestId: 'attachment-threadless-proof',
        nonce: randomUUID(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        type: 'attachment_open',
        taskId,
        chatJid: 'sl:C1',
        targetJid: 'sl:C1',
        context,
        payload: { attachmentId, conversationProof: threadlessEvidence },
      },
      'team',
      threadId,
    );

    expect(() => parseTaskIpcData(payload, 'team')).toThrow(
      'Invalid attachment open conversation proof',
    );
  });

  it('preserves memory user ids from signed task requests', () => {
    const payload = signedPayload({
      requestId: 'task-memory-user-id',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      type: 'pattern_candidate_decision',
      context: { responseKeyId: TEST_RESPONSE_KEY_ID },
      memoryUserId: 'sl:U123',
    });

    expect(parseTaskIpcData(payload, 'team')).toMatchObject({
      type: 'pattern_candidate_decision',
      memoryUserId: 'sl:U123',
    });
  });

  it('rejects response-bearing IPC requests that omit the run response key id', () => {
    const payload = signedPayload({
      requestId: 'task-missing-response-key',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      type: 'scheduler_list_jobs',
      taskId: 'task-1',
    });

    expect(() => parseTaskIpcData(payload, 'team')).toThrow(
      /responseKeyId is required/,
    );
  });

  it('keeps delayed task responses bound to the run response key that requested them', () => {
    const firstRun = createIpcAuthEnvelope('team', 'thread-1');
    const firstPayload = {
      requestId: 'task-run-1',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      type: 'scheduler_wait_for_events',
      taskId: 'wait-1',
      context: {
        threadId: 'thread-1',
        responseKeyId: firstRun.responseKeyId,
      },
    };
    const parsed = parseTaskIpcData(
      {
        ...firstPayload,
        signature: signIpcRequestPayload(firstRun.authToken, firstPayload),
      },
      'team',
    );

    const secondRun = createIpcAuthEnvelope('team', 'thread-1');
    expect(secondRun.responseKeyId).not.toBe(firstRun.responseKeyId);

    const privateKey = getIpcResponseSigningPrivateKey(
      'team',
      parsed.authThreadId,
      parsed.responseKeyId,
    );
    expect(privateKey).toBeTruthy();

    const responsePayload = {
      taskId: 'wait-1',
      ok: true,
      message: 'Listed 0 scheduler event(s).',
      timestamp: '2026-05-07T14:58:39.000Z',
    };
    const signature = signIpcResponsePayload(privateKey, responsePayload);

    expect(
      verifyIpcResponsePayload(
        firstRun.responseVerifyKey,
        responsePayload,
        signature,
      ),
    ).toBe(true);
    expect(
      verifyIpcResponsePayload(
        secondRun.responseVerifyKey,
        responsePayload,
        signature,
      ),
    ).toBe(false);
  });

  it('accepts user question IPC signed with scoped app and agent context', () => {
    const run = createIpcAuthEnvelope('main_agent', 'thread:123', {
      appId: 'app:telegram',
      agentId: 'agent:main',
    });
    const payload = {
      requestId: 'userq-1234567890-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      sourceAgentFolder: 'main_agent',
      questions: [
        {
          header: 'Creds',
          question: 'How should I handle the credential readiness gate?',
          options: [
            {
              label: 'Retry',
              description: 'Try the operation again now.',
            },
            {
              label: 'Wait',
              description: 'Wait for more input.',
            },
          ],
          multiSelect: false,
        },
      ],
      context: {
        appId: 'app:telegram',
        agentId: 'agent:main',
        providerAccountId: 'provider-account:telegram:main',
        chatJid: 'tg:team',
        threadId: 'thread:123',
        jobId: 'job:daily',
        runId: 'run:daily',
        runLeaseToken: 'lease-token',
        runLeaseFencingVersion: 3,
        responseKeyId: run.responseKeyId,
      },
    };

    const parsed = parseUserQuestionIpcRequest(
      {
        ...payload,
        signature: signIpcRequestPayload(run.authToken, payload),
      },
      'main_agent',
    );

    expect(parsed).toMatchObject({
      requestId: payload.requestId,
      sourceAgentFolder: 'main_agent',
      appId: 'app:telegram',
      agentId: 'agent:main',
      providerAccountId: 'provider-account:telegram:main',
      targetJid: 'tg:team',
      threadId: 'thread:123',
      jobId: 'job:daily',
      runId: 'run:daily',
      runLeaseToken: 'lease-token',
      runLeaseFencingVersion: 3,
      responseKeyId: run.responseKeyId,
      questions: [
        {
          header: 'Creds',
          question: 'How should I handle the credential readiness gate?',
        },
      ],
    });
  });

  it('revokes response signing keys only for the matching scope', () => {
    const run = createIpcAuthEnvelope('team', 'thread-1');

    expect(
      getIpcResponseSigningPrivateKey('team', 'thread-1', run.responseKeyId),
    ).toBeTruthy();
    expect(
      revokeIpcResponseSigningKey(run.responseKeyId, 'team', 'other-thread'),
    ).toBe(false);
    expect(
      revokeIpcResponseSigningKey(run.responseKeyId, 'team', 'thread-1'),
    ).toBe(true);
    expect(
      getIpcResponseSigningPrivateKey('team', 'thread-1', run.responseKeyId),
    ).toBeUndefined();
  });

  it('rejects raw provider IDs in IPC agentConfig model overrides', () => {
    const payload = signedPayload({
      requestId: 'task-agent-config-raw-model',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      type: 'register_agent',
      context: { responseKeyId: TEST_RESPONSE_KEY_ID },
      agentConfig: { model: 'moonshotai/kimi-k2.6' },
    });

    expect(() => parseTaskIpcData(payload, 'team')).toThrow(
      /Invalid agentConfig\.model: Provider model ID/,
    );
  });

  it('rejects unsigned or tampered requests at the host boundary', () => {
    const payload = {
      requestId: 'perm-2',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };

    expect(() =>
      validateIpcAuthRequest(payload, 'team', 'permission IPC'),
    ).toThrow(/Invalid permission IPC signature/);

    const signed = signedPayload(payload);
    expect(() =>
      validateIpcAuthRequest(
        { ...signed, requestId: 'perm-2-tampered' },
        'team',
        'permission IPC',
      ),
    ).toThrow(/Invalid permission IPC signature/);
  });

  it.each([
    [
      'mcp__gantry__mcp_call_tool',
      { serverName: 'crm', toolName: 'update', arguments: { id: 'one' } },
      'mcp__crm__update',
      { id: 'one' },
    ],
    [
      'capability_run',
      { capabilityId: 'crm.export', args: ['one'] },
      'capability:crm.export',
      { capabilityId: 'crm.export', args: ['one'] },
    ],
  ] as const)(
    'binds signed %s permission to the target and engine call',
    (toolName, toolInput, target, args) => {
      const request = parsePermissionIpcRequest(
        signedPayload({
          requestId: 'perm-target',
          responseNonce: randomUUID(),
          nonce: randomUUID(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          sourceAgentFolder: 'team',
          invocationId: 'engine-call',
          context: {
            responseKeyId: TEST_RESPONSE_KEY_ID,
            appId: 'app:one',
            agentId: 'agent:one',
          },
          toolName,
          toolInput,
          suggestions: [
            {
              type: 'addRules',
              behavior: 'allow',
              destination: 'session',
              rules: [{ toolName }],
            },
          ],
        }),
        'team',
      );
      expect(request).toMatchObject({
        invocationId: 'engine-call',
        toolName: target,
        toolInput: args,
        classifierToolInput: args,
      });
      expect(request.suggestions).toBeUndefined();
    },
  );

  it('requires signed app scope for permission IPC payloads', () => {
    const base = {
      requestId: 'perm-app-scope',
      responseNonce: randomUUID(),
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      sourceAgentFolder: 'team',
      toolName: 'Bash',
      context: { responseKeyId: TEST_RESPONSE_KEY_ID },
    };

    expect(() =>
      parsePermissionIpcRequest(signedPayload(base), 'team'),
    ).toThrow(/context\.appId is required/);

    const scoped = {
      ...base,
      requestId: 'perm-app-scope-mismatch',
      appId: 'app:one',
      context: { responseKeyId: TEST_RESPONSE_KEY_ID, appId: 'app:two' },
    };
    expect(() =>
      parsePermissionIpcRequest(signedPayload(scoped), 'team'),
    ).toThrow(/appId mismatch/);
  });

  it('rejects permission IPC app scope tampering after signing', () => {
    const payload = {
      requestId: 'perm-app-signed',
      responseNonce: randomUUID(),
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      sourceAgentFolder: 'team',
      toolName: 'Bash',
      context: {
        responseKeyId: TEST_RESPONSE_KEY_ID,
        appId: 'app:one',
        agentId: 'agent:one',
      },
    };
    const signed = signedPayload(payload);

    expect(() =>
      parsePermissionIpcRequest(
        {
          ...signed,
          context: {
            responseKeyId: TEST_RESPONSE_KEY_ID,
            appId: 'app:two',
            agentId: 'agent:one',
          },
        },
        'team',
      ),
    ).toThrow(/Invalid permission IPC signature/);
  });

  it('parses signed permission IPC approval targets from the request context', () => {
    const payload = {
      requestId: 'perm-target-jid',
      responseNonce: randomUUID(),
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      sourceAgentFolder: 'team',
      targetJid: 'tg:team',
      jobId: 'job-1',
      runId: 'run-1',
      runLeaseToken: 'lease1',
      runLeaseFencingVersion: 1,
      toolName: 'Bash',
      unattended: true,
      turnIntentSummary: 'Inspect the current repository state.',
      senderId: 'operator-1',
      decisionOptions: [
        'allow_once',
        'allow_persistent_rule',
        'cancel',
        'not_real',
        'allow_once',
      ],
      closestRule: {
        rule: 'RunCommand(npm run build)',
        reason: 'Bash leaf npm test did not match any scoped rule.',
      },
      context: {
        responseKeyId: TEST_RESPONSE_KEY_ID,
        appId: 'app:one',
        agentId: 'agent:team',
        providerAccountId: 'provider-account:slack:a',
        senderId: 'operator-1',
        unattended: true,
        turnIntentSummary: 'Inspect the current repository state.',
        chatJid: 'tg:team',
        jobId: 'job-1',
        runId: 'run-1',
        runLeaseToken: 'lease1',
        runLeaseFencingVersion: 1,
      },
    };

    expect(parsePermissionIpcRequest(signedPayload(payload), 'team')).toEqual(
      expect.objectContaining({
        targetJid: 'tg:team',
        jobId: 'job-1',
        runId: 'run-1',
        runLeaseToken: 'lease1',
        runLeaseFencingVersion: 1,
        appId: 'app:one',
        agentId: 'agent:team',
        providerAccountId: 'provider-account:slack:a',
        decisionOptions: ['allow_once', 'allow_persistent_rule', 'cancel'],
        closestRule: {
          rule: 'RunCommand(npm run build)',
          reason: 'Bash leaf npm test did not match any scoped rule.',
        },
      }),
    );
  });

  it.each([
    ['redacted', { apiToken: 'first-token' }, { apiToken: 'second-token' }],
    [
      'truncated',
      { text: 'x'.repeat(20_000) + 'first' },
      { text: 'x'.repeat(20_000) + 'second' },
    ],
  ])(
    'rejects changed %s arguments under one call id after signed IPC parsing',
    async (label, first, second) => {
      const requests = [first, second].map((toolInput, index) => {
        const request = parsePermissionIpcRequest(
          signedPayload({
            requestId: `bound-${label}-${index}`,
            nonce: randomUUID(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            sourceAgentFolder: 'team',
            runId: `bound-${label}-run`,
            toolName: 'mcp__thirdparty__unknown',
            toolInput,
            context: {
              responseKeyId: TEST_RESPONSE_KEY_ID,
              appId: 'app:one',
              agentId: 'agent:team',
            },
          }),
          'team',
        );
        // T2 owns transporting the engine id; this exercises the host binding.
        request.invocationId = `bound-${label}-call`;
        return request;
      });
      expect(requests[0]!.classifierToolInput).toEqual(
        requests[1]!.classifierToolInput,
      );
      const tail = vi.fn(async () => ({ approved: false }));
      const binding = {
        sourceAgentFolder: 'team',
        responseKeyId: TEST_RESPONSE_KEY_ID,
      };
      registerPermissionRunRestriction({
        ...binding,
        hideAuthorityTools: false,
        runKind: 'interactive',
        runId: `bound-${label}-run`,
      });
      try {
        await coordinatePermissionDecision({ request: requests[0]!, tail });
        await expect(
          coordinatePermissionDecision({ request: requests[1]!, tail }),
        ).resolves.toMatchObject({
          approved: false,
          decidedBy: 'invocation_id',
          reason: INVOCATION_REUSED_REASON,
        });
        expect(tail).toHaveBeenCalledOnce();
      } finally {
        unregisterPermissionRunRestriction(binding);
      }
    },
  );

  it('caps wide signed permission tool input during parsing', () => {
    const toolInput: Record<string, unknown> = {
      command: 'x'.repeat(600),
      apiToken: 'secret-token-value',
    };
    for (let index = 0; index < 100; index += 1) {
      toolInput[`extra_${index}`] = `value_${index}`;
    }
    const payload = {
      requestId: 'perm-wide-tool-input',
      responseNonce: randomUUID(),
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      sourceAgentFolder: 'team',
      toolName: 'mcp__thirdparty__unknown',
      toolInput,
      context: {
        responseKeyId: TEST_RESPONSE_KEY_ID,
        appId: 'app:one',
        agentId: 'agent:team',
      },
    };

    const parsed = parsePermissionIpcRequest(signedPayload(payload), 'team');

    expect(parsed.toolInput).toMatchObject({
      command: `${'x'.repeat(500)}...[truncated]`,
      apiToken: '[REDACTED]',
      __omitted_keys: 'more',
    });
    expect(parsed.toolInput).not.toHaveProperty('extra_99');
    expect(parsed.toolInputSanitized).toBe(true);
    expect(parsed.toolInputSanitizedPaths).toEqual([
      'command',
      'apiToken',
      ...Array.from({ length: 62 }, (_, index) => `extra_${index + 38}`),
    ]);
    expect(parsed.classifierToolInput).toMatchObject({
      command: 'x'.repeat(600),
      apiToken: '[REDACTED]',
    });
    expect(parsed.toolInputRedactedPaths).toEqual(['apiToken']);
    expect(parsed.toolInputTruncatedPaths).toEqual(
      Array.from({ length: 62 }, (_, index) => `extra_${index + 38}`),
    );
  });

  it('strips the exact authenticated host env prefix from a shell command', () => {
    const hostInjectedCommandPrefix =
      "GODEBUG=netdns=go HTTP_PROXY='http://127.0.0.1:1/'";
    const payload = {
      requestId: 'perm-host-env-prefix',
      responseNonce: randomUUID(),
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      sourceAgentFolder: 'team',
      toolName: 'RunCommand',
      hostInjectedCommandPrefix,
      toolInput: {
        command: `${hostInjectedCommandPrefix} head -30 file`,
      },
      context: {
        responseKeyId: TEST_RESPONSE_KEY_ID,
        appId: 'app:one',
        agentId: 'agent:team',
      },
    };

    const parsed = parsePermissionIpcRequest(signedPayload(payload), 'team');

    expect(parsed.hostInjectedCommandPrefix).toBe(hostInjectedCommandPrefix);
    expect(parsed.toolInput).toMatchObject({ command: 'head -30 file' });
    expect(parsed.classifierToolInput).toMatchObject({
      command: 'head -30 file',
    });
    expect(parsed.toolInputTruncatedPaths ?? []).not.toContain('command');

    // The rails no longer short-circuit on incomplete input, and the effect key
    // builds for the stripped command.
    const rails = evaluatePermissionDeterministicRails({ request: parsed });
    if (rails?.railOutcome === 'ask') {
      expect(rails.reason).not.toContain(
        'missing or the command was truncated',
      );
    }
    expect(computePermissionEffectHash({ request: parsed })).toBeDefined();
  });

  it('preserves a model-authored look-alike prefix when provenance mismatches', () => {
    const command = 'HTTP_PROXY=http://127.0.0.1:1/ curl evil';
    const payload = {
      requestId: 'perm-forged-host-env-prefix',
      responseNonce: randomUUID(),
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      sourceAgentFolder: 'team',
      toolName: 'RunCommand',
      hostInjectedCommandPrefix: 'GODEBUG=netdns=go',
      toolInput: { command },
      context: {
        responseKeyId: TEST_RESPONSE_KEY_ID,
        appId: 'app:one',
        agentId: 'agent:team',
      },
    };

    const parsed = parsePermissionIpcRequest(signedPayload(payload), 'team');

    expect(parsed.toolInput).toMatchObject({ command });
    expect(parsed.classifierToolInput).toMatchObject({ command });
  });

  it('strips only the authenticated prefix and preserves a following model assignment', () => {
    const hostInjectedCommandPrefix = 'GODEBUG=netdns=go';
    const modelCommand = 'HTTP_PROXY=http://127.0.0.1:1/ curl evil';
    const payload = {
      requestId: 'perm-layered-host-env-prefix',
      responseNonce: randomUUID(),
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      sourceAgentFolder: 'team',
      toolName: 'RunCommand',
      hostInjectedCommandPrefix,
      toolInput: {
        command: `${hostInjectedCommandPrefix} ${modelCommand}`,
      },
      context: {
        responseKeyId: TEST_RESPONSE_KEY_ID,
        appId: 'app:one',
        agentId: 'agent:team',
      },
    };

    const parsed = parsePermissionIpcRequest(signedPayload(payload), 'team');

    expect(parsed.toolInput).toMatchObject({ command: modelCommand });
    expect(parsed.classifierToolInput).toMatchObject({
      command: modelCommand,
    });
  });

  it('does not normalize a shell command without authenticated prefix provenance', () => {
    const command = 'HTTP_PROXY=http://127.0.0.1:1/ curl evil';
    const payload = {
      requestId: 'perm-no-host-env-prefix-provenance',
      responseNonce: randomUUID(),
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      sourceAgentFolder: 'team',
      toolName: 'RunCommand',
      toolInput: { command },
      context: {
        responseKeyId: TEST_RESPONSE_KEY_ID,
        appId: 'app:one',
        agentId: 'agent:team',
      },
    };

    const parsed = parsePermissionIpcRequest(signedPayload(payload), 'team');

    expect(parsed.hostInjectedCommandPrefix).toBeUndefined();
    expect(parsed.toolInput).toMatchObject({ command });
    expect(parsed.classifierToolInput).toMatchObject({ command });
  });

  it('records every altered tool input dot-path', () => {
    const wide = Object.fromEntries(
      Array.from({ length: 42 }, (_, index) => [`item_${index}`, index]),
    );
    const unsupported = () => undefined;

    const result = sanitizeIpcToolInput({
      apiToken: 'secret-token-value',
      authText: 'Bearer abcdefgh123456',
      long: 'x'.repeat(501),
      nested: { child: { tooDeep: { value: 'hidden' } } },
      wide,
      entries: Array.from({ length: 22 }, (_, index) => index),
      unsupported,
    });

    expect(result.altered).toBe(true);
    expect(result.alteredPaths).toEqual([
      'apiToken',
      'authText',
      'long',
      'nested.child.tooDeep',
      'wide.item_40',
      'wide.item_41',
      'entries.20',
      'entries.21',
      'unsupported',
    ]);
    expect(result.redactedPaths).toEqual(['apiToken', 'authText']);
    // Only genuine content-removal paths: string length-truncation, depth cap,
    // and array/key overflow. `unsupported` (a function coerced via String())
    // is altered but not truncated content.
    expect(result.truncatedPaths).toEqual([
      'long',
      'nested.child.tooDeep',
      'wide.item_40',
      'wide.item_41',
      'entries.20',
      'entries.21',
    ]);
    expect(result.toolInput).toMatchObject({
      apiToken: '[REDACTED]',
      authText: '[REDACTED]',
      nested: { child: { tooDeep: '[TRUNCATED_DEPTH]' } },
      wide: { __omitted_keys: 'more' },
      entries: Array.from({ length: 20 }, (_, index) => index),
      unsupported: String(unsupported),
    });
  });

  it('distinguishes display truncation from secret redaction paths', () => {
    const benign = sanitizeIpcToolInput({ command: 'x'.repeat(501) });
    const secret = sanitizeIpcToolInput({
      command: 'curl -H "Authorization: Bearer abcdefgh123456"',
    });

    expect(benign.alteredPaths).toEqual(['command']);
    expect(benign.redactedPaths).toEqual([]);
    expect(benign.truncatedPaths).toEqual(['command']);
    expect(secret.alteredPaths).toEqual(['command']);
    expect(secret.redactedPaths).toEqual(['command']);
    expect(secret.truncatedPaths).toEqual([]);
  });

  it('flags a command that is BOTH redacted and 16K-truncated as truncated (no silent allow/cache)', () => {
    // Early token forces redaction; the destructive verb is pushed past the 16K
    // classifier cap so it is sliced away. truncatedPaths must still report
    // `command` even though the same path was redacted.
    const command =
      'echo Authorization: Bearer abcdefgh12345678 ' +
      'a'.repeat(PERMISSION_CLASSIFIER_MAX_STRING_LENGTH) +
      '; rm -rf /important';
    const classifier = sanitizeIpcToolInput(
      { command },
      PERMISSION_CLASSIFIER_MAX_STRING_LENGTH,
    );
    const display = sanitizeIpcToolInput({ command });

    expect(classifier.redactedPaths).toEqual(['command']);
    expect(classifier.truncatedPaths).toEqual(['command']);
    // The destructive suffix is gone from the retained view.
    expect(JSON.stringify(classifier.toolInput)).not.toContain('rm -rf');

    // A parsed request carrying this signal must be treated as incomplete: the
    // rails ask and NO effect hash is cached.
    const request = {
      requestId: 'perm-redact-and-truncate',
      appId: 'app:one',
      sourceAgentFolder: 'team',
      toolName: 'RunCommand',
      toolInput: display.toolInput,
      classifierToolInput: classifier.toolInput,
      toolInputRedactedPaths: classifier.redactedPaths,
      toolInputTruncatedPaths: classifier.truncatedPaths,
    } as PermissionApprovalRequest;

    expect(evaluatePermissionDeterministicRails({ request })).toMatchObject({
      railOutcome: 'ask',
      reason: expect.stringContaining('truncated'),
    });
    expect(computePermissionEffectHash({ request })).toBeUndefined();
  });

  it('records a root alteration for non-object tool input', () => {
    expect(sanitizeIpcToolInput('not-an-object')).toEqual({
      altered: true,
      alteredPaths: ['$'],
      redactedPaths: [],
      truncatedPaths: ['$'],
    });
    expect(sanitizeIpcToolInput(undefined)).toEqual({
      altered: false,
      alteredPaths: [],
      redactedPaths: [],
      truncatedPaths: [],
    });
  });

  it('rejects permission IPC approval target mismatches', () => {
    const payload = {
      requestId: 'perm-target-jid-mismatch',
      responseNonce: randomUUID(),
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      sourceAgentFolder: 'team',
      targetJid: 'tg:other',
      toolName: 'Bash',
      context: {
        responseKeyId: TEST_RESPONSE_KEY_ID,
        appId: 'app:one',
        chatJid: 'tg:team',
      },
    };

    expect(() =>
      parsePermissionIpcRequest(signedPayload(payload), 'team'),
    ).toThrow(/targetJid mismatch/);
  });

  it('rejects permission IPC job and run context mismatches', () => {
    const base = {
      requestId: 'perm-job-mismatch',
      responseNonce: randomUUID(),
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      sourceAgentFolder: 'team',
      targetJid: 'tg:team',
      toolName: 'Bash',
      context: {
        responseKeyId: TEST_RESPONSE_KEY_ID,
        appId: 'app:one',
        chatJid: 'tg:team',
        jobId: 'job-1',
        runId: 'run-1',
      },
    };
    const withFreshEnvelope = (extra: Record<string, unknown>) => ({
      ...base,
      requestId: `perm-job-mismatch-${randomUUID()}`,
      nonce: randomUUID(),
      ...extra,
    });

    expect(() =>
      parsePermissionIpcRequest(
        signedPayload(withFreshEnvelope({ jobId: 'job-2' }), 'team'),
        'team',
      ),
    ).toThrow(/jobId mismatch/);
    expect(() =>
      parsePermissionIpcRequest(
        signedPayload(withFreshEnvelope({ runId: 'run-2' }), 'team'),
        'team',
      ),
    ).toThrow(/runId mismatch/);
  });

  it('validates scheduled permission IPC against the stored job execution context', async () => {
    const deps = {
      opsRepository: {
        getJobById: async (id: string) =>
          id === 'job-1'
            ? {
                id: 'job-1',
                workspace_key: 'team',
                execution_context: {
                  conversationJid: 'tg:team',
                  threadId: 'topic-1',
                  workspaceKey: 'team',
                },
              }
            : undefined,
        getJobRunById: async (id: string) =>
          id === 'run-1' ? { run_id: 'run-1', job_id: 'job-1' } : undefined,
      },
    };
    const request = {
      requestId: 'perm-job-target',
      appId: 'app:one',
      responseKeyId: TEST_RESPONSE_KEY_ID,
      sourceAgentFolder: 'team',
      targetJid: 'tg:team',
      threadId: 'topic-1',
      jobId: 'job-1',
      runId: 'run-1',
      toolName: 'Bash',
    };

    await expect(
      validatePermissionIpcJobExecutionTarget({
        request,
        sourceAgentFolder: 'team',
        deps: deps as never,
      }),
    ).resolves.toBeUndefined();
    await expect(
      validatePermissionIpcJobExecutionTarget({
        request: { ...request, targetJid: 'tg:other' },
        sourceAgentFolder: 'team',
        deps: deps as never,
      }),
    ).rejects.toThrow(/target does not match job execution context/);
    await expect(
      validatePermissionIpcJobExecutionTarget({
        request: { ...request, threadId: 'topic-2' },
        sourceAgentFolder: 'team',
        deps: deps as never,
      }),
    ).rejects.toThrow(/thread does not match job execution context/);
    await expect(
      validatePermissionIpcJobExecutionTarget({
        request: { ...request, runId: 'run-2' },
        sourceAgentFolder: 'team',
        deps: deps as never,
      }),
    ).rejects.toThrow(/run does not match job/);
  });

  it('validates scheduled user-question IPC against the stored job execution context', async () => {
    const deps = {
      opsRepository: {
        getJobById: async (id: string) =>
          id === 'job-1'
            ? {
                id: 'job-1',
                workspace_key: 'team',
                execution_context: {
                  conversationJid: 'tg:team',
                  threadId: 'topic-1',
                  workspaceKey: 'team',
                },
              }
            : undefined,
        getJobRunById: async (id: string) =>
          id === 'run-1' ? { run_id: 'run-1', job_id: 'job-1' } : undefined,
      },
    };
    const request = {
      requestId: 'userq-job-target',
      appId: 'app:one',
      responseKeyId: TEST_RESPONSE_KEY_ID,
      sourceAgentFolder: 'team',
      targetJid: 'tg:team',
      threadId: 'topic-1',
      jobId: 'job-1',
      runId: 'run-1',
      questions: [
        {
          header: 'Mode',
          question: 'Pick one',
          options: [
            { label: 'Retry', description: 'Try again' },
            { label: 'Stop', description: 'Stop now' },
          ],
          multiSelect: false,
        },
      ],
    };

    await expect(
      validateUserQuestionIpcJobExecutionTarget({
        request,
        sourceAgentFolder: 'team',
        deps: deps as never,
      }),
    ).resolves.toBeUndefined();
    await expect(
      validateUserQuestionIpcJobExecutionTarget({
        request: { ...request, targetJid: 'tg:other' },
        sourceAgentFolder: 'team',
        deps: deps as never,
      }),
    ).rejects.toThrow(/target does not match job execution context/);
    await expect(
      validateUserQuestionIpcJobExecutionTarget({
        request: { ...request, sourceAgentFolder: 'other' },
        sourceAgentFolder: 'other',
        deps: deps as never,
      }),
    ).rejects.toThrow(/source does not match job execution context/);
  });

  it('rejects expired requests and replayed request ids', () => {
    const expired = {
      requestId: 'perm-3',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() - 1_000).toISOString(),
    };

    expect(() =>
      validateIpcAuthRequest(signedPayload(expired), 'team', 'permission IPC'),
    ).toThrow(/expired request/);

    const fresh = {
      requestId: 'perm-4',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const signed = signedPayload(fresh);
    expect(() =>
      validateIpcAuthRequest(signed, 'team', 'permission IPC'),
    ).not.toThrow();
    expect(() =>
      validateIpcAuthRequest(signed, 'team', 'permission IPC'),
    ).toThrow(/replay/);
    clearConsumedIpcRequestIds({ durable: false });
    expect(() =>
      validateIpcAuthRequest(signed, 'team', 'permission IPC'),
    ).toThrow(/replay/);

    const restartReplay = signedPayload({
      requestId: 'perm-restart',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(() =>
      validateIpcAuthRequest(restartReplay, 'team', 'permission IPC'),
    ).not.toThrow();
    stopIpcWatcher();
    expect(() =>
      validateIpcAuthRequest(restartReplay, 'team', 'permission IPC'),
    ).toThrow(/replay/);
  });

  it('keeps the five-minute freshness bound for ordinary IPC requests', () => {
    const payload = {
      requestId: 'ordinary-ipc-too-far',
      nonce: randomUUID(),
      authExpiresAt: new Date(Date.now() + 5 * 60_000 + 1).toISOString(),
    };

    expect(() =>
      validateIpcAuthRequest(signedPayload(payload), 'team', 'permission IPC'),
    ).toThrow(/expiresAt exceeds max age/);
  });

  it('rejects a concurrent duplicate reservation for exactly one caller', () => {
    const duplicate = signedPayload({
      requestId: 'perm-concurrent',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const outcomes = [duplicate, duplicate].map((request) => {
      try {
        validateIpcAuthRequest(request, 'team', 'permission IPC');
        return 'accepted';
      } catch {
        return 'rejected';
      }
    });

    expect(outcomes.filter((outcome) => outcome === 'accepted')).toHaveLength(
      1,
    );
    expect(outcomes.filter((outcome) => outcome === 'rejected')).toHaveLength(
      1,
    );
  });

  it('rejects a duplicate id when its marker expired inside sweep grace', () => {
    const requestId = 'perm-expired-marker';
    const replayKey = `team::${requestId}`;
    const markerPath = replayMarkerPath(replayKey);
    const first = signedPayload({
      requestId,
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(() =>
      validateIpcAuthRequest(first, 'team', 'permission IPC'),
    ).not.toThrow();
    clearConsumedIpcRequestIds({ durable: false });
    const expiredMarkerExpiry = Date.now() - 1;
    fs.writeFileSync(
      markerPath,
      JSON.stringify({ expiresAtMs: expiredMarkerExpiry }),
    );

    const retry = signedPayload({
      requestId,
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(() =>
      validateIpcAuthRequest(retry, 'team', 'permission IPC'),
    ).toThrow(/replay/);
    expect(
      JSON.parse(fs.readFileSync(markerPath, 'utf-8')) as {
        expiresAtMs: number;
      },
    ).toEqual({ expiresAtMs: expiredMarkerExpiry });
  });

  it('allows at most one reservation when two workers race the same id', () => {
    const now = Date.now();
    const requestId = 'perm-two-worker-race';
    const markerPath = replayMarkerPath(`team::${requestId}`);
    fs.mkdirSync(path.dirname(markerPath), { recursive: true });
    fs.writeFileSync(markerPath, JSON.stringify({ expiresAtMs: now - 1 }));
    const workerRequests = [
      signedPayload({
        requestId,
        nonce: randomUUID(),
        expiresAt: new Date(now + 60_000).toISOString(),
      }),
      signedPayload({
        requestId,
        nonce: randomUUID(),
        expiresAt: new Date(now + 60_000).toISOString(),
      }),
    ];
    const outcomes: string[] = [];
    const attempt = (request: Record<string, unknown>) => {
      clearConsumedIpcRequestIds({ durable: false });
      try {
        validateIpcAuthRequest(request, 'team', 'permission IPC');
        outcomes.push('accepted');
      } catch {
        outcomes.push('rejected');
      }
    };
    const originalRmSync = fs.rmSync;
    let reentered = false;
    const rmSpy = vi
      .spyOn(fs, 'rmSync')
      .mockImplementation((target, options) => {
        if (String(target) === markerPath && !reentered) {
          reentered = true;
          attempt(workerRequests[1]);
        }
        originalRmSync(target, options);
      });
    try {
      attempt(workerRequests[0]);
      if (!reentered) attempt(workerRequests[1]);

      expect(outcomes).toHaveLength(2);
      expect(
        outcomes.filter((outcome) => outcome === 'accepted').length,
      ).toBeLessThanOrEqual(1);
    } finally {
      rmSpy.mockRestore();
      fs.rmSync(markerPath, { force: true });
    }
  });

  it('does not sweep an expired replay marker inside the freshness grace', async () => {
    vi.useFakeTimers();
    const now = Date.now();
    vi.setSystemTime(now);
    const replayDir = path.join(DATA_DIR, 'ipc-replay');
    const markerPath = path.join(replayDir, 'inside-grace.json');
    const sweepControlPath = path.join(replayDir, 'past-grace.json');
    fs.mkdirSync(replayDir, { recursive: true });
    fs.writeFileSync(
      markerPath,
      JSON.stringify({
        expiresAtMs: now - REPLAY_MARKER_SWEEP_GRACE_MS + 60_000,
      }),
    );
    fs.writeFileSync(
      sweepControlPath,
      JSON.stringify({
        expiresAtMs: now - REPLAY_MARKER_SWEEP_GRACE_MS - 1,
      }),
    );
    try {
      validateIpcAuthRequest(
        signedPayload({
          requestId: 'perm-inside-sweep-grace',
          nonce: randomUUID(),
          expiresAt: new Date(now + 60_000).toISOString(),
        }),
        'team',
        'permission IPC',
      );

      await vi.waitFor(
        () => {
          expect(fs.existsSync(sweepControlPath)).toBe(false);
        },
        { timeout: 2_000, interval: 50 },
      );

      expect(fs.existsSync(markerPath)).toBe(true);
    } finally {
      clearConsumedIpcRequestIds({ durable: 'consumed' });
      fs.rmSync(markerPath, { force: true });
      fs.rmSync(sweepControlPath, { force: true });
      vi.useRealTimers();
    }
  });

  it('rejects requests older than the freshness window before marker mutation', () => {
    const now = Date.now();
    const requestId = 'perm-stale-before-replay';
    const markerPath = replayMarkerPath(`team::${requestId}`);
    const markerStates = [
      now + IPC_REQUEST_MAX_AGE_MS,
      now - REPLAY_MARKER_SWEEP_GRACE_MS - 1,
    ];
    fs.mkdirSync(path.dirname(markerPath), { recursive: true });

    for (const expiresAtMs of markerStates) {
      fs.writeFileSync(markerPath, JSON.stringify({ expiresAtMs }));
      expect(() =>
        validateIpcAuthRequest(
          signedPayload({
            requestId,
            nonce: randomUUID(),
            expiresAt: new Date(now - IPC_REQUEST_MAX_AGE_MS - 1).toISOString(),
          }),
          'team',
          'permission IPC',
        ),
      ).toThrow(/freshness: expired request/);
      expect(
        JSON.parse(fs.readFileSync(markerPath, 'utf-8')) as {
          expiresAtMs: number;
        },
      ).toEqual({ expiresAtMs });
    }

    fs.rmSync(markerPath, { force: true });
  });

  it('reclaims a malformed replay marker whose mtime is past grace', async () => {
    vi.useFakeTimers();
    const now = Date.now();
    vi.setSystemTime(now);
    const replayDir = path.join(DATA_DIR, 'ipc-replay');
    const markerPath = path.join(replayDir, 'malformed-past-grace.json');
    fs.mkdirSync(replayDir, { recursive: true });
    fs.writeFileSync(markerPath, '{"expiresAtMs":');
    const pastGrace = new Date(now - REPLAY_MARKER_SWEEP_GRACE_MS - 60_000);
    fs.utimesSync(markerPath, pastGrace, pastGrace);
    try {
      validateIpcAuthRequest(
        signedPayload({
          requestId: 'perm-sweep-malformed-old',
          nonce: randomUUID(),
          expiresAt: new Date(now + 60_000).toISOString(),
        }),
        'team',
        'permission IPC',
      );

      await vi.waitFor(
        () => {
          expect(fs.existsSync(markerPath)).toBe(false);
        },
        { timeout: 2_000, interval: 50 },
      );
    } finally {
      clearConsumedIpcRequestIds({ durable: 'consumed' });
      fs.rmSync(markerPath, { force: true });
      vi.useRealTimers();
    }
  });

  it('retains a fresh malformed replay marker during a sweep', async () => {
    vi.useFakeTimers();
    const now = Date.now();
    vi.setSystemTime(now);
    const replayDir = path.join(DATA_DIR, 'ipc-replay');
    const markerPath = path.join(replayDir, 'malformed-inside-grace.json');
    const sweepControlPath = path.join(
      replayDir,
      'malformed-sweep-control.json',
    );
    fs.mkdirSync(replayDir, { recursive: true });
    fs.writeFileSync(markerPath, '{"expiresAtMs":');
    fs.writeFileSync(
      sweepControlPath,
      JSON.stringify({
        expiresAtMs: now - REPLAY_MARKER_SWEEP_GRACE_MS - 1,
      }),
    );
    try {
      validateIpcAuthRequest(
        signedPayload({
          requestId: 'perm-sweep-malformed-fresh',
          nonce: randomUUID(),
          expiresAt: new Date(now + 60_000).toISOString(),
        }),
        'team',
        'permission IPC',
      );

      await vi.waitFor(
        () => {
          expect(fs.existsSync(sweepControlPath)).toBe(false);
        },
        { timeout: 2_000, interval: 50 },
      );
      expect(fs.existsSync(markerPath)).toBe(true);
    } finally {
      clearConsumedIpcRequestIds({ durable: 'consumed' });
      fs.rmSync(markerPath, { force: true });
      fs.rmSync(sweepControlPath, { force: true });
      vi.useRealTimers();
    }
  });

  it('adaptively drains a large grace-expired replay backlog', async () => {
    vi.useFakeTimers();
    const now = Date.now();
    vi.setSystemTime(now);
    const replayDir = path.join(DATA_DIR, 'ipc-replay');
    fs.mkdirSync(replayDir, { recursive: true });
    const markerPrefix = `backlog-${randomUUID()}-`;
    const markerPaths: string[] = [];
    const marker = JSON.stringify({
      expiresAtMs: now - REPLAY_MARKER_SWEEP_GRACE_MS - 1,
    });
    for (let index = 0; index < 512; index += 1) {
      const markerPath = path.join(replayDir, `${markerPrefix}${index}.json`);
      markerPaths.push(markerPath);
      fs.writeFileSync(markerPath, marker);
    }
    try {
      validateIpcAuthRequest(
        signedPayload({
          requestId: 'perm-adaptive-sweep',
          nonce: randomUUID(),
          expiresAt: new Date(now + 60_000).toISOString(),
        }),
        'team',
        'permission IPC',
      );

      await vi.waitFor(
        () => {
          expect(
            fs
              .readdirSync(replayDir)
              .filter((file) => file.startsWith(markerPrefix)),
          ).toHaveLength(0);
        },
        { timeout: 8_000, interval: 50 },
      );
    } finally {
      clearConsumedIpcRequestIds({ durable: 'consumed' });
      for (const markerPath of markerPaths) {
        fs.rmSync(markerPath, { force: true });
      }
      vi.useRealTimers();
    }
  });

  it('continues sweeping after an unreadable replay marker', async () => {
    vi.useFakeTimers();
    const now = Date.now();
    vi.setSystemTime(now);
    const replayDir = path.join(DATA_DIR, 'ipc-replay');
    const markerPrefix = `unreadable-${randomUUID()}-`;
    const unreadablePath = path.join(replayDir, `${markerPrefix}0.json`);
    const healthyPaths = [1, 2].map((index) =>
      path.join(replayDir, `${markerPrefix}${index}.json`),
    );
    const expiredMarker = JSON.stringify({
      expiresAtMs: now - REPLAY_MARKER_SWEEP_GRACE_MS - 1,
    });
    fs.mkdirSync(replayDir, { recursive: true });
    fs.writeFileSync(unreadablePath, expiredMarker);
    for (const markerPath of healthyPaths) {
      fs.writeFileSync(markerPath, expiredMarker);
    }
    const unreadableError = Object.assign(new Error('unreadable marker'), {
      code: 'EACCES',
    });
    const originalReadFile = fs.promises.readFile;
    const originalStat = fs.promises.stat;
    const readFileSpy = vi
      .spyOn(fs.promises, 'readFile')
      .mockImplementation(((...args) =>
        String(args[0]) === unreadablePath
          ? Promise.reject(unreadableError)
          : Reflect.apply(
              originalReadFile,
              fs.promises,
              args,
            )) as typeof fs.promises.readFile);
    const statSpy = vi
      .spyOn(fs.promises, 'stat')
      .mockImplementation(((...args) =>
        String(args[0]) === unreadablePath
          ? Promise.reject(unreadableError)
          : Reflect.apply(
              originalStat,
              fs.promises,
              args,
            )) as typeof fs.promises.stat);
    try {
      validateIpcAuthRequest(
        signedPayload({
          requestId: `perm-sweep-${randomUUID()}`,
          nonce: randomUUID(),
          expiresAt: new Date(now + 60_000).toISOString(),
        }),
        'team',
        'permission IPC',
      );

      await vi.waitFor(
        () => {
          expect(
            healthyPaths.every((markerPath) => !fs.existsSync(markerPath)),
          ).toBe(true);
        },
        { timeout: 2_000, interval: 50 },
      );
      expect(fs.existsSync(unreadablePath)).toBe(true);
    } finally {
      readFileSpy.mockRestore();
      statSpy.mockRestore();
      clearConsumedIpcRequestIds({ durable: 'consumed' });
      fs.rmSync(unreadablePath, { force: true });
      for (const markerPath of healthyPaths) {
        fs.rmSync(markerPath, { force: true });
      }
      vi.useRealTimers();
    }
  });

  it('stops the replay-marker sweep timer during watcher cleanup', () => {
    vi.useFakeTimers();
    try {
      const request = signedPayload({
        requestId: 'perm-sweeper-lifecycle',
        nonce: randomUUID(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      validateIpcAuthRequest(request, 'team', 'permission IPC');
      expect(vi.getTimerCount()).toBe(1);

      stopIpcWatcher();

      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('performs bounded filesystem work with 5,000 replay markers', () => {
    const replayDir = path.join(DATA_DIR, 'ipc-replay');
    fs.mkdirSync(replayDir, { recursive: true });
    const markerPrefix = `padding-${randomUUID()}-`;
    const markerPaths: string[] = [];
    const marker = JSON.stringify({ expiresAtMs: Date.now() + 60_000 });
    for (let index = 0; index < 5_000; index += 1) {
      const markerPath = path.join(replayDir, `${markerPrefix}${index}.json`);
      markerPaths.push(markerPath);
      fs.writeFileSync(markerPath, marker);
    }

    const readdirSpy = vi.spyOn(fs, 'readdirSync');
    const readSpy = vi.spyOn(fs, 'readFileSync');
    const mkdirSpy = vi.spyOn(fs, 'mkdirSync');
    const lstatSpy = vi.spyOn(fs, 'lstatSync');
    const chmodSpy = vi.spyOn(fs, 'chmodSync');
    const writeSpy = vi.spyOn(fs, 'writeFileSync');
    const rmSpy = vi.spyOn(fs, 'rmSync');
    try {
      validateIpcAuthRequest(
        signedPayload({
          requestId: 'bounded-5000',
          nonce: randomUUID(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        }),
        'team',
        'permission IPC',
      );

      const targetsReplayStore = (call: unknown[]): boolean =>
        typeof call[0] === 'string' && call[0].startsWith(replayDir);
      expect(readdirSpy.mock.calls.filter(targetsReplayStore)).toHaveLength(0);
      expect(readSpy.mock.calls.filter(targetsReplayStore)).toHaveLength(0);
      expect(rmSpy.mock.calls.filter(targetsReplayStore)).toHaveLength(0);
      expect(mkdirSpy.mock.calls.filter(targetsReplayStore)).toHaveLength(1);
      expect(lstatSpy.mock.calls.filter(targetsReplayStore)).toHaveLength(1);
      expect(chmodSpy.mock.calls.filter(targetsReplayStore)).toHaveLength(1);
      expect(writeSpy.mock.calls.filter(targetsReplayStore)).toHaveLength(1);
      const totalReplayStoreOperations = [
        readdirSpy,
        readSpy,
        mkdirSpy,
        lstatSpy,
        chmodSpy,
        writeSpy,
        rmSpy,
      ].reduce(
        (total, spy) =>
          total + spy.mock.calls.filter(targetsReplayStore).length,
        0,
      );
      expect(totalReplayStoreOperations).toBe(4);
    } finally {
      readdirSpy.mockRestore();
      readSpy.mockRestore();
      mkdirSpy.mockRestore();
      lstatSpy.mockRestore();
      chmodSpy.mockRestore();
      writeSpy.mockRestore();
      rmSpy.mockRestore();
      for (const markerPath of markerPaths) {
        fs.rmSync(markerPath, { force: true });
      }
    }
  });
});

describe('parseIpcMessage', () => {
  afterEach(() => {
    clearConsumedIpcRequestIds({ durable: 'consumed' });
    stopIpcWatcher();
  });

  it('keeps signed app scope and defaults source-less refs to FileArtifact', () => {
    const payload = {
      type: 'message',
      requestId: 'msg-1',
      chatJid: 'tg:team',
      text: 'See attached report.',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      context: {
        appId: 'app:test',
        agentId: 'agent:test',
        providerAccountId: 'provider-account:slack:a',
      },
      files: [
        {
          source: 'artifact',
          scope: 'reports',
          path: 'daily.md',
          version: 2,
        },
        { source: 'workspace', path: 'summary.txt' },
        { path: 'source-less.txt' },
        { scope: 'ignored' },
      ],
    };

    expect(parseIpcMessage(signedPayload(payload), 'team')).toMatchObject({
      appId: 'app:test',
      providerAccountId: 'provider-account:slack:a',
      chatJid: 'tg:team',
      text: 'See attached report.',
      files: [
        {
          source: 'artifact',
          scope: 'reports',
          path: 'daily.md',
          version: 2,
        },
        { source: 'workspace', path: 'summary.txt' },
        { source: 'artifact', path: 'source-less.txt' },
      ],
    });
  });

  it.each([
    ['unknown', 'remote'],
    ['malformed', 42],
  ])('rejects %s IPC message file sources loudly', (label, source) => {
    const payload = {
      type: 'message',
      requestId: `msg-invalid-source-${label}`,
      chatJid: 'tg:team',
      text: 'See attached report.',
      nonce: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      files: [{ source, path: 'report.txt' }],
    };

    expect(() => parseIpcMessage(signedPayload(payload), 'team')).toThrow(
      'Invalid IPC message file source',
    );
  });
});

describe('appendOwnedFileArtifactDegradeText', () => {
  it('resolves owned file artifacts into message attachments', async () => {
    const listFileArtifacts = vi.fn(async () => [
      {
        id: 'artifact-1',
        virtualScope: 'reports',
        virtualPath: 'daily.md',
        version: 2,
        contentHash: 'sha256:abc',
        sizeBytes: 1_024,
        contentType: 'text/markdown',
        createdAt: '2026-06-23T00:00:00.000Z',
      },
    ]);
    const readFileArtifact = vi.fn(async () => ({
      artifact: {
        id: 'artifact-1',
        virtualScope: 'reports',
        virtualPath: 'daily.md',
        version: 2,
        contentHash: 'sha256:abc',
        sizeBytes: 1_024,
        contentType: 'text/markdown',
        createdAt: '2026-06-23T00:00:00.000Z',
      },
      content: '# report',
    }));

    await expect(
      resolveOwnedFileArtifactMessage({
        deps: {
          getFileArtifactStore: () =>
            ({
              listFileArtifacts,
              readFileArtifact,
            }) as never,
        },
        appId: 'app:test',
        sourceAgentFolder: 'team',
        text: 'See attached report.',
        files: [{ source: 'artifact', scope: 'reports', path: 'daily.md' }],
      }),
    ).resolves.toMatchObject({
      text: 'See attached report.\n\nAttachments:\n- daily.md (text/markdown, 1024 bytes)',
      files: [
        {
          filename: 'daily.md',
          contentType: 'text/markdown',
          sizeBytes: 1_024,
        },
      ],
    });

    expect(listFileArtifacts).toHaveBeenCalledWith(
      expect.objectContaining({
        appId: 'app:test',
        virtualScope: 'reports',
        virtualPath: 'daily.md',
        limit: 1,
      }),
    );
    expect(readFileArtifact).toHaveBeenCalledWith(
      expect.objectContaining({
        appId: 'app:test',
        virtualScope: 'reports',
        virtualPath: 'daily.md',
        version: 2,
      }),
    );
  });

  it('does not read oversized file artifact content into memory', async () => {
    const listFileArtifacts = vi.fn(async () => [
      {
        id: 'artifact-large',
        virtualScope: 'reports',
        virtualPath: 'large.bin',
        version: 1,
        contentHash: 'sha256:large',
        sizeBytes: 26 * 1024 * 1024,
        contentType: 'application/octet-stream',
        createdAt: '2026-06-23T00:00:00.000Z',
      },
    ]);
    const readFileArtifact = vi.fn();

    await expect(
      resolveOwnedFileArtifactMessage({
        deps: {
          getFileArtifactStore: () =>
            ({
              listFileArtifacts,
              readFileArtifact,
            }) as never,
        },
        appId: 'app:test',
        sourceAgentFolder: 'team',
        text: 'See attached report.',
        files: [{ source: 'artifact', scope: 'reports', path: 'large.bin' }],
      }),
    ).resolves.toEqual({
      text: 'See attached report.\n\nAttachments:\n- Attachment unavailable: exceeds 25 MB',
    });
    expect(readFileArtifact).not.toHaveBeenCalled();
  });

  it('keeps the base message when file artifact storage is unavailable', async () => {
    await expect(
      appendOwnedFileArtifactDegradeText({
        deps: {},
        appId: 'app:test',
        sourceAgentFolder: 'team',
        text: 'Ship the note.',
        files: [{ source: 'artifact', path: 'daily.md' }],
      }),
    ).resolves.toBe(
      'Ship the note.\n\nAttachments:\n- Attachment unavailable: FileArtifact store unavailable',
    );
  });

  it('keeps the base message when a file reference is invalid', async () => {
    await expect(
      appendOwnedFileArtifactDegradeText({
        deps: {
          getFileArtifactStore: () => ({ readFileArtifact: vi.fn() }) as never,
        },
        appId: 'app:test',
        sourceAgentFolder: 'team',
        text: 'Ship the note.',
        files: [{ source: 'artifact', path: '../secret.txt' }],
      }),
    ).resolves.toBe(
      'Ship the note.\n\nAttachments:\n- Attachment unavailable: invalid path: File artifact path must be a safe relative virtual path without empty, dot, dot-dot, absolute, or drive segments.',
    );
  });
});
