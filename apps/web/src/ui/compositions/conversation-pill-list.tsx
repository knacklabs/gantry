import { LockKeyhole, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';

import { Button } from '../primitives/button';
import {
  ConversationPill,
  ConversationPillSkeleton,
  INVITE_TIP_ID,
  type ConversationChoice,
  type ConversationPillState,
} from './conversation-pill';
import { SearchField } from './search-field';
import type { PagedConversations } from './use-paged-conversations';
import './conversation-pills.css';

export type ConversationPillLabels = {
  search: string;
  placeholder: string;
  region: string;
  loading: string;
  retry: string;
  retryPage: string;
  refresh: string;
  all: string;
  offline: string;
  empty: string;
  noMatch: string;
  paused: string;
  pausedNoMatch: string;
};

/**
 * Searchable conversation pills that load as the pill area scrolls. Each
 * screen sets its own wording and what pressing a pill does.
 */
export function ConversationPillList({
  list,
  search,
  setSearch,
  selected,
  selectionLimit,
  stateOf,
  failureOf,
  onChoose,
  onRefresh,
  refreshDisabled,
  error,
  labels,
  heading,
  tip,
  regionClassName,
  children,
}: {
  list: PagedConversations;
  search: string;
  setSearch: (value: string) => void;
  selected: ConversationChoice[];
  /** The most conversations that can be picked. The count shows above 1. */
  selectionLimit: number;
  stateOf: (choice: ConversationChoice) => ConversationPillState;
  failureOf: (choice: ConversationChoice) => string | undefined;
  onChoose: (choice: ConversationChoice) => void;
  onRefresh: () => void;
  refreshDisabled?: boolean;
  error: string | null;
  labels: ConversationPillLabels;
  heading?: ReactNode;
  tip?: ReactNode;
  regionClassName?: string;
  children?: ReactNode;
}) {
  const {
    channels,
    query,
    choices,
    paused,
    keepSearching,
    canScroll,
    box,
    end,
  } = list;
  const settled = channels.isSuccess && channels.fetchStatus === 'idle';
  const available = choices.filter(
    (choice) => !selected.some((item) => item.id === choice.id),
  );
  function pill(choice: ConversationChoice, pressed: boolean) {
    return (
      <ConversationPill
        key={choice.id}
        choice={choice}
        selected={pressed}
        state={stateOf(choice)}
        failure={failureOf(choice)}
        onClick={() => onChoose(choice)}
      />
    );
  }
  return (
    <div className="conversation-pill-list" data-slot="conversation-pill-list">
      <div className="conversation-pill-heading">
        {heading}
        <Button
          type="button"
          variant="outline"
          disabled={
            refreshDisabled ||
            channels.fetchStatus !== 'idle' ||
            query !== search
          }
          onClick={onRefresh}
        >
          <RefreshCw aria-hidden="true" /> {labels.refresh}
        </Button>
      </div>
      <SearchField
        id="conversation-search"
        label={labels.search}
        value={search}
        onChange={setSearch}
        maxLength={80}
        placeholder={labels.placeholder}
        aria-controls="conversation-pills"
      />
      <div
        key={query}
        id="conversation-pills"
        ref={box}
        data-slot="conversation-pill-region"
        className={`conversation-pills ${regionClassName ?? ''}`}
        tabIndex={0}
        role="region"
        aria-label={labels.region}
        aria-busy={channels.isFetching}
      >
        {selected.length > 0 && (
          <p className="conversation-pill-label">
            Selected
            {selectionLimit > 1 && ` · ${selected.length} of ${selectionLimit}`}
          </p>
        )}
        {[
          ...selected.map((item) => pill(item, true)),
          selected.length > 0 && available.length > 0 && (
            <p key="all" className="conversation-pill-label">
              {labels.all}
            </p>
          ),
          ...available.map((item) => pill(item, false)),
        ]}
        {channels.isFetching && (
          <div
            role="status"
            aria-label={labels.loading}
            className="conversation-pill-loading"
          >
            {Array.from({ length: channels.isPending ? 8 : 3 }, (_, index) => (
              <ConversationPillSkeleton key={index} />
            ))}
          </div>
        )}
        {canScroll && (
          <div ref={end} className="conversation-pill-end" aria-hidden="true" />
        )}
        {paused && settled && (
          <>
            <p className="conversation-pill-help" role="status">
              {choices.length ? labels.paused : labels.pausedNoMatch}
            </p>
            <Button type="button" variant="outline" onClick={keepSearching}>
              Keep searching
            </Button>
          </>
        )}
        {!choices.length && !channels.hasNextPage && settled && (
          <p className="conversation-pill-help" role="status">
            {query ? labels.noMatch : labels.empty}
          </p>
        )}
      </div>
      {channels.isPaused ? (
        <p className="conversation-pill-help" role="status">
          {labels.offline}
        </p>
      ) : error ? (
        <>
          <p className="conversation-pill-help" role="alert">
            {error}
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={channels.isFetching}
            onClick={() =>
              void (channels.isFetchNextPageError
                ? channels.fetchNextPage()
                : channels.refetch())
            }
          >
            {channels.isFetchNextPageError ? labels.retryPage : labels.retry}
          </Button>
        </>
      ) : null}
      {tip && (
        <div
          id={INVITE_TIP_ID}
          className="conversation-pill-help conversation-pill-tip"
        >
          <LockKeyhole aria-hidden="true" />
          <p>{tip}</p>
        </div>
      )}
      {children}
    </div>
  );
}
