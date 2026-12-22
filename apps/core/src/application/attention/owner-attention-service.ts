import type { AppId } from '../../domain/app/app.js';
import {
  approvalNotDeliveredKey,
  describeOwnerAttention,
  type OwnerAttentionEvent,
  type OwnerAttentionItem,
  ownerAttentionDedupeKey,
} from '../../domain/attention/owner-attention.js';
import type { PermissionApprovalRequest } from '../../domain/permission-approval-request.js';
import type { PermissionApprovalResult } from '../../domain/permission-approval-result.js';
import type {
  AgentRepository,
  OwnerAttentionRepository,
} from '../../domain/ports/repositories.js';
import { logger } from '../../infrastructure/logging/logger.js';
import { redactSensitiveText } from '../../shared/sensitive-material.js';

const AGENT_REASON_MAX = 500;
const SUMMARY_MAX = 1000;

export interface OwnerAttentionReport {
  appId: AppId;
  agentId: string;
  conversationId?: string;
  event: OwnerAttentionEvent;
  /** The agent's own words. Untrusted: stored redacted, capped, detail only. */
  agentReason?: string;
  now?: string;
}

/**
 * Records what AI employees get stuck on for the owner. Recording sits on
 * refusal and failure paths, so it never throws to the caller.
 */
export class OwnerAttentionService {
  /** Repositories are read per call: storage may not be ready at wiring time. */
  constructor(
    private readonly repositories: () => {
      ownerAttention: OwnerAttentionRepository;
      agents?: Pick<AgentRepository, 'getAgent'>;
    },
  ) {}

  async record(report: OwnerAttentionReport): Promise<void> {
    try {
      const agentName = await this.agentName(report.agentId);
      const described = describeOwnerAttention({
        agentId: report.agentId,
        agentName,
        event: report.event,
      });
      const { kind, ...facts } = report.event;
      const agentReason = report.agentReason?.trim();
      const detail = redactDeep({
        ...facts,
        nextStep: described.nextStep,
        fixTarget: described.fixTarget,
        ...(agentReason
          ? { reason: agentReason.slice(0, AGENT_REASON_MAX) }
          : {}),
      }) as Record<string, unknown>;
      await this.repositories().ownerAttention.record({
        appId: report.appId,
        kind,
        agentId: report.agentId,
        conversationId: report.conversationId ?? null,
        summary: redactSensitiveText(described.summary).slice(0, SUMMARY_MAX),
        detail,
        dedupeKey: dedupeKeyFor(report),
        now: report.now,
      });
    } catch (err) {
      logger.warn(
        { err, appId: report.appId, kind: report.event.kind },
        'Failed to record owner attention item',
      );
    }
  }

  /** Clears open items once their cause is fixed. Never throws. */
  async resolve(input: {
    appId: AppId;
    keyPrefix: string;
    now?: string;
  }): Promise<void> {
    try {
      await this.repositories().ownerAttention.resolveByKeyPrefix({
        appId: input.appId,
        prefix: input.keyPrefix,
        now: input.now,
      });
    } catch (err) {
      logger.warn(
        { err, appId: input.appId },
        'Failed to resolve owner attention items',
      );
    }
  }

  /**
   * A stored login clears the secret's own item, and each tool server item
   * whose other logins `isStored` confirms are stored too. Never throws.
   */
  async resolveCredential(input: {
    appId: AppId;
    name: string;
    isStored: (name: string) => Promise<boolean>;
    now?: string;
  }): Promise<void> {
    try {
      const open = await this.repositories().ownerAttention.listOpen({
        appId: input.appId,
        limit: 500,
      });
      const keys = new Set<string>();
      for (const item of open) {
        if (item.kind !== 'credential_missing') continue;
        if (item.detail.name === input.name) {
          keys.add(item.dedupeKey);
          continue;
        }
        const names = Array.isArray(item.detail.names)
          ? item.detail.names.filter(
              (name): name is string => typeof name === 'string',
            )
          : [];
        if (!names.includes(input.name)) continue;
        const others = names.filter((name) => name !== input.name);
        const stored = await Promise.all(others.map(input.isStored));
        if (stored.every(Boolean)) keys.add(item.dedupeKey);
      }
      for (const keyPrefix of keys) {
        await this.resolve({ appId: input.appId, keyPrefix, now: input.now });
      }
    } catch (err) {
      logger.warn(
        { err, appId: input.appId },
        'Failed to resolve owner attention login items',
      );
    }
  }

  listOpen(input: {
    appId: AppId;
    limit?: number;
  }): Promise<OwnerAttentionItem[]> {
    return this.repositories().ownerAttention.listOpen(input);
  }

  countOpen(input: { appId: AppId }): Promise<number> {
    return this.repositories().ownerAttention.countOpen(input);
  }

  dismiss(input: { appId: AppId; id: string }): Promise<boolean> {
    return this.repositories().ownerAttention.dismiss(input);
  }

  private async agentName(agentId: string): Promise<string> {
    try {
      const agent = await this.repositories().agents?.getAgent(
        agentId as never,
      );
      return agent?.name?.trim() || 'An employee';
    } catch {
      return 'An employee';
    }
  }
}

type ApprovalRequester = {
  (
    request: PermissionApprovalRequest,
    onPromptDelivered?: (messageId: string) => void,
  ): Promise<PermissionApprovalResult>;
  cancel: (...args: never[]) => unknown;
};

/**
 * Every channel approval card goes through this requester, so one wrapper
 * records each card that could not reach the chat, and a decided card clears
 * that item again.
 */
export function recordUndeliveredApprovalCards<T extends ApprovalRequester>(
  requester: T,
  ownerAttention: Pick<OwnerAttentionService, 'record' | 'resolve'>,
  options: { appId?: AppId } = {},
): T {
  const wrapped = async (
    request: PermissionApprovalRequest,
    onPromptDelivered?: (messageId: string) => void,
  ): Promise<PermissionApprovalResult> => {
    const result = await requester(request, onPromptDelivered);
    const appId = (request.appId || options.appId) as AppId | undefined;
    if (!request.agentId || !appId) return result;
    if (result.kind === 'delivery_failure') {
      await ownerAttention.record({
        appId,
        agentId: request.agentId,
        conversationId: request.targetJid,
        event: {
          kind: 'approval_not_delivered',
          cause: 'delivery_failed',
          requestKind: request.toolName,
        },
      });
    } else {
      await ownerAttention.resolve({
        appId,
        keyPrefix: approvalNotDeliveredKey(request.agentId),
      });
    }
    return result;
  };
  return Object.assign(wrapped, {
    cancel: requester.cancel.bind(requester),
  }) as unknown as T;
}

function dedupeKeyFor(report: OwnerAttentionReport): string {
  const key = ownerAttentionDedupeKey({
    agentId: report.agentId,
    event: report.event,
  });
  // A refused server's name comes from the agent, so that key is redacted.
  // Login keys hold only validated names, and `secret:` must stay as written.
  return report.event.kind === 'access_refused'
    ? redactSensitiveText(key)
    : key;
}

function redactDeep(value: unknown): unknown {
  if (typeof value === 'string') return redactSensitiveText(value);
  if (Array.isArray(value)) return value.map(redactDeep);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactDeep(item)]),
    );
  }
  return value;
}
