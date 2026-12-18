import fs from 'fs';
import path from 'path';
import type { SteeringCloseReason, SteeringMessage } from './steering-inbox.js';

export interface RunnerIpcInputMessage {
  text: string;
  commandId?: string;
  messages?: readonly SteeringMessage[];
  renderedText?: string;
}

// Provider-neutral follow-up input contract for live (interactive) runner turns.
// The host writes follow-up messages as JSON files
// ({type:"message", text:"...", commandId:"..."}.json) into GANTRY_IPC_INPUT_DIR and signals the
// end of a session with a `_close` sentinel file. This is the neutral mirror of
// the existing provider-runner IPC-input contract so a new execution-adapter
// runner supports continuation/stop without importing any provider-specific
// runner module.

function ipcInputDir(): string {
  const dir = process.env.GANTRY_IPC_INPUT_DIR?.trim();
  if (!dir) {
    throw new Error(
      'Missing required environment variable: GANTRY_IPC_INPUT_DIR',
    );
  }
  return dir;
}

export function interactiveIpcInputDir(): string {
  return ipcInputDir();
}

function closeSentinelPath(): string {
  return path.join(ipcInputDir(), '_close');
}

export function prepareInteractiveIpcInputDir(): void {
  fs.mkdirSync(ipcInputDir(), { recursive: true });
  try {
    fs.unlinkSync(closeSentinelPath());
  } catch {
    /* ignore */
  }
}

export function shouldClose(): boolean {
  if (fs.existsSync(closeSentinelPath())) {
    try {
      fs.unlinkSync(closeSentinelPath());
    } catch {
      /* ignore */
    }
    return true;
  }
  return false;
}

/** Consume the reason-bearing sentinel at the runner step boundary. */
export function readCloseReason(inputDir: string): SteeringCloseReason | null {
  const file = path.join(inputDir, '_close');
  if (!fs.existsSync(file)) return null;
  const data: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (
    !data ||
    typeof data !== 'object' ||
    !('reason' in data) ||
    (data.reason !== 'stop' && data.reason !== 'end')
  ) {
    throw new Error('Invalid runner close reason');
  }
  fs.unlinkSync(file);
  return data.reason;
}

function parseSteeringMessages(value: unknown): SteeringMessage[] {
  if (!Array.isArray(value)) throw new Error('Invalid steering messages');
  return value.map((message: unknown) => {
    if (
      !message ||
      typeof message !== 'object' ||
      !('messageId' in message) ||
      typeof message.messageId !== 'string' ||
      !message.messageId ||
      !('providerRef' in message) ||
      (message.providerRef !== null && typeof message.providerRef !== 'string')
    )
      throw new Error('Invalid steering message');
    return {
      messageId: message.messageId,
      providerRef: message.providerRef,
    };
  });
}

export function drainIpcInput(
  log?: (message: string) => void,
  inputDir?: string,
): RunnerIpcInputMessage[] {
  try {
    const dir = inputDir ?? ipcInputDir();
    fs.mkdirSync(dir, { recursive: true });
    const files = fs
      .readdirSync(dir)
      .filter((file) => file.endsWith('.json'))
      .sort();

    const messages: RunnerIpcInputMessage[] = [];
    for (const file of files) {
      const filePath = path.join(dir, file);
      try {
        const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        fs.unlinkSync(filePath);
        if (data.type === 'message' && data.text) {
          messages.push({
            text: String(data.text),
            ...(typeof data.renderedText === 'string'
              ? { renderedText: data.renderedText }
              : {}),
            ...(data.messages !== undefined
              ? { messages: parseSteeringMessages(data.messages) }
              : {}),
            ...(typeof data.commandId === 'string' && data.commandId
              ? { commandId: data.commandId }
              : {}),
          });
        }
      } catch (err) {
        log?.(
          `Failed to process input file ${file}: ${err instanceof Error ? err.message : String(err)}`,
        );
        try {
          fs.unlinkSync(filePath);
        } catch {
          /* ignore */
        }
      }
    }
    return messages;
  } catch (err) {
    log?.(
      `IPC drain error: ${err instanceof Error ? err.message : String(err)}`,
    );
    return [];
  }
}
