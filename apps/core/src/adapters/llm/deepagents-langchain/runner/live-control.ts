import {
  drainIpcInput,
  interactiveIpcInputDir,
  readCloseReason,
  type RunnerIpcInputMessage,
} from '../../../../runner/runner-ipc-input.js';
import {
  startRuntimeSignalPump,
  type RuntimeSignalPumpDeps,
} from '../../../../runner/runtime-signal-pump.js';
import {
  SteeringInbox,
  type SteeringInput,
} from '../../../../runner/steering-inbox.js';

export function steeringInput(message: RunnerIpcInputMessage): SteeringInput {
  return {
    // A task's own continuation has no live-turn claim to acknowledge.
    commandId: message.commandId ?? '',
    messages: message.messages ?? [],
    renderedText: message.renderedText ?? message.text,
  };
}

const DEFAULT_POLL_MS = 250;

export interface DeepAgentLiveControl {
  /** AbortSignal to pass into the LangGraph stream so STOP aborts it. */
  readonly signal: AbortSignal;
  /** True once a `_close` sentinel (stop or close-stdin) has been observed. */
  closed(): boolean;
  readonly inbox: SteeringInbox;
  drainNow(): void;
  /** Stops the polling loop. Idempotent. */
  stop(): void;
}

// Starts a polling loop that watches the neutral IPC-input dir while a turn is
// in flight. The loop is unref'd so it never keeps the process alive on its own.
export function startDeepAgentLiveControl(options?: {
  pollMs?: number;
  parentTaskId?: string;
  log?: (message: string) => void;
  deps?: RuntimeSignalPumpDeps;
}): DeepAgentLiveControl {
  const pollMs = options?.pollMs ?? DEFAULT_POLL_MS;
  const log = options?.log;
  const controller = new AbortController();
  const inbox = new SteeringInbox();
  let closedFlag = false;

  // One drain+close-check pass over the IPC-input dir. Returns true if a close
  // sentinel was observed (so the caller stops scheduling). Shared by the poll
  // loop and the synchronous drainNow() so the disk-drain semantics never drift.
  const drainOnce = (): boolean => {
    try {
      if (closedFlag) return true;
      for (const message of drainIpcInput(log)) {
        if (options?.parentTaskId && message.commandId) continue;
        inbox.accept(steeringInput(message));
      }
      const reason = readCloseReason(interactiveIpcInputDir());
      if (reason) {
        closedFlag = true;
        inbox.close(reason);
        log?.('Close sentinel detected during turn; aborting LangGraph stream');
        controller.abort();
        return true;
      }
    } catch (err) {
      log?.(
        `live-control poll error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return false;
  };

  const signalPump = startRuntimeSignalPump({
    inputDir: interactiveIpcInputDir(),
    fallbackPollMs: pollMs,
    processSignals: () => !drainOnce(),
    deps: {
      ...options?.deps,
      onWatchError: (input) => {
        options?.deps?.onWatchError?.(input);
        log?.(
          `live-control watch failed for ${input.dir}: ${
            input.error instanceof Error
              ? input.error.message
              : String(input.error)
          }; using fallback poll`,
        );
      },
    },
  });

  return {
    signal: controller.signal,
    closed: () => closedFlag,
    inbox,
    // A final synchronous drain run by the loop before it decides to break, even
    // if the poll loop already stopped (e.g. after a close). It never
    // reschedules, so it is safe to call post-stop.
    drainNow: () => {
      drainOnce();
    },
    stop: () => {
      signalPump.stop();
    },
  };
}

// A LangGraph/AbortController abort surfaces as an AbortError or a "controller is
// already aborted" style rejection. When the turn was intentionally closed, the
// runner treats this as a graceful stop (terminal success frame) rather than an
// error, matching the Anthropic lane where a close ends the turn cleanly.
export function isAbortError(error: unknown): boolean {
  if (error instanceof Error) {
    if (error.name === 'AbortError') return true;
    const message = error.message.toLowerCase();
    return message.includes('abort');
  }
  return false;
}
