import {
  Braces,
  Globe,
  Hash,
  LockKeyhole,
  MessageCircle,
  MessagesSquare,
} from 'lucide-react';

const kinds: Record<string, [typeof Hash, string]> = {
  channel: [Hash, 'Channel'],
  group: [LockKeyhole, 'Group'],
  direct: [MessageCircle, 'Direct message'],
  web: [Globe, 'Web chat'],
  service: [Braces, 'API conversation'],
};

/**
 * The icon for a conversation's kind. Labelled, it has a name and a hover
 * hint; unlabelled, it is decoration for text that already names the kind.
 */
export function ConversationKindIcon({
  kind,
  labelled = true,
}: {
  kind: string;
  labelled?: boolean;
}) {
  const [Icon, label] = kinds[kind] ?? [MessagesSquare, 'Conversation'];
  const icon = <Icon className="size-3.5 shrink-0" aria-hidden="true" />;
  return labelled ? (
    <span role="img" aria-label={label} title={label} className="inline-flex">
      {icon}
    </span>
  ) : (
    icon
  );
}
