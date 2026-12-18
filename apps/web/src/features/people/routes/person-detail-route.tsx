import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { ArrowLeft, RefreshCw, SearchX, UserRound } from 'lucide-react';

import { PageContainer } from '../../../ui/compositions/page-container';
import {
  PageHeader,
  ConsoleTitle,
  PendingTitle,
} from '../../../ui/compositions/page-header';
import { PageState } from '../../../ui/compositions/page-state';
import { Panel } from '../../../ui/compositions/panel';
import { StatusBadge } from '../../../ui/compositions/status-badge';
import { Badge } from '../../../ui/primitives/badge';
import { Button } from '../../../ui/primitives/button';
import {
  type BrowserPersonDirectoryItem,
  peopleDirectoryQuery,
} from '../people-queries';
import { defaultPeopleSearch } from '../people-search';

function PersonProfile({ person }: { person: BrowserPersonDirectoryItem }) {
  const aliasCount = person.aliases.length;
  return (
    <>
      <PageHeader
        eyebrow="Recorded identity"
        title={<span className="wrap-anywhere">{person.displayName}</span>}
        description={`${person.kind === 'service' ? 'Service identity' : 'Human'} · Updated ${new Date(person.updatedAt).toLocaleDateString()}`}
        action={<StatusBadge status={person.status} />}
      />
      <Panel
        title="Provider identities"
        description={`${aliasCount} ${aliasCount === 1 ? 'alias' : 'aliases'} linked to this person`}
      >
        {aliasCount ? (
          <div className="grid gap-3 p-5">
            {person.aliases.map((alias) => (
              <article
                className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-border p-4"
                key={alias.id}
              >
                <div className="grid min-w-0 gap-1 wrap-anywhere">
                  <span className="text-sm font-medium text-text">
                    {alias.displayName ?? alias.provider}
                  </span>
                  <span className="text-xs text-text-secondary">
                    {alias.provider}
                  </span>
                </div>
                <Badge
                  variant={
                    alias.verificationStatus === 'verified'
                      ? 'success'
                      : 'attention'
                  }
                >
                  {alias.verificationStatus}
                </Badge>
              </article>
            ))}
          </div>
        ) : (
          <p className="m-0 p-5 text-sm text-text-secondary">
            No provider identities are linked to this person.
          </p>
        )}
      </Panel>
      <p className="m-0 font-mono text-xs wrap-anywhere text-text-secondary">
        Gantry person ID: {person.id}
      </p>
    </>
  );
}

export function PersonDetailRoute() {
  const { personId } = useParams({ from: '/people/$personId' });
  const directory = useQuery(peopleDirectoryQuery);
  const person = directory.data?.people.find((item) => item.id === personId);

  let content;
  if (person) {
    content = <PersonProfile person={person} />;
  } else if (directory.isPending) {
    content = (
      <PageState
        kind="loading"
        icon={<UserRound size={18} aria-hidden="true" />}
        title="Loading person"
        description="Reading the recorded identity."
      />
    );
  } else if (directory.isError || !directory.data?.complete) {
    content = (
      <PageState
        kind="error"
        icon={<UserRound size={18} aria-hidden="true" />}
        title="Person could not be loaded"
        description="Select Retry to look up this person again."
        action={
          <Button
            className="max-md:min-h-11"
            disabled={directory.isFetching}
            onClick={() => void directory.refetch()}
          >
            <RefreshCw size={15} aria-hidden="true" /> Retry
          </Button>
        }
      />
    );
  } else {
    content = (
      <PageState
        kind="empty"
        icon={<SearchX size={18} aria-hidden="true" />}
        title="Person not found"
        description="Go back to People to find a recorded person."
      />
    );
  }

  return (
    <PageContainer className="[&_[data-slot=alert-description]]:text-text-secondary [&_[data-slot=alert-title]]:text-text [&_[data-variant=success]]:text-status-attention dark:[&_[data-variant=success]]:text-status-success">
      <Link
        className="inline-flex min-h-8 w-fit items-center gap-2 rounded-sm text-xs font-medium text-text-secondary no-underline hover:text-text hover:underline max-md:min-h-11"
        search={defaultPeopleSearch}
        to="/people"
      >
        <ArrowLeft size={15} aria-hidden="true" /> People
      </Link>
      {!person &&
        (directory.isPending ? (
          <PendingTitle>Loading person</PendingTitle>
        ) : (
          <ConsoleTitle>Person unavailable</ConsoleTitle>
        ))}
      {content}
    </PageContainer>
  );
}
