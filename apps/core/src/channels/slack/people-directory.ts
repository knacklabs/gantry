import { createHash } from 'node:crypto';
import { z } from 'zod';

import type {
  ConversationPerson,
  MemberDescription,
} from '../../application/provider-conversations/conversation-administration-service.js';
import type { ProviderAccount } from '../../domain/provider/provider.js';
import { logger } from '../../infrastructure/logging/logger.js';

const user = z.object({
  id: z.string().min(1),
  is_bot: z.boolean().optional(),
  deleted: z.boolean().optional(),
  name: z.string().optional(),
  real_name: z.string().optional(),
  profile: z
    .object({
      real_name: z.string().optional(),
      display_name: z.string().optional(),
      image_72: z.string().optional(),
    })
    .optional(),
});
const page = z.object({
  members: z.array(user),
  response_metadata: z
    .object({ next_cursor: z.string().optional() })
    .optional(),
});
const auth = z.object({ user_id: z.string().min(1) });
const envelope = z.object({ ok: z.boolean(), error: z.string().optional() });
const userInfo = z.object({ user });

function person(member: z.infer<typeof user>): ConversationPerson | null {
  if (member.is_bot || member.deleted || member.id === 'USLACKBOT') return null;
  const profile = member.profile;
  const handle = profile?.display_name?.trim() || member.name?.trim();
  const displayName =
    profile?.real_name?.trim() ||
    member.real_name?.trim() ||
    handle ||
    member.id;
  const avatarUrl = profile?.image_72?.trim();
  return {
    externalUserId: member.id,
    displayName,
    ...(handle &&
      handle.toLowerCase() !== displayName.toLowerCase() && { handle }),
    ...(avatarUrl &&
      URL.parse(avatarUrl)?.protocol === 'https:' && { avatarUrl }),
  };
}

type Directory = Map<string, Promise<ConversationPerson | null | undefined>>;
type Entry<T> = { value: Promise<T>; expires: number };
const tenMinutes = 600_000;

export function createSlackPeopleCache() {
  return {
    identities: new Map<string, Entry<string>>(),
    directories: new Map<string, Entry<Directory | null>>(),
  };
}

export type SlackPeopleCache = ReturnType<typeof createSlackPeopleCache>;

function cached<T>(
  entries: Map<string, Entry<T>>,
  key: string,
  load: () => Promise<T>,
  refresh = false,
): Promise<T> {
  const current = entries.get(key);
  if (
    current &&
    (current.expires === Infinity || (!refresh && current.expires > Date.now()))
  )
    return current.value;
  for (const [id, entry] of entries)
    if (entry.expires <= Date.now()) entries.delete(id);
  const entry = { value: load(), expires: Infinity };
  entries.set(key, entry);
  entry.value.then(
    (value) => {
      entry.expires = Date.now() + (value === null ? 60_000 : tenMinutes);
    },
    () => entries.delete(key),
  );
  return entry.value;
}

async function slack(
  token: string,
  method: string,
  params: Record<string, string> = {},
) {
  const url = new URL('https://slack.com/api/' + method);
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url.toString(), {
    headers: { authorization: 'Bearer ' + token },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error('Slack request failed.');
  const data = await response.json();
  const { ok, error } = envelope.parse(data);
  if (method === 'users.list' && !ok && error === 'missing_scope') return null;
  if (!ok) throw new Error('Slack request failed.');
  return data;
}

async function loadDirectory(token: string) {
  const directory: Directory = new Map();
  let cursor = '';
  for (let i = 0; i < 10; i++) {
    const data = await slack(token, 'users.list', {
      limit: '1000',
      ...(cursor && { cursor }),
    });
    if (data === null) return null;
    const result = page.parse(data);
    for (const member of result.members)
      directory.set(member.id, Promise.resolve(person(member)));
    cursor = result.response_metadata?.next_cursor?.trim() || '';
    if (!cursor) break;
  }
  return directory;
}

async function lookup(token: string, id: string) {
  const data = await slack(token, 'users.info', { user: id });
  const member = userInfo.parse(data).user;
  if (member.id !== id) throw new Error('Unexpected Slack user.');
  return person(member);
}

function unavailable() {
  logger.warn(
    { code: 'MEMBER_NAMES_UNAVAILABLE' },
    'Conversation member names unavailable',
  );
}

export async function describeSlackMembers(
  account: ProviderAccount,
  token: string,
  ids: string[],
  refresh = false,
  cache = createSlackPeopleCache(),
): Promise<MemberDescription> {
  const key = JSON.stringify([
    account.appId,
    account.id,
    createHash('sha256').update(token).digest('hex'),
  ]);
  const [self, directory] = await Promise.all([
    cached(
      cache.identities,
      key,
      async () => auth.parse(await slack(token, 'auth.test')).user_id,
    ).catch(() => {
      unavailable();
      return undefined;
    }),
    cached(cache.directories, key, () => loadDirectory(token), refresh).catch(
      () => {
        unavailable();
        return undefined;
      },
    ),
  ]);
  let namesStatus: MemberDescription['namesStatus'] =
    directory === null
      ? 'needs_permission'
      : directory
        ? 'shown'
        : 'unavailable';
  const people = await Promise.all(
    ids.map(async (id) => {
      if (id === self || id === 'USLACKBOT') return null;
      const fallback = { externalUserId: id, displayName: id };
      if (!directory) return fallback;
      let result = directory.get(id);
      if (!result) {
        result = lookup(token, id).catch(() => {
          directory.delete(id);
          unavailable();
          return undefined;
        });
        directory.set(id, result);
      }
      const found = await result;
      if (found !== undefined) return found;
      namesStatus = 'unavailable';
      return fallback;
    }),
  );
  return { people: people.filter((value) => value !== null), namesStatus };
}
