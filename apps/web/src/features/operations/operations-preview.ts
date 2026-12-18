export type StatusTone = 'neutral' | 'success' | 'attention' | 'danger';

export type ProviderPreview = {
  id: string;
  name: string;
  kind: string;
  account: string;
  conversations: number;
  discoveredAt: string;
  status: 'ready' | 'attention' | 'offline';
  detail: string;
};

export const providers: ProviderPreview[] = [
  {
    id: 'slack-acme',
    name: 'Acme Slack',
    kind: 'Slack',
    account: 'acme-workspace',
    conversations: 8,
    discoveredAt: '2 min ago',
    status: 'ready',
    detail:
      'Socket connection healthy. Events and replies are arriving normally.',
  },
  {
    id: 'telegram-personal',
    name: 'Personal Telegram',
    kind: 'Telegram',
    account: '@gantry_helper_bot',
    conversations: 3,
    discoveredAt: '8 min ago',
    status: 'ready',
    detail: 'Long polling is current and the bot identity is verified.',
  },
  {
    id: 'openrouter-primary',
    name: 'OpenRouter',
    kind: 'Model provider',
    account: 'Primary models',
    conversations: 0,
    discoveredAt: 'Not checked',
    status: 'attention',
    detail:
      'Credential readiness cannot be confirmed in this disconnected preview.',
  },
  {
    id: 'teams-company',
    name: 'Company Teams',
    kind: 'Microsoft Teams',
    account: 'Contoso tenant',
    conversations: 1,
    discoveredAt: 'Yesterday',
    status: 'offline',
    detail:
      'The preview shows an expired connection that needs owner attention.',
  },
];
