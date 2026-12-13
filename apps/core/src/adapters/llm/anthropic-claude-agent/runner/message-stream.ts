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
  private queue: {
    message: SDKUserMessage;
    commitInput?: () => Promise<void>;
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
      undefined,
      commandIds,
    );
  }

  pushContent(
    content: string | SDKTextBlock[],
    commitInput?: () => Promise<void>,
    commandIds?: readonly string[],
  ): void {
    this.queue.push({
      commitInput,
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

  end(): void {
    this.done = true;
    this.waiting?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<SDKUserMessage> {
    while (true) {
      while (this.queue.length > 0) {
        const { message, commitInput, commandIds } = this.queue.shift()!;
        if (commitInput) await commitInput();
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
