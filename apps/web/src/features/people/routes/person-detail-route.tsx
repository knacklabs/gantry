// forge-ui-ignore all-caps: the approved design uses uppercase DM Mono table headings.
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { ArrowLeft, RefreshCw, SearchX, UserRound } from 'lucide-react';

import { MetricTile } from '../../../ui/compositions/metric-tile';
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../../ui/primitives/table';
import {
  approverEmployeeNames,
  channelKey,
  formatLastActive,
  listFormat,
} from '../people-format';
import {
  type BrowserPersonDirectoryItem,
  type PersonWork,
  peopleDirectoryQuery,
} from '../people-queries';
import { defaultPeopleSearch } from '../people-search';
import { EmployeeChips } from '../../../ui/compositions/employee-chips';
import { PersonChannels } from '../components/person-channels';
import { PersonLastActive } from '../components/person-last-active';
import { PersonRoleBadge } from '../components/person-role-badge';

const verificationLabels = {
  verified: 'Verified',
  unverified: 'Unverified',
  retired: 'Retired',
} as const;

const headings = ['AI employee', 'Channel', 'Role', 'Last active'];
const cell = 'whitespace-normal text-text-secondary';

/** One row per AI employee and channel, with the person's role there. */
function WorkTable({ work }: { work: PersonWork[] }) {
  if (work.length === 0)
    return (
      <p className="m-0 p-5 text-sm text-text-secondary">
        This person has not written to an AI employee yet.
      </p>
    );
  return (
    <Table aria-label="AI employees and channels" className="min-w-[480px]">
      <TableHeader className="bg-surface-muted">
        <TableRow className="border-border hover:bg-transparent">
          {headings.map((heading) => (
            <TableHead
              className="font-mono text-micro font-normal tracking-[0.07em] text-text-secondary uppercase"
              key={heading}
              scope="col"
            >
              {heading}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {work.map((item, index) => (
          <TableRow
            className="border-border hover:bg-surface-muted"
            key={`${item.agentId}:${index}`}
          >
            <TableCell className={cell}>
              <EmployeeChips
                employees={[{ id: item.agentId, name: item.agentName }]}
              />
            </TableCell>
            <TableCell className={cell}>
              <PersonChannels work={[item]} />
            </TableCell>
            <TableCell className={cell}>
              <PersonRoleBadge role={item.role} />
            </TableCell>
            <TableCell className={cell}>
              <PersonLastActive value={item.lastActiveAt} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function uniqueNames(names: string[]) {
  return [...new Set(names)];
}

function PersonProfile({ person }: { person: BrowserPersonDirectoryItem }) {
  const approverFor = approverEmployeeNames(person.work);
  const employees = uniqueNames(person.work.map((work) => work.agentName));
  const channels = [
    ...new Map(
      person.work.map((work) => [
        channelKey(work),
        `${work.providerLabel} ${work.channelName}`,
      ]),
    ).values(),
  ];
  const approverChannels = uniqueNames(
    person.work
      .filter((work) => work.role === 'approver')
      .map((work) => work.channelName),
  );
  const lastActive = formatLastActive(person.lastActiveAt);
  const roleText = approverFor.length
    ? `Approver for ${listFormat.format(approverFor)}`
    : person.role === 'approver'
      ? 'Approver'
      : 'Member';
  const aliasCount = person.aliases.length;
  return (
    <>
      <PageHeader
        title={<span className="wrap-anywhere">{person.displayName}</span>}
        description={`${roleText} · ${lastActive ? `Last active ${lastActive.relative.toLowerCase()}` : 'Not active yet'}`}
        action={<StatusBadge status={person.status} />}
      />
      <div className="grid gap-3 md:grid-cols-3">
        <MetricTile
          label="Role"
          value={person.role === 'approver' ? 'Approver' : 'Member'}
          detail={
            person.role === 'member'
              ? 'Not an approver in any channel'
              : approverFor.length
                ? `for ${listFormat.format(approverFor)} in ${listFormat.format(approverChannels)}`
                : 'In a channel with no AI employee'
          }
        />
        <MetricTile
          label="AI employees"
          value={employees.length}
          detail={employees.length ? employees.join(', ') : 'None yet'}
        />
        <MetricTile
          label="Channels"
          value={channels.length}
          detail={channels.length ? channels.join(', ') : 'No channels yet'}
        />
      </div>
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Panel
          className="min-w-0"
          title="AI employees and channels"
          description="Approvers answer the AI employee's approval requests in that channel."
        >
          <WorkTable work={person.work} />
        </Panel>
        <Panel
          className="min-w-0"
          title="Accounts"
          description={`${aliasCount} ${aliasCount === 1 ? 'account' : 'accounts'} linked to this person`}
        >
          {aliasCount ? (
            <div className="grid gap-3 p-4">
              {person.aliases.map((alias) => (
                <article
                  className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-border p-4"
                  key={alias.id}
                >
                  <div className="grid min-w-0 gap-1 wrap-anywhere">
                    <span className="text-sm font-medium text-text">
                      {alias.displayName ?? alias.providerLabel}
                    </span>
                    <span className="text-xs text-text-secondary">
                      {alias.providerLabel}
                    </span>
                  </div>
                  <Badge
                    variant={
                      alias.verificationStatus === 'verified'
                        ? 'success'
                        : 'attention'
                    }
                  >
                    {verificationLabels[alias.verificationStatus]}
                  </Badge>
                </article>
              ))}
            </div>
          ) : (
            <p className="m-0 p-5 text-sm text-text-secondary">
              No accounts are linked to this person.
            </p>
          )}
        </Panel>
      </div>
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
  } else if (directory.isPaused) {
    content = (
      <PageState
        kind="offline"
        title="You’re offline"
        icon={<UserRound />}
        description="Reconnect to load this person."
      />
    );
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
        (directory.isPending && !directory.isPaused ? (
          <PendingTitle>Loading person</PendingTitle>
        ) : (
          <ConsoleTitle>Person unavailable</ConsoleTitle>
        ))}
      {content}
    </PageContainer>
  );
}
