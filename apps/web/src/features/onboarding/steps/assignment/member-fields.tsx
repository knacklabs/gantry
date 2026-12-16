import { Info } from 'lucide-react';
import { useState } from 'react';

import { Button } from '../../../../ui/primitives/button';
import { Checkbox } from '../../../../ui/primitives/checkbox';
import { Field, FieldLabel } from '../../../../ui/primitives/field';
import { Input } from '../../../../ui/primitives/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../../ui/primitives/select';
import { Skeleton } from '../../../../ui/primitives/skeleton';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '../../../../ui/primitives/tooltip';
import type { OnboardingMembersResponse } from '../../api';

type Member = OnboardingMembersResponse['members'][number];

export function MemberFields({
  employee,
  direct,
  members,
  loading,
  error,
  manual,
  retry,
  more,
  loadingMore,
  loadMore,
  approver,
  setApprover,
  restricted,
  setRestricted,
  replyIds,
  setReplyIds,
}: {
  employee: string;
  direct: boolean;
  members: Member[];
  loading: boolean;
  error: string | null;
  manual: boolean;
  retry: () => void;
  more: boolean;
  loadingMore: boolean;
  loadMore: () => void;
  approver: string;
  setApprover: (id: string) => void;
  restricted: boolean;
  setRestricted: (value: boolean) => void;
  replyIds: string[];
  setReplyIds: (ids: string[]) => void;
}) {
  const [search, setSearch] = useState('');
  // Keep saved recipients removable even before their member page loads.
  const recipients = new Map(
    members.map((member) => [member.externalUserId, member]),
  );
  for (const id of replyIds) {
    if (!recipients.has(id))
      recipients.set(id, { externalUserId: id, displayName: id });
  }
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
                <Field>
                  <FieldLabel className="sr-only" htmlFor="assignment-approver">
                    Approver
                  </FieldLabel>
                  <Select
                    value={
                      members.some(
                        (member) => member.externalUserId === approver,
                      )
                        ? approver
                        : ''
                    }
                    onValueChange={setApprover}
                  >
                    <SelectTrigger
                      id="assignment-approver"
                      aria-describedby="assignment-approver-help"
                      className="w-full"
                    >
                      <SelectValue placeholder="Choose an approver" />
                    </SelectTrigger>
                    <SelectContent className="assignment-select">
                      {members.map((member) => (
                        <SelectItem
                          key={member.externalUserId}
                          value={member.externalUserId}
                        >
                          {member.displayName}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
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
                {[...recipients.values()]
                  .filter((member) =>
                    member.displayName
                      .toLocaleLowerCase()
                      .includes(search.toLocaleLowerCase()),
                  )
                  .map((member) => (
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
                      <span>{member.displayName}</span>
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
