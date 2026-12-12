import type { OnboardingAssignmentSettingsEditor } from '../../domain/onboarding/ports.js';
import { folderForAgentId } from '../../domain/agent/agent-folder-id.js';
import { applyConversationInstallToSettings } from './conversation-install-settings.js';
import {
  settingsFromRevisionDocument,
  settingsToRevisionDocument,
} from './settings-revision-document.js';

export const editOnboardingAssignmentSettings: OnboardingAssignmentSettingsEditor =
  (input) => {
    const settings = settingsFromRevisionDocument(input.document);
    const { conversation, installation } = input;
    const folder = folderForAgentId(installation.agentId);
    if (
      !folder ||
      !settings.agents[folder] ||
      settings.providerAccounts[installation.providerAccountId]?.agentId !==
        folder
    )
      return null;
    const previous = input.previousInstallation;
    if (previous) {
      for (const configured of Object.values(settings.conversations)) {
        if (
          configured.providerAccount !== previous.providerAccountId ||
          configured.externalId !==
            input.previousConversation?.externalRef?.value
        )
          continue;
        for (const install of Object.values(configured.installedAgents)) {
          if (
            install.agentId === folder &&
            !install.threadId &&
            install.providerAccountId === previous.providerAccountId
          )
            install.status = 'disabled';
        }
        if (
          !Object.values(configured.installedAgents).some(
            (entry) => entry.status === 'active',
          )
        )
          configured.senderPolicy = { allow: '*', mode: 'trigger' };
      }
    }
    const configuredBefore = Object.values(settings.conversations).find(
      (entry) =>
        entry.providerAccount === installation.providerAccountId &&
        entry.externalId === conversation.externalRef?.value,
    );
    const existingSettingsInstall = Object.entries(
      configuredBefore?.installedAgents ?? {},
    ).find(
      ([, entry]) =>
        entry.agentId === folder &&
        entry.providerAccountId === installation.providerAccountId &&
        !entry.threadId,
    );
    if (configuredBefore && existingSettingsInstall) {
      configuredBefore.senderPolicy = {
        allow: input.replyUserIds,
        mode: 'trigger',
      };
      configuredBefore.controlApprovers = [input.approverUserId];
      if (input.installationCreatedByOnboarding)
        existingSettingsInstall[1].status = 'active';
    } else {
      const occupied = configuredBefore?.installedAgents[folder];
      const key = applyConversationInstallToSettings({
        settings,
        conversation,
        providerAccountId: installation.providerAccountId,
        agentFolder: folder,
        controlApprovers: [input.approverUserId],
        senderPolicy: { allow: input.replyUserIds, mode: 'trigger' },
        memoryScope: installation.memoryScope,
        trigger: installation.memorySubject.route?.trigger,
        requiresTrigger: installation.memorySubject.route?.requiresTrigger,
        now: input.now,
      });
      if (occupied) {
        const installs = settings.conversations[key]!.installedAgents;
        installs[`onboarding_${input.setupId}`] = installs[folder]!;
        installs[folder] = occupied;
      }
    }
    return settingsToRevisionDocument(settings);
  };
