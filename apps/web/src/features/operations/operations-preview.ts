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

export type DiagnosticPreview = {
  id: string;
  check: string;
  area: string;
  summary: string;
  detail: string;
  checkedAt: string;
  status: 'passing' | 'warning' | 'failing';
};

export const overviewMetrics = [
  { label: 'AI employees', value: '4', detail: '3 deployed' },
  { label: 'Runs · 24h', value: '142', detail: '2 streaming' },
  { label: 'Cost today', value: '$12.40', detail: 'of $50 budget' },
] as const;

export const setupBlockers = [
  {
    id: 'openrouter-key',
    title: 'OpenRouter credential is missing',
    detail:
      'Model routes using OpenRouter cannot start until a credential is configured.',
    action: 'Review provider',
  },
  {
    id: 'ops-alerts-agent',
    title: '#ops-alerts has no assigned AI employee',
    detail:
      'Messages can be discovered, but Gantry has no AI employee to handle them.',
    action: 'Open conversation',
  },
] as const;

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

export const diagnostics: DiagnosticPreview[] = [
  {
    id: 'runtime',
    check: 'Runtime process',
    area: 'Host',
    summary: 'Runtime is responding',
    detail: 'The most recent preview health result completed in 42 ms.',
    checkedAt: '1 min ago',
    status: 'passing',
  },
  {
    id: 'database',
    check: 'Postgres projection',
    area: 'Storage',
    summary: 'Schema and revision are current',
    detail: 'No unapplied migration is represented in this preview snapshot.',
    checkedAt: '1 min ago',
    status: 'passing',
  },
  {
    id: 'model-credentials',
    check: 'Model credentials',
    area: 'Providers',
    summary: 'One credential needs attention',
    detail:
      'OpenRouter readiness is unknown. Secret values are never shown here.',
    checkedAt: '2 min ago',
    status: 'warning',
  },
  {
    id: 'teams-connection',
    check: 'Teams connection',
    area: 'Providers',
    summary: 'Connection is offline',
    detail:
      'Reconnect the Company Teams provider before expecting new messages.',
    checkedAt: 'Yesterday',
    status: 'failing',
  },
];
