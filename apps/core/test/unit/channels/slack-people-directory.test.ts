import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSlackPeopleCache } from '@core/channels/slack/people-directory.js';
import { RuntimeSecretConversationMembershipValidator } from '@core/channels/conversation-membership-validation.js';

const account = {
  id: 'provider-account-one',
  appId: 'app-one',
  providerId: 'slack',
  runtimeSecretRefs: { bot_token: 'env:SLACK_BOT_TOKEN' },
} as never;

type FetchHandler = (path: string, url: URL) => Response | Promise<Response>;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function stubSlackApi(handler: FetchHandler) {
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = new URL(String(input));
    return Promise.resolve(handler(url.pathname, url));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function stubPeopleApi(handler: FetchHandler) {
  return stubSlackApi((path, url) => {
    if (path === '/api/auth.test')
      return Response.json({ ok: true, user_id: 'UBOTSELF1' });
    return handler(path, url);
  });
}

function createValidator() {
  return new RuntimeSecretConversationMembershipValidator(
    {
      getSecret: () => 'private-bot-token',
      getOptionalSecret: () => 'private-bot-token',
    },
    createSlackPeopleCache(),
  );
}

function describeMembers(
  validator: RuntimeSecretConversationMembershipValidator,
  externalUserIds: string[],
  refresh = false,
) {
  return validator.describeMembers({
    providerAccount: account,
    externalUserIds,
    refresh,
  });
}

function urlsFor(
  fetchMock: ReturnType<typeof stubSlackApi>,
  path: string,
): URL[] {
  return fetchMock.mock.calls
    .map(([input]) => new URL(String(input)))
    .filter((url) => url.pathname === `/api/${path}`);
}

function peopleResponse(users: unknown[], nextCursor = ''): Response {
  return Response.json({
    ok: true,
    members: users,
    response_metadata: { next_cursor: nextCursor },
  });
}

describe('Slack people directory', () => {
  it.each([
    {
      description: 'prefers the profile real name and keeps a distinct handle',
      user: {
        id: 'U123',
        real_name: 'Account name',
        profile: {
          real_name: 'Alex Morgan',
          display_name: 'alex',
          image_72: 'https://avatars.slack-edge.com/alex.png',
        },
      },
      expected: {
        externalUserId: 'U123',
        displayName: 'Alex Morgan',
        handle: 'alex',
        avatarUrl: 'https://avatars.slack-edge.com/alex.png',
      },
    },
    {
      description: 'uses the top-level real name before the display name',
      user: {
        id: 'U124',
        real_name: 'Priya Raman',
        profile: { display_name: 'priya raman' },
      },
      expected: { externalUserId: 'U124', displayName: 'Priya Raman' },
    },
    {
      description: 'falls back to the profile display name',
      user: {
        id: 'U125',
        profile: { display_name: 'sam' },
      },
      expected: { externalUserId: 'U125', displayName: 'sam' },
    },
    {
      description: 'falls back to the Slack name',
      user: { id: 'U126', name: 'taylor' },
      expected: { externalUserId: 'U126', displayName: 'taylor' },
    },
    {
      description: 'uses the member ID when Slack has no name',
      user: { id: 'U127' },
      expected: { externalUserId: 'U127', displayName: 'U127' },
    },
    {
      description: 'ignores photos that do not use HTTPS',
      user: {
        id: 'U128',
        real_name: 'Jordan Lee',
        profile: {
          display_name: 'jordan',
          image_72: 'http://avatars.slack-edge.com/jordan.png',
        },
      },
      expected: {
        externalUserId: 'U128',
        displayName: 'Jordan Lee',
        handle: 'jordan',
      },
    },
  ])(
    'describes a person correctly: $description',
    async ({ user, expected }) => {
      const fetchMock = stubPeopleApi((path) => {
        if (path === '/api/users.list') return peopleResponse([user]);
        throw new Error(`Unexpected Slack request: ${path}`);
      });
      const result = await describeMembers(createValidator(), [user.id]);

      expect(result).toEqual({ people: [expected], namesStatus: 'shown' });
      expect(urlsFor(fetchMock, 'users.info')).toEqual([]);
    },
  );

  it('loads the complete directory once across pages and reuses it for later lookups', async () => {
    const fetchMock = stubPeopleApi((path, url) => {
      if (path === '/api/users.list') {
        if (!url.searchParams.has('cursor'))
          return peopleResponse(
            [{ id: 'U123', real_name: 'Alex Morgan' }],
            'page-two',
          );
        return peopleResponse([{ id: 'U456', real_name: 'Sam Rivera' }]);
      }
      throw new Error(`Unexpected Slack request: ${path}`);
    });
    const validator = createValidator();

    await expect(describeMembers(validator, ['U123'])).resolves.toMatchObject({
      people: [{ externalUserId: 'U123', displayName: 'Alex Morgan' }],
      namesStatus: 'shown',
    });
    await expect(describeMembers(validator, ['U456'])).resolves.toMatchObject({
      people: [{ externalUserId: 'U456', displayName: 'Sam Rivera' }],
      namesStatus: 'shown',
    });

    const directoryRequests = urlsFor(fetchMock, 'users.list');
    expect(directoryRequests).toHaveLength(2);
    expect(
      directoryRequests.map((url) => url.searchParams.get('cursor')),
    ).toEqual([null, 'page-two']);
    expect(
      directoryRequests.map((url) => url.searchParams.get('limit')),
    ).toEqual(['1000', '1000']);
    expect(urlsFor(fetchMock, 'auth.test')).toHaveLength(1);
    expect(urlsFor(fetchMock, 'users.info')).toEqual([]);
  });

  it('looks up a missing directory member once and reuses its name', async () => {
    const fetchMock = stubPeopleApi((path, url) => {
      if (path === '/api/users.list') return peopleResponse([]);
      if (path === '/api/users.info') {
        expect(url.searchParams.get('user')).toBe('U123');
        return Response.json({
          ok: true,
          user: {
            id: 'U123',
            real_name: 'Alex Morgan',
            profile: {
              display_name: 'alex',
              image_72: 'https://avatars.slack-edge.com/alex.png',
            },
          },
        });
      }
      throw new Error(`Unexpected Slack request: ${path}`);
    });
    const validator = createValidator();

    const first = await describeMembers(validator, ['U123']);
    const second = await describeMembers(validator, ['U123']);

    expect(first).toEqual(second);
    expect(first).toEqual({
      people: [
        {
          externalUserId: 'U123',
          displayName: 'Alex Morgan',
          handle: 'alex',
          avatarUrl: 'https://avatars.slack-edge.com/alex.png',
        },
      ],
      namesStatus: 'shown',
    });
    expect(urlsFor(fetchMock, 'users.list')).toHaveLength(1);
    expect(urlsFor(fetchMock, 'users.info')).toHaveLength(1);
  });

  it('shares a directory load between concurrent lookups for the same account', async () => {
    const fetchMock = stubPeopleApi((path) => {
      if (path === '/api/users.list')
        return peopleResponse([{ id: 'U123', real_name: 'Alex Morgan' }]);
      throw new Error('Unexpected request: ' + path);
    });
    const validator = createValidator();
    const results = await Promise.all([
      describeMembers(validator, ['U123']),
      describeMembers(validator, ['U123']),
    ]);
    for (const result of results)
      expect(result?.people).toEqual([
        { externalUserId: 'U123', displayName: 'Alex Morgan' },
      ]);
    expect(urlsFor(fetchMock, 'auth.test')).toHaveLength(1);
    expect(urlsFor(fetchMock, 'users.list')).toHaveLength(1);
  });

  it('removes bots, deleted users, Slackbot, and the employee bot while keeping member order', async () => {
    const users = [
      { id: 'U111', real_name: 'Alex Morgan' },
      { id: 'UOTHERBOT', real_name: 'Other bot', is_bot: true },
      { id: 'U222', real_name: 'Sam Rivera' },
      { id: 'UGONE0001', real_name: 'Removed person', deleted: true },
      { id: 'USLACKBOT', real_name: 'Slackbot' },
      { id: 'UBOTSELF1', real_name: 'Employee bot' },
    ];
    const fetchMock = stubPeopleApi((path) => {
      if (path === '/api/users.list') return peopleResponse(users);
      throw new Error(`Unexpected Slack request: ${path}`);
    });
    const result = await describeMembers(
      createValidator(),
      users.map((user) => user.id).reverse(),
    );

    expect(result).toEqual({
      people: [
        { externalUserId: 'U222', displayName: 'Sam Rivera' },
        { externalUserId: 'U111', displayName: 'Alex Morgan' },
      ],
      namesStatus: 'shown',
    });
    expect(urlsFor(fetchMock, 'users.info')).toEqual([]);
  });

  it('reports a missing Users permission, hides the employee bot, and retries after expiry or refresh', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T00:00:00Z'));
    let directoryCalls = 0;
    const fetchMock = stubPeopleApi((path) => {
      if (path === '/api/users.list') {
        directoryCalls += 1;
        if (directoryCalls <= 2)
          return Response.json({ ok: false, error: 'missing_scope' });
        return peopleResponse([
          {
            id: 'U123',
            real_name: 'Alex Morgan',
          },
        ]);
      }
      throw new Error(`Unexpected Slack request: ${path}`);
    });
    const validator = createValidator();

    const needsPermission = await describeMembers(validator, [
      'U123',
      'UBOTSELF1',
    ]);
    expect(needsPermission).toEqual({
      people: [{ externalUserId: 'U123', displayName: 'U123' }],
      namesStatus: 'needs_permission',
    });
    await expect(describeMembers(validator, ['U123'])).resolves.toEqual({
      people: [{ externalUserId: 'U123', displayName: 'U123' }],
      namesStatus: 'needs_permission',
    });
    expect(urlsFor(fetchMock, 'users.list')).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(60_001);
    await expect(describeMembers(validator, ['U123'])).resolves.toEqual(
      needsPermission,
    );
    expect(urlsFor(fetchMock, 'users.list')).toHaveLength(2);
    const refreshed = await describeMembers(validator, ['U123'], true);
    expect(refreshed).toEqual({
      people: [{ externalUserId: 'U123', displayName: 'Alex Morgan' }],
      namesStatus: 'shown',
    });
    await expect(describeMembers(validator, ['U123'])).resolves.toEqual(
      refreshed,
    );
    expect(urlsFor(fetchMock, 'users.list')).toHaveLength(3);
    expect(urlsFor(fetchMock, 'auth.test')).toHaveLength(1);
  });

  it('does not cache a rate limit response', async () => {
    let directoryCalls = 0;
    const fetchMock = stubPeopleApi((path) => {
      if (path === '/api/users.list') {
        directoryCalls += 1;
        if (directoryCalls === 1)
          return new Response(
            JSON.stringify({ ok: false, error: 'ratelimited' }),
            { status: 429 },
          );
        return peopleResponse([{ id: 'U123', real_name: 'Alex Morgan' }]);
      }
      throw new Error(`Unexpected Slack request: ${path}`);
    });
    const validator = createValidator();

    await expect(describeMembers(validator, ['U123'])).resolves.toEqual({
      people: [{ externalUserId: 'U123', displayName: 'U123' }],
      namesStatus: 'unavailable',
    });
    await expect(describeMembers(validator, ['U123'])).resolves.toEqual({
      people: [{ externalUserId: 'U123', displayName: 'Alex Morgan' }],
      namesStatus: 'shown',
    });
    expect(urlsFor(fetchMock, 'users.list')).toHaveLength(2);
  });
});
