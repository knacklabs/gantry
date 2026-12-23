import { RUNTIME_EVENT_TYPES } from '../domain/events/runtime-event-types.js';
import type {
  WorkingStep,
  WorkingStepStatus,
} from '../domain/messages/messages.js';
import { humanizeTechnicalIdentifier } from '../shared/user-visible-messages.js';
import type { AgentOutputRuntimeEvent } from './agent-spawn-types.js';

const MAX_STEPS = 30;
const MAX_LABEL_CHARS = 80;
const FINAL_STATUSES: ReadonlySet<WorkingStepStatus> = new Set([
  'done',
  'failed',
  'refused',
]);
const STATUS_BY_PHASE: Readonly<Record<string, WorkingStepStatus>> = {
  success: 'done',
  failure: 'failed',
  deny: 'refused',
  permission_wait: 'waiting',
};

// Only the tool name is read: reason, detail and input can quote secrets.
// Words joined by a single underscore stay lower case ("Request access").
function stepLabel(tool: string): string {
  // Gantry and MCP server tools show only their own tool name.
  const full = tool.split('(')[0] ?? '';
  // Every Gantry browser tool shows as one "Browser" step label.
  if (/^mcp__gantry__browser_/.test(full)) return 'Browser';
  const name = full.replace(/^mcp__[^_]+__/, '');
  const [head = '', ...words] = name.split(/(?<!_)_(?!_)/);
  return [humanizeTechnicalIdentifier(head), ...words]
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_LABEL_CHARS);
}

/** Turns tool activity frames into plain steps for one reply. */
export function createWorkingStepRecorder() {
  let steps: Array<WorkingStep & { id?: string }> = [];

  const record = (events?: readonly AgentOutputRuntimeEvent[]) => {
    for (const event of events ?? []) {
      if (event.eventType !== RUNTIME_EVENT_TYPES.TOOL_ACTIVITY) continue;
      const payload = event.payload;
      if (!payload || typeof payload !== 'object') continue;
      const { tool, phase, invocationId } = payload as Record<string, unknown>;
      if (typeof tool !== 'string' || !tool.trim()) continue;
      const label = stepLabel(tool);
      if (!label) continue;
      const id =
        event.correlationId ??
        (typeof invocationId === 'string' ? invocationId : undefined);
      const status =
        typeof phase === 'string' ? STATUS_BY_PHASE[phase] : undefined;
      // One tool can report its request and outcome under different ids.
      const step =
        (id === undefined ? undefined : steps.find((s) => s.id === id)) ??
        steps.find((s) => s.label === label && !FINAL_STATUSES.has(s.status));
      if (step) {
        if (status && !FINAL_STATUSES.has(step.status)) step.status = status;
        continue;
      }
      if (steps.length >= MAX_STEPS) continue;
      steps.push({ id, label, status: status ?? 'unfinished' });
    }
  };

  const take = (): WorkingStep[] | undefined => {
    const taken = steps.map(({ label, status }) => ({ label, status }));
    steps = [];
    return taken.length > 0 ? taken : undefined;
  };

  return { record, take };
}
