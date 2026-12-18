import { HumanMessage } from '@langchain/core/messages';
import { createMiddleware } from 'langchain';
import type { SteeringInbox } from '../../../../runner/steering-inbox.js';

export function createSteeringMiddleware(
  inbox: SteeringInbox,
  drainNow?: () => void,
) {
  return createMiddleware({
    name: 'GantrySteering',
    beforeModel: () => {
      // The graph joins parallel tools here. A file may beat the watch callback.
      drainNow?.();
      const step = inbox.takeForStep();
      return step ? { messages: [new HumanMessage(step.text)] } : undefined;
    },
  });
}
