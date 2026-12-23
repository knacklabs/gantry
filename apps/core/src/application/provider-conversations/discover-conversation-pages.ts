import { ApplicationError } from '../common/application-error.js';
import type {
  DiscoveredConversation,
  DiscoveredConversationPage,
  ProviderConversationDiscoveryPort,
} from './provider-conversation-control-use-cases.js';

const MAX_DISCOVERY_PAGES = 5;
const SCAN_PAGE_SIZE = 200;

type DiscoverInput = Parameters<
  ProviderConversationDiscoveryPort['discover']
>[0];

/**
 * Reads provider pages, up to five, until `minimumMatches` conversations are
 * found or the provider has no more. It returns every match, so a caller can
 * keep the extra rows for scrolling.
 */
export async function discoverConversationPages(
  discovery: ProviderConversationDiscoveryPort,
  input: DiscoverInput,
  minimumMatches: number,
): Promise<DiscoveredConversationPage> {
  const cursors = new Set<string>();
  const items: DiscoveredConversation[] = [];
  let nextCursor: string | null = input.cursor ?? null;
  for (let pages = 0; pages < MAX_DISCOVERY_PAGES; pages++) {
    if (nextCursor) cursors.add(nextCursor);
    const page = await discovery.discover({
      ...input,
      cursor: nextCursor ?? undefined,
    });
    items.push(...page.items);
    nextCursor = page.nextCursor;
    if (nextCursor && cursors.has(nextCursor)) nextCursor = null;
    if (items.length >= minimumMatches || !nextCursor) break;
  }
  return { items, nextCursor };
}

/**
 * Lists one page of conversations for a provider account. Without
 * `minimumMatches` it is one provider page. With it, it scans provider pages
 * of 200 through `discoverConversationPages`, and a search that matches
 * nothing returns an empty page instead of the no-conversations error.
 */
export async function discoverConversationPage(
  discovery: ProviderConversationDiscoveryPort,
  providerAccount: DiscoverInput['providerAccount'],
  input: Omit<DiscoverInput, 'providerAccount' | 'limit'> & {
    limit?: number;
    minimumMatches?: number;
  },
): Promise<DiscoveredConversationPage> {
  const { minimumMatches, limit } = input;
  const request = {
    providerAccount,
    query: input.query,
    includeArchived: input.includeArchived,
    cursor: input.cursor,
    providerMetadata: input.providerMetadata,
  };
  const page = minimumMatches
    ? await discoverConversationPages(
        discovery,
        { ...request, limit: SCAN_PAGE_SIZE },
        minimumMatches,
      )
    : await discovery.discover({ ...request, limit: limit ?? 100 });
  if (
    !page.items.length &&
    !page.nextCursor &&
    !input.cursor &&
    !(minimumMatches && input.query)
  )
    throw new ApplicationError(
      'CONVERSATION_DISCOVERY_EMPTY',
      'No conversations found. Invite the bot to a channel, then retry.',
    );
  return page;
}
