import { afterEach, expect, it, vi } from 'vitest';

import { loadSlackConversationMembers } from './channel-account-queries';

afterEach(() => vi.unstubAllGlobals());

it('loads one member page and requests the next cursor only on an explicit load', async () => {
  const requests: URL[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost');
    requests.push(url);
    return Response.json(
      url.searchParams.has('cursor')
        ? { members: ['U_SECOND'], nextCursor: null }
        : { members: ['U_FIRST'], nextCursor: 'page/2' },
    );
  });

  const first = await loadSlackConversationMembers('conversation:slack:C123');
  expect(first).toEqual({ members: ['U_FIRST'], nextCursor: 'page/2' });
  expect(requests).toHaveLength(1);
  expect(requests[0]!.pathname).toBe(
    '/ui/api/conversations/conversation%3Aslack%3AC123/members',
  );
  expect(requests[0]!.searchParams.has('cursor')).toBe(false);
  expect(requests[0]!.searchParams.get('limit')).toBe('100');

  const second = await loadSlackConversationMembers(
    'conversation:slack:C123',
    first.nextCursor,
  );
  expect(second).toEqual({ members: ['U_SECOND'], nextCursor: null });
  expect(requests).toHaveLength(2);
  expect(requests[1]!.searchParams.get('cursor')).toBe('page/2');
});
