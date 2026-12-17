import { UserRound } from 'lucide-react';
import type { OnboardingPerson } from '@/features/onboarding/api';
import { Avatar, AvatarFallback, AvatarImage } from '../primitives/avatar';

export function memberCode(id: string): OnboardingPerson {
  return { externalUserId: id, displayName: id };
}

export function matchesPerson(person: OnboardingPerson, search: string) {
  const query = search.trim().toLowerCase();
  return (
    person.displayName.toLowerCase().includes(query) ||
    Boolean(
      person.handle && ('@' + person.handle.toLowerCase()).includes(query),
    )
  );
}

export function personName(person: OnboardingPerson) {
  return person.displayName === person.externalUserId
    ? 'Slack member'
    : person.displayName;
}

export function personDetail(person: OnboardingPerson) {
  if (person.displayName === person.externalUserId)
    return person.externalUserId;
  return person.handle && '@' + person.handle;
}

const tints = [
  'var(--status-success-soft)',
  'var(--danger-soft)',
  'var(--status-attention-soft)',
  'var(--surface-strong)',
];

export function PersonAvatar({
  person,
  size = 'normal',
}: {
  person: OnboardingPerson;
  size?: 'normal' | 'small' | 'tiny';
}) {
  const { displayName, externalUserId, avatarUrl } = person;
  const known = displayName !== externalUserId;
  const words = displayName.split(/\s+/);
  const initials = [words[0], ...(words.length > 1 ? words.slice(-1) : [])]
    .map((word) => Array.from(word)[0])
    .join('')
    .toUpperCase();
  const tint =
    externalUserId.charCodeAt(externalUserId.length - 1) % tints.length;
  return (
    <Avatar
      aria-hidden="true"
      className="person-avatar"
      data-size={size}
      style={{ background: known ? tints[tint] : 'var(--surface-strong)' }}
    >
      {known && avatarUrl && (
        <AvatarImage src={avatarUrl} alt="" referrerPolicy="no-referrer" />
      )}
      <AvatarFallback>
        {known ? initials : <UserRound size={14} />}
      </AvatarFallback>
    </Avatar>
  );
}

export function PersonLabel({
  person,
  variant,
  detailId,
  id,
}: {
  person: OnboardingPerson;
  variant: 'stacked' | 'inline';
  detailId?: string;
  id?: string;
}) {
  const detail = personDetail(person);
  return (
    <span id={id} className="person-label" data-variant={variant}>
      <span>{personName(person)}</span>
      {detail && (
        <span id={detailId} className="person-detail">
          {detail}
        </span>
      )}
    </span>
  );
}
