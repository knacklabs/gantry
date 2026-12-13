import fs from 'fs';
import path from 'path';
import { log } from './logging.js';
import {
  IPC_INPUT_CLOSE_SENTINEL,
  IPC_INPUT_DIR,
  IPC_INTERACTION_BOUNDARY_DIR,
} from './runtime-env.js';

import {
  drainIpcInput as drainMessages,
  type RunnerIpcInputMessage,
} from '../../../../runner/runner-ipc-input.js';

export function prepareInteractiveIpcInputDir(): void {
  fs.mkdirSync(IPC_INPUT_DIR, { recursive: true });
  try {
    fs.unlinkSync(IPC_INPUT_CLOSE_SENTINEL);
  } catch {
    /* ignore */
  }
}

export function shouldClose(): boolean {
  if (fs.existsSync(IPC_INPUT_CLOSE_SENTINEL)) {
    try {
      fs.unlinkSync(IPC_INPUT_CLOSE_SENTINEL);
    } catch {
      /* ignore */
    }
    return true;
  }
  return false;
}

export function drainIpcInput(): RunnerIpcInputMessage[] {
  return drainMessages(log, IPC_INPUT_DIR);
}

export function drainInteractionBoundaries(): number {
  try {
    fs.mkdirSync(IPC_INTERACTION_BOUNDARY_DIR, { recursive: true });
    const files = fs
      .readdirSync(IPC_INTERACTION_BOUNDARY_DIR)
      .filter((f) => f.endsWith('.json'))
      .sort();

    for (const file of files) {
      try {
        fs.unlinkSync(path.join(IPC_INTERACTION_BOUNDARY_DIR, file));
      } catch (err) {
        log(
          `Failed to consume interaction boundary ${file}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return files.length;
  } catch (err) {
    log(
      `Interaction boundary drain error: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 0;
  }
}
