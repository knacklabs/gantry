import type {
  SteeringCloseReason,
  SteeringInput,
  SteeringMessage,
} from '../shared/steering-protocol.js';

export type {
  SteeringCloseReason,
  SteeringInput,
  SteeringMessage,
} from '../shared/steering-protocol.js';

export const STEERING_FRAMING = {
  before:
    '<user-steering>\nThe user sent this message while you were working. Treat it as instructions for the current turn. Keep text already shown, adjust the rest of your answer, and briefly acknowledge the change. Continue the current task unless the user changes it.\n',
  after: '\n</user-steering>',
} as const;

export interface SteeringStep {
  items: readonly SteeringInput[];
  text: string;
}

export interface SteeringFallback {
  items: readonly SteeringInput[];
  followupReplyTarget: SteeringMessage | null;
}

/** Run-local state only. The host retains TURN-1 claims until confirmation. */
export class SteeringInbox {
  private pending: SteeringInput[] = [];
  private inFlight: SteeringInput[] = [];
  private confirmed: string[] = [];
  private closed = false;

  accept(input: SteeringInput): 'buffered' | 'closed' {
    if (this.closed) return 'closed';
    this.pending.push(input);
    return 'buffered';
  }

  /** Take after all running tools finish, before the next model step. */
  takeForStep(): SteeringStep | null {
    if (this.closed || this.inFlight.length || !this.pending.length)
      return null;
    this.inFlight = this.pending;
    this.pending = [];
    return {
      items: this.inFlight,
      text: this.inFlight
        .map(
          (item) =>
            STEERING_FRAMING.before +
            item.renderedText +
            STEERING_FRAMING.after,
        )
        .join('\n'),
    };
  }

  /** Call only when the model's next step starts with the taken input. */
  confirmStep(): string[] {
    const ids = this.inFlight.map((input) => input.commandId);
    this.confirmed.push(...ids);
    this.inFlight = [];
    return ids;
  }

  delivered(): readonly string[] {
    return [...this.confirmed];
  }

  /** At final text, pending input becomes a separate reply, still unconfirmed. */
  takeForNextTurn(): SteeringFallback | null {
    if (this.closed || this.inFlight.length || !this.pending.length)
      return null;
    this.inFlight = this.pending;
    this.pending = [];
    return {
      items: this.inFlight,
      followupReplyTarget: this.inFlight.at(-1)?.messages.at(-1) ?? null,
    };
  }

  /** Stop keeps unread input as history; end permits the host's next reply. */
  close(_reason: SteeringCloseReason): SteeringInput[] {
    this.closed = true;
    const undelivered = [...this.inFlight, ...this.pending];
    this.inFlight = [];
    this.pending = [];
    return undelivered;
  }
}
