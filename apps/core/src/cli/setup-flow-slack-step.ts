import * as p from '@clack/prompts';
import {
  SLACK_OPTIONAL_BOT_SCOPES,
  SLACK_REQUIRED_BOT_SCOPES,
} from './slack-install-scopes.js';
import {
  normalizeSlackChatJid,
  validateSlackAppToken,
  validateSlackBotToken,
  verifySlackChatAccess,
} from './slack.js';
import { listSlackRecentChats } from './slack-chat-discovery.js';
import { DEFAULT_AGENT_CLI_NAME } from './main-agent.js';
import {
  type FlowAction,
  isInputFlowControl,
  parseInputFlowControl,
} from './setup-flow-control.js';
import { chooseProgressAction, setupBlocked } from './setup-flow-prompts.js';
import {
  normalizeSlackPermissionApproverIds,
  validateSlackPermissionApproverIdsInput,
} from './setup-slack-approvers.js';
import type { SetupDraft } from './setup-flow-state.js';

export async function runSlackStep(draft: SetupDraft): Promise<FlowAction> {
  if (draft.primaryProvider !== 'slack') {
    return { type: 'next' };
  }
  p.note(
    [
      '1. Create a Slack app from app settings for the target workspace.',
      '2. Add a bot user and bot scopes for posting, conversation discovery, and message events.',
      `   Required bot scopes: ${SLACK_REQUIRED_BOT_SCOPES.join(', ')}.`,
      `   Optional bot scopes: ${SLACK_OPTIONAL_BOT_SCOPES.join(', ')}.`,
      '3. Enable Socket Mode and generate an app-level token with connections:write.',
      '4. For Slack DMs, enable App Home > Messages Tab and allow users to send messages from the tab.',
      '5. Install or reinstall the app to the workspace after changing any scope or App Home setting; existing installations need reauthorization.',
      '6. Invite the app to the target channel or DM it once before discovery.',
      'Docs: https://docs.slack.dev/apis/events-api/using-socket-mode/',
    ].join('\n'),
    'Slack app setup',
  );

  let botToken = draft.slackBotToken;
  while (true) {
    if (botToken) {
      const tokenChoice = await p.select({
        message: 'Slack bot token',
        options: [
          {
            value: 'use_saved',
            label: 'Use saved token (Recommended)',
            hint: 'Reuse the token already found in this runtime home.',
          },
          {
            value: 'enter_new',
            label: 'Enter a new bot token',
          },
          {
            value: 'back',
            label: 'Back',
          },
          {
            value: 'resume',
            label: 'Resume Later',
          },
          {
            value: 'cancel',
            label: 'Cancel Setup',
          },
        ],
      });
      if (p.isCancel(tokenChoice)) return { type: 'resume' };
      if (tokenChoice === 'back') return { type: 'back' };
      if (tokenChoice === 'resume') return { type: 'resume' };
      if (tokenChoice === 'cancel') return { type: 'cancel' };
      if (tokenChoice === 'enter_new') botToken = '';
    }

    if (!botToken) {
      const entered = await p.password({
        message:
          'Paste your Slack bot token (xoxb-...) (/back, /resume, /cancel)',
        validate: (value) => {
          const trimmed = String(value ?? '').trim();
          if (isInputFlowControl(trimmed)) return undefined;
          return trimmed ? undefined : 'Slack bot token is required.';
        },
      });
      if (p.isCancel(entered)) return { type: 'resume' };
      const control = parseInputFlowControl(entered);
      if (control) return control;
      botToken = String(entered).trim();
    }

    const botValidation = await validateSlackBotToken(botToken);
    if (!botValidation.ok) {
      p.note(
        setupBlocked(
          botValidation.message,
          botValidation.nextAction || 'choose Try token again.',
        ),
        'Blocked',
      );
      const retryChoice = await p.select({
        message: 'What do you want to do?',
        options: [
          { value: 'retry', label: 'Try token again (Recommended)' },
          { value: 'back', label: 'Back' },
          { value: 'resume', label: 'Resume Later' },
          { value: 'cancel', label: 'Cancel Setup' },
        ],
      });
      if (p.isCancel(retryChoice)) return { type: 'resume' };
      if (retryChoice === 'retry') {
        botToken = '';
        continue;
      }
      if (retryChoice === 'back') return { type: 'back' };
      if (retryChoice === 'resume') return { type: 'resume' };
      return { type: 'cancel' };
    }
    draft.slackBotToken = botToken;
    p.log.success(botValidation.message);

    let appToken = draft.slackAppToken;
    if (appToken) {
      const appChoice = await p.select({
        message: 'Slack app token',
        options: [
          {
            value: 'use_saved',
            label: 'Use saved token (Recommended)',
          },
          {
            value: 'enter_new',
            label: 'Enter a new app token',
          },
          {
            value: 'back',
            label: 'Back',
          },
          {
            value: 'resume',
            label: 'Resume Later',
          },
          {
            value: 'cancel',
            label: 'Cancel Setup',
          },
        ],
      });
      if (p.isCancel(appChoice)) return { type: 'resume' };
      if (appChoice === 'back') return { type: 'back' };
      if (appChoice === 'resume') return { type: 'resume' };
      if (appChoice === 'cancel') return { type: 'cancel' };
      if (appChoice === 'enter_new') appToken = '';
    }

    if (!appToken) {
      const entered = await p.password({
        message:
          'Paste your Slack app token (xapp-...) for Socket Mode (/back, /resume, /cancel)',
        validate: (value) => {
          const trimmed = String(value ?? '').trim();
          if (isInputFlowControl(trimmed)) return undefined;
          return trimmed ? undefined : 'Slack app token is required.';
        },
      });
      if (p.isCancel(entered)) return { type: 'resume' };
      const control = parseInputFlowControl(entered);
      if (control) return control;
      appToken = String(entered).trim();
    }

    const appValidation = await validateSlackAppToken(appToken);
    if (!appValidation.ok) {
      p.note(
        setupBlocked(
          appValidation.message,
          appValidation.nextAction || 'choose Try app token again.',
        ),
        'Blocked',
      );
      const retryChoice = await p.select({
        message: 'What do you want to do?',
        options: [
          { value: 'retry', label: 'Try app token again (Recommended)' },
          { value: 'back', label: 'Back' },
          { value: 'resume', label: 'Resume Later' },
          { value: 'cancel', label: 'Cancel Setup' },
        ],
      });
      if (p.isCancel(retryChoice)) return { type: 'resume' };
      if (retryChoice === 'retry') {
        draft.slackAppToken = '';
        continue;
      }
      if (retryChoice === 'back') return { type: 'back' };
      if (retryChoice === 'resume') return { type: 'resume' };
      return { type: 'cancel' };
    }
    draft.slackAppToken = appToken;
    p.log.success(appValidation.message);

    let normalizedJid = '';
    let selectedConversationLabel = '';
    let cursor: string | undefined;
    while (true) {
      const discoverySpinner = p.spinner();
      discoverySpinner.start('Looking for accessible Slack conversations...');
      const discovered = await listSlackRecentChats({
        botToken,
        cursor,
        limit: 100,
      });
      if (
        discovered.ok &&
        (discovered.chats.length > 0 || discovered.nextCursor)
      ) {
        discoverySpinner.stop(
          `Found ${discovered.chats.length} conversations.`,
        );
        const selected = await p.select({
          message: 'Choose the Slack conversation for Gantry',
          options: [
            ...discovered.chats.map((chat) => ({
              value: chat.chatJid,
              label: `${chat.chatTitle} (${chat.chatJid.replace(/^sl:/, '')})`,
              hint: chat.chatType,
            })),
            ...(discovered.nextCursor
              ? [{ value: 'next', label: 'Next page' }]
              : []),
            {
              value: 'back',
              label: 'Back',
            },
            {
              value: 'resume',
              label: 'Resume Later',
            },
            {
              value: 'cancel',
              label: 'Cancel Setup',
            },
          ],
        });
        if (p.isCancel(selected)) return { type: 'resume' };
        if (selected === 'next' && discovered.nextCursor) {
          cursor = discovered.nextCursor;
          continue;
        }
        if (selected === 'back') return { type: 'back' };
        if (selected === 'resume') return { type: 'resume' };
        if (selected === 'cancel') return { type: 'cancel' };
        normalizedJid = normalizeSlackChatJid(String(selected)) || '';
        selectedConversationLabel =
          discovered.chats.find((chat) => chat.chatJid === normalizedJid)
            ?.chatTitle || '';
        break;
      } else {
        discoverySpinner.stop('No accessible Slack conversation found.');
        if (discovered.nextAction) p.log.info(discovered.nextAction);
        const retryChoice = await p.select({
          message: 'No Slack conversations are available for discovery yet.',
          options: [
            {
              value: 'retry',
              label: 'Retry discovery (Recommended)',
            },
            {
              value: 'back',
              label: 'Back',
            },
            {
              value: 'resume',
              label: 'Resume Later',
            },
            {
              value: 'cancel',
              label: 'Cancel Setup',
            },
          ],
        });
        if (p.isCancel(retryChoice)) return { type: 'resume' };
        if (retryChoice === 'retry') {
          continue;
        }
        if (retryChoice === 'back') return { type: 'back' };
        if (retryChoice === 'resume') return { type: 'resume' };
        return { type: 'cancel' };
      }
    }

    if (!normalizedJid) {
      p.log.error(
        setupBlocked(
          'invalid Slack conversation ID format',
          'choose Try again with a valid Slack conversation ID.',
        ),
      );
      continue;
    }
    draft.slackChatJid = normalizedJid;

    const access = await verifySlackChatAccess({
      botToken,
      chatJid: draft.slackChatJid,
      sendTestMessage: false,
    });
    if (!access.ok) {
      p.note(
        setupBlocked(
          access.message,
          access.nextAction ||
            'choose Try again after fixing conversation access.',
        ),
        'Blocked',
      );
      const retryChoice = await p.select({
        message: 'What do you want to do?',
        options: [
          { value: 'retry', label: 'Try again (Recommended)' },
          { value: 'back', label: 'Back' },
          { value: 'resume', label: 'Resume Later' },
          { value: 'cancel', label: 'Cancel Setup' },
        ],
      });
      if (p.isCancel(retryChoice)) return { type: 'resume' };
      if (retryChoice === 'retry') {
        continue;
      }
      if (retryChoice === 'back') return { type: 'back' };
      if (retryChoice === 'resume') return { type: 'resume' };
      return { type: 'cancel' };
    }
    draft.slackDisplayName =
      access.chatTitle || selectedConversationLabel || draft.slackChatJid;

    const approverInput = await p.text({
      message:
        'Slack admin/approver user IDs; seeds this conversation approvers (/back, /resume, /cancel)',
      placeholder: 'U0123456789,U0987654321',
      defaultValue: draft.slackPermissionApproverIds,
      validate: validateSlackPermissionApproverIdsInput,
    });
    if (p.isCancel(approverInput)) return { type: 'resume' };
    const approverControl = parseInputFlowControl(approverInput);
    if (approverControl) return approverControl;
    draft.slackPermissionApproverIds = normalizeSlackPermissionApproverIds(
      String(approverInput),
    );

    p.note(
      [
        `Agent: ${draft.agentName || DEFAULT_AGENT_CLI_NAME}`,
        `Conversation: ${draft.slackDisplayName} (${draft.slackChatJid})`,
        `Permission approvers: ${draft.slackPermissionApproverIds}`,
      ].join('\n'),
      'Slack',
    );
    return chooseProgressAction({
      message: 'Use these Slack settings?',
      continueLabel: 'Continue',
      includeBack: true,
    });
  }
}
