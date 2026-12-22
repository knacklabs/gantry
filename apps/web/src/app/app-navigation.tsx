import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  Archive,
  Bot,
  Boxes,
  CalendarClock,
  CircleHelp,
  LayoutDashboard,
  MessagesSquare,
  PackageCheck,
  PanelLeftClose,
  PanelLeftOpen,
  PlugZap,
  Settings2,
  ShieldCheck,
} from 'lucide-react';
import type { ReactNode } from 'react';

import { Button } from '../ui/primitives/button';
import { SessionNote } from './session-note';
import { GantryMark } from '../ui/compositions/gantry-logo';
import {
  navigationSummaryQuery,
  type NavigationSummary,
} from '../features/navigation/navigation-summary-query';
import { attentionCountLabel } from '../features/operations/attention-queries';
import {
  questionCountLabel,
  questionsQuery,
} from '../features/operations/operations-queries';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '../ui/primitives/tooltip';

const navigation = [
  {
    label: 'Today',
    items: [
      { to: '/overview', label: 'Overview', icon: LayoutDashboard },
      { to: '/interactions', label: 'Waiting on you', icon: CircleHelp },
      { to: '/conversations', label: 'Conversations', icon: MessagesSquare },
    ],
  },
  {
    label: 'Employees',
    items: [
      { to: '/agents', label: 'Roster', icon: Bot },
      { to: '/skills', label: 'Skills', icon: PackageCheck },
    ],
  },
  {
    label: 'Workspace',
    items: [
      { to: '/people', label: 'People', icon: Bot },
      { to: '/providers', label: 'Model providers', icon: PlugZap },
      { to: '/mcp-servers', label: 'Tools', icon: Boxes },
    ],
  },
  {
    label: 'Runtime',
    items: [
      { to: '/jobs', label: 'Jobs', icon: CalendarClock },
      { to: '/diagnostics', label: 'Diagnostics', icon: Activity },
      { to: '/runtime/models', label: 'Models', icon: Boxes },
      { to: '/runtime/guardrails', label: 'Guardrails', icon: ShieldCheck },
    ],
  },
] as const;

const account = [
  { to: '/profile', label: 'Profile', icon: Settings2 },
  {
    to: '/settings/authentication-access',
    label: 'Authentication & Access',
    icon: ShieldCheck,
  },
  { to: '/settings/archives', label: 'Archives', icon: Archive },
] as const;

type NavigationItem =
  | (typeof navigation)[number]['items'][number]
  | (typeof account)[number];

export function AppNavigation({
  collapsed = false,
  onNavigate,
  onToggleCollapse,
}: {
  collapsed?: boolean;
  onNavigate?: () => void;
  onToggleCollapse?: () => void;
}) {
  const summary = useQuery(navigationSummaryQuery);
  // Waiting on you counts questions too, as the page does.
  const questions = useQuery({ ...questionsQuery, refetchInterval: 60_000 });
  const questionCount = questions.data?.questions.length ?? 0;
  const collapseLabel = collapsed ? 'Expand navigation' : 'Collapse navigation';
  return (
    <div className="console-navigation" data-collapsed={collapsed || undefined}>
      <div className="console-brand">
        <Link
          aria-label="Gantry home"
          className="console-brand-link"
          to="/overview"
          onClick={onNavigate}
        >
          <GantryMark className="size-4" />
          {collapsed ? null : <span>Gantry</span>}
        </Link>
        {onToggleCollapse ? (
          <Button
            aria-controls="primary-navigation"
            aria-expanded={!collapsed}
            aria-label={collapseLabel}
            aria-keyshortcuts="Control+B Meta+B"
            className={collapsed ? 'size-[38px]' : 'size-[30px]'}
            size="icon-sm"
            title={collapseLabel}
            variant="ghost"
            onClick={onToggleCollapse}
          >
            {collapsed ? (
              <PanelLeftOpen className="size-[14px]" aria-hidden="true" />
            ) : (
              <PanelLeftClose className="size-[14px]" aria-hidden="true" />
            )}
          </Button>
        ) : null}
      </div>

      <div className="console-menu">
        {navigation.map((group) => (
          <nav
            aria-label={group.label}
            className="grid gap-1"
            key={group.label}
          >
            <p aria-hidden="true" className="console-nav-label">
              {group.label}
            </p>
            {group.items.map((item) => (
              <NavigationLink
                key={item.to}
                item={item}
                collapsed={collapsed}
                onNavigate={onNavigate}
              >
                {collapsed ? null : (
                  <NavigationCount
                    item={item.to}
                    summary={summary.data}
                    pending={summary.isPending}
                    questionCount={questionCount}
                  />
                )}
              </NavigationLink>
            ))}
          </nav>
        ))}
      </div>

      <SessionNote collapsed={collapsed} />

      <nav aria-label="Account" className="console-account">
        {account.map((item) => (
          <NavigationLink
            key={item.to}
            item={item}
            collapsed={collapsed}
            onNavigate={onNavigate}
          />
        ))}
      </nav>
    </div>
  );
}

function NavigationLink({
  item: { to, label, icon: Icon },
  collapsed,
  onNavigate,
  children,
}: {
  item: NavigationItem;
  collapsed: boolean;
  onNavigate?: () => void;
  children?: ReactNode;
}) {
  const link = (
    <Link
      activeOptions={{ exact: to === '/overview' }}
      aria-label={collapsed ? label : undefined}
      className="console-nav-link"
      to={to}
      onClick={onNavigate}
    >
      <Icon size={17} aria-hidden="true" />
      {collapsed ? null : <span>{label}</span>}
      {children}
    </Link>
  );

  return collapsed ? (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  ) : (
    link
  );
}

function NavigationCount({
  item,
  summary,
  pending,
  questionCount,
}: {
  item: string;
  summary?: NavigationSummary;
  pending: boolean;
  questionCount: number;
}) {
  const details = navigationCountDetails(item, summary, questionCount);
  if (!details) {
    return pending &&
      (item === '/agents' ||
        item === '/mcp-servers' ||
        item === '/providers' ||
        item === '/skills') ? (
      <span
        aria-hidden="true"
        className="ml-auto h-4 w-5 animate-pulse rounded-full bg-surface-muted"
      />
    ) : null;
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          aria-label={details.lines.join(', ')}
          className="ml-auto inline-flex min-w-5 items-center justify-center rounded-full border border-border bg-surface-muted px-1.5 py-0.5 font-mono text-[10px] leading-none text-text-secondary"
        >
          {details.count}
        </span>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        <span className="grid gap-0.5 whitespace-nowrap">
          {details.lines.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}

function navigationCountDetails(
  item: string,
  summary: NavigationSummary | undefined,
  questionCount: number,
) {
  if (item === '/interactions') {
    // Non-administrators get no stuck count, only questions.
    const stuck = summary?.attention?.open ?? 0;
    const total = questionCount + stuck;
    if (!total) return null;
    return {
      count: total,
      lines: [
        ...(questionCount ? [questionCountLabel(questionCount)] : []),
        ...(stuck ? [attentionCountLabel(stuck)] : []),
      ],
    };
  }
  if (!summary) return null;
  if (item === '/agents' && summary.agents) {
    return {
      count: summary.agents.total,
      lines: [
        `${summary.agents.total} configured`,
        `${summary.agents.active} active`,
        `${summary.agents.disabled} disabled`,
        ...(summary.agents.withoutRole
          ? [`${summary.agents.withoutRole} without role`]
          : []),
      ],
    };
  }
  if (item === '/mcp-servers' && summary.mcpServers) {
    return {
      count: summary.mcpServers.active,
      lines: [
        `${summary.mcpServers.active} active MCP servers`,
        `${summary.mcpServers.disabled} disabled`,
      ],
    };
  }
  if (item === '/providers' && summary.modelProviders) {
    return {
      count: summary.modelProviders.ready,
      lines: [
        `${summary.modelProviders.ready} ready`,
        `${summary.modelProviders.missing} need credentials`,
        `${summary.modelProviders.disabled} disabled`,
      ],
    };
  }
  if (item === '/skills') {
    const installed = summary.skills.installed;
    return {
      count: installed,
      lines: [`${installed} installed skill${installed === 1 ? '' : 's'}`],
    };
  }
  return null;
}
