export type SteeringCloseReason = 'stop' | 'end';
export interface SteeringMessage {
  messageId: string;
  /** Native channel reference; null when the channel has no reply target. */
  providerRef: string | null;
}

export interface SteeringInput {
  commandId: string;
  messages: readonly SteeringMessage[];
  renderedText: string;
}
