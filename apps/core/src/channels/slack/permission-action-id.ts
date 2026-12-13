import type {
  PermissionApprovalDecisionMode,
  PermissionCallbackScope,
  PermissionRememberCode,
} from '../../domain/types.js';

export const SLACK_PERMISSION_DECISION_ACTION_ID = 'gantry_perm_decision';

export const SLACK_PERMISSION_DECISION_ACTION_IDS: readonly string[] = [
  SLACK_PERMISSION_DECISION_ACTION_ID,
  slackPermissionDecisionActionId('allow_once'),
  slackPermissionDecisionActionId('allow_persistent_rule'),
  slackPermissionDecisionActionId('cancel'),
  slackPermissionDecisionActionId('remember_allow_exact'),
] as const;

export function slackPermissionDecisionActionId(
  mode: PermissionApprovalDecisionMode | PermissionRememberCode,
): string {
  return `${SLACK_PERMISSION_DECISION_ACTION_ID}_${mode}`;
}

export type SlackPermissionCallback = {
  providerAlias: string;
  scope: PermissionCallbackScope;
  matchKind: 'individual';
};

export function readSlackPermissionCallback(
  value: unknown,
): SlackPermissionCallback | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  const scope = candidate.scope;
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) return null;
  const parsedScope = scope as Record<string, unknown>;
  if (
    typeof candidate.providerAlias !== 'string' ||
    !candidate.providerAlias ||
    candidate.matchKind !== 'individual' ||
    typeof parsedScope.appId !== 'string' ||
    !parsedScope.appId ||
    typeof parsedScope.sourceAgentFolder !== 'string' ||
    !parsedScope.sourceAgentFolder ||
    typeof parsedScope.interactionId !== 'string' ||
    !parsedScope.interactionId
  ) {
    return null;
  }
  return {
    providerAlias: candidate.providerAlias,
    scope: {
      appId: parsedScope.appId,
      sourceAgentFolder: parsedScope.sourceAgentFolder,
      interactionId: parsedScope.interactionId,
    },
    matchKind: candidate.matchKind,
  };
}
