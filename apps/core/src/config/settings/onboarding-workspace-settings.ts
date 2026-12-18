import { folderForAgentId } from '../../domain/agent/agent-folder-id.js';
import type { OnboardingWorkspaceSettingsEditor } from '../../domain/onboarding/ports.js';
import {
  settingsFromRevisionDocument,
  settingsToRevisionDocument,
} from './settings-revision-document.js';

export const editOnboardingWorkspaceSettings: OnboardingWorkspaceSettingsEditor =
  (input) => {
    const settings = settingsFromRevisionDocument(input.document);
    const folder = folderForAgentId(input.account.agentId);
    if (!folder || !settings.agents[folder]) return null;
    if (
      input.previousAccount &&
      settings.providerAccounts[input.previousAccount.id]
    )
      settings.providerAccounts[input.previousAccount.id]!.status = 'disabled';
    settings.providers[input.account.providerId] = { enabled: true };
    settings.providerAccounts[input.account.id] = {
      agentId: folder,
      provider: input.account.providerId,
      label: input.account.label,
      status: input.account.status,
      runtimeSecretRefs: input.account.runtimeSecretRefs,
      externalIdentityRef: input.account.externalIdentityRef,
      config: {},
    };
    return settingsToRevisionDocument(settings);
  };
