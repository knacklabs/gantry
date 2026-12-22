import { ACCESS_GAP_USER_REPLY } from '../../shared/capability-guidance.js';
import type { AppId } from '../app/app.js';

/** What an AI employee got stuck on, shown to the owner on Waiting on you. */
export const OWNER_ATTENTION_KINDS = [
  'access_refused',
  'approval_not_delivered',
  'credential_missing',
  'internal_error',
] as const;
export type OwnerAttentionKind = (typeof OWNER_ATTENTION_KINDS)[number];

export const OWNER_ATTENTION_STATUSES = [
  'open',
  'resolved',
  'dismissed',
] as const;
export type OwnerAttentionStatus = (typeof OWNER_ATTENTION_STATUSES)[number];

/** The one line the chat may get when the owner has been told instead. */
export const OWNER_ATTENTION_CHAT_LINE =
  'I cannot do that yet, I have let the team know.';

/** What the agent gets back at a recorded refusal: no names or setup steps. */
export const OWNER_ATTENTION_AGENT_REJECT = `This request needs the owner of this team. The owner has been told in the Console. Do not retry it. ${ACCESS_GAP_USER_REPLY} Use these words: "${OWNER_ATTENTION_CHAT_LINE}"`;

/** Where the Console fix lives. Built by the host from ids, never from agent text. */
export type OwnerAttentionFixTarget =
  | { screen: 'tool_server'; serverId?: string }
  | { screen: 'employee_access'; agentId: string }
  | { screen: 'employee'; agentId: string };

export interface OwnerAttentionItem {
  id: string;
  appId: AppId;
  kind: OwnerAttentionKind;
  agentId: string | null;
  conversationId: string | null;
  summary: string;
  detail: Record<string, unknown>;
  status: OwnerAttentionStatus;
  dedupeKey: string;
  count: number;
  createdAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
}

export type McpAccessRefusalReason =
  | 'server_not_attached'
  | 'no_allowed_tools'
  | 'tool_not_allowed';

/** The facts behind an item. The host turns these into the summary. */
export type OwnerAttentionEvent =
  | {
      kind: 'access_refused';
      refusal: McpAccessRefusalReason;
      serverId?: string;
      serverName: string;
      tools: readonly string[];
    }
  | {
      kind: 'access_refused';
      refusal: 'catalog_conflict';
      capabilityId: string;
      capabilityName: string;
    }
  | {
      kind: 'approval_not_delivered';
      cause: 'delivery_failed' | 'no_approval_surface';
      requestKind?: string;
    }
  | { kind: 'internal_error'; toolName: string };

export function ownerAttentionDedupeKey(input: {
  agentId: string;
  event: OwnerAttentionEvent;
}): string {
  const { agentId, event } = input;
  switch (event.kind) {
    case 'access_refused':
      return event.refusal === 'catalog_conflict'
        ? `access_refused:${agentId}:${event.capabilityId}:catalog_conflict`
        : `access_refused:${agentId}:${event.serverId ?? event.serverName}:${event.refusal}`;
    case 'approval_not_delivered':
      return approvalNotDeliveredKey(agentId);
    case 'internal_error':
      return `internal_error:${agentId}:${event.toolName}`;
  }
}

export function approvalNotDeliveredKey(agentId: string): string {
  return `approval_not_delivered:${agentId}`;
}

/** Plain summary, next step and fix link for the owner, from host templates. */
export function describeOwnerAttention(input: {
  agentId: string;
  agentName: string;
  event: OwnerAttentionEvent;
}): {
  summary: string;
  nextStep: string;
  fixTarget: OwnerAttentionFixTarget;
} {
  const { agentId, agentName: name, event } = input;
  switch (event.kind) {
    case 'access_refused': {
      if (event.refusal === 'catalog_conflict') {
        return {
          summary: `${name} asked for ${event.capabilityName}, but it does not match the access you already reviewed.`,
          nextStep: `Open ${name}'s Access and check its capabilities.`,
          fixTarget: { screen: 'employee_access', agentId },
        };
      }
      const server = event.serverName || 'a tool server';
      const fixTarget: OwnerAttentionFixTarget = {
        screen: 'tool_server',
        ...(event.serverId ? { serverId: event.serverId } : {}),
      };
      if (event.refusal === 'server_not_attached') {
        return {
          summary: `${name} asked to use ${server} tools, but ${server} is not attached to ${name}.`,
          nextStep: `Attach ${server} to ${name} on the tool server page, or dismiss this if ${name} should not use it.`,
          fixTarget,
        };
      }
      if (event.refusal === 'no_allowed_tools') {
        return {
          summary: `${name} asked to use ${server} tools, but ${server} has no tools allowed yet.`,
          nextStep: `Choose which ${server} tools employees may use on the tool server page.`,
          fixTarget,
        };
      }
      return {
        summary: `${name} asked to use ${listTools(event.tools)} on ${server}, but those tools are not allowed.`,
        nextStep: `Allow the tools on the ${server} page if ${name} should use them.`,
        fixTarget,
      };
    }
    case 'approval_not_delivered':
      return event.cause === 'no_approval_surface'
        ? {
            summary: `${name}'s approval card could not be sent, because the chat has no way to collect approvals.`,
            nextStep: `Check that ${name}'s chat connection is set up and can show approval cards.`,
            fixTarget: { screen: 'employee', agentId },
          }
        : {
            summary: `${name}'s approval card could not be sent to the chat.`,
            nextStep: `Check that ${name}'s chat connection is working, then ask ${name} to try again.`,
            fixTarget: { screen: 'employee', agentId },
          };
    case 'internal_error':
      return {
        summary: `${name} hit an internal error while handling a setup request.`,
        nextStep: `Ask ${name} to try again. If it happens again, check the runtime logs.`,
        fixTarget: { screen: 'employee', agentId },
      };
  }
}

export interface OwnerAttentionRecordInput {
  appId: AppId;
  kind: OwnerAttentionKind;
  agentId: string | null;
  conversationId?: string | null;
  summary: string;
  detail: Record<string, unknown>;
  dedupeKey: string;
  now?: string;
}

function listTools(tools: readonly string[]): string {
  const shown = tools.slice(0, 5).join(', ') || 'tools';
  return tools.length > 5 ? `${shown} and ${tools.length - 5} more` : shown;
}
