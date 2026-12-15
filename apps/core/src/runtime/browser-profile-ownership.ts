import { compactSegment } from '../shared/browser-profile-scope.js';

/** Match exact ownership, recorded history, or a complete unambiguous name. */
export function isBrowserProfileOwnedByAgent(input: {
  profileName: string;
  agentFolder: string;
  recordedAgentFolder?: string | null;
  historyProfileNames?: readonly string[];
  currentAgentFolders: readonly string[];
}): boolean {
  if (input.profileName === 'gantry') return false;
  if (input.recordedAgentFolder === input.agentFolder) return true;
  if (input.historyProfileNames?.includes(input.profileName)) return true;
  if (input.recordedAgentFolder) return false;
  const segment = compactSegment(input.agentFolder);
  if (segment.length > 46) return false;
  if (
    input.currentAgentFolders.some(
      (folder) =>
        folder !== input.agentFolder && compactSegment(folder) === segment,
    )
  )
    return false;
  return /^c-(.+)-[a-f0-9]{12}$/.exec(input.profileName)?.[1] === segment;
}
