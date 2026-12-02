import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';

import { CustomRoleService } from '../../../../../application/agents/custom-role-service.js';
import { ApplicationError } from '../../../../../application/common/application-error.js';
import { replayOnboardingOperation } from '../../../../../application/onboarding/operations.js';
import type { OnboardingSetupStore } from '../../../../../application/onboarding/setup-service.js';
import type {
  Agent,
  AgentConfigVersion,
} from '../../../../../domain/agent/agent.js';
import type { AppId } from '../../../../../domain/app/app.js';
import { RUNTIME_EVENT_TYPES } from '../../../../../domain/events/runtime-event-types.js';
import { resolveModelSelectionForWorkload } from '../../../../../shared/model-catalog.js';
import { nowIso } from '../../../../../shared/time/datetime.js';
import { stableSha256Json } from '../../../../../shared/stable-hash.js';
import { appsPostgres } from '../../schema/apps.js';
import { llmProfilesPostgres } from '../../schema/agents.js';
import { PostgresAgentRepository } from '../agent-repository.postgres.js';
import type { CanonicalDb } from '../canonical-graph-repository.postgres.js';
import { PostgresCustomRoleRepository } from '../custom-role-repository.postgres.js';
import { PostgresAgentConfigRepository } from '../domain-repositories.postgres.js';
import { PostgresRuntimeEventRepository } from '../runtime-event-repository.postgres.js';
import { PostgresSettingsRevisionRepository } from '../settings-revision-repository.postgres.js';
import { PostgresOnboardingOperationRepository } from './operation-repository.postgres.js';
import { PostgresOnboardingSetupRepository } from './setup-repository.postgres.js';

export class PostgresOnboardingSetupStore implements OnboardingSetupStore {
  constructor(
    private readonly db: CanonicalDb,
    private readonly initialSettingsDocument: Record<string, unknown>,
    private readonly minReaderVersion: number,
  ) {}

  async create(input: Parameters<OnboardingSetupStore['create']>[0]) {
    return this.db.transaction(async (tx) => {
      // The app row exists before its setup: lock it to serialize concurrent first saves.
      const [app] = await tx
        .select({ id: appsPostgres.id })
        .from(appsPostgres)
        .where(eq(appsPostgres.id, input.appId))
        .for('update');
      if (!app)
        throw new ApplicationError(
          'NOT_FOUND',
          'App not found. Sign in again.',
        );
      const setups = new PostgresOnboardingSetupRepository(tx);
      const operations = new PostgresOnboardingOperationRepository(tx);
      const existing = await setups.getByAppId(input.appId);
      if (existing) {
        const operation = await operations.get({
          appId: input.appId,
          setupId: existing.id,
          idempotencyKey: input.idempotencyKey,
        });
        if (operation)
          return replayOnboardingOperation(operation, input.requestHash);
        throw new ApplicationError(
          'ONBOARDING_SETUP_EXISTS',
          'Employee setup already exists. Resume the saved setup.',
        );
      }
      const now = nowIso();
      const appId = input.appId as AppId;
      const choices = input.choices;
      const revisions = new PostgresSettingsRevisionRepository(tx);
      const latest = await revisions.getLatestSettingsRevision(input.appId);
      const document = {
        ...(latest?.settingsDocument ?? this.initialSettingsDocument),
      };
      const folder = randomUUID();
      const agentId = `agent:${folder}` as Agent['id'];
      const configId =
        `agent-config:${randomUUID()}` as AgentConfigVersion['id'];
      const role = await new CustomRoleService(
        new PostgresCustomRoleRepository(tx),
      ).create({
        appId,
        name: choices.jobTitle,
        prompt: choices.rolePrompt,
      });
      await new PostgresAgentRepository(tx).saveAgent({
        id: agentId,
        appId,
        name: choices.name.trim(),
        status: 'active',
        currentConfigVersionId: configId,
        createdAt: now,
        updatedAt: now,
      });
      const model = resolveModelSelectionForWorkload(
        choices.modelAlias,
        'chat',
      );
      if (!model.ok)
        throw new ApplicationError(
          'INVALID_REQUEST',
          'Choose a supported chat model.',
        );
      const profileId =
        `llm:${randomUUID()}` as AgentConfigVersion['llmProfileId'];
      await tx.insert(llmProfilesPostgres).values({
        id: profileId,
        appId,
        purpose: 'chat',
        responseFamily: model.entry.responseFamily,
        modelAlias: choices.modelAlias,
        createdAt: now,
        updatedAt: now,
      });
      await new PostgresAgentConfigRepository(tx).saveConfigVersion({
        id: configId,
        appId,
        agentId,
        version: 1,
        promptProfileRef: 'browser-agent-role-snapshot',
        agentNameSnapshot: choices.name.trim(),
        roleSnapshot: {
          displayName: role.name,
          prompt: role.prompt,
          sourceRoleId: role.id,
        },
        modelAliasSnapshot: choices.modelAlias,
        llmProfileId: profileId,
        toolIds: [],
        skillIds: [],
        permissionPolicyIds: [],
        createdAt: now,
      });
      document.agents = {
        ...(document.agents as Record<string, unknown>),
        [folder]: {
          name: choices.name.trim(),
          model: choices.modelAlias,
          agent_harness: choices.agentHarness,
        },
      };
      const revision = await revisions.appendSettingsRevisionWithExecutor(tx, {
        appId,
        settingsDocument: document,
        minReaderVersion: Math.max(
          this.minReaderVersion,
          latest?.minReaderVersion ?? 0,
        ),
        createdBy: input.actorId,
        expectedRevision: latest?.revision ?? 0,
        now,
        note: 'Create the first employee through browser onboarding',
      });
      if (revision.status !== 'appended')
        throw new ApplicationError(
          'CONFLICT',
          'Settings changed. Reload and retry setup.',
        );
      const setup = await setups.create({
        id: randomUUID(),
        appId,
        agentId,
        modelChoiceFingerprint:
          input.validatedModel?.modelChoiceFingerprint ??
          stableSha256Json({
            modelAlias: choices.modelAlias,
            agentHarness: choices.agentHarness,
          }),
        modelValidationFingerprint:
          input.validatedModel?.modelValidationFingerprint,
        now,
      });
      await new PostgresRuntimeEventRepository(
        this.db,
      ).appendRuntimeEventWithExecutor(tx, {
        appId,
        agentId,
        actor: { kind: 'human', personId: input.actorId },
        eventType: RUNTIME_EVENT_TYPES.ONBOARDING_SETUP_CREATED,
        payload: {
          setupId: setup.id,
          setupVersion: setup.version,
          agentId,
          roleId: role.id,
          revision: revision.revision.revision,
        },
        createdAt: now,
      });
      const operation = await operations.record({
        appId,
        setupId: setup.id,
        idempotencyKey: input.idempotencyKey,
        requestHash: input.requestHash,
        resultJson: { setupId: setup.id, setupVersion: setup.version, agentId },
        createdAt: now,
      });
      if (operation.outcome === 'conflict')
        throw new ApplicationError(
          'IDEMPOTENCY_CONFLICT',
          'This request key was already used for different choices. Start a new request.',
        );
      return operation.operation.resultJson;
    });
  }
}
