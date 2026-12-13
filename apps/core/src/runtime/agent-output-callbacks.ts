import type { AgentOutput } from './agent-spawn-types.js';

export const OUTPUT_START_MARKER = '---GANTRY_OUTPUT_START---';
export const OUTPUT_END_MARKER = '---GANTRY_OUTPUT_END---';

export function isVisibleResultFrame(output: AgentOutput): boolean {
  return typeof output.result === 'string' && output.result.length > 0;
}

export function isRunnerCompletionEvidenceFrame(output: AgentOutput): boolean {
  if (output.status !== 'success') return false;
  if (
    output.deliveredCommandIds !== undefined ||
    output.sessionInit ||
    output.runtimeEventOnly ||
    output.compactBoundary ||
    output.interactionBoundary
  ) {
    return false;
  }
  if (isVisibleResultFrame(output)) return true;
  if (output.result !== null) return false;
  if (output.usage || output.usageEventId || output.contextUsage) return true;
  return !output.runtimeEvents?.length;
}

export function isAgentTurnCompleteMarker(result: AgentOutput): boolean {
  return (
    result.status === 'success' &&
    (!result.result || result.continuedByFollowup === true) &&
    result.deliveredCommandIds === undefined &&
    !result.sessionInit &&
    !result.runtimeEventOnly &&
    !result.compactBoundary &&
    !result.interactionBoundary
  );
}

export function createSerializedAgentOutputCallbacks(args: {
  handle: (result: AgentOutput) => Promise<void>;
  onError: (err: unknown) => void;
}): {
  enqueue: (result: AgentOutput) => Promise<void>;
  wait: () => Promise<void>;
} {
  let chain = Promise.resolve();

  return {
    enqueue(result) {
      const next = chain.then(() => args.handle(result));
      chain = next.catch(args.onError);
      return next;
    },
    wait() {
      return chain;
    },
  };
}

export function parseBufferedRunnerOutput(stdout: string): AgentOutput {
  const endIdx = stdout.lastIndexOf(OUTPUT_END_MARKER);
  const startIdx =
    endIdx === -1 ? -1 : stdout.lastIndexOf(OUTPUT_START_MARKER, endIdx);

  let jsonLine: string;
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    jsonLine = stdout
      .slice(startIdx + OUTPUT_START_MARKER.length, endIdx)
      .trim();
  } else {
    const lines = stdout.trim().split('\n');
    jsonLine = lines[lines.length - 1];
  }

  return JSON.parse(jsonLine) as AgentOutput;
}
