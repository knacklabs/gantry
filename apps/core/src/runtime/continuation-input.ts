import { randomUUID } from 'node:crypto';
import fs from 'fs';
import path from 'path';

import { DATA_DIR } from '../config/index.js';
import type {
  SteeringCloseReason,
  SteeringMessage,
} from './runner-control-port.js';
import { normalizeThreadQueueId } from '../shared/thread-queue-key.js';
import { nowMs as currentTimeMs } from '../shared/time/datetime.js';

const THREAD_INPUT_PREFIX = 'thread-';

export function getContinuationInputNamespace(
  threadId?: string | null,
): string {
  const normalized = normalizeThreadQueueId(threadId);
  return normalized
    ? path.join(
        'input',
        `${THREAD_INPUT_PREFIX}${encodeURIComponent(normalized)}`,
      )
    : 'input';
}

export function taskContinuationThreadId(
  threadId: string | null | undefined,
  parentTaskId: string | null | undefined,
): string | null | undefined {
  if (!parentTaskId) return threadId;
  const normalized = normalizeThreadQueueId(threadId);
  return normalized
    ? `${normalized}:task:${parentTaskId}`
    : `task:${parentTaskId}`;
}

export function getContinuationInputDir(
  workspaceFolder: string,
  threadId?: string | null,
): string {
  return path.join(
    DATA_DIR,
    'ipc',
    workspaceFolder,
    getContinuationInputNamespace(threadId),
  );
}

// Task messages can arrive before spawn and use their stable task address.
// Interactive processes own separate directories, including after a crash.
export function runnerInputDirectory(
  folder: string,
  input: { threadId?: string; parentTaskId?: string; isScheduledJob?: boolean },
) {
  const root = getContinuationInputDir(
    folder,
    taskContinuationThreadId(input.threadId, input.parentTaskId),
  );
  return input.parentTaskId || input.isScheduledJob
    ? root
    : path.join(root, randomUUID());
}

export function writeContinuationInput(
  workspaceFolder: string,
  text: string,
  sequence: number | string,
  threadId?: string | null,
  commandId?: string,
  messages?: readonly SteeringMessage[],
  renderedText?: string,
): void {
  writeContinuationFile(getContinuationInputDir(workspaceFolder, threadId), {
    text,
    sequence,
    threadId,
    commandId,
    messages,
    renderedText,
  });
}

export function writeContinuationFile(
  inputDir: string,
  input: {
    text: string;
    sequence: number | string;
    threadId?: string | null;
    commandId?: string;
    messages?: readonly SteeringMessage[];
    renderedText?: string;
  },
): void {
  const { text, sequence, threadId, commandId, messages, renderedText } = input;
  fs.mkdirSync(inputDir, { recursive: true });
  const filename = `${currentTimeMs()}-${String(sequence).padStart(12, '0')}.json`;
  const filepath = path.join(inputDir, filename);
  const tempPath = `${filepath}.tmp`;
  fs.writeFileSync(
    tempPath,
    JSON.stringify({
      type: 'message',
      text,
      commandId,
      messages,
      renderedText,
      ...(threadId ? { threadId } : {}),
    }),
  );
  fs.renameSync(tempPath, filepath);
}

export function writeCloseSignal(
  workspaceFolder: string,
  threadId?: string | null,
  reason: SteeringCloseReason = 'end',
): void {
  const inputDir = getContinuationInputDir(workspaceFolder, threadId);
  writeCloseFile(inputDir, reason);
}

export function writeCloseFile(
  inputDir: string,
  reason: SteeringCloseReason,
): void {
  fs.mkdirSync(inputDir, { recursive: true });
  const file = path.join(inputDir, '_close');
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ reason }));
  fs.renameSync(`${file}.tmp`, file);
}
