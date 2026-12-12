import type { Edge, Node } from '@xyflow/react';

import type {
  AgentDirectoryItem,
  AgentWorkflowMap,
  AgentWorkflowRelationship,
} from '../../agents-queries';
import type { AgentDetailTab } from '../../agents-search';

type WorkflowTab = Extract<
  AgentDetailTab,
  'overview' | 'conversations' | 'jobs' | 'access' | 'approvals'
>;

type Card = {
  id: string;
  label: string;
  title: string;
  detail: string;
  tab: WorkflowTab;
};

type CardData = Omit<Card, 'id'> & {
  inputs: number;
  outputs: number;
  onActivate: (tab: AgentDetailTab) => void;
};

export type WorkflowCardNode = Node<CardData, 'card'>;
type WorkflowLabelNode = Node<{ title: string }, 'label'>;

const emptyCards = {
  channel: {
    id: 'empty:channel',
    label: 'Channel',
    title: 'No channel connected',
    detail: 'Connect from Conversations',
    tab: 'conversations',
  },
  schedule: {
    id: 'empty:schedule',
    label: 'Schedule',
    title: 'No schedule yet',
    detail: 'Add one from Jobs',
    tab: 'jobs',
  },
  model: {
    id: 'empty:model',
    label: 'Model',
    title: 'Deployment default',
    detail: 'Configure from Access',
    tab: 'access',
  },
  sources: {
    id: 'empty:sources',
    label: 'Sources',
    title: 'No sources attached',
    detail: 'Attach from Access',
    tab: 'access',
  },
  approval: {
    id: 'empty:approval',
    label: 'Approval',
    title: 'No approver assigned',
    detail: 'Assign per conversation',
    tab: 'approvals',
  },
} satisfies Record<string, Card>;

function relationshipCard(relationship: AgentWorkflowRelationship): Card {
  const id = `${relationship.kind}:${relationship.id}`;
  switch (relationship.kind) {
    case 'conversation':
      return {
        id,
        label: 'Channel',
        title: relationship.title,
        detail: `${relationship.providerLabel} · ${relationship.status}`,
        tab: 'conversations',
      };
    case 'job':
      return {
        id,
        label: 'Schedule',
        title: relationship.name,
        detail: relationship.schedule,
        tab: 'jobs',
      };
    case 'model':
      return {
        id,
        label: 'Model',
        title: relationship.displayName,
        detail: relationship.provider,
        tab: 'access',
      };
    case 'skill':
    case 'mcp_server':
      return {
        id,
        label: relationship.kind === 'skill' ? 'Skill' : 'MCP server',
        title: relationship.name,
        detail: relationship.sourceStatus,
        tab: 'access',
      };
    case 'approver':
      return {
        id,
        label: 'Approval',
        title: relationship.displayName,
        detail: relationship.conversation,
        tab: 'approvals',
      };
  }
}

const groupByKind = {
  conversation: 'channel',
  job: 'schedule',
  model: 'model',
  skill: 'sources',
  mcp_server: 'sources',
  approver: 'approval',
} satisfies Record<AgentWorkflowRelationship['kind'], keyof typeof emptyCards>;

const FIRST_ROW = 24;
const ROW_GAP = 100;
const RIGHT_COLUMN = 438;
const EMPLOYEE_NODE_ID = 'employee';

export function layoutWorkflowMap(
  agent: AgentDirectoryItem,
  map: AgentWorkflowMap,
  onActivate: CardData['onActivate'],
) {
  const groups: Record<keyof typeof emptyCards, Card[]> = {
    channel: [],
    schedule: [],
    model: [],
    sources: [],
    approval: [],
  };
  for (const relationship of map.relationships) {
    groups[groupByKind[relationship.kind]].push(relationshipCard(relationship));
  }
  const cards = (group: keyof typeof groups) =>
    groups[group].length ? groups[group] : [emptyCards[group]];
  const inputs = [...cards('channel'), ...cards('schedule')];
  const outputs = [
    ...cards('model'),
    ...cards('sources'),
    ...cards('approval'),
  ];
  const rows = Math.max(inputs.length, outputs.length);

  const nodes: (WorkflowCardNode | WorkflowLabelNode)[] = [
    {
      id: 'input-label',
      position: { x: 0, y: 0 },
      type: 'label',
      data: { title: 'Comes in from' },
    },
    ...inputs.map(
      ({ id, ...card }, index): WorkflowCardNode => ({
        id,
        type: 'card',
        position: { x: 0, y: FIRST_ROW + index * ROW_GAP },
        data: { ...card, inputs: 0, outputs: 1, onActivate },
      }),
    ),
    {
      id: EMPLOYEE_NODE_ID,
      type: 'card',
      origin: [0, 0.5],
      position: { x: 206, y: FIRST_ROW + 34 + ((rows - 1) * ROW_GAP) / 2 },
      data: {
        label: 'AI employee',
        title: agent.name,
        detail: agent.roleName ?? 'AI employee',
        tab: 'overview',
        inputs: inputs.length,
        outputs: outputs.length,
        onActivate,
      },
    },
    {
      id: 'output-label',
      position: { x: RIGHT_COLUMN, y: 0 },
      type: 'label',
      data: { title: 'Can reach' },
    },
    ...outputs.map(
      ({ id, ...card }, index): WorkflowCardNode => ({
        id,
        type: 'card',
        position: { x: RIGHT_COLUMN, y: FIRST_ROW + index * ROW_GAP },
        data: { ...card, inputs: 1, outputs: 0, onActivate },
      }),
    ),
  ];
  const edges: Edge[] = [
    ...inputs.map(({ id }, index) => ({
      id: `in:${id}`,
      source: id,
      sourceHandle: 'out-0',
      target: EMPLOYEE_NODE_ID,
      targetHandle: `in-${index}`,
    })),
    ...outputs.map(({ id }, index) => ({
      id: `out:${id}`,
      source: EMPLOYEE_NODE_ID,
      sourceHandle: `out-${index}`,
      target: id,
      targetHandle: 'in-0',
    })),
  ];
  return { nodes, edges, height: Math.min(552, 352 + (rows - 3) * ROW_GAP) };
}
