import { X } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { ConversationKindIcon } from '../../../ui/compositions/conversation-kind-icon';
import { PeopleNamesHint } from '../../../ui/compositions/people-names-hint';
import {
  memberCode,
  PersonAvatar,
  type Person,
} from '../../../ui/compositions/person-label';
import { PersonPicker } from '../../../ui/compositions/person-picker';
import { Button } from '../../../ui/primitives/button';
import { Field, FieldLabel } from '../../../ui/primitives/field';
import { Input } from '../../../ui/primitives/input';
import { Skeleton } from '../../../ui/primitives/skeleton';
import { verifyConversationApprovers } from '../../channel-accounts/channel-account-queries';
import {
  useConversationMembers,
  type useConversationApprovers,
} from './use-conversation-approvers';

export type ApproverConversation = {
  id: string;
  name: string;
  kind: string;
};

type Approvers = ReturnType<typeof useConversationApprovers>;

export function AgentApproversStep({
  conversations,
  approvers,
  namesHint,
}: {
  conversations: ApproverConversation[];
  approvers: Approvers;
  /** Names come from the chat app's directory, so only chat apps that have one show the hint. */
  namesHint: boolean;
}) {
  return (
    <section className="grid gap-4">
      <div>
        <h2 className="m-0 text-lg font-semibold">Approvals</h2>
        <p className="mt-1 mb-0 text-sm text-text-secondary">
          Choose the people who can approve risky actions in each conversation.
          Each conversation needs at least one approver.
        </p>
      </div>
      {namesHint && (
        <PeopleNamesHint
          namesStatus={approvers.namesStatus}
          checking={approvers.checking}
          checkAgain={() => void approvers.checkAgain()}
        />
      )}
      <div className="grid gap-3">
        {conversations.map((conversation) => (
          <ApproverRow
            key={conversation.id}
            conversation={conversation}
            approvers={approvers}
          />
        ))}
      </div>
      <p className="m-0 rounded-md border border-border bg-surface-muted p-3 text-xs text-text-secondary">
        Directory recognition does not grant approval authority. Approval
        authority is checked per conversation.
      </p>
    </section>
  );
}

function ApproverRow({
  conversation,
  approvers,
}: {
  conversation: ApproverConversation;
  approvers: Approvers;
}) {
  const { id } = conversation;
  const members = useConversationMembers(id);
  const saved = approvers.savedState(id);
  const known = new Map<string, Person>(
    [...approvers.savedPeople(id), ...members.people].map((person) => [
      person.externalUserId,
      person,
    ]),
  );
  const chosen = approvers
    .idsOf(id)
    .map((userId) => known.get(userId) ?? memberCode(userId));
  const helpId = `approver-help-${id}`;

  return (
    <section
      className="grid gap-3 rounded-md border border-border bg-surface p-3"
      aria-labelledby={`approver-row-${id}`}
    >
      <h3
        id={`approver-row-${id}`}
        className="m-0 flex min-w-0 items-center gap-2 text-sm font-semibold"
      >
        <ConversationKindIcon kind={conversation.kind} />
        <span className="truncate">{conversation.name}</span>
      </h3>
      {saved.loading ? (
        <div role="status" aria-label="Loading approvers">
          <Skeleton className="h-8 w-48" />
        </div>
      ) : saved.failed ? (
        <div className="flex flex-wrap items-center gap-2 text-xs" role="alert">
          Saved approvers could not be loaded.
          <Button type="button" variant="outline" onClick={saved.retry}>
            Retry saved approvers
          </Button>
        </div>
      ) : chosen.length ? (
        <ul className="person-chips m-0 list-none p-0">
          {chosen.map((person) => (
            <li key={person.externalUserId} className="person-chip">
              <PersonAvatar person={person} size="small" />
              <span className="truncate">{person.displayName}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`Remove ${person.displayName}`}
                onClick={() => approvers.remove(id, person.externalUserId)}
              >
                <X aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-xs font-semibold text-danger" role="status">
          Needs an approver
        </p>
      )}
      {members.loading ? (
        <div role="status" aria-label="Loading members">
          <Skeleton className="h-11 w-full" />
        </div>
      ) : members.manual ? (
        <TypedApprover
          conversationId={id}
          onAdd={(userId) => approvers.add(id, [userId])}
          helpId={helpId}
        />
      ) : members.people.length ? (
        <PersonPicker
          mode="multiple"
          members={members.people}
          taken={approvers.idsOf(id)}
          onAdd={(people) =>
            approvers.add(
              id,
              people.map((person) => person.externalUserId),
            )
          }
          describedBy={helpId}
          more={members.more}
          loadingMore={members.loadingMore}
          loadMore={members.loadMore}
          pageCount={members.pageCount}
          error={members.error}
        />
      ) : (
        !members.error && (
          <p className="m-0 text-xs text-text-secondary">
            No members were found. Invite a person to this conversation, then
            check again.
          </p>
        )
      )}
      {members.error && !members.manual && (
        <div className="flex flex-wrap items-center gap-2 text-xs" role="alert">
          {members.error}
          <Button type="button" variant="outline" onClick={members.retry}>
            Retry members
          </Button>
        </div>
      )}
      <p id={helpId} className="m-0 text-xs text-text-secondary">
        Approvers sign off on risky actions in this conversation. Pick people
        who are members of it.
      </p>
    </section>
  );
}

function TypedApprover({
  conversationId,
  onAdd,
  helpId,
}: {
  conversationId: string;
  onAdd: (userId: string) => void;
  helpId: string;
}) {
  const [typed, setTyped] = useState('');
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const inputId = `approver-member-id-${conversationId}`;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const userId = typed.trim();
    if (!userId || checking) return;
    setChecking(true);
    setProblem(null);
    try {
      const { verification } = await verifyConversationApprovers(
        conversationId,
        [userId],
      );
      if (verification.invalidUserIds.length)
        setProblem(
          `Not in this conversation: ${verification.invalidUserIds.join(', ')}${verification.reason ? ` · ${verification.reason}` : ''}`,
        );
      else {
        onAdd(userId);
        setTyped('');
      }
    } catch (error) {
      setProblem(
        error instanceof Error
          ? error.message
          : 'Gantry could not verify that member. Try again.',
      );
    } finally {
      setChecking(false);
    }
  }

  return (
    <form className="grid gap-2" onSubmit={(event) => void submit(event)}>
      <Field>
        <FieldLabel htmlFor={inputId}>Approver member ID</FieldLabel>
        <div className="flex gap-2">
          <Input
            id={inputId}
            value={typed}
            placeholder="U…"
            aria-describedby={helpId}
            aria-invalid={Boolean(problem)}
            onChange={(event) => {
              setTyped(event.target.value);
              setProblem(null);
            }}
          />
          <Button type="submit" disabled={checking || !typed.trim()}>
            {checking ? 'Checking…' : 'Add'}
          </Button>
        </div>
      </Field>
      <p className="m-0 text-xs text-text-secondary">
        Member names are unavailable. Copy the member ID from the person&apos;s
        profile. Gantry checks they are in this conversation before adding them.
      </p>
      {problem && (
        <p className="m-0 text-xs text-danger" role="alert">
          {problem}
        </p>
      )}
    </form>
  );
}
