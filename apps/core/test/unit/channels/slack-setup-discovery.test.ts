import { afterEach, describe, expect, it, vi } from 'vitest';
import { SlackSetupDiscoveryClient } from '@core/channels/slack/setup-discovery.js';

afterEach(() => vi.unstubAllGlobals());

function slack(payload: unknown) {
  const fetch = vi.fn(
    async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify(payload)),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('Slack paged discovery and join', () => {
  it('fetches exactly one explicit page including public channels not joined', async () => {
    const fetch = slack({
      ok: true,
      channels: [
        { id: 'C12345678', name: 'joined', is_member: true },
        { id: 'C87654321', name: 'visible', is_member: false },
        { id: 'G12345678', name: 'private', is_private: true, is_member: true },
      ],
      response_metadata: { next_cursor: 'next/page==' },
    });
    const page = await new SlackSetupDiscoveryClient().discover({
      botToken: 'xoxb-test',
      cursor: 'this/page==',
      limit: 3,
    });
    expect(page).toEqual({
      items: [
        expect.objectContaining({ externalId: 'C12345678', joined: true }),
        expect.objectContaining({ externalId: 'C87654321', joined: false }),
        expect.objectContaining({ externalId: 'G12345678', joined: true }),
      ],
      nextCursor: 'next/page==',
    });
    expect(fetch).toHaveBeenCalledOnce();
    const url = new URL(String(fetch.mock.calls[0]?.[0]));
    expect(url.pathname).toBe('/api/conversations.list');
    expect(url.searchParams.get('cursor')).toBe('this/page==');
    expect(url.searchParams.get('limit')).toBe('3');
    expect(url.searchParams.get('types')).toBe(
      'public_channel,private_channel,mpim,im',
    );
  });

  it('preserves an empty page cursor so the next page can be requested', async () => {
    slack({
      ok: true,
      channels: [],
      response_metadata: { next_cursor: 'more' },
    });
    await expect(
      new SlackSetupDiscoveryClient().discover({
        botToken: 'xoxb-test',
        limit: 20,
      }),
    ).resolves.toEqual({ items: [], nextCursor: 'more' });
  });

  it('checks exact public membership without joining', async () => {
    const fetch = slack({
      ok: true,
      channel: { id: 'C12345678', is_member: false },
    });
    await expect(
      new SlackSetupDiscoveryClient().checkMembership({
        botToken: 'xoxb-test',
        conversationId: 'C12345678',
      }),
    ).resolves.toMatchObject({ externalId: 'C12345678', joined: false });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      'https://slack.com/api/conversations.info?channel=C12345678',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('joins a public channel and reports membership', async () => {
    const fetch = slack({
      ok: true,
      channel: { id: 'C12345678', name: 'general', is_member: true },
    });
    fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          channel: { id: 'C12345678', name: 'general', is_member: false },
        }),
      ),
    );
    await expect(
      new SlackSetupDiscoveryClient().join({
        botToken: 'xoxb-test',
        conversationId: 'C12345678',
      }),
    ).resolves.toMatchObject({ externalId: 'C12345678', joined: true });
    expect(fetch).toHaveBeenCalledWith(
      'https://slack.com/api/conversations.join',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ channel: 'C12345678' }),
      }),
    );
  });

  it('requires an invite for unjoined private channels without attempting a join', async () => {
    const fetch = slack({
      ok: true,
      channel: { id: 'G12345678', is_private: true, is_member: false },
    });
    await expect(
      new SlackSetupDiscoveryClient().join({
        botToken: 'xoxb-test',
        conversationId: 'G12345678',
      }),
    ).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
      message: expect.stringContaining('invite'),
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(String(fetch.mock.calls[0]?.[0])).toContain('conversations.info');
  });

  it.each(['G12345678', 'D12345678'])(
    'keeps an existing membership in %s without joining',
    async (conversationId) => {
      const fetch = slack({
        ok: true,
        channel: { id: conversationId, is_member: true },
      });
      await expect(
        new SlackSetupDiscoveryClient().join({
          botToken: 'xoxb-test',
          conversationId,
        }),
      ).resolves.toMatchObject({ externalId: conversationId, joined: true });
      expect(fetch).toHaveBeenCalledOnce();
      expect(String(fetch.mock.calls[0]?.[0])).toContain('conversations.info');
    },
  );

  it.each([
    ['not_allowed_token_type', 'SLACK_WRONG_TOKEN_TYPE'],
    ['missing_scope', 'SLACK_MISSING_SCOPE'],
    ['token_revoked', 'SLACK_TOKEN_REVOKED'],
    ['invalid_auth', 'SLACK_TOKEN_REVOKED'],
    ['team_not_found', 'SLACK_UNKNOWN_WORKSPACE'],
    ['team_access_not_granted', 'SLACK_UNKNOWN_WORKSPACE'],
  ])(
    'gives actionable typed guidance for %s in discovery and join',
    async (error, code) => {
      slack({ ok: false, error });
      const client = new SlackSetupDiscoveryClient();
      for (const action of [
        () => client.discover({ botToken: 'xoxb-test', limit: 20 }),
        () =>
          client.join({ botToken: 'xoxb-test', conversationId: 'C12345678' }),
      ]) {
        await expect(action()).rejects.toMatchObject({
          code,
          message: expect.any(String),
        });
      }
    },
  );

  it('hides untrusted provider and transport error details', async () => {
    const fetch = slack({ ok: false, error: 'Bearer xoxb-secret' });
    const client = new SlackSetupDiscoveryClient();
    await expect(
      client.discover({ botToken: 'xoxb-secret', limit: 20 }),
    ).rejects.toMatchObject({
      code: 'UNAVAILABLE',
      message:
        'Slack could not complete the request. Retry or invite the bot to the channel.',
    });
    fetch.mockRejectedValueOnce(new Error('Bearer xoxb-secret'));
    await expect(
      client.discover({ botToken: 'xoxb-secret', limit: 20 }),
    ).rejects.toMatchObject({
      code: 'UNAVAILABLE',
      message: 'Could not reach Slack. Check the connection and retry.',
    });
  });
  it.each([
    null,
    { ok: true, channels: 'invalid' },
    { ok: true, channels: [{ id: null }] },
  ])(
    'rejects malformed Slack payloads with a safe typed error',
    async (payload) => {
      slack(payload);
      await expect(
        new SlackSetupDiscoveryClient().discover({
          botToken: 'xoxb-test',
          limit: 20,
        }),
      ).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    },
  );
});
