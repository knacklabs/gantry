import { describe, expect, it, vi } from 'vitest';

import {
  handleFailure,
  takeGroupTurnInput,
} from '@core/runtime/group-processing-flow.js';

async function takeBatch(
  messages: import('@core/domain/types.js').NewMessage[],
) {
  const items = messages.map((message, index) => ({
    id: `item-${message.id}`,
    messageId: message.id,
    receiveOrder: index + 1,
    message,
    attemptCount: index + 1,
  }));
  const takeInput = vi.fn(async () => items);
  const result = await takeGroupTurnInput({
    repository: { takeInput } as never,
    scope: {
      appId: 'app',
      conversationId: 'tg:batch',
      threadId: null,
      agentId: null,
      providerAccountId: null,
    },
    consumer: 'turn:batch',
    maxMessages: 10,
    triggerPattern: /^!$/,
    chatJid: 'tg:batch',
  });

  return { result, takeInput };
}

// Order comes from Gantry's receive counter, not the provider's clock: these
// messages were received first, second, third with falling provider times.
it('presents a taken batch in receive order whatever the provider timestamps', async () => {
  const messages = [
    {
      id: 'first',
      chat_jid: 'tg:batch',
      sender: 'person',
      content: 'first',
      timestamp: '2026-09-29T10:00:02.000Z',
      is_from_me: false,
      is_bot_message: false,
    },
    {
      id: 'second',
      chat_jid: 'tg:batch',
      sender: 'person',
      content: 'second',
      timestamp: '2026-09-29T10:00:01.900Z',
      is_from_me: false,
      is_bot_message: false,
    },
    {
      id: 'third',
      chat_jid: 'tg:batch',
      sender: 'person',
      content: 'third',
      timestamp: '2026-09-29T10:00:01.100Z',
      is_from_me: false,
      is_bot_message: false,
    },
  ];
  const { result, takeInput } = await takeBatch(messages);
  expect(result.missedMessages.map((message) => message.id)).toEqual([
    'first',
    'second',
    'third',
  ]);
  // Turn start now takes a bounded batch in one repository call.
  expect(takeInput).toHaveBeenCalledOnce();
  expect(result.inputIds).toEqual(['item-first', 'item-second', 'item-third']);
  expect(result.attemptCount).toBe(3);
});

it('keeps the command that ended the take last in the presented batch', async () => {
  const messages = [
    {
      id: 'question',
      chat_jid: 'tg:batch',
      sender: 'person',
      content: 'question',
      timestamp: '2026-09-29T10:00:02.000Z',
      is_from_me: false,
      is_bot_message: false,
    },
    {
      id: 'command',
      chat_jid: 'tg:batch',
      sender: 'person',
      content: '/commands',
      timestamp: '2026-09-29T10:00:01.000Z',
      is_from_me: false,
      is_bot_message: false,
    },
  ];
  const { result } = await takeBatch(messages);
  expect(result.missedMessages.map((message) => message.id)).toEqual([
    'question',
    'command',
  ]);
  expect(result.hasMore).toBe(true);
});

describe('handleFailure', () => {
  // Only storage can tell whether the failed turn still owned releasable input.
  it.each([
    {
      released: 1,
      handled: false,
      log: 'Agent error, released uncommitted input for retry',
    },
    {
      released: 0,
      handled: true,
      log: 'Agent error, input was already committed',
    },
  ])(
    'reports the retry outcome when storage releases $released messages',
    async ({ released, handled, log }) => {
      const warn = vi.fn();
      const releaseInput = vi.fn().mockResolvedValue(released);
      await expect(
        handleFailure({
          groupName: 'Main Agent',
          releaseInput,
          logger: { warn },
        }),
      ).resolves.toBe(handled);
      expect(releaseInput).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith({ group: 'Main Agent', released }, log);
    },
  );
});
