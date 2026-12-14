export const memoryStores = [
  {
    name: 'Conversation continuity',
    records: '1,284',
    status: 'ready',
    detail: 'Session digests and continuity summaries',
  },
  {
    name: 'Remembered information',
    records: '86',
    status: 'ready',
    detail: 'Owner-visible facts with provenance',
  },
  {
    name: 'Review queue',
    records: '4',
    status: 'attention',
    detail: 'Contradictions and low-confidence memories',
  },
] as const;

export const memoryPipeline = [
  {
    label: 'Capture',
    detail: 'Eligible owner-visible statements',
    status: 'ready',
  },
  {
    label: 'Normalize',
    detail: 'Identity and provenance linked',
    status: 'ready',
  },
  {
    label: 'Review',
    detail: '4 records need owner review',
    status: 'attention',
  },
  {
    label: 'Retention',
    detail: 'Policy represented without raw content',
    status: 'ready',
  },
] as const;

export const capacity = {
  activeRuns: 2,
  queueDepth: 5,
  concurrencyUsed: 3,
  concurrencyLimit: 8,
  budgetUsed: 12.4,
  budgetLimit: 50,
  queue: [
    {
      id: 'queue-1',
      work: 'Vendor watch',
      agent: 'Research assistant',
      wait: 'Running',
      status: 'running',
    },
    {
      id: 'queue-2',
      work: 'Support follow-up',
      agent: 'Support triage',
      wait: '12s',
      status: 'queued',
    },
    {
      id: 'queue-3',
      work: 'Memory review',
      agent: 'Research assistant',
      wait: '31s',
      status: 'queued',
    },
    {
      id: 'queue-4',
      work: 'Conversation turn',
      agent: 'Support triage',
      wait: '44s',
      status: 'queued',
    },
    {
      id: 'queue-5',
      work: 'Activity digest',
      agent: 'Operations analyst',
      wait: 'Blocked',
      status: 'blocked',
    },
  ],
} as const;
