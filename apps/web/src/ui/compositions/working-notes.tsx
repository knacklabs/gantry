import { NotebookPen } from 'lucide-react';

import { Trace, TraceContent, TraceTrigger } from '../primitives/trace';

/** What an AI employee wrote before its final reply, folded and shown as plain text. */
export function WorkingNotes({ notes }: { notes: string }) {
  return (
    <Trace>
      <TraceTrigger icon={<NotebookPen aria-hidden="true" />}>
        Working notes
      </TraceTrigger>
      <TraceContent>
        <div className="max-w-prose leading-6 whitespace-pre-wrap">{notes}</div>
      </TraceContent>
    </Trace>
  );
}
