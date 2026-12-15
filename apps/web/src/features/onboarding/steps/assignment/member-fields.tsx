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
import type { OnboardingMembersResponse } from '../../api';

type Member = OnboardingMembersResponse['members'][number];

export function MemberFields({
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
  const options = [
    ...new Map(
      [
        ...members,
        ...[approver, ...replyIds]
          .filter(Boolean)
          .filter(
            (id) => !members.some((member) => member.externalUserId === id),
          )
          .map((id) => ({ externalUserId: id, displayName: id })),
      ].map((member) => [member.externalUserId, member]),
    ).values(),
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
              ) : options.length > 0 ? (
                <Field>
                  <FieldLabel className="sr-only" htmlFor="assignment-approver">
                    Approver
                  </FieldLabel>
                  <Select value={approver} onValueChange={setApprover}>
                    <SelectTrigger id="assignment-approver" className="w-full">
                      <SelectValue placeholder="Choose a conversation member" />
                    </SelectTrigger>
                    <SelectContent className="assignment-select">
                      {options.map((member) => (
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
        <p className="assignment-help">
          Anything it cannot do alone waits for the approver.
        </p>
      </section>
      {!direct && (
        <section
          className="assignment-section"
          aria-labelledby="assignment-replies-title"
        >
          <h2 id="assignment-replies-title">Who may get replies?</h2>
          <fieldset className="assignment-reply-mode">
            <legend className="sr-only">Reply access</legend>
            {[false, true].map((value) => (
              <label key={String(value)}>
                <input
                  type="radio"
                  name="assignment-reply-mode"
                  value={String(value)}
                  checked={restricted === value}
                  onChange={() => setRestricted(value)}
                />
                {value ? 'Selected people' : 'Everyone'}
              </label>
            ))}
          </fieldset>
          <p className="assignment-help">
            Everyone’s messages are saved.{' '}
            {restricted
              ? 'Only selected people can trigger a reply. The approver is always included.'
              : 'Anyone in the conversation can trigger a reply.'}
          </p>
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
                {options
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
