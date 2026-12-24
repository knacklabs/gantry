import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ConversationInstallControlService } from '@core/application/provider-conversations/provider-conversation-control-use-cases.js';
import { ApplicationError } from '@core/application/common/application-error.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import {
  createDefaultRuntimeSettings,
  ensureConfiguredAgent,
} from '@core/config/settings/runtime-settings.js';
import type { AppId } from '@core/domain/app/app.js';

import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

const maybeDescribe = hasPostgresIntegrationDatabase ? describe : describe.skip;
const appId = 'default' as AppId;
const now = '2026-12-01T00:00:00.000Z';

maybeDescribe('one AI employee per channel (Postgres)', () => {
  let runtime: PostgresIntegrationRuntime;

  beforeEach(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'one_per_channel',
    });
    const settings = createDefaultRuntimeSettings();
    settings.providers.slack.enabled = true;
    for (const [folder, name] of [
      ['ava', 'Ava'],
      ['ben', 'Ben'],
    ] as const) {
      ensureConfiguredAgent(settings, {
        agentId: folder,
        agentFolder: folder,
        agentName: name,
      });
      settings.providerAccounts[`slack_${folder}`] = {
        agentId: folder,
        provider: 'slack',
        label: `${name} Slack`,
        runtimeSecretRefs: {},
      };
    }
    await new SettingsDesiredStateService({
      ops: runtime.ops,
      repositories: runtime.repositories,
      clock: { now: () => now },
    }).reconcile(settings);
    // The same Slack channel is one conversation per provider account.
    for (const [folder, channel] of [
      ['ava', 'C0123'],
      ['ben', 'C0123'],
      ['ben', 'C0999'],
      ['ava', 'U777'],
      ['ben', 'U777'],
    ] as const) {
      await runtime.repositories.conversations.saveConversation({
        id: `conversation:slack_${folder}:${channel}` as never,
        appId,
        providerAccountId: `slack_${folder}` as never,
        externalRef: { kind: 'conversation', value: channel },
        kind: channel.startsWith('U') ? 'direct' : 'channel',
        title: channel,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });
    }
  }, 60_000);

  afterEach(async () => {
    if (runtime) await runtime.cleanup();
  });

  it('refuses a second AI employee on a channel, names the first, and keeps later installs working', async () => {
    let n = 0;
    const installs = new ConversationInstallControlService({
      agents: runtime.repositories.agents,
      providerAccounts: runtime.repositories.providerAccounts,
      conversations: runtime.repositories.conversations,
      ids: { generate: () => `install:${(n += 1)}` },
      clock: { now: () => now },
    });
    const enable = (folder: string, channel: string) =>
      installs.enable({
        appId,
        agentId: `agent:${folder}` as never,
        conversationId: `conversation:slack_${folder}:${channel}` as never,
        patch: { providerAccountId: `slack_${folder}` as never },
      });

    await enable('ava', 'C0123');
    const refused = await enable('ben', 'C0123').catch((error) => error);
    expect(refused).toBeInstanceOf(ApplicationError);
    expect(refused).toMatchObject({
      code: 'CONFLICT',
      message:
        'This channel already has Ava. One channel can have only one AI employee for now.',
    });
    await expect(
      runtime.repositories.providerAccounts.listConversationInstalls(
        appId,
        'agent:ben' as never,
      ),
    ).resolves.toEqual([]);

    // Saving again and installing elsewhere are not blocked.
    await expect(enable('ava', 'C0123')).resolves.toMatchObject({
      status: 'active',
    });
    await expect(enable('ben', 'C0999')).resolves.toMatchObject({
      status: 'active',
    });

    // Direct messages share the person's id across bots, so both may install.
    await enable('ava', 'U777');
    await expect(enable('ben', 'U777')).resolves.toMatchObject({
      status: 'active',
    });
  });
});
