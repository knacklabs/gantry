import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

import * as s from '@core/adapters/storage/postgres/schema/schema.js';
import { PostgresEmployeeArchiveRepository } from '@core/adapters/storage/postgres/repositories/employee-archive-repository.postgres.js';
import { PostgresCanonicalGraphRepository } from '@core/adapters/storage/postgres/repositories/canonical-graph-repository.postgres.js';
import { AppMemoryService } from '@core/memory/app-memory-service.js';
import { listObserverActiveMemoryValues } from '@core/memory/app-memory-item-queries.js';
import type { EmployeeArchiveKind } from '@core/adapters/storage/postgres/schema/employee-archives.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

// Test audit: isolation protects live recall/history against archive disclosure;
// deletion protects exact byte refs and kind ownership against partial erasure.
// New: closest memory-write-recall-boundary and conversation-history-coverage
// prove live storage, but neither owns archives or permanent archive deletion.
// Round two extends the deletion owner test: relative refs must retain their
// workspace, conversation deletion must hide messages before the header goes,
// and whole-archive deletion must erase every memory record. The old absolute
// ref and final-header assertions could not catch these independent failures.
// Both cases use real repository transactions and Postgres; no test-only seam.
// The suite needs a disposable Postgres database to prove storage contracts.
const suite = hasPostgresIntegrationDatabase ? describe : describe.skip;
const now = '2026-12-15T00:00:00.000Z';
const appId = 'default';

suite('employee archive storage', () => {
  let runtime: PostgresIntegrationRuntime;
  let repository: PostgresEmployeeArchiveRepository;
  let memory: AppMemoryService;
  let graph: PostgresCanonicalGraphRepository;

  beforeAll(async () => {
    runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'employee_archive',
    });
    repository = new PostgresEmployeeArchiveRepository(runtime.service.db);
    memory = new AppMemoryService(runtime.service.db);
    graph = new PostgresCanonicalGraphRepository(runtime.service.db);
    await runtime.service.db
      .insert(s.providersPostgres)
      .values({ id: 'slack', displayName: 'Slack' })
      .onConflictDoNothing();
  }, 60_000);
  afterAll(async () => {
    await runtime?.cleanup();
  });

  async function seed(folder: string, relativeAttachment = false) {
    const db = runtime.service.db;
    const agentId = await graph.ensureAgentExists(folder, 'Sales');
    const accountId = `account:${folder}`;
    const conversationId = `conversation:${folder}`;
    const messageId = `message:${folder}`;
    const ref = relativeAttachment
      ? 'attachments/invoice%20one.pdf'
      : `s3://bucket/exact/${folder}/invoice%20one.pdf?version=7`;
    // One initial fixture includes evidence and embeddings: there is no public
    // write API for these internal memory processing records.
    await db
      .insert(s.providerAccountsPostgres)
      .values({
        id: accountId,
        appId,
        agentId,
        providerId: 'slack',
        label: folder,
      });
    await db
      .insert(s.conversationsPostgres)
      .values({
        id: conversationId,
        appId,
        providerAccountId: accountId,
        kind: 'channel',
        title: 'Sales room',
      });
    await db
      .insert(s.messagesPostgres)
      .values({
        id: messageId,
        appId,
        providerId: 'slack',
        providerAccountId: accountId,
        conversationId,
        direction: 'inbound',
        senderDisplayName: 'Alice',
        trust: 'untrusted',
        createdAt: now,
      });
    await db.insert(s.messagePartsPostgres).values([
      {
        messageId,
        ordinal: 1,
        kind: 'text',
        payloadJson: { text: 'Second line' },
      },
      {
        messageId,
        ordinal: 0,
        kind: 'text',
        payloadJson: { text: 'First line' },
      },
    ]);
    await db
      .insert(s.messageAttachmentsPostgres)
      .values({
        id: `attachment:${folder}`,
        messageId,
        kind: 'file',
        contentType: 'application/pdf',
        fileName: 'Invoice one.pdf',
        storageRef: ref,
        trust: 'untrusted',
      });
    const item = await memory.save({
      appId,
      agentId,
      subjectType: 'common',
      isAdminWrite: true,
      kind: 'fact',
      key: `report-${folder}`,
      value: `Weekly ${folder} report`,
      source: 'integration-test',
      confidence: 1,
    });
    await db
      .insert(s.memoryEvidencePostgres)
      .values({
        id: `evidence:${folder}`,
        appId,
        agentId,
        subjectType: 'common',
        subjectId: 'common',
        sourceType: 'message',
        text: 'Sales evidence',
        createdAt: now,
      });
    await db
      .insert(s.memoryItemEmbeddingsPostgres)
      .values({
        itemId: item.id,
        provider: 'openai',
        model: 'test-model',
        contentHash: 'hash',
        createdAt: now,
        updatedAt: now,
      });
    return { folder, agentId, accountId, conversationId, messageId, ref, item };
  }

  async function archive(
    fixture: Awaited<ReturnType<typeof seed>>,
    keep: EmployeeArchiveKind[],
  ) {
    return runtime.service.db.transaction(async (tx) => {
      const id = await repository.archiveWithExecutor(tx, {
        appId,
        agentId: fixture.agentId,
        folder: fixture.folder,
        name: 'Sales',
        deletedAt: now,
        deletedBy: 'console:owner',
        keep,
      });
      await tx
        .delete(s.providerAccountsPostgres)
        .where(eq(s.providerAccountsPostgres.id, fixture.accountId));
      await tx
        .delete(s.agentsPostgres)
        .where(eq(s.agentsPostgres.id, fixture.agentId));
      return id!;
    });
  }

  it('archived memory and messages are never reachable by a live employee', async () => {
    const fixture = await seed('sales');
    const other = await seed('sales-support');
    const db = runtime.service.db;
    await db
      .insert(s.memoryItemsPostgres)
      .values({
        id: 'memory:shared',
        appId,
        agentId: null,
        subjectType: 'common',
        subjectId: 'common',
        kind: 'fact',
        key: 'shared-report',
        valueJson: { value: 'Shared report' },
        createdAt: now,
        updatedAt: now,
      });
    expect(
      (await memory.list({ appId, agentId: fixture.agentId })).map(
        (row) => row.id,
      ),
    ).toContain(fixture.item.id);
    expect(
      await runtime.repositories.messages.listMessages({
        conversationId: fixture.conversationId as never,
      }),
    ).toHaveLength(1);
    const archiveId = await archive(fixture, ['memory', 'conversations']);
    expect(archiveId).toMatch(/^archive:/);
    await graph.ensureAgentExists(fixture.folder, 'Sales again');
    expect(await memory.list({ appId, agentId: fixture.agentId })).toEqual([]);
    expect(
      await memory.search({
        appId,
        agentId: fixture.agentId,
        query: 'Weekly sales report',
      }),
    ).toEqual([]);
    expect(
      await listObserverActiveMemoryValues({
        db,
        appId,
        subject: 'observer:app',
      }),
    ).toContain('Shared report');
    expect(
      await listObserverActiveMemoryValues({
        db,
        appId,
        subject: 'observer:app',
      }),
    ).not.toContain('Weekly sales report');
    expect(
      await runtime.repositories.messages.listMessages({
        conversationId: fixture.conversationId as never,
      }),
    ).toEqual([]);
    expect(
      (await memory.list({ appId, agentId: other.agentId })).map(
        (row) => row.id,
      ),
    ).toContain(other.item.id);
    const details = await repository.get(appId, archiveId);
    expect(details).toMatchObject({
      name: 'Sales',
      deletedAt: now,
      kindsKept: ['memory', 'conversations'],
      conversations: [
        {
          conversationId: fixture.conversationId,
          label: 'Sales room',
          messageCount: 1,
        },
      ],
      memory: [{ id: fixture.item.id, kind: 'fact', key: 'report-sales' }],
    });
    expect(
      await repository.getConversation(
        appId,
        archiveId,
        fixture.conversationId,
      ),
    ).toMatchObject([
      {
        originalMessageId: fixture.messageId,
        senderDisplayName: 'Alice',
        direction: 'inbound',
        sentAt: now,
        text: 'First line\nSecond line',
        attachments: [
          {
            name: 'Invoice one.pdf',
            type: 'application/pdf',
            storageRef: fixture.ref,
          },
        ],
      },
    ]);
    expect(
      (await repository.list(appId)).find((row) => row.id === archiveId)
        ?.counts,
    ).toEqual({ conversations: 1, messages: 1, memory: 1 });
    expect(await repository.get('other-app', archiveId)).toBeNull();
    expect(
      await repository.getConversation(
        'other-app',
        archiveId,
        fixture.conversationId,
      ),
    ).toEqual([]);
    expect(await repository.list('other-app')).toEqual([]);
    expect(
      await db
        .select()
        .from(s.memoryEvidencePostgres)
        .where(eq(s.memoryEvidencePostgres.id, 'evidence:sales')),
    ).toMatchObject([{ agentId: archiveId }]);
    expect(
      await db
        .select()
        .from(s.memoryItemEmbeddingsPostgres)
        .where(eq(s.memoryItemEmbeddingsPostgres.itemId, fixture.item.id)),
    ).toMatchObject([{ agentId: archiveId }]);
    // Active-key uniqueness is released for a new employee with the same id.
    expect(
      await memory.save({
        appId,
        agentId: fixture.agentId,
        subjectType: 'common',
        isAdminWrite: true,
        kind: 'fact',
        key: 'report-sales',
        value: 'New report',
        source: 'integration-test',
      }),
    ).toMatchObject({ value: 'New report' });
  });

  it('deleting one kept kind or the whole archive removes its records and returns the exact attachment refs', async () => {
    const db = runtime.service.db;
    function cleanupRef(fixture: Awaited<ReturnType<typeof seed>>) {
      return { storageRef: fixture.ref, workspaceFolder: fixture.folder };
    }
    async function expectMemoryRemoved(
      fixture: Awaited<ReturnType<typeof seed>>,
    ) {
      expect(
        await db
          .select()
          .from(s.memoryItemsPostgres)
          .where(eq(s.memoryItemsPostgres.id, fixture.item.id)),
      ).toEqual([]);
      expect(
        await db
          .select()
          .from(s.memoryEvidencePostgres)
          .where(eq(s.memoryEvidencePostgres.id, `evidence:${fixture.folder}`)),
      ).toEqual([]);
      expect(
        await db
          .select()
          .from(s.memoryItemEmbeddingsPostgres)
          .where(eq(s.memoryItemEmbeddingsPostgres.itemId, fixture.item.id)),
      ).toEqual([]);
    }
    for (const firstKind of ['memory', 'conversations'] as const) {
      const fixture = await seed(`delete-${firstKind}`, true);
      const archiveId = await archive(fixture, ['memory', 'conversations']);
      expect(await repository.delete('other-app', archiveId)).toBeNull();
      expect(await repository.get(appId, archiveId)).not.toBeNull();
      expect(
        await repository.getConversation(
          appId,
          archiveId,
          fixture.conversationId,
        ),
      ).toMatchObject([{ attachments: [cleanupRef(fixture)] }]);
      expect(await repository.delete(appId, archiveId, firstKind)).toEqual({
        attachmentRefs:
          firstKind === 'conversations' ? [cleanupRef(fixture)] : [],
      });
      const remaining = firstKind === 'memory' ? 'conversations' : 'memory';
      expect(await repository.get(appId, archiveId)).toMatchObject({
        kindsKept: [remaining],
        memory: firstKind === 'memory' ? [] : [{ id: fixture.item.id }],
      });
      if (firstKind === 'conversations') {
        expect(
          await repository.getConversation(
            appId,
            archiveId,
            fixture.conversationId,
          ),
        ).toEqual([]);
        expect((await repository.get(appId, archiveId))?.conversations).toEqual(
          [],
        );
      } else {
        await expectMemoryRemoved(fixture);
      }
      expect(await repository.delete(appId, archiveId, remaining)).toEqual({
        attachmentRefs:
          remaining === 'conversations' ? [cleanupRef(fixture)] : [],
      });
      expect(await repository.get(appId, archiveId)).toBeNull();
      await expectMemoryRemoved(fixture);
      expect(
        await repository.getConversation(
          appId,
          archiveId,
          fixture.conversationId,
        ),
      ).toEqual([]);
    }
    const fixture = await seed('delete-all', true);
    const archiveId = await archive(fixture, ['memory', 'conversations']);
    expect(await repository.delete(appId, archiveId)).toEqual({
      attachmentRefs: [cleanupRef(fixture)],
    });
    expect(await repository.get(appId, archiveId)).toBeNull();
    expect(await repository.delete(appId, archiveId)).toBeNull();
    await expectMemoryRemoved(fixture);
    expect(
      await repository.getConversation(
        appId,
        archiveId,
        fixture.conversationId,
      ),
    ).toEqual([]);
    const input = {
      appId,
      agentId: 'agent:empty',
      folder: 'empty',
      name: 'Empty',
      deletedAt: now,
      deletedBy: 'console:owner',
      keep: ['memory'] as EmployeeArchiveKind[],
    };
    await expect(
      db.transaction(async (tx) => {
        await repository.archiveWithExecutor(tx, input);
        throw new Error('Abort employee deletion');
      }),
    ).rejects.toThrow('Abort employee deletion');
    expect(
      (await repository.list(appId)).some(
        (row) => row.formerAgentId === input.agentId,
      ),
    ).toBe(false);
    const emptyId = await db.transaction((tx) =>
      repository.archiveWithExecutor(tx, input),
    );
    expect(await repository.get(appId, emptyId!)).toMatchObject({
      kindsKept: ['memory'],
      memory: [],
      conversations: [],
    });
    expect(await repository.delete(appId, emptyId!, 'memory')).toEqual({
      attachmentRefs: [],
    });
    expect(await repository.get(appId, emptyId!)).toBeNull();
    expect(
      await db.transaction((tx) =>
        repository.archiveWithExecutor(tx, { ...input, keep: [] }),
      ),
    ).toBeNull();
  });
});
