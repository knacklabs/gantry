import { slackThreadTsFromThreadId } from './thread-ts.js';

const MAX_THREADS = 2_000;

/**
 * Who sent the latest message in each Slack thread. Slack needs that person's
 * id to start a native reply stream, and the stream code only knows the thread.
 */
export class SlackThreadAskers {
  private readonly byThread = new Map<string, string>();

  record(channelId: string, threadTs: string, userId: string): void {
    const key = `${channelId}:${threadTs}`;
    // Re-insert so the oldest thread is the first to go when the map is full.
    this.byThread.delete(key);
    this.byThread.set(key, userId);
    if (this.byThread.size > MAX_THREADS) {
      const oldest = this.byThread.keys().next().value;
      if (oldest !== undefined) this.byThread.delete(oldest);
    }
  }

  latest(channelId: string, threadId: string | undefined): string | undefined {
    const threadTs = slackThreadTsFromThreadId(threadId);
    return threadTs ? this.byThread.get(`${channelId}:${threadTs}`) : undefined;
  }
}
