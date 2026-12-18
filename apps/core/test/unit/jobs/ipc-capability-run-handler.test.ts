import { describe, expect, it, vi } from 'vitest';

import {
  authorizeCapabilityMismatch,
  compileAndRecordHostCapabilityTemplateMismatch,
  publishCapabilityRunSuccessActivity,
} from '@core/jobs/ipc-capability-run-handler.js';
import { semanticCapabilityInputSchema } from '@core/shared/semantic-capabilities.js';

const executablePath = '/usr/local/bin/gog';

function localCliTool(commandTemplates = [`${executablePath} sheets get *`]) {
  return {
    id: 'tool:google.sheets.read',
    appId: 'app:test',
    name: 'google.sheets.read',
    kind: 'local_cli',
    provider: 'gantry',
    displayName: 'Google Sheets read',
    category: 'productivity',
    risk: 'low',
    selectable: true,
    status: 'active',
    adapterRef: 'local-cli/gog',
    inputSchema: semanticCapabilityInputSchema({
      capabilityId: 'google.sheets.read',
      displayName: 'Google Sheets read',
      category: 'Google Sheets',
      risk: 'read',
      can: 'Read reviewed spreadsheet ranges.',
      cannot: 'Write spreadsheets or access unrelated services.',
      credentialSource: 'local_cli',
      implementationBindings: [
        {
          kind: 'local_cli',
          executablePath,
          executableVersion: '1.0.0',
          executableHash: 'sha256:gog',
          commandTemplates,
        },
      ],
    }),
    createdAt: '2026-08-14T00:00:00.000Z',
    updatedAt: '2026-08-14T00:00:00.000Z',
  };
}

describe('host capability template mismatch flow', () => {
  it('notify1-t7-producer', async () => {
    const originalArgAudit = process.env.GANTRY_AUDIT_CAPABILITY_ARGS;
    const publishRuntimeEvent = vi.fn(async () => undefined);
    const input = {
      publishRuntimeEvent,
      appId: 'app:test',
      agentId: 'agent:main',
      runId: 'run-1',
      jobId: 'job-1',
      conversationId: 'tg:owner',
      capabilityId: 'google.sheets.values.append',
      args: ['sheets', 'append', '--password', 'secret-value'],
      result: { stdout: 'Added 3 rows.', stderr: '' },
      invocationId: 'capability-call-1',
    };
    try {
      delete process.env.GANTRY_AUDIT_CAPABILITY_ARGS;
      await publishCapabilityRunSuccessActivity(input);
      expect(publishRuntimeEvent.mock.calls[0]?.[0]).toMatchObject({
        runId: 'run-1',
        jobId: 'job-1',
        eventType: 'tool.activity',
        actor: { kind: 'system', source: 'host' },
        correlationId: 'capability-call-1',
        payload: {
          phase: 'success',
          tool: 'google.sheets.values.append',
          ok: true,
          invocationId: 'capability-call-1',
          authoritative: true,
          detail: 'Added 3 rows.',
        },
      });
      expect(
        JSON.stringify(publishRuntimeEvent.mock.calls[0]?.[0]),
      ).not.toContain('secret-value');

      process.env.GANTRY_AUDIT_CAPABILITY_ARGS = '1';
      await publishCapabilityRunSuccessActivity(input);
      expect(
        JSON.stringify(publishRuntimeEvent.mock.calls[1]?.[0]),
      ).not.toContain('secret-value');
    } finally {
      if (originalArgAudit === undefined) {
        delete process.env.GANTRY_AUDIT_CAPABILITY_ARGS;
      } else {
        process.env.GANTRY_AUDIT_CAPABILITY_ARGS = originalArgAudit;
      }
    }
  });

  it('signals covered (re-attempt, not block) when the reviewed remainder already authorizes the call', async () => {
    const claimPending = vi.fn();
    const result = await compileAndRecordHostCapabilityTemplateMismatch({
      appId: 'app:test',
      agentId: 'agent:main',
      requestedBy: 'main_agent',
      capabilityId: 'google.sheets.read',
      observedArgs: [
        'sheets',
        'get',
        'sheet-1',
        'Leads!A:B',
        '--account',
        'owner@example.com',
      ],
      toolRepository: {
        listTools: vi.fn(async () => [localCliTool()]),
      } as never,
      proposalRepository: { claimPending } as never,
      now: '2026-08-14T00:00:00.000Z',
    });

    // Covered = the catalog already authorizes this argv, so the caller must
    // RE-ATTEMPT rather than block the job; no amendment is recorded.
    expect('covered' in result && result.covered).toBe(true);
    expect(claimPending).not.toHaveBeenCalled();
  });

  it('records one proposal when equivalent prefix candidates converge', async () => {
    const claimPending = vi.fn(async (input: Record<string, unknown>) => ({
      created: true,
      proposal: {
        ...input,
        status: 'pending',
        createdAt: input.now,
        updatedAt: input.now,
      },
    }));
    const result = await compileAndRecordHostCapabilityTemplateMismatch({
      appId: 'app:test',
      agentId: 'agent:main',
      requestedBy: 'main_agent',
      capabilityId: 'google.sheets.read',
      observedArgs: ['sheets', 'get', 'sheet-1'],
      conversationJid: 'tg:owner',
      toolRepository: {
        listTools: vi.fn(async () => [
          localCliTool([
            `${executablePath} sheets get`,
            `${executablePath} sheets 'get'`,
          ]),
        ]),
      } as never,
      proposalRepository: { claimPending } as never,
      now: '2026-08-14T00:00:00.000Z',
    });

    expect(result.action.kind).toBe('fix_proposal');
    expect(claimPending).toHaveBeenCalledWith(
      expect.objectContaining({
        proposedTemplates: [`${executablePath} sheets get *`],
      }),
    );
  });

  it('records the compiler output and returns a fix-proposal blocker', async () => {
    const claimPending = vi.fn(async (input: Record<string, unknown>) => ({
      created: true,
      proposal: {
        ...input,
        status: 'pending',
        createdAt: input.now,
        updatedAt: input.now,
      },
    }));

    const result = await compileAndRecordHostCapabilityTemplateMismatch({
      appId: 'app:test',
      agentId: 'agent:main',
      requestedBy: 'main_agent',
      capabilityId: 'google.sheets.read',
      observedArgs: [
        'sheets',
        'get',
        'sheet-1',
        'Leads!A:B',
        '--account',
        'owner@example.com',
      ],
      jobId: 'job-1',
      conversationJid: 'tg:owner',
      toolRepository: {
        listTools: vi.fn(async () => [
          localCliTool([`${executablePath} sheets get`]),
        ]),
      } as never,
      proposalRepository: { claimPending } as never,
      now: '2026-08-14T00:00:00.000Z',
    });

    expect(result.action).toEqual({
      kind: 'fix_proposal',
      proposalId: expect.stringMatching(/^capability-amendment-/),
    });
    expect(result.review?.wideningKind).toBe('expanded');
    expect(claimPending).toHaveBeenCalledWith(
      expect.objectContaining({
        capabilityId: 'google.sheets.read',
        proposedTemplates: [
          `${executablePath} sheets get * *`,
          `${executablePath} sheets get * * --account *`,
        ],
        observedArgv: [
          executablePath,
          'sheets',
          'get',
          'sheet-1',
          'Leads!A:B',
          '--account',
          '<redacted>',
        ],
      }),
    );
  });

  it('falls to instruction without recording an ineligible mismatch', async () => {
    const claimPending = vi.fn();
    const result = await compileAndRecordHostCapabilityTemplateMismatch({
      appId: 'app:test',
      agentId: 'agent:main',
      requestedBy: 'main_agent',
      capabilityId: 'google.sheets.read',
      observedArgs: ['sheets', 'get', 'range-a', 'extra'],
      toolRepository: {
        listTools: vi.fn(async () => [
          localCliTool([`${executablePath} sheets get range-*`]),
        ]),
      } as never,
      proposalRepository: { claimPending } as never,
      now: '2026-08-14T00:00:00.000Z',
    });

    expect(result.action.kind).toBe('instruction');
    expect(claimPending).not.toHaveBeenCalled();
  });

  it('judges the quoted program on mismatch without sending argument values to the mismatch log', async () => {
    const judge = vi.fn(async () => ({
      risk_level: 'low',
      reason: 'Read a report',
      latencyMs: 1,
    }));
    const publishRuntimeEvent = vi.fn(async () => undefined);
    const folder = 'main_agent';
    const result = await authorizeCapabilityMismatch({
      appId: 'default',
      agentId: 'agent:main_agent',
      sourceAgentFolder: folder,
      targetJid: 'tg:team',
      capabilityId: 'reports.read',
      argv: ['/opt/acme', 'read', 'my report'],
      deps: {
        conversationRoutes: () => ({
          'tg:team': {
            folder,
            name: 'Team',
            trigger: '',
            added_at: new Date(0).toISOString(),
          },
        }),
        getPermissionRuntimeSettings: () => ({
          agents: { [folder]: {} },
          permissions: { autoMode: {}, trustedRoots: [] },
          memory: { llm: { models: { extractor: 'sonnet' } } },
        }),
        classifierConsult: judge,
        publishRuntimeEvent,
      } as never,
    });
    expect(result).toBe(true);
    expect(judge).toHaveBeenCalledWith(
      expect.objectContaining({
        canonicalToolName: 'RunCommand',
        toolInput: { command: "/opt/acme read 'my report'" },
      }),
    );
    expect(publishRuntimeEvent).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { capabilityId: 'reports.read' } }),
    );
  });
});
