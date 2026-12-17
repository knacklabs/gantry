import { Check, ChevronDown, Search } from 'lucide-react';
import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import type { OnboardingPerson } from '@/features/onboarding/api';
import { Button } from '../primitives/button';
import { Input } from '../primitives/input';
import { Popover, PopoverContent, PopoverTrigger } from '../primitives/popover';
import {
  matchesPerson,
  PersonAvatar,
  PersonLabel,
  personDetail,
  personName,
} from './person-label';

export function PersonPicker({
  members,
  value,
  onChange,
  more,
  loadingMore,
  loadMore,
  pageCount,
  error,
  footer,
  describedBy,
}: {
  members: OnboardingPerson[];
  value?: OnboardingPerson;
  onChange: (id: string) => void;
  more: boolean;
  loadingMore: boolean;
  loadMore: () => void;
  pageCount: number;
  error: string | null;
  footer?: string;
  describedBy: string;
}) {
  const list = useId();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [index, setIndex] = useState(-1);
  const matches = members.filter((person) => matchesPerson(person, search));
  const active = matches[index] && list + '-' + index;
  const prompt = footer ? 'Search by member code' : 'Search by name or @name';

  useEffect(() => {
    if (
      open &&
      search.trim() &&
      more &&
      !loadingMore &&
      !error &&
      pageCount < 10
    )
      loadMore();
  }, [open, search, more, loadingMore, error, pageCount, loadMore]);

  useEffect(() => {
    if (open && active)
      document.getElementById(active)?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  function select(person: OnboardingPerson) {
    onChange(person.externalUserId);
    setOpen(false);
  }

  function navigate(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    const last = matches.length - 1;
    switch (event.key) {
      case 'ArrowDown':
        setIndex(Math.min(index + 1, last));
        break;
      case 'ArrowUp':
        setIndex(index < 0 ? last : Math.max(0, index - 1));
        break;
      case 'Home':
        setIndex(0);
        break;
      case 'End':
        setIndex(last);
        break;
      case 'Enter':
        if (matches.length) select(matches[index] ?? matches[0]);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setSearch('');
        setIndex(-1);
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-label="Approver"
          aria-describedby={
            value ? list + '-value ' + describedBy : describedBy
          }
          aria-expanded={open}
          className="person-trigger"
          onKeyDown={(event) => {
            if (!open && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
              event.preventDefault();
              setSearch('');
              setIndex(event.key === 'ArrowDown' ? 0 : members.length - 1);
              setOpen(true);
            }
          }}
        >
          {value ? (
            <>
              <PersonAvatar person={value} />
              <PersonLabel
                id={list + '-value'}
                person={value}
                variant="stacked"
              />
            </>
          ) : (
            'Choose an approver'
          )}
          <ChevronDown aria-hidden="true" className="ml-auto" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        aria-label="Choose an approver"
        className="person-picker"
        align="start"
      >
        <div className="person-search">
          <Search size={14} aria-hidden="true" />
          <Input
            aria-label={prompt}
            placeholder={prompt}
            value={search}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={list}
            aria-activedescendant={active}
            onKeyDown={navigate}
            onChange={(event) => {
              setSearch(event.target.value);
              setIndex(-1);
            }}
          />
        </div>
        <div role="listbox" id={list} aria-label="Approvers">
          {matches.map((person, i) => {
            const selected = person.externalUserId === value?.externalUserId;
            const id = list + '-' + i;
            return (
              <button
                type="button"
                role="option"
                key={person.externalUserId}
                id={id}
                tabIndex={-1}
                aria-selected={selected}
                aria-label={personName(person)}
                aria-describedby={
                  personDetail(person) ? id + '-detail' : undefined
                }
                data-active={i === index}
                onClick={() => select(person)}
              >
                <PersonAvatar person={person} />
                <PersonLabel
                  person={person}
                  variant="stacked"
                  detailId={id + '-detail'}
                />
                {selected && (
                  <Check size={14} aria-hidden="true" className="ml-auto" />
                )}
              </button>
            );
          })}
        </div>
        {loadingMore ? (
          <p role="status">Loading members…</p>
        ) : error ? (
          <p role="alert">{error}</p>
        ) : (
          !matches.length && (
            <p role="status">No matches. Try another search.</p>
          )
        )}
        <div className="person-footer">
          <span>
            {footer ??
              `${members.length} people · bots and apps are not listed`}
          </span>
          {more && (
            <Button
              type="button"
              variant="link"
              disabled={loadingMore}
              onClick={loadMore}
            >
              Show more
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
