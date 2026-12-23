import { Info } from 'lucide-react';
import { useState } from 'react';

import { Button } from '../../../../ui/primitives/button';
import { Checkbox } from '../../../../ui/primitives/checkbox';
import { Field, FieldLabel } from '../../../../ui/primitives/field';
import { Input } from '../../../../ui/primitives/input';
import { PeopleNamesHint } from '../../../../ui/compositions/people-names-hint';
import { PersonPicker } from '../../../../ui/compositions/person-picker';
import {
  matchesPerson,
  memberCode,
  PersonAvatar,
  PersonLabel,
} from '../../../../ui/compositions/person-label';
import { Skeleton } from '../../../../ui/primitives/skeleton';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '../../../../ui/primitives/tooltip';
import type { OnboardingNamesStatus, OnboardingPerson } from '../../api';

export function MemberFields({
  employee,
  direct,
  members,
  loading,
  error,
  manual,
  retry,
  retryPeople,
  more,
  loadingMore,
  loadMore,
  approver,
  people,
  namesStatus,
  checkAgain,
  checking,
  pageCount,
  setApprover,
  restricted,
  setRestricted,
  replyIds,
  setReplyIds,
}: {
  employee: string;
  direct: boolean;
  members: OnboardingPerson[];
  loading: boolean;
  error: string | null;
  manual: boolean;
  retry: () => void;
  retryPeople?: () => void;
  more: boolean;
  loadingMore: boolean;
  loadMore: () => void;
  approver: string;
  people: Map<string, OnboardingPerson>;
  namesStatus?: OnboardingNamesStatus;
  checkAgain: () => void;
  checking: boolean;
  pageCount: number;
  setApprover: (id: string) => void;
  restricted: boolean;
  setRestricted: (value: boolean) => void;
  replyIds: string[];
  setReplyIds: (ids: string[]) => void;
}) {
  const [search, setSearch] = useState('');
  const recipients = new Map(
    members.map((member) => [member.externalUserId, member]),
  );
  for (const id of [...replyIds, approver]) {
    const person = people.get(id);
    if (person) recipients.set(id, person);
  }
  const matches = [...recipients.values()].filter((person) =>
    matchesPerson(person, search),
  );
  const modes = [
    {
      label: 'Everyone in the channel',
      description: `Anyone in this channel can message ${employee} and get a reply.`,
      value: false,
    },
    {
      label: 'Selected people',
      description: `Only the people you tick can get a reply. ${employee} does not reply to messages from anyone else in this channel. The approver is always included.`,
      value: true,
    },
  ];
  return (
    <>
      <section
        className="assignment-section"
        aria-labelledby="assignment-approver-title"
      >
        <h2 id="assignment-approver-title">
          Who approves its riskier actions?
        </h2>
        {direct ? (
          <p className="assignment-help">
            The person in this direct message becomes the approver
            automatically. Gantry checks their identity when you continue.
          </p>
        ) : (
          <>
            {!loading && namesStatus && (
              <PeopleNamesHint
                namesStatus={namesStatus}
                checking={checking}
                checkAgain={checkAgain}
              />
            )}
            {loading && (
              <div role="status" aria-label="Loading members">
                <Skeleton className="h-11 w-full" />
              </div>
            )}
            {!loading &&
              (manual ? (
                <Field>
                  <FieldLabel htmlFor="assignment-manual">
                    Approver Slack member ID
                  </FieldLabel>
                  <Input
                    id="assignment-manual"
                    value={approver}
                    onChange={(event) => setApprover(event.target.value.trim())}
                    required
                    placeholder="U…"
                    aria-describedby="assignment-manual-help"
                  />
                  <p id="assignment-manual-help" className="assignment-help">
                    Member discovery is unavailable. Copy the member ID from
                    their Slack profile. Gantry validates membership before
                    saving.
                  </p>
                </Field>
              ) : members.length > 0 ? (
                <PersonPicker
                  mode="single"
                  members={members}
                  value={
                    approver
                      ? (people.get(approver) ?? memberCode(approver))
                      : undefined
                  }
                  onChange={setApprover}
                  describedBy="assignment-approver-help"
                  more={more}
                  loadingMore={loadingMore}
                  loadMore={loadMore}
                  pageCount={pageCount}
                  error={error}
                  footer={
                    namesStatus !== 'shown'
                      ? `${employee} itself is not listed. Other bots are hidden once Slack shares names.`
                      : undefined
                  }
                />
              ) : (
                !error && (
                  <p className="assignment-help">
                    No members were found. Invite a person to this conversation,
                    then reload members.
                  </p>
                )
              ))}
            {error && (
              <p role="alert" className="assignment-help">
                {error}
              </p>
            )}
            {error && (
              <Button type="button" variant="outline" onClick={retry}>
                Retry members
              </Button>
            )}
            {retryPeople && (
              <div className="assignment-join assignment-help" role="alert">
                Could not load saved names. Your selections are still here.
                <Button type="button" variant="outline" onClick={retryPeople}>
                  Retry saved names
                </Button>
              </div>
            )}
            {more && (
              <Button
                type="button"
                variant="ghost"
                disabled={loadingMore}
                onClick={loadMore}
              >
                {loadingMore ? 'Loading members…' : 'Load more members'}
              </Button>
            )}
          </>
        )}
        {!direct && (
          <p className="assignment-help" id="assignment-approver-help">
            Signs off on {employee}&apos;s riskier actions in this channel. Pick
            a member of this channel.
          </p>
        )}
      </section>
      {!direct && (
        <section
          className="assignment-section"
          aria-labelledby="assignment-replies-title"
        >
          <h2 id="assignment-replies-title">Who can it reply to?</h2>
          <fieldset className="assignment-reply-mode">
            <legend className="sr-only">Reply access</legend>
            {modes.map(({ label, description, value }) => (
              <div key={label} className="assignment-mode">
                <label>
                  <input
                    type="radio"
                    name="assignment-reply-mode"
                    value={String(value)}
                    checked={restricted === value}
                    aria-describedby={`reply-help-${value}`}
                    onChange={() => setRestricted(value)}
                  />
                  {label}
                </label>
                <span id={`reply-help-${value}`} hidden>
                  {description}
                </span>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`About ${label}`}
                    >
                      <Info aria-hidden="true" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent className="assignment-tooltip" sideOffset={4}>
                    {description}
                  </TooltipContent>
                </Tooltip>
              </div>
            ))}
          </fieldset>
          {restricted && (
            <>
              {manual ? (
                <p className="assignment-help">
                  The approver is included. Previously selected member IDs are
                  checked again when you continue.
                </p>
              ) : (
                <Field>
                  <FieldLabel htmlFor="assignment-member-search">
                    Search loaded members
                  </FieldLabel>
                  <Input
                    id="assignment-member-search"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Find a person"
                  />
                </Field>
              )}
              <div className="assignment-members">
                {!matches.length && search && (
                  <p className="assignment-help" role="status">
                    No matches. Try another search.
                  </p>
                )}
                {matches.map((member) => (
                  <label
                    key={member.externalUserId}
                    className="assignment-member"
                  >
                    <Checkbox
                      aria-label={member.displayName}
                      checked={
                        member.externalUserId === approver ||
                        replyIds.includes(member.externalUserId)
                      }
                      disabled={member.externalUserId === approver}
                      onCheckedChange={(checked) =>
                        setReplyIds(
                          checked
                            ? [...replyIds, member.externalUserId]
                            : replyIds.filter(
                                (id) => id !== member.externalUserId,
                              ),
                        )
                      }
                    />
                    <PersonAvatar person={member} size="small" />
                    <PersonLabel person={member} variant="inline" />
                    {member.externalUserId === approver && (
                      <span className="assignment-help">Approver</span>
                    )}
                  </label>
                ))}
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}
