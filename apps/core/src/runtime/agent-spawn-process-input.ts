import fs from 'node:fs';
import path from 'node:path';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { logger } from '../infrastructure/logging/logger.js';
import type { AgentOutput, RunnerProcessSpec } from './agent-spawn-types.js';
import { writeContinuationFile } from './continuation-input.js';
import {
  RUNNER_CONTROL_PORT,
  type ContinuationRunnerControlPort,
} from './group-queue-types.js';
import { activeRunStopWasRequested } from './group-queue-stop.js';

export function runnerContextPayload(input: RunnerProcessSpec['input']) {
  const { appId, agentId, sessionId, jobId, runId } = input;
  return { appId, agentId, sessionId, jobId, runId };
}

export function formatResumeSessionStatus(sessionId?: string): string {
  return sessionId ? 'present' : 'none';
}

export function bindRunnerInput(
  spec: RunnerProcessSpec,
  runner: ChildProcessWithoutNullStreams,
  stopped: () => boolean,
  onFailure: () => void,
) {
  let closed = false;
  const pending = new Map<string, () => Promise<void>>();
  const dir = spec.env?.GANTRY_IPC_INPUT_DIR;
  if (dir && !spec.input.parentTaskId && !spec.input.isScheduledJob) {
    const control: ContinuationRunnerControlPort = {
      writeContinuationInput(input) {
        if (closed) throw new Error('Runner input is closed');
        writeContinuationFile(dir, input);
        if (input.commandId && input.commitInput)
          pending.set(input.commandId, input.commitInput);
      },
      writeCloseSignal() {
        if (closed) return;
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, '_close'), '');
      },
    };
    Object.assign(runner, { [RUNNER_CONTROL_PORT]: control });
  }
  let error: AgentOutput | undefined;
  const fail = () => {
    if (error || stopped() || activeRunStopWasRequested(runner)) return;
    error = {
      status: 'error',
      result: null,
      error: 'The agent could not receive the request. Please try again.',
    };
    onFailure();
    logger.error(
      {
        group: spec.group.name,
        processName: spec.processName,
        ...runnerContextPayload(spec.input),
      },
      'Agent request delivery failed, stopping',
    );
    if (closed) return;
    runner.kill('SIGKILL');
    runner.stdin.destroy();
  };
  runner.once('close', () => {
    closed = true;
  });
  // A pending write can fail after timeout, abort, requested stop or close.
  // Keep the listener for the stream's lifetime so late errors stay owned.
  runner.stdin.on('error', () => {
    if (!closed) fail();
  });
  return {
    error: () => error,
    hasPending: () => pending.size > 0,
    // Settlement releases every uncommitted claim, even after a crash.
    async confirm(ids: string[]) {
      for (const id of ids) {
        const commit = pending.get(id);
        if (!commit) continue;
        try {
          await commit();
          pending.delete(id);
        } catch (err) {
          logger.error(
            { err, processName: spec.processName },
            'Failed to confirm runner input',
          );
          fail();
        }
      }
    },
    write: () => {
      if (stopped()) return;
      try {
        runner.stdin.write(JSON.stringify(spec.input));
        runner.stdin.end();
      } catch {
        fail();
      }
    },
  };
}
