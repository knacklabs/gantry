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
