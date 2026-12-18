import { useBlocker } from '@tanstack/react-router';
import { useState } from 'react';

import type { AgentDirectoryItem } from '../../agents-queries';
import { AgentProfileEditor } from '../../components/agent-persona-editor';
import { AgentSettings } from '../../components/agent-settings';
import { AgentVersionHistory } from '../../components/agent-version-history';
import { AgentRoleAssignment } from '../agent-role-assignment';

export function AgentSettingsTab({
  agent,
  onStatusRequest,
}: {
  agent: AgentDirectoryItem;
  onStatusRequest: () => void;
}) {
  const [personaDirty, setPersonaDirty] = useState(false);
  const [instructionsDirty, setInstructionsDirty] = useState(false);
  const dirty = personaDirty || instructionsDirty;
  const readOnly = agent.status === 'offboarded';
  useBlocker({
    disabled: !dirty,
    enableBeforeUnload: dirty,
    shouldBlockFn: () =>
      !window.confirm(
        'Leave Settings and discard your unsaved profile changes?',
      ),
  });

  return (
    <>
      <AgentRoleAssignment agent={agent} />
      <div className="grid min-w-0 gap-4 px-4 pb-4">
        <AgentProfileEditor
          agentId={agent.id}
          kind="soul"
          readOnly={readOnly}
          onDirtyChange={setPersonaDirty}
        />
        <AgentProfileEditor
          agentId={agent.id}
          kind="agents"
          readOnly={readOnly}
          onDirtyChange={setInstructionsDirty}
        />
      </div>
      <div className="flex justify-end border-t border-border px-5 pt-4">
        <AgentVersionHistory agent={agent} />
      </div>
      <AgentSettings agent={agent} onStatusRequest={onStatusRequest} />
    </>
  );
}
