import { useState } from 'react';
import { Hash, MessageCircle, Search } from 'lucide-react';

import { Button } from '../../../../ui/primitives/button';
import { Field, FieldLabel } from '../../../../ui/primitives/field';
import { Input } from '../../../../ui/primitives/input';
import { Skeleton } from '../../../../ui/primitives/skeleton';
import type { OnboardingWorkspaceDiscoverResponse } from '../../api';

export type ConversationChoice =
  OnboardingWorkspaceDiscoverResponse['items'][number];

export function ConversationPicker({
  choices,
  selected,
  choose,
  loading,
  error,
  retry,
  more,
  loadingMore,
  loadMore,
}: {
  choices: ConversationChoice[];
  selected: ConversationChoice | null;
  choose: (choice: ConversationChoice) => void;
  loading: boolean;
  error: string | null;
  retry: () => void;
  more: boolean;
  loadingMore: boolean;
  loadMore: () => void;
}) {
  const [search, setSearch] = useState('');
  const matches = choices.filter((choice) =>
    choice.name.toLocaleLowerCase().includes(search.toLocaleLowerCase()),
  );
  return (
    <section
      className="assignment-section"
      aria-labelledby="assignment-conversation-title"
    >
      <h2 id="assignment-conversation-title">Give it one place to start</h2>
      <Field>
        <FieldLabel className="sr-only" htmlFor="assignment-search">
          Search conversations
        </FieldLabel>
        <div className="assignment-search">
          <Search aria-hidden="true" />
          <Input
            id="assignment-search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Find a Slack conversation"
            aria-describedby="assignment-search-help"
          />
        </div>
      </Field>
      <p id="assignment-search-help" className="assignment-help">
        Search the loaded conversations. Load more to see the next page.
      </p>
      {loading ? (
        <div role="status" aria-label="Loading conversations">
          <Skeleton className="h-11 w-full" />
        </div>
      ) : (
        <>
          {matches.length > 0 ? (
            <div
              className="assignment-conversations"
              aria-label="Conversations"
            >
              {matches.map((choice) => (
                <Button
                  type="button"
                  variant="outline"
                  key={choice.id}
                  aria-pressed={selected?.id === choice.id}
                  disabled={!choice.joined}
                  onClick={() => choose(choice)}
                >
                  {choice.kind === 'direct' ? (
                    <MessageCircle aria-hidden="true" />
                  ) : (
                    <Hash aria-hidden="true" />
                  )}
                  <span>{choice.name}</span>
                  {!choice.joined && (
                    <span className="assignment-help">
                      Invite the bot first
                    </span>
                  )}
                </Button>
              ))}
            </div>
          ) : (
            !error && (
              <p className="assignment-help">
                {search
                  ? 'No loaded conversation matches. Try another name or load more.'
                  : 'Invite the bot to a Slack conversation, then refresh this list.'}
              </p>
            )
          )}
          {error && (
            <p className="assignment-help" role="alert">
              {error}
            </p>
          )}
          {(error || (!choices.length && !loading)) && (
            <Button type="button" variant="outline" onClick={retry}>
              Refresh conversations
            </Button>
          )}
          {more && (
            <Button
              type="button"
              variant="ghost"
              disabled={loadingMore}
              onClick={loadMore}
            >
              {loadingMore
                ? 'Loading conversations…'
                : 'Load more conversations'}
            </Button>
          )}
        </>
      )}
    </section>
  );
}
