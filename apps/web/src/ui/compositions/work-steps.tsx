import { ListChecks } from 'lucide-react';

import { Trace, TraceContent, TraceTrigger } from '../primitives/trace';

export type WorkStep = {
  label: string;
  status: 'done' | 'failed' | 'refused' | 'waiting' | 'unfinished';
};

const statusLabel: Record<WorkStep['status'], string> = {
  done: 'Done',
  failed: 'Failed',
  refused: 'Refused',
  waiting: 'Waiting for approval',
  unfinished: 'Not finished',
};

/** Saved labels carry the tool's internal prefixes ("Gantry Mcp list tools"); show the plain name. */
function friendlyLabel(label: string) {
  const plain = label.replace(/^Gantry\s+/i, '').replace(/^Mcp\s+/i, '');
  return plain.charAt(0).toUpperCase() + plain.slice(1) || label;
}

/** The tools an AI employee used for a reply, one per line with a short status. */
export function WorkSteps({ steps }: { steps: WorkStep[] }) {
  return (
    <Trace>
      <TraceTrigger
        icon={<ListChecks aria-hidden="true" />}
        meta={steps.length === 1 ? '1 step' : `${steps.length} steps`}
      >
        Steps taken
      </TraceTrigger>
      <TraceContent>
        <ul className="m-0 grid list-none gap-1 p-0">
          {steps.map((step, index) => (
            <li className="flex flex-wrap gap-x-2" key={index}>
              <span>{friendlyLabel(step.label)}</span>
              <span className="font-medium text-text">
                {statusLabel[step.status]}
              </span>
            </li>
          ))}
        </ul>
      </TraceContent>
    </Trace>
  );
}
