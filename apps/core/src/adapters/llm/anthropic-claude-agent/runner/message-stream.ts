import type { HookCallback, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { RunnerOutputFrame } from '../../../../runner/runner-frame.js';
import {
  SteeringInbox,
  type SteeringInput,
  type SteeringCloseReason,
} from '../../../../runner/steering-inbox.js';

export function canSteer(input: {
  isScheduledJob?: boolean;
  parentTaskId?: string;
  jobId?: string;
}): boolean {
  return !input.isScheduledJob && !input.parentTaskId && !input.jobId;
}

export interface SDKTextBlock {
  type: 'text';
  text: string;
}

interface SDKUserMessage {
  type: 'user';
  message: { role: 'user'; content: string | SDKTextBlock[] };
  parent_tool_use_id: null;
  session_id: string;
}

/**
 * Push-based async iterable for streaming user messages to the SDK.
 * Keeps the iterable alive until end() is called, preventing isSingleUserTurn.
 */
export class MessageStream {
  private readonly inbox = new SteeringInbox();
  private idle = false;
  private queue: {
    message: SDKUserMessage;
    commandIds?: readonly string[];
  }[] = [];
  private waiting: (() => void) | null = null;
  private done = false;

  constructor(
    private readonly onCommandIdsDelivered?: (commandIds: string[]) => void,
  ) {}

  pushInitialPrompt(
    prompt: string,
    memoryContext?: string,
    commandIds?: readonly string[],
  ): void {
    this.pushContent(
      memoryContext
        ? [
            { type: 'text', text: memoryContext },
            { type: 'text', text: prompt },
          ]
        : prompt,
      commandIds,
    );
  }

  pushContent(
    content: string | SDKTextBlock[],
    commandIds?: readonly string[],
  ): void {
    this.queue.push({
      commandIds,
      message: {
        type: 'user',
        message: { role: 'user', content },
        parent_tool_use_id: null,
        session_id: '',
      },
    });
    this.waiting?.();
  }

  accept(input: Partial<SteeringInput>): void {
    const { commandId, messages, renderedText } = input;
    if (!commandId || !messages || renderedText === undefined)
      throw new Error('Incomplete steering input');
    this.inbox.accept({ commandId, messages, renderedText });
    if (this.idle) this.finishTurn();
  }

  postToolBatch(drain?: () => void): HookCallback {
    return async (input) => {
      if (
        input.hook_event_name !== 'PostToolBatch' ||
        input.agent_id !== undefined
      )
        return {};
      drain?.();
      const step = this.inbox.takeForStep();
      return step
        ? {
            hookSpecificOutput: {
              hookEventName: 'PostToolBatch',
              additionalContext: step.text,
            },
          }
        : {};
    };
  }

  confirm(message: SDKMessage): string[] {
    if (
      (message.type === 'assistant' ||
        (message.type === 'stream_event' &&
          message.event?.type === 'message_start')) &&
      !message.parent_tool_use_id
    )
      return this.inbox.confirmStep();
    return [];
  }

  finishTurn(): Pick<
    RunnerOutputFrame,
    'continuedByFollowup' | 'followupReplyTarget'
  > {
    const fallback = this.inbox.takeForNextTurn();
    this.idle = !fallback;
    if (!fallback) return {};
    this.pushContent(
      fallback.items.map((item) => item.renderedText).join('\n'),
    );
    return {
      continuedByFollowup: true,
      followupReplyTarget: fallback.followupReplyTarget,
    };
  }

  end(reason: SteeringCloseReason = 'end'): void {
    this.inbox.close(reason);
    if (reason === 'stop') this.queue = [];
    this.done = true;
    this.waiting?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<SDKUserMessage> {
    while (true) {
      while (this.queue.length > 0) {
        const { message, commandIds } = this.queue.shift()!;
        if (commandIds?.length) {
          this.onCommandIdsDelivered?.([...commandIds]);
        }
        yield message;
      }
      if (this.done) return;
      await new Promise<void>((r) => {
        this.waiting = r;
      });
      this.waiting = null;
    }
  }
}
