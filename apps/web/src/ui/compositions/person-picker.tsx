import { Check, ChevronDown, Search, UserPlus } from 'lucide-react';
import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import { Button } from '../primitives/button';
import { Input } from '../primitives/input';
import { Popover, PopoverContent, PopoverTrigger } from '../primitives/popover';
import {
  matchesPerson,
  PersonAvatar,
  PersonLabel,
  personDetail,
  personName,
  type Person,
} from './person-label';
import './person-picker.css';

type PickerProps = {
  members: Person[];
  more: boolean;
  loadingMore: boolean;
  loadMore: () => void;
  pageCount: number;
  error: string | null;
  footer?: string;
  describedBy: string;
} & (
  | { mode: 'single'; value?: Person; onChange: (id: string) => void }
  | {
      mode: 'multiple';
      /** People already in the row: shown ticked and cannot be picked again. */
      taken: string[];
      onAdd: (people: Person[]) => void;
    }
);

export function PersonPicker(props: PickerProps) {
  const {
    members,
    more,
    loadingMore,
    loadMore,
    pageCount,
    error,
    footer,
    describedBy,
  } = props;
  const multiple = props.mode === 'multiple';
  const value = props.mode === 'single' ? props.value : undefined;
  const list = useId();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [index, setIndex] = useState(-1);
  const [ticked, setTicked] = useState<string[]>([]);
  const taken = props.mode === 'multiple' ? props.taken : [];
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

  function select(person: Person) {
    if (props.mode === 'single') {
      props.onChange(person.externalUserId);
      setOpen(false);
      return;
    }
    const id = person.externalUserId;
    if (taken.includes(id)) return;
    setTicked((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    );
  }

  function add() {
    if (props.mode !== 'multiple' || !ticked.length) return;
    const chosen = new Map(
      members.map((person) => [person.externalUserId, person]),
    );
    props.onAdd(ticked.flatMap((id) => chosen.get(id) ?? []));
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
        setTicked([]);
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          data-slot="person-picker"
          aria-label={multiple ? 'Add approvers' : 'Approver'}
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
          {multiple ? (
            <>
              <UserPlus size={16} aria-hidden="true" />
              Add approvers
            </>
          ) : value ? (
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
        aria-label={multiple ? 'Choose approvers' : 'Choose an approver'}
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
        <div
          role="listbox"
          id={list}
          aria-label="Approvers"
          aria-multiselectable={multiple || undefined}
        >
          {matches.map((person, i) => {
            const id = list + '-' + i;
            const state = multiple
              ? taken.includes(person.externalUserId) ||
                ticked.includes(person.externalUserId)
              : person.externalUserId === value?.externalUserId;
            return (
              <button
                type="button"
                role="option"
                key={person.externalUserId}
                id={id}
                tabIndex={-1}
                {...(multiple
                  ? {
                      'aria-checked': state,
                      'aria-disabled': taken.includes(person.externalUserId),
                    }
                  : { 'aria-selected': state })}
                aria-label={personName(person)}
                aria-describedby={
                  personDetail(person) ? id + '-detail' : undefined
                }
                data-active={i === index}
                onClick={() => select(person)}
              >
                {multiple && (
                  <span className="person-check" aria-hidden="true">
                    {state && <Check size={12} />}
                  </span>
                )}
                <PersonAvatar person={person} />
                <PersonLabel
                  person={person}
                  variant="stacked"
                  detailId={id + '-detail'}
                />
                {!multiple && state && (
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
          <span className="person-footer-actions">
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
            {multiple && (
              <Button
                type="button"
                className="person-add"
                disabled={!ticked.length}
                onClick={add}
              >
                Add ({ticked.length})
              </Button>
            )}
          </span>
        </div>
      </PopoverContent>
    </Popover>
  );
}
