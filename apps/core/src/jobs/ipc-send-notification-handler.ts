import {
  SEND_NOTIFICATION_DESTINATION_MAX,
  SEND_NOTIFICATION_TEXT_MAX,
  notificationDeliveryUnconfirmed,
  notificationLiveTurnRequired,
} from '../application/core-tools/send-notification.js';
import type { AgentId } from '../domain/agent/agent.js';
import type { AppId } from '../domain/app/app.js';
import { getIpcResponseOrigin } from '../runtime/ipc-auth.js';
import { resolveRunnerIpcRoute } from '../runtime/ipc-route-authorization.js';
import { permissionRunRestriction } from '../runtime/permission-decision-coordinator.js';
import {
  createTaskResponder,
  TASK_IPC_RESPONSE_ID_PATTERN,
  toTrimmedString,
} from './ipc-shared.js';
import type { TaskHandler } from './ipc-types.js';

export const sendNotificationTaskHandler: TaskHandler = async ({
  data,
  sourceAgentFolder,
  conversationBindings,
  deps,
}) => {
  const { taskId, authThreadId, responseKeyId, appId, agentId, chatJid } = data;
  if (!taskId || !TASK_IPC_RESPONSE_ID_PATTERN.test(taskId) || !responseKeyId)
    return;

  const { accept, reject } = createTaskResponder(
    sourceAgentFolder,
    taskId,
    authThreadId,
    responseKeyId,
  );
  const run = permissionRunRestriction({ sourceAgentFolder, responseKeyId });
  const turnOrigin = getIpcResponseOrigin(
    sourceAgentFolder,
    authThreadId,
    responseKeyId,
  );
  if (
    !appId ||
    !agentId ||
    !chatJid ||
    !run?.runId ||
    run.runKind !== 'interactive' ||
    run.hideAuthorityTools ||
    run.jobId ||
    run.parentTaskId ||
    turnOrigin?.chatJid !== chatJid ||
    turnOrigin.providerAccountId !== data.providerAccountId
  ) {
    reject(
      notificationLiveTurnRequired.message,
      notificationLiveTurnRequired.category,
    );
    return;
  }

  let origin: ReturnType<typeof resolveRunnerIpcRoute>;
  try {
    origin = resolveRunnerIpcRoute({
      routes: conversationBindings,
      sourceAgentFolder,
      targetJid: chatJid,
      threadId: authThreadId,
      providerAccountId: data.providerAccountId,
    });
  } catch {
    reject(
      notificationLiveTurnRequired.message,
      notificationLiveTurnRequired.category,
    );
    return;
  }
  if (origin.providerAccountId !== turnOrigin.providerAccountId) {
    reject(
      notificationLiveTurnRequired.message,
      notificationLiveTurnRequired.category,
    );
    return;
  }

  const destination = toTrimmedString(data.payload?.destination, {
    maxLen: SEND_NOTIFICATION_DESTINATION_MAX,
  });
  const text = toTrimmedString(data.payload?.text, {
    maxLen: SEND_NOTIFICATION_TEXT_MAX,
  });
  if (!destination || !text || Object.keys(data.payload ?? {}).length !== 2) {
    reject(
      `Use a destination of 1 to ${SEND_NOTIFICATION_DESTINATION_MAX} characters and text of 1 to ${SEND_NOTIFICATION_TEXT_MAX} characters.`,
      'validation',
    );
    return;
  }

  if (!deps.sendNotification) {
    reject(
      notificationDeliveryUnconfirmed.message,
      notificationDeliveryUnconfirmed.category,
    );
    return;
  }
  const result = await deps.sendNotification(
    { destination, text },
    {
      appId: appId as AppId,
      agentId: agentId as AgentId,
      runId: run.runId,
      chatJid: origin.targetJid,
      providerAccountId: origin.providerAccountId,
    },
  );
  if (!result.ok) {
    reject(result.message, result.category);
    return;
  }
  const channel = result.channelName
    ? `#${result.channelName} (${result.channelId})`
    : result.channelId;
  accept(
    `${result.providerLabel} accepted the notification for ${channel} with message reference ${result.messageRef}.`,
  );
};
