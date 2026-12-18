import type { ReactNode } from 'react';
import { Badge } from '../../../ui/primitives/badge';
import type { AgentDirectoryItem } from '../agents-queries';

export function InfoCard({
  children,
  description,
  title,
}: {
  children: ReactNode;
  description: string;
  title: string;
}) {
  return (
    <section className="rounded-lg border border-border bg-surface p-4">
      <h2 className="m-0 text-base font-medium">{title}</h2>
      <p className="mt-1 mb-4 text-sm text-text-secondary">{description}</p>
      {children}
    </section>
  );
}

export function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border bg-surface-muted p-3">
      <dt className="font-mono text-[10px] font-medium tracking-wide text-text-secondary">
        {label}
      </dt>
      <dd className="mt-1 text-sm font-medium text-text">{value}</dd>
    </div>
  );
}

export function StatusPill({
  status,
}: {
  status: AgentDirectoryItem['status'];
}) {
  return (
    <Badge variant={status === 'active' ? 'success' : 'danger'}>
      <span className="size-1.5 rounded-full bg-current" />
      {status === 'active' ? 'Active' : 'Disabled'}
    </Badge>
  );
}

export function Metric({
  detail,
  label,
  last = false,
  value,
}: {
  detail: string;
  label: string;
  last?: boolean;
  value: string;
}) {
  return (
    <div
      className={`border-border px-5 py-4 ${last ? '' : 'border-b sm:border-r sm:border-b-0'}`}
    >
      <span className="block text-xs text-text-secondary">{label}</span>
      <strong className="mt-1 block text-2xl tracking-tight">{value}</strong>
      <span className="mt-1 block text-xs text-text-secondary">{detail}</span>
    </div>
  );
}
