import { ChevronRight, Hash, LockKeyhole, MessageCircle } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';

import { Button } from '../../../../ui/primitives/button';
import { Switch } from '../../../../ui/primitives/switch';
import {
  memberCode,
  PersonAvatar,
  PersonLabel,
} from '../../../../ui/compositions/person-label';
import type { OnboardingPerson, OnboardingApiError } from '../../api';
import type { Selection } from '../../channels/use-join-channels';

import { validApprover, type ChannelSettings } from './channel-settings';

export function ChannelSettingsList({
  selection,
  ready,
  opened,
  open,
  settings,
  people,
  refused,
  shared,
  onShare,
  children,
}: {
  selection: Selection[];
  ready: Selection[];
  opened?: string;
  open: (id: string) => void;
  settings: Record<string, ChannelSettings>;
  people: Map<string, OnboardingPerson>;
  refused?: OnboardingApiError;
  shared: boolean;
  onShare: (checked: boolean) => void;
  children: ReactNode;
}) {
  const alert = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (refused) alert.current?.focus();
  }, [refused]);

  return (
    <section
      className="assignment-settings assignment-section"
      aria-labelledby="channel-settings-title"
    >
      <div className="assignment-channel-heading">
        <h2 id="channel-settings-title">Channel settings</h2>
        <label className="assignment-share">
          Same for all channels
          <Switch
            checked={shared}
            onCheckedChange={onShare}
            disabled={!opened || selection[0]?.kind === 'direct'}
          />
        </label>
      </div>
      <p className="assignment-help">
        {selection.length
          ? 'Each channel has its own approver and reply setting. Click a channel to change them.'
          : 'Choose a joined channel to set its approver and who can get replies.'}
      </p>
      <ul className="assignment-rows">
        {selection.map((item) => {
          const { id, name, kind } = item;
          const expanded = id === opened;
          const joined = ready.includes(item);
          const error =
            refused?.externalConversationId === id ? refused.message : null;
          const row = settings[id];
          const count = new Set([...row.replyIds, row.approver].filter(Boolean))
            .size;
          const Icon =
            kind === 'direct'
              ? MessageCircle
              : item.isPrivate
                ? LockKeyhole
                : Hash;
          const needsApprover =
            kind !== 'direct' && (!validApprover(row) || error);
          const approver =
            kind !== 'direct' && row.approver
              ? (people.get(row.approver) ?? memberCode(row.approver))
              : undefined;
          return (
            <li key={id} className="assignment-row">
              <Button
                type="button"
                variant="ghost"
                className="assignment-summary"
                disabled={!joined}
                aria-expanded={expanded}
                onClick={() => open(id)}
              >
                <Icon aria-hidden="true" />
                <span>{name}</span>
                {item === (ready[0] ?? selection[0]) && (
                  <span className="assignment-first">Say Hello channel</span>
                )}
                <span className="assignment-help">
                  {joined ? (
                    <>
                      <span className="assignment-person">
                        {approver ? (
                          <>
                            <PersonAvatar person={approver} size="tiny" />
                            <PersonLabel
                              person={{ ...approver, handle: undefined }}
                              variant="inline"
                            />
                          </>
                        ) : kind === 'direct' ? (
                          name
                        ) : (
                          'Choose an approver'
                        )}
                        <span>
                          {' '}
                          ·{' '}
                          {row.restricted
                            ? count === 1
                              ? '1 person'
                              : count + ' people'
                            : 'Everyone'}
                        </span>
                      </span>
                      {needsApprover && (
                        <span className="block">Needs an approver</span>
                      )}
                    </>
                  ) : (
                    'Join first'
                  )}
                </span>
                {joined && !expanded && <ChevronRight aria-hidden="true" />}
              </Button>
              {expanded && (
                <>
                  {error && (
                    <p
                      ref={alert}
                      role="alert"
                      tabIndex={-1}
                      className="assignment-refused"
                    >
                      {error}
                    </p>
                  )}
                  {children}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
