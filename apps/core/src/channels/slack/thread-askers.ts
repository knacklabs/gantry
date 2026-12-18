import { slackThreadTsFromThreadId } from './thread-ts.js';

const MAX_THREADS = 2_000;

export type SlackAsker = { userId: string; teamId?: string };

/**
 * Who sent the latest message in each Slack thread. Slack needs that person's
 * id to start a native reply stream, and the stream code only knows the thread.
 * It lives in memory only: after a restart a thread streams once its asker
 * writes again, and until then the reply is a normal post.
 */
export class SlackThreadAskers {
  private readonly byThread = new Map<string, SlackAsker>();

  readonly record = (input: {
    channelId: string;
    threadTs: string;
    userId: string;
    teamId?: string;
  }): void => {
    const key = `${input.channelId}:${input.threadTs}`;
    // Re-insert so the oldest thread is the first to go when the map is full.
    this.byThread.delete(key);
    this.byThread.set(key, { userId: input.userId, teamId: input.teamId });
    if (this.byThread.size > MAX_THREADS) {
      const oldest = this.byThread.keys().next().value;
      if (oldest !== undefined) this.byThread.delete(oldest);
    }
  };

  latest(
    channelId: string,
    threadId: string | undefined,
  ): SlackAsker | undefined {
    const threadTs = slackThreadTsFromThreadId(threadId);
    return threadTs ? this.byThread.get(`${channelId}:${threadTs}`) : undefined;
  }
}
