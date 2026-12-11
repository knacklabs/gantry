import { randomUUID } from 'node:crypto';

import { ApplicationError } from '../application/common/application-error.js';
import { resolveDurablePermissionInteraction } from '../application/interactions/durable-interaction-handler.js';
import type { JobNotificationRouteApprovalDeps } from '../application/jobs/job-management-helpers.js';
import type { PermissionApprovalRequest } from '../domain/types.js';
import { IPC_INTERACTION_RETENTION_TTL_MS } from '../shared/ipc-interaction-lifetime.js';
import { getPermissionTimeoutMs } from '../shared/permission-timeout.js';
import { rejectDisallowedSchedulerMutation } from './ipc-scheduler-mutation-authority.js';
import type { TaskContext } from './ipc-types.js';

export function jobNotificationRouteApproval(
  context: TaskContext,
): JobNotificationRouteApprovalDeps {
  return {
    async approveJobNotificationRoutes(input) {
      const origin = input.authenticatedContext;
      const requestId = `job-notification-routes-${randomUUID()}`;
      const title = 'Approve job notification destinations';
      const timeoutMs = getPermissionTimeoutMs('interactive');
      const request: PermissionApprovalRequest = {
        requestId,
        appId: context.data.appId,
        agentId: context.data.agentId,
        sourceAgentFolder: context.sourceAgentFolder,
        targetJid: origin.conversationJid,
        approvalContextJid: origin.conversationJid,
        threadId: origin.threadId ?? undefined,
        providerAccountId: origin.providerAccountId ?? undefined,
        requestFamily: 'review',
        permissionLane: 'interactive',
        expiresAt: new Date(
          Date.now() +
            Math.min(
              timeoutMs || IPC_INTERACTION_RETENTION_TTL_MS,
              IPC_INTERACTION_RETENTION_TTL_MS,
            ),
        ).toISOString(),
        decisionPolicy: 'same_channel',
        decisionOptions: ['allow_once', 'cancel'],
        toolName: context.data.type,
        title,
        displayName: title,
        interaction: {
          id: requestId,
          title,
          body: 'Allow once to save these destinations for this job.',
          details: [
            { label: 'Job', value: input.jobName },
            ...input.requestedRoutes.map((route) => ({
              label: 'Destination',
              value: [
                route.conversationJid,
                route.threadId ? `thread ${route.threadId}` : null,
                route.providerAccountId
                  ? `account ${route.providerAccountId}`
                  : null,
                route.label,
              ]
                .filter(Boolean)
                .join(' · '),
            })),
          ],
        },
        toolInput: {
          jobId: input.jobId,
          operation: input.operation,
          notificationRoutes: input.requestedRoutes,
        },
      };
      const result = await context.deps.requestPermissionApproval(request);
      if (result.kind === 'delivery_failure') {
        const reason =
          'Gantry could not send the approval request. Check this chat connection and try again.';
        if (result.delivered === 'no') {
          await resolveDurablePermissionInteraction({
            request,
            sourceAgentFolder: context.sourceAgentFolder,
            decision: { approved: false, mode: 'cancel', reason },
          });
        }
        throw new ApplicationError('FORBIDDEN', reason);
      }

      const { decision } = result;
      const resolved = await resolveDurablePermissionInteraction({
        request,
        sourceAgentFolder: context.sourceAgentFolder,
        decision,
      });
      if (!resolved) {
        throw new ApplicationError(
          'FORBIDDEN',
          'Gantry could not confirm the approval. Request the destination change again.',
        );
      }
      if (
        !decision.approved ||
        decision.mode !== 'allow_once' ||
        !decision.decidedBy
      ) {
        return { approved: false };
      }
      rejectDisallowedSchedulerMutation(context, (error) => {
        throw new ApplicationError('FORBIDDEN', error);
      });
      return {
        approved: true,
        approvedConversationJid: origin.conversationJid,
      };
    },
  };
}
