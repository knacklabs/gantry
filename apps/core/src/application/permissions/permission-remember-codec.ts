import {
  HumanDecisionOutcome,
  HumanDecisionScope,
  type PermissionRememberResolution,
} from '../../domain/human-decision.js';
import type {
  PermissionApprovalDecisionMode,
  PermissionRememberCode,
} from '../../domain/types.js';

export const PERMISSION_REMEMBER_CODES = [
  'remember_allow_exact',
] as const satisfies readonly PermissionRememberCode[];

export type DecodedPermissionDecisionCode = {
  mode: PermissionApprovalDecisionMode;
  remember?: PermissionRememberResolution;
};

export function decodePermissionDecisionCode(
  value: string,
): DecodedPermissionDecisionCode | null {
  if (
    value === 'allow_once' ||
    value === 'allow_persistent_rule' ||
    value === 'cancel'
  ) {
    return { mode: value };
  }
  if (value !== 'remember_allow_exact') return null;
  return {
    mode: 'allow_once',
    remember: {
      kind: 'remember',
      outcome: HumanDecisionOutcome.Allow,
      scope: HumanDecisionScope.Exact,
    },
  };
}

export function encodePermissionRememberCode(
  resolution: PermissionRememberResolution,
): PermissionRememberCode | null {
  return resolution.outcome === HumanDecisionOutcome.Allow &&
    resolution.scope === HumanDecisionScope.Exact
    ? 'remember_allow_exact'
    : null;
}
