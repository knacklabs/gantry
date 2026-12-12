import {
  Background,
  BackgroundVariant,
  Controls,
  ReactFlow,
  type FitViewOptions,
} from '@xyflow/react';
import type { UseQueryResult } from '@tanstack/react-query';
import { Maximize2, Minimize2 } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';
import '@xyflow/react/dist/style.css';

import { Panel } from '../../../../ui/compositions/panel';
import { Button } from '../../../../ui/primitives/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from '../../../../ui/primitives/dialog';
import type {
  AgentDirectoryItem,
  AgentWorkflowMap,
} from '../../agents-queries';
import type { AgentDetailTab } from '../../agents-search';
import { AgentDetailReadState } from '../agent-detail-read-state';
import { AgentWorkflowNode, WorkflowColumnLabel } from './agent-workflow-node';
import { layoutWorkflowMap } from './workflow-map-layout';
import './workflow-map.css';

const MAP_TITLE = 'How the work flows';
const OPEN_FULLSCREEN = 'Open diagram fullscreen';
const EXIT_FULLSCREEN = 'Exit diagram fullscreen';
const FIT_OPTIONS: FitViewOptions = { padding: 0.12, maxZoom: 1 };
const FULLSCREEN_FIT_OPTIONS: FitViewOptions = {
  padding: { x: 0.12, top: '32px', bottom: '48%' },
  maxZoom: 1,
};
const nodeTypes = { card: AgentWorkflowNode, label: WorkflowColumnLabel };

export function AgentWorkflowMapView({
  agent,
  workflow,
  onActivate,
}: {
  agent: AgentDirectoryItem;
  workflow: UseQueryResult<AgentWorkflowMap>;
  onActivate: (tab: AgentDetailTab) => void;
}) {
  const [fullscreen, setFullscreen] = useState(false);
  const destination = useRef<AgentDetailTab | null>(null);
  const data = workflow.data;

  if (!data) {
    return (
      <WorkflowPanel agentName={agent.name}>
        <div className="grid min-h-88 place-items-center p-4">
          <AgentDetailReadState label="the workflow map" query={workflow} />
        </div>
      </WorkflowPanel>
    );
  }

  return (
    <Dialog open={fullscreen} onOpenChange={setFullscreen}>
      <WorkflowPanel agentName={agent.name}>
        <WorkflowCanvas agent={agent} map={data} onActivate={onActivate}>
          <DialogTrigger asChild>
            <Button
              aria-label={OPEN_FULLSCREEN}
              className="react-flow__controls-button"
              size="icon"
              title={OPEN_FULLSCREEN}
              variant="ghost"
            >
              <Maximize2 />
            </Button>
          </DialogTrigger>
        </WorkflowCanvas>
      </WorkflowPanel>
      <DialogContent
        aria-describedby={undefined}
        className="workflow-map-dialog inset-0 grid w-full translate-x-0 translate-y-0 grid-rows-[minmax(0,1fr)] gap-0 rounded-none border-0 bg-canvas shadow-none data-open:animate-none data-closed:animate-none"
        drawer
        onCloseAutoFocus={(event) => {
          if (destination.current) {
            event.preventDefault();
            const tab = destination.current;
            destination.current = null;
            onActivate(tab);
          }
        }}
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">{MAP_TITLE}</DialogTitle>
        <WorkflowPanel agentName={agent.name}>
          <WorkflowCanvas
            agent={agent}
            fitViewOptions={FULLSCREEN_FIT_OPTIONS}
            map={data}
            onActivate={(tab) => {
              destination.current = tab;
              setFullscreen(false);
            }}
          >
            <DialogClose asChild>
              <Button
                aria-label={EXIT_FULLSCREEN}
                className="react-flow__controls-button"
                size="icon"
                title={EXIT_FULLSCREEN}
                variant="ghost"
              >
                <Minimize2 />
              </Button>
            </DialogClose>
          </WorkflowCanvas>
        </WorkflowPanel>
      </DialogContent>
    </Dialog>
  );
}

function WorkflowPanel({
  agentName,
  children,
}: {
  agentName: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={`Workflow map for ${agentName}`}
      className="grid min-h-0 min-w-0"
    >
      <Panel
        action={
          <span className="font-mono text-micro tracking-wide text-text-secondary">
            what comes in · who decides · what it can reach
          </span>
        }
        className="workflow-map-panel min-h-0 min-w-0 overflow-clip"
        title={MAP_TITLE}
      >
        {children}
      </Panel>
    </section>
  );
}

function WorkflowCanvas({
  agent,
  fitViewOptions = FIT_OPTIONS,
  map,
  onActivate,
  children,
}: {
  agent: AgentDirectoryItem;
  fitViewOptions?: FitViewOptions;
  map: AgentWorkflowMap;
  onActivate: (tab: AgentDetailTab) => void;
  children: ReactNode;
}) {
  const flowId = useId();
  const { nodes, edges, height } = layoutWorkflowMap(agent, map, onActivate);
  return (
    <div className="workflow-map-canvas" style={{ height }}>
      {/* Not shadcn: React Flow supplies the diagram and viewport controls. */}
      <ReactFlow
        aria-label={`Workflow map for ${agent.name}`}
        ariaLabelConfig={{
          'node.a11yDescription.default': '',
          'node.a11yDescription.keyboardDisabled': '',
          'edge.a11yDescription.default': '',
        }}
        connectOnClick={false}
        disableKeyboardA11y
        edges={edges}
        edgesFocusable={false}
        edgesReconnectable={false}
        elementsSelectable={false}
        fitView
        fitViewOptions={fitViewOptions}
        id={flowId}
        maxZoom={1.25}
        minZoom={0.45}
        nodes={nodes}
        nodesConnectable={false}
        nodesDraggable={false}
        nodesFocusable={false}
        nodeTypes={nodeTypes}
        preventScrolling={false}
        zoomOnDoubleClick={false}
        zoomOnScroll={false}
      >
        <Background
          color="var(--border-strong)"
          gap={18}
          size={1}
          variant={BackgroundVariant.Dots}
        />
        <Controls
          aria-label="Diagram controls"
          fitViewOptions={fitViewOptions}
          orientation="horizontal"
          position="bottom-right"
          showInteractive={false}
        >
          {children}
        </Controls>
      </ReactFlow>
    </div>
  );
}
