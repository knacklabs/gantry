// forge-ui-ignore all-caps: the approved diagram uses DM Mono labels in caps.
import {
  Handle,
  Position,
  useReactFlow,
  useUpdateNodeInternals,
  type NodeProps,
} from '@xyflow/react';
import { useLayoutEffect, type FocusEvent } from 'react';

import { GantryMark } from '../../../../ui/compositions/gantry-logo';
import { Button } from '../../../../ui/primitives/button';
import type { AgentDetailTab } from '../../agents-search';
import type { WorkflowCardNode } from './workflow-map-layout';

const tabLabels = {
  overview: 'Overview',
  conversations: 'Conversations',
  jobs: 'Jobs',
  access: 'Access',
  approvals: 'Approvals',
} satisfies Partial<Record<AgentDetailTab, string>>;

export function AgentWorkflowNode({
  data,
  id,
  positionAbsoluteX,
  positionAbsoluteY,
  width,
  height,
}: NodeProps<WorkflowCardNode>) {
  const { getZoom, setCenter } = useReactFlow();
  const updateNodeInternals = useUpdateNodeInternals();
  const { inputs, outputs } = data;
  useLayoutEffect(() => {
    updateNodeInternals(id);
  }, [id, inputs, outputs, updateNodeInternals]);

  const employee = data.tab === 'overview';
  const name = employee ? data.title : `${data.label}: ${data.title}`;
  const revealFocusedNode = (event: FocusEvent<HTMLButtonElement>) => {
    const button = event.currentTarget;
    const diagram = button.closest('.react-flow');
    if (!diagram || !button.matches(':focus-visible')) return;
    const bounds = diagram.getBoundingClientRect();
    const node = button.getBoundingClientRect();
    if (
      node.top < bounds.top ||
      node.bottom > bounds.bottom ||
      node.left < bounds.left ||
      node.right > bounds.right
    ) {
      void setCenter(
        positionAbsoluteX + (width ?? 0) / 2,
        positionAbsoluteY + (height ?? 0) / 2,
        { zoom: getZoom() },
      );
    }
  };

  return (
    <>
      {Array.from({ length: inputs }, (_, index) => (
        <Handle
          id={`in-${index}`}
          isConnectable={false}
          key={index}
          position={Position.Left}
          style={{ top: `${((index + 1) * 100) / (inputs + 1)}%` }}
          type="target"
        />
      ))}
      <Button
        aria-description={data.detail}
        aria-label={`${name}. Open ${tabLabels[data.tab]}.`}
        className="workflow-map-node nodrag nopan grid h-auto min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-0.5 whitespace-normal text-left motion-reduce:transition-none"
        data-employee={employee || undefined}
        onClick={() => data.onActivate(data.tab)}
        onFocus={revealFocusedNode}
        title={`${data.title} · ${data.detail}`}
        type="button"
        variant="outline"
      >
        {employee ? (
          <>
            <span className="flex w-full min-w-0 items-center gap-2">
              <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-surface-strong">
                <GantryMark className="size-4" />
              </span>
              <span className="grid min-w-0">
                <span className="line-clamp-2 text-entity wrap-anywhere">
                  {data.title}
                </span>
                <span className="line-clamp-2 text-meta wrap-anywhere text-text-secondary">
                  {data.detail}
                </span>
              </span>
            </span>
            <span className="text-meta font-normal text-text-secondary">
              Receives work, applies its configured access, and returns results.
            </span>
          </>
        ) : (
          <>
            <span className="font-mono text-micro tracking-widest text-text-secondary uppercase">
              {data.label}
            </span>
            <span className="line-clamp-2 w-full wrap-anywhere text-meta">
              {data.title}
            </span>
            <span className="line-clamp-2 w-full text-meta font-normal wrap-anywhere text-text-secondary">
              {data.detail}
            </span>
          </>
        )}
      </Button>
      {Array.from({ length: outputs }, (_, index) => (
        <Handle
          id={`out-${index}`}
          isConnectable={false}
          key={index}
          position={Position.Right}
          style={{ top: `${((index + 1) * 100) / (outputs + 1)}%` }}
          type="source"
        />
      ))}
    </>
  );
}

export function WorkflowColumnLabel({ data }: { data: { title: string } }) {
  return (
    <span className="block font-mono text-micro tracking-widest whitespace-nowrap text-text-secondary uppercase">
      {data.title}
    </span>
  );
}
