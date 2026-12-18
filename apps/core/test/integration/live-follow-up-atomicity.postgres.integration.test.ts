import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { quotePostgresIdentifier } from '@core/adapters/storage/postgres/storage-service.js';
import {
  DEFAULT_AGENT_CONFIG_VERSION_ID,
  DEFAULT_AGENT_ID,
  DEFAULT_APP_ID,
  DEFAULT_LLM_PROFILE_ID,
} from '@core/adapters/storage/postgres/seeds.js';
import type { ExecutionProviderId } from '@core/domain/sessions/sessions.js';
import { nowIso } from '@core/shared/time/datetime.js';

import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

const maybeDescribe = hasPostgresIntegrationDatabase ? describe : describe.skip;

maybeDescribe('live follow-up input atomicity (Postgres)', () => {
  let runtime: PostgresIntegrationRuntime;
  let liveTurns: PostgresIntegrationRuntime['repositories']['liveTurns'];

  beforeAll(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'live_follow_up_atomicity',
    });
    liveTurns = runtime.repositories.liveTurns;
    await runtime.repositories.workerCoordination.registerWorker({
      id: 'w1',
      bootNonce: 'nonce-w1',
    });
  });

  afterAll(async () => {
    await runtime?.cleanup();
  });

  const createTurn = async (turnId: string, conversationId: string) => {
    const runId = `run-${turnId}`;
    await runtime.repositories.agentRuns.saveAgentRun({
      id: runId,
      appId: DEFAULT_APP_ID,
      agentId: DEFAULT_AGENT_ID as never,
      configVersionId: DEFAULT_AGENT_CONFIG_VERSION_ID as never,
      llmProfileId: DEFAULT_LLM_PROFILE_ID as never,
      executionProviderId: 'anthropic:claude-agent-sdk' as ExecutionProviderId,
      permissionDecisionIds: [],
      cause: 'message',
      status: 'running',
      createdAt: nowIso(),
    });
    const turn = await liveTurns.claimLiveTurn({
      id: turnId,
      scope: {
        appId: DEFAULT_APP_ID,
        agentSessionId: `session-${turnId}`,
        conversationId,
        threadId: null,
      },
      workerInstanceId: 'w1',
      runId,
    });
    if (!turn) throw new Error(`Could not claim ${turnId}`);
    return turn;
  };

  const saveInput = async (suffix: string, conversationId: string) => {
    const admitted = await runtime.ops.storeMessageWithLiveAdmission(
      {
        id: `message-${suffix}`,
        chat_jid: conversationId,
        provider: 'telegram',
        sender: `user-${suffix}`,
        sender_name: 'User',
        content: `follow-up ${suffix}`,
        timestamp: nowIso(),
        is_from_me: false,
        is_bot_message: false,
      },
      { appId: DEFAULT_APP_ID },
    );
    if (!admitted || admitted.outcome === 'overloaded') {
      throw new Error('Expected the follow-up to be admitted');
    }
    return admitted.item;
  };

  const inputScope = (item: Awaited<ReturnType<typeof saveInput>>) => ({
    appId: item.appId,
    conversationId: item.conversationId,
    threadId: item.threadId,
    agentId: item.agentId,
    providerAccountId: item.providerAccountId,
  });

  it('rolls back an input claim and sequence allocation when append fails', async () => {
    const targetTurn = await createTurn(
      'turn-append-rollback-target',
      'tg:append-rollback-target',
    );
    const otherTurn = await createTurn(
      'turn-append-rollback-owner',
      'tg:append-rollback-owner',
    );
    const collidingCommandId = 'command-append-rollback-collision';
    await liveTurns.appendLiveTurnCommand({
      id: collidingCommandId,
      liveTurnId: otherTurn.id,
      commandType: 'stop',
      idempotencyKey: 'stop:append-rollback-owner',
    });
    const item = await saveInput('append-rollback', targetTurn.conversationId);

    await expect(
      liveTurns.appendLiveTurnCommand({
        id: collidingCommandId,
        liveTurnId: targetTurn.id,
        commandType: 'continuation',
        idempotencyKey: 'continuation:append-rollback',
        payload: { text: 'follow-up append rollback' },
        admissionItemId: item.id,
      }),
    ).rejects.toThrow();

    await expect(
      liveTurns.getLiveTurnById(targetTurn.id),
    ).resolves.toMatchObject({
      nextCommandSeq: 1,
    });
    await expect(
      liveTurns.listPendingLiveTurnCommands({
        liveTurnId: targetTurn.id,
        limit: 10,
      }),
    ).resolves.toEqual([]);
    await expect(
      liveTurns.takeInput({
        scope: inputScope(item),
        consumedBy: 'turn:append-rollback-probe',
        limit: 1,
        peek: true,
      }),
    ).resolves.toMatchObject([{ id: item.id, committedAt: null }]);
  });

  it('rolls back command rejection when releasing its input fails', async () => {
    const turn = await createTurn('turn-reject-rollback', 'tg:reject-rollback');
    const item = await saveInput('reject-rollback', turn.conversationId);
    const commandId = 'command-reject-rollback';
    const appended = await liveTurns.appendLiveTurnCommand({
      id: commandId,
      liveTurnId: turn.id,
      commandType: 'continuation',
      idempotencyKey: 'continuation:reject-rollback',
      payload: { text: 'follow-up reject rollback' },
      admissionItemId: item.id,
    });
    expect(appended.outcome).toBe('appended');

    const schema = quotePostgresIdentifier(runtime.schemaName);
    await runtime.service.pool.query(`
      CREATE FUNCTION ${schema}.fail_admission_release() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.consumed_at IS NOT NULL AND NEW.consumed_at IS NULL THEN
          RAISE EXCEPTION 'forced admission release failure';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await runtime.service.pool.query(`
      CREATE TRIGGER fail_admission_release
      BEFORE UPDATE ON ${schema}.live_admission_work_items
      FOR EACH ROW EXECUTE FUNCTION ${schema}.fail_admission_release()
    `);

    try {
      let rejection: unknown;
      try {
        await liveTurns.markLiveTurnCommandRejected({
          id: commandId,
          reason: 'runner no longer accepts this continuation',
        });
      } catch (err) {
        rejection = err;
      }
      const errorMessages: string[] = [];
      let cause: unknown = rejection;
      while (cause instanceof Error) {
        errorMessages.push(cause.message);
        cause = (cause as Error & { cause?: unknown }).cause;
      }
      expect(errorMessages.join('\n')).toContain(
        'forced admission release failure',
      );

      await expect(
        liveTurns.listPendingLiveTurnCommands({
          liveTurnId: turn.id,
          limit: 10,
        }),
      ).resolves.toMatchObject([{ id: commandId, status: 'pending' }]);
      await expect(
        liveTurns.takeInput({
          scope: inputScope(item),
          consumedBy: 'turn:reject-rollback-probe',
          limit: 1,
          peek: true,
        }),
      ).resolves.toEqual([]);
    } finally {
      await runtime.service.pool.query(`
        DROP TRIGGER IF EXISTS fail_admission_release
        ON ${schema}.live_admission_work_items
      `);
      await runtime.service.pool.query(
        `DROP FUNCTION IF EXISTS ${schema}.fail_admission_release()`,
      );
    }

    await expect(
      liveTurns.markLiveTurnCommandRejected({
        id: commandId,
        reason: 'runner no longer accepts this continuation',
      }),
    ).resolves.toBe(true);
    await expect(
      liveTurns.listPendingLiveTurnCommands({ liveTurnId: turn.id, limit: 10 }),
    ).resolves.toEqual([]);
    await expect(
      liveTurns.takeInput({
        scope: inputScope(item),
        consumedBy: 'turn:reject-rollback-probe',
        limit: 1,
        peek: true,
      }),
    ).resolves.toMatchObject([{ id: item.id, committedAt: null }]);
  });
});
