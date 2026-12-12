import fs from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PostgresOnboardingAssignmentStore } from '@core/adapters/storage/postgres/repositories/onboarding/assignment-store.postgres.js';
import { PostgresOnboardingSetupRepository } from '@core/adapters/storage/postgres/repositories/onboarding/setup-repository.postgres.js';
import { PostgresOnboardingSetupStore } from '@core/adapters/storage/postgres/repositories/onboarding/setup-store.postgres.js';
import { PostgresSettingsRevisionRepository } from '@core/adapters/storage/postgres/repositories/settings-revision-repository.postgres.js';
import { OnboardingAssignmentService } from '@core/application/onboarding/assignment-service.js';
import { OnboardingSetupService } from '@core/application/onboarding/setup-service.js';
import { createRepositoryRuntimeSecretProvider } from '@core/adapters/credentials/repository-runtime-secret-provider.js';
import { RuntimeSecretConversationDiscovery } from '@core/channels/control-provider-catalog.js';
import { RuntimeSecretConversationMembershipValidator } from '@core/channels/conversation-membership-validation.js';
import { applyConversationInstallToSettings } from '@core/config/settings/conversation-install-settings.js';
import { editOnboardingAssignmentSettings } from '@core/config/settings/onboarding-assignment-settings.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import { parseRuntimeSettings } from '@core/config/settings/runtime-settings.js';
import { renderRuntimeSettingsYaml } from '@core/config/settings/runtime-settings-renderer.js';
import { loadSenderAllowlist } from '@core/platform/sender-allowlist.js';
import { senderMayTrigger } from '@core/runtime/group-trigger-policy.js';
import { CURRENT_SETTINGS_READER_VERSION } from '@core/config/settings/settings-import-service.js';
import {
  settingsFromRevisionDocument,
  settingsToRevisionDocument,
} from '@core/config/settings/settings-revision-document.js';
import type { Conversation } from '@core/domain/conversation/conversation.js';
import type { OnboardingSetup } from '@core/domain/onboarding/types.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

const APP = 'default' as never;
const ACCOUNT = 'assignment-slack';
const NOW = '2026-12-01T00:00:00.000Z';

// This owns assignment persistence and runtime projection; W7 owns the browser reply flow.
describe.skipIf(!hasPostgresIntegrationDatabase)(
  'onboarding assignment',
  () => {
    let runtime: PostgresIntegrationRuntime;
    let service: OnboardingAssignmentService;
    let setups: PostgresOnboardingSetupRepository;
    let revisions: PostgresSettingsRevisionRepository;
    let setup: OnboardingSetup;
    let oldConversation: Conversation;
    let nextConversation: Conversation;
    let keptConversation: Conversation;
    let keptInstallId: string;
    let botJoined: boolean;
    let providerAvailable: boolean;
    const query = (text: string, values: unknown[] = []) =>
      runtime.service.pool.query(text, values);
    const context = (idempotencyKey: string) => ({
      appId: APP,
      actorId: 'administrator',
      idempotencyKey,
    });
    const input = (conversation: Conversation, version = setup.version) => ({
      setupId: setup.id,
      expectedVersion: version,
      conversationId: conversation.id,
      approverUserId: 'UAPPROVER',
      replyUserIds: ['UREPLIER'],
    });
    const latestSettings = async () => {
      const revision = await revisions.getLatestSettingsRevision(APP);
      if (!revision) throw new Error('Missing settings revision');
      return settingsFromRevisionDocument(revision.settingsDocument);
    };
    const desired = () =>
      new SettingsDesiredStateService({
        appId: APP,
        ops: runtime.ops,
        repositories: runtime.repositories,
        clock: { now: () => NOW },
      });
    const conversation = (
      externalId: string,
      kind: Conversation['kind'] = 'channel',
    ): Conversation => ({
      id: `conversation:${ACCOUNT}:sl:${externalId}` as never,
      appId: APP,
      providerAccountId: ACCOUNT as never,
      externalRef: { kind: 'conversation', value: externalId } as never,
      title: externalId,
      kind,
      status: 'active',
      createdAt: NOW,
      updatedAt: NOW,
    });

    beforeEach(async () => {
      botJoined = true;
      providerAvailable = true;
      vi.stubEnv('ASSIGNMENT_SLACK_TOKEN', 'xoxb-assignment-fixture');
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'onboarding_assignment',
      });
      await query(
        `INSERT INTO apps (id, slug, name) VALUES ($1, $1, 'Assignment app') ON CONFLICT DO NOTHING`,
        [APP],
      );
      setups = new PostgresOnboardingSetupRepository(runtime.service.db);
      revisions = new PostgresSettingsRevisionRepository(runtime.service.db);
      await new OnboardingSetupService(
        new PostgresOnboardingSetupStore(
          runtime.service.db,
          settingsToRevisionDocument(parseRuntimeSettings('')),
          CURRENT_SETTINGS_READER_VERSION,
        ),
      ).create(context('create'), {
        name: 'Alex',
        jobTitle: 'Developer',
        rolePrompt: 'Help the team.',
        modelAlias: 'sonnet',
        agentHarness: 'auto',
      });
      const created = await setups.getByAppId(APP);
      if (!created) throw new Error('Missing onboarding setup');
      setup = created;
      const settings = await latestSettings();
      const folder = setup.agentId.slice('agent:'.length);
      settings.providers.slack.enabled = true;
      settings.providerAccounts[ACCOUNT] = {
        agentId: folder,
        provider: 'slack',
        label: 'Workspace',
        runtimeSecretRefs: { bot_token: 'env:ASSIGNMENT_SLACK_TOKEN' },
      };
      oldConversation = conversation('COLD00001');
      nextConversation = conversation('CNEXT0001');
      keptConversation = conversation('CKEEP0001');
      applyConversationInstallToSettings({
        settings,
        conversation: keptConversation,
        providerAccountId: ACCOUNT,
        agentFolder: folder,
        controlApprovers: [],
        now: NOW,
        senderPolicy: { allow: ['UKEEP'], mode: 'trigger' },
        memoryScope: 'agent',
        trigger: '@Keep',
        requiresTrigger: false,
      });
      await revisions.appendSettingsRevision({
        appId: APP,
        settingsDocument: settingsToRevisionDocument(settings),
        minReaderVersion: CURRENT_SETTINGS_READER_VERSION,
        createdBy: 'administrator',
        expectedRevision: 1,
      });
      expect(
        (await desired().reconcile(await latestSettings())).invalidReferences,
      ).toEqual([]);
      await runtime.repositories.conversations.saveConversation(
        oldConversation,
      );
      await runtime.repositories.conversations.saveConversation(
        nextConversation,
      );
      const kept =
        await runtime.repositories.providerAccounts.getConversationInstall({
          appId: APP,
          agentId: setup.agentId as never,
          conversationId: keptConversation.id,
        });
      if (!kept) throw new Error('Missing existing installation');
      keptInstallId = kept.id;
      const chosen = await setups.updateChoices({
        appId: APP,
        setupId: setup.id,
        expectedVersion: setup.version,
        choices: {
          ...setup,
          providerAccountId: ACCOUNT,
          workspaceChoiceFingerprint: 'checked-workspace',
          workspaceVersion: 1,
        },
        now: NOW,
      });
      if (!chosen) throw new Error('Workspace choice was not saved');
      setup = chosen;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string | URL | Request) => {
          if (!providerAvailable) throw new Error('Provider unavailable');
          const endpoint = new URL(String(url));
          if (endpoint.origin !== 'https://slack.com')
            throw new Error('Unexpected provider host');
          if (endpoint.pathname === '/api/conversations.info')
            return Response.json({
              ok: true,
              channel: {
                id: endpoint.searchParams.get('channel'),
                is_im: endpoint.searchParams.get('channel')?.startsWith('D'),
                is_channel: endpoint.searchParams
                  .get('channel')
                  ?.startsWith('C'),
                is_member: botJoined,
                user: 'UAPPROVER',
              },
            });
          if (endpoint.pathname !== '/api/conversations.members')
            throw new Error('Unexpected provider call');
          return Response.json({
            ok: true,
            members: ['UAPPROVER', 'UREPLIER'],
            response_metadata: { next_cursor: '' },
          });
        }),
      );
      service = new OnboardingAssignmentService(
        new PostgresOnboardingAssignmentStore(
          runtime.service.db,
          new RuntimeSecretConversationMembershipValidator(
            createRepositoryRuntimeSecretProvider({
              appId: APP,
              repository: runtime.repositories.capabilitySecrets,
            }),
          ),
          editOnboardingAssignmentSettings,
          new RuntimeSecretConversationDiscovery(
            createRepositoryRuntimeSecretProvider({
              appId: APP,
              repository: runtime.repositories.capabilitySecrets,
            }),
          ),
        ),
      );
    }, 60_000);

    afterEach(async () => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await runtime?.cleanup();
    });

    it('switching conversation disables only the onboarding installation', async () => {
      const first = await service.save(
        context('assign-old'),
        input(oldConversation),
      );
      await desired().reconcile(await latestSettings());
      expect(
        Object.values(await runtime.ops.getAllConversationRoutes()).some(
          (route) => route.conversationId === oldConversation.id,
        ),
      ).toBe(true);
      const second = await service.save(
        context('assign-next'),
        input(nextConversation, first.setupVersion),
      );
      expect(second.installationId).not.toBe(first.installationId);
      const installs =
        await runtime.repositories.providerAccounts.listConversationInstalls(
          APP,
          setup.agentId as never,
        );
      expect(installs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: first.installationId,
            status: 'disabled',
          }),
          expect.objectContaining({
            id: second.installationId,
            status: 'active',
          }),
          expect.objectContaining({
            id: keptInstallId,
            status: 'active',
            memoryScope: 'agent',
          }),
        ]),
      );
      const settings = await latestSettings();
      const byExternal = Object.fromEntries(
        Object.values(settings.conversations).map((entry) => [
          entry.externalId,
          entry,
        ]),
      );
      expect(byExternal.COLD00001?.senderPolicy).toEqual({
        allow: '*',
        mode: 'trigger',
      });
      expect(Object.values(byExternal.COLD00001!.installedAgents)).toEqual([
        expect.objectContaining({ status: 'disabled' }),
      ]);
      expect(byExternal.CKEEP0001).toMatchObject({
        senderPolicy: { allow: ['UKEEP'], mode: 'trigger' },
      });
      expect(Object.values(byExternal.CKEEP0001!.installedAgents)).toEqual([
        expect.objectContaining({
          memoryScope: 'agent',
          trigger: '@Keep',
          requiresTrigger: false,
          status: 'active',
        }),
      ]);
      expect((await desired().reconcile(settings)).invalidReferences).toEqual(
        [],
      );
      const routes = Object.values(
        await runtime.ops.getAllConversationRoutes(),
      );
      expect(
        routes.some((route) => route.conversationId === oldConversation.id),
      ).toBe(false);
      expect(
        routes.some((route) => route.conversationId === keptConversation.id),
      ).toBe(true);
      expect(
        routes.some((route) => route.conversationId === nextConversation.id),
      ).toBe(true);
      const returned = await service.save(
        context('return-to-old'),
        input(oldConversation, second.setupVersion),
      );
      expect(returned.installationId).toBe(first.installationId);
      expect(await setups.getByAppId(APP)).toMatchObject({
        installationCreatedByOnboarding: true,
      });
      const leftAgain = await service.save(
        context('leave-old-again'),
        input(nextConversation, returned.setupVersion),
      );
      expect(leftAgain.installationId).toBe(second.installationId);
      const finalInstalls =
        await runtime.repositories.providerAccounts.listConversationInstalls(
          APP,
          setup.agentId as never,
        );
      expect(
        finalInstalls.filter(
          (install) => install.conversationId === oldConversation.id,
        ),
      ).toEqual([
        expect.objectContaining({
          id: first.installationId,
          status: 'disabled',
        }),
      ]);
      expect(
        finalInstalls.filter(
          (install) => install.conversationId === nextConversation.id,
        ),
      ).toEqual([
        expect.objectContaining({
          id: second.installationId,
          status: 'active',
        }),
      ]);
    });

    it('preserves an installation that existed before onboarding when switching away', async () => {
      const settings = await latestSettings();
      const selected = Object.values(settings.conversations).find(
        (entry) => entry.externalId === 'CKEEP0001',
      );
      if (!selected) throw new Error('Missing existing conversation settings');
      const folder = setup.agentId.slice('agent:'.length);
      const installed = selected.installedAgents[folder];
      if (!installed) throw new Error('Missing existing installation settings');
      selected.installedAgents = { existing_install: installed };
      const expectedInstalls = structuredClone(selected.installedAgents);
      const latest = await revisions.getLatestSettingsRevision(APP);
      if (!latest) throw new Error('Missing settings revision');
      await revisions.appendSettingsRevision({
        appId: APP,
        settingsDocument: settingsToRevisionDocument(settings),
        minReaderVersion: CURRENT_SETTINGS_READER_VERSION,
        createdBy: 'administrator',
        expectedRevision: latest.revision,
      });
      expect(
        (await desired().reconcile(await latestSettings())).invalidReferences,
      ).toEqual([]);
      const first = await service.save(
        context('select-existing'),
        input(keptConversation),
      );
      expect(first.installationId).toBe(keptInstallId);
      const assignedSettings = await latestSettings();
      expect(
        (await desired().reconcile(assignedSettings)).invalidReferences,
      ).toEqual([]);
      const route = Object.values(
        await runtime.ops.getAllConversationRoutes(),
      ).find((entry) => entry.conversationId === keptConversation.id);
      if (!route) throw new Error('Missing assigned conversation route');
      expect(route.requiresTrigger).toBe(false);
      const settingsPath = path.join(
        runtime.artifactRoot,
        'assignment-settings.yaml',
      );
      fs.writeFileSync(
        settingsPath,
        renderRuntimeSettingsYaml(assignedSettings),
      );
      const allowlist = loadSenderAllowlist(settingsPath);
      // The saved reply policy still gates senders when this installation needs no mention.
      expect(
        senderMayTrigger(
          route,
          'sl:CKEEP0001',
          { sender: 'UOUTSIDER', is_from_me: false },
          allowlist,
        ),
      ).toBe(false);
      for (const sender of ['UREPLIER', 'UAPPROVER']) {
        expect(
          senderMayTrigger(
            route,
            'sl:CKEEP0001',
            { sender, is_from_me: false },
            allowlist,
          ),
        ).toBe(true);
      }
      expect(
        Object.values((await latestSettings()).conversations).find(
          (entry) => entry.externalId === 'CKEEP0001',
        )?.installedAgents,
      ).toEqual(expectedInstalls);
      expect(await setups.getByAppId(APP)).toMatchObject({
        installationCreatedByOnboarding: false,
      });
      await service.save(
        context('leave-existing'),
        input(nextConversation, first.setupVersion),
      );
      expect(
        await runtime.repositories.providerAccounts.getConversationInstall({
          appId: APP,
          agentId: setup.agentId as never,
          conversationId: keptConversation.id,
        }),
      ).toMatchObject({
        id: keptInstallId,
        status: 'active',
        memoryScope: 'agent',
      });
      expect(
        Object.values((await latestSettings()).conversations).find(
          (entry) => entry.externalId === 'CKEEP0001',
        )?.installedAgents,
      ).toEqual(expectedInstalls);
    });

    it('keeps existing conversation settings and thread installation when assigning its conversation', async () => {
      const settings = await latestSettings();
      const folder = setup.agentId.slice('agent:'.length);
      const key = applyConversationInstallToSettings({
        settings,
        conversation: oldConversation,
        providerAccountId: ACCOUNT,
        agentFolder: folder,
        controlApprovers: [],
        now: NOW,
        memoryScope: 'agent',
        trigger: '@Thread',
        requiresTrigger: false,
      });
      settings.conversations[key]!.installedAgents[folder]!.threadId =
        'thread-a';
      settings.conversations[key]!.brainHarvest = true;
      const threadChoice = {
        ...settings.conversations[key]!.installedAgents[folder]!,
      };
      const latest = (await revisions.getLatestSettingsRevision(APP))!;
      await revisions.appendSettingsRevision({
        appId: APP,
        settingsDocument: settingsToRevisionDocument(settings),
        minReaderVersion: CURRENT_SETTINGS_READER_VERSION,
        createdBy: 'administrator',
        expectedRevision: latest.revision,
      });
      await desired().reconcile(await latestSettings());
      const thread = (
        await runtime.repositories.providerAccounts.listConversationInstalls(
          APP,
          setup.agentId as never,
        )
      ).find(
        (install) =>
          install.conversationId === oldConversation.id && install.threadId,
      );
      expect(thread).toBeDefined();
      const assigned = await service.save(
        context('assign-parent'),
        input(oldConversation),
      );
      expect((await latestSettings()).conversations[key]!.brainHarvest).toBe(
        true,
      );
      await service.save(
        context('leave-parent'),
        input(nextConversation, assigned.setupVersion),
      );
      const persisted = await latestSettings();
      expect(persisted.conversations[key]!.brainHarvest).toBe(true);
      expect(persisted.conversations[key]!.installedAgents[folder]).toEqual(
        threadChoice,
      );
      expect(
        Object.values(persisted.conversations[key]!.installedAgents),
      ).toHaveLength(2);
      expect(
        (
          await runtime.repositories.providerAccounts.listConversationInstalls(
            APP,
            setup.agentId as never,
          )
        ).find((install) => install.id === thread!.id),
      ).toEqual(thread);
      await desired().reconcile(persisted);
      expect(
        (
          await runtime.repositories.providerAccounts.listConversationInstalls(
            APP,
            setup.agentId as never,
          )
        ).find((install) => install.id === thread!.id),
      ).toMatchObject({ status: 'active', memoryScope: 'agent' });
    });

    it('includes the approver in a restricted reply list, permits everyone with an empty list and replays retries', async () => {
      const request = input(oldConversation);
      const [first, retry] = await Promise.all([
        service.save(context('assign'), request),
        service.save(context('assign'), request),
      ]);
      expect(retry).toEqual(first);
      expect(await service.save(context('assign'), request)).toEqual(first);
      const settings = await latestSettings();
      const selected = Object.values(settings.conversations).find(
        (entry) => entry.externalId === 'COLD00001',
      );
      expect(selected?.senderPolicy).toEqual({
        allow: ['UAPPROVER', 'UREPLIER'],
        mode: 'trigger',
      });
      expect(selected?.controlApprovers).toEqual(['UAPPROVER']);
      const principal =
        await runtime.repositories.conversations.resolveConversationApproverPrincipal(
          {
            appId: APP,
            conversationId: oldConversation.id,
            externalUserId: 'UAPPROVER',
          },
        );
      expect(principal?.personId).toBeTruthy();
      expect(await setups.getByAppId(APP)).toMatchObject({
        approverPersonId: principal!.personId,
      });
      await expect(
        service.save(context('assign'), { ...request, replyUserIds: [] }),
      ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
      const unrestricted = await service.save(context('everyone'), {
        ...request,
        expectedVersion: first.setupVersion!,
        replyUserIds: [],
      });
      expect(unrestricted.installationId).toBe(first.installationId);
      expect(
        Object.values((await latestSettings()).conversations).find(
          (entry) => entry.externalId === 'COLD00001',
        )?.senderPolicy,
      ).toEqual({ allow: '*', mode: 'trigger' });
      expect(
        (
          await runtime.repositories.providerAccounts.listConversationInstalls(
            APP,
            setup.agentId as never,
          )
        ).filter((install) => install.conversationId === oldConversation.id),
      ).toHaveLength(1);
    });

    it('requires live bot membership after settings reconciliation and retries without replacing the canonical conversation', async () => {
      expect(
        (await desired().reconcile(await latestSettings())).invalidReferences,
      ).toEqual([]);
      expect(
        await runtime.repositories.conversations.getConversation(
          keptConversation.id,
        ),
      ).toMatchObject({
        id: keptConversation.id,
        status: 'active',
      });
      botJoined = false;
      const request = input(keptConversation);
      const beforeSettings = await revisions.getLatestSettingsRevision(APP);
      await expect(
        service.save(context('membership-selection'), request),
      ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
      expect(await setups.getByAppId(APP)).toEqual(setup);
      expect(await revisions.getLatestSettingsRevision(APP)).toEqual(
        beforeSettings,
      );
      expect(
        (
          await query(
            'SELECT idempotency_key FROM onboarding_operations WHERE idempotency_key = $1',
            ['membership-selection'],
          )
        ).rows,
      ).toEqual([]);
      expect(
        await runtime.repositories.conversations.resolveConversationApproverPrincipal(
          {
            appId: APP,
            conversationId: keptConversation.id,
            externalUserId: 'UAPPROVER',
          },
        ),
      ).toBeNull();
      expect(
        await runtime.repositories.providerAccounts.getConversationInstall({
          appId: APP,
          agentId: setup.agentId as never,
          conversationId: keptConversation.id,
        }),
      ).toMatchObject({ id: keptInstallId, status: 'active' });
      botJoined = true;
      const assigned = await service.save(
        context('membership-selection'),
        request,
      );
      expect(assigned).toMatchObject({
        conversationId: keptConversation.id,
        installationId: keptInstallId,
      });
      expect(
        (await desired().reconcile(await latestSettings())).invalidReferences,
      ).toEqual([]);
      expect(
        await runtime.repositories.conversations.getConversationByExternalRef({
          appId: APP,
          providerId: 'slack' as never,
          providerAccountId: ACCOUNT as never,
          externalConversationId: 'CKEEP0001',
          includeInactive: true,
        }),
      ).toMatchObject({ id: keptConversation.id, status: 'active' });
      providerAvailable = false;
      const providerCalls = vi.mocked(fetch).mock.calls.length;
      expect(
        await service.save(context('membership-selection'), request),
      ).toEqual(assigned);
      expect(vi.mocked(fetch).mock.calls).toHaveLength(providerCalls);
    });

    it('materializes a newly selected joined conversation only inside protected assignment', async () => {
      const externalConversationId = 'CNEW00001';
      const lookup = {
        appId: APP,
        providerId: 'slack' as never,
        providerAccountId: ACCOUNT as never,
        externalConversationId,
        includeInactive: true,
      };
      expect(
        await runtime.repositories.conversations.getConversationByExternalRef(
          lookup,
        ),
      ).toBeNull();
      const { conversationId: _conversationId, ...choices } =
        input(oldConversation);
      const request = { ...choices, externalConversationId };
      const assigned = await service.save(context('new-selection'), request);
      expect(
        await runtime.repositories.conversations.getConversationByExternalRef(
          lookup,
        ),
      ).toMatchObject({
        id: assigned.conversationId,
        status: 'active',
        externalRef: { value: externalConversationId },
      });
      providerAvailable = false;
      expect(await service.save(context('new-selection'), request)).toEqual(
        assigned,
      );
    });

    it('automatically binds a direct conversation counterpart as approver', async () => {
      const direct = conversation('DDIRECT01', 'direct');
      await runtime.repositories.conversations.saveConversation(direct);
      const { approverUserId: _approverUserId, ...request } = input(direct);
      await service.save(context('direct'), { ...request, replyUserIds: [] });
      const selected = Object.values(
        (await latestSettings()).conversations,
      ).find((entry) => entry.externalId === 'DDIRECT01');
      expect(selected?.controlApprovers).toEqual(['UAPPROVER']);
      expect(selected?.senderPolicy).toEqual({ allow: '*', mode: 'trigger' });
      const principal =
        await runtime.repositories.conversations.resolveConversationApproverPrincipal(
          {
            appId: APP,
            conversationId: direct.id,
            externalUserId: 'UAPPROVER',
          },
        );
      expect(principal?.personId).toBeTruthy();
      expect(await setups.getByAppId(APP)).toMatchObject({
        approverPersonId: principal!.personId,
      });
    });

    it('rejects nonmembers and stale or cross-app assignment without changing saved choices', async () => {
      const before = await revisions.getLatestSettingsRevision(APP);
      await expect(
        service.save(context('outsider'), {
          ...input(oldConversation),
          approverUserId: 'UOUTSIDER',
        }),
      ).rejects.toThrow();
      await expect(
        service.save(
          context('stale'),
          input(oldConversation, setup.version - 1),
        ),
      ).rejects.toThrow();
      await expect(
        service.save(
          { ...context('foreign'), appId: 'different-app' },
          input(oldConversation),
        ),
      ).rejects.toThrow();
      expect(await setups.getByAppId(APP)).toEqual(setup);
      expect(await revisions.getLatestSettingsRevision(APP)).toEqual(before);
      expect(
        await runtime.repositories.providerAccounts.getConversationInstall({
          appId: APP,
          agentId: setup.agentId as never,
          conversationId: oldConversation.id,
        }),
      ).toBeNull();
    });

    it('rolls back the installation, approver and settings revision when the receipt cannot be stored', async () => {
      const before = await revisions.getLatestSettingsRevision(APP);
      await query(
        `ALTER TABLE onboarding_operations ADD CONSTRAINT reject_assignment CHECK (idempotency_key <> 'reject-assignment')`,
      );
      try {
        await expect(
          service.save(context('reject-assignment'), input(oldConversation)),
        ).rejects.toThrow();
      } finally {
        await query(
          `ALTER TABLE onboarding_operations DROP CONSTRAINT reject_assignment`,
        );
      }
      expect(await setups.getByAppId(APP)).toEqual(setup);
      expect(await revisions.getLatestSettingsRevision(APP)).toEqual(before);
      expect(
        await runtime.repositories.providerAccounts.getConversationInstall({
          appId: APP,
          agentId: setup.agentId as never,
          conversationId: oldConversation.id,
        }),
      ).toBeNull();
      expect(
        await runtime.repositories.conversations.resolveConversationApproverPrincipal(
          {
            appId: APP,
            conversationId: oldConversation.id,
            externalUserId: 'UAPPROVER',
          },
        ),
      ).toBeNull();
    });
  },
);
