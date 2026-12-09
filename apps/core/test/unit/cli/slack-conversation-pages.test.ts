import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chooseSlackChatForConnect } from '@core/cli/slack-connect-chat-picker.js';
import { runSlackStep } from '@core/cli/setup-flow-provider-steps.js';
import type { SetupDraft } from '@core/cli/setup-flow-state.js';

const prompts = vi.hoisted(() => ({ select: vi.fn(), text: vi.fn() }));
vi.mock('@clack/prompts', () => ({
  ...prompts,
  isCancel: (value: unknown) => typeof value === 'symbol',
  note: vi.fn(),
  log: { info: vi.fn(), error: vi.fn(), success: vi.fn(), warn: vi.fn() },
  spinner: () => ({ start: vi.fn(), stop: vi.fn() }),
}));
beforeEach(() => {
  prompts.select.mockReset();
  prompts.text.mockReset();
  prompts.select.mockImplementation(
    async ({ options }: { options: { value: string }[] }) => {
      if (options.some((option) => option.value === 'next')) return 'next';
      if (options.some((option) => option.value === 'sl:C12345678'))
        return 'sl:C12345678';
      if (options.some((option) => option.value === 'use_saved'))
        return 'use_saved';
      return 'resume';
    },
  );
  prompts.text.mockImplementation(async ({ message }: { message: string }) =>
    message.startsWith('Slack admin') ? '/resume' : '',
  );
});
afterEach(() => vi.unstubAllGlobals());

function slackPages(failLaterOnce = false) {
  const pages: (string | null)[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const url = new URL(input);
      let payload: unknown;
      if (url.pathname.endsWith('/conversations.list')) {
        const cursor = url.searchParams.get('cursor');
        pages.push(cursor);
        if (cursor && failLaterOnce) {
          failLaterOnce = false;
          return new Response(
            JSON.stringify({ ok: false, error: 'missing_scope' }),
          );
        }
        payload = {
          ok: true,
          channels: [
            {
              id: 'C12345678',
              name: 'joined-later',
              is_member: cursor !== null,
            },
          ],
          response_metadata: { next_cursor: cursor ? '' : 'later/page==' },
        };
      } else if (url.pathname.endsWith('/apps.connections.open'))
        payload = { ok: true, url: 'wss://fixture.invalid' };
      else if (url.pathname.endsWith('/conversations.info'))
        payload = {
          ok: true,
          channel: { id: 'C12345678', name: 'joined-later', is_member: true },
        };
      else payload = { ok: true, team_id: 'T123', user_id: 'U123' };
      return new Response(JSON.stringify(payload));
    }),
  );
  return pages;
}

describe('existing Slack CLI conversation pages', () => {
  it('Slack connect reaches a joined channel after an empty membership page on an explicit Next', async () => {
    const pages = slackPages();
    await expect(chooseSlackChatForConnect('xoxb-fixture')).resolves.toEqual({
      type: 'selected',
      chatJid: 'sl:C12345678',
    });
    expect(pages).toEqual([null, 'later/page==']);
  });

  it('first-run setup reaches a joined channel after an empty membership page on an explicit Next', async () => {
    const pages = slackPages();
    const draft = {
      primaryProvider: 'slack',
      slackBotToken: 'xoxb-fixture',
      slackAppToken: 'xapp-fixture',
      slackChatJid: '',
      slackPermissionApproverIds: '',
      agentName: 'Employee',
    } as SetupDraft;
    await expect(runSlackStep(draft)).resolves.toEqual({ type: 'resume' });
    expect(draft.slackChatJid).toBe('sl:C12345678');
    expect(pages).toEqual([null, 'later/page==']);
  });

  it('first-run Retry requests the failed later page again without returning to the first page', async () => {
    const pages = slackPages(true);
    const select = prompts.select.getMockImplementation()!;
    prompts.select.mockImplementation(async (input) =>
      input.options.some(
        (option: { value: string }) => option.value === 'retry',
      )
        ? 'retry'
        : select(input),
    );
    const draft = {
      primaryProvider: 'slack',
      slackBotToken: 'xoxb-fixture',
      slackAppToken: 'xapp-fixture',
      slackChatJid: '',
      slackPermissionApproverIds: '',
    } as SetupDraft;
    await expect(runSlackStep(draft)).resolves.toEqual({ type: 'resume' });
    expect(draft.slackChatJid).toBe('sl:C12345678');
    expect(pages).toEqual([null, 'later/page==', 'later/page==']);
  });

  it.each(['manual', 'skip', 'cancel'])(
    'connect preserves %s from an empty page with more results without fetching ahead',
    async (action) => {
      const pages = slackPages();
      prompts.select.mockResolvedValueOnce(
        action === 'cancel' ? Symbol('cancel') : action,
      );
      prompts.text.mockResolvedValueOnce('C87654321');
      await expect(chooseSlackChatForConnect('xoxb-fixture')).resolves.toEqual(
        action === 'manual'
          ? { type: 'selected', chatJid: 'sl:C87654321' }
          : { type: action },
      );
      expect(pages).toEqual([null]);
    },
  );
});
