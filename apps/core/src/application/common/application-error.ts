export type ApplicationErrorCode =
  | 'FORBIDDEN'
  | 'INVALID_SCHEDULE'
  | 'INVALID_REQUEST'
  | 'INVALID_CONTROL_ALLOWLIST'
  | 'NOT_FOUND'
  | 'NOT_IMPLEMENTED'
  | 'IDEMPOTENCY_CONFLICT'
  | 'ONBOARDING_SETUP_EXISTS'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'SCHEDULER_NOT_READY'
  | 'ENQUEUE_FAILED'
  | 'TRIGGER_NOT_FOUND'
  | 'UNAVAILABLE'
  | 'WAIT_TIMEOUT'
  | 'CONVERSATION_DISCOVERY_EMPTY'
  | 'CHALLENGE_EXPIRED'
  | 'CHALLENGE_MISMATCH'
  | 'OUTBOUND_BEFORE_INBOUND'
  | 'RUNTIME_PROJECTION_FAILED';

export class ApplicationError<
  Code extends string = ApplicationErrorCode,
> extends Error {
  constructor(
    readonly code: Code,
    message: string,
    options?: ErrorOptions & { details?: string[]; retryAfterSeconds?: number },
  ) {
    super(message, options);
    this.name = 'ApplicationError';
    this.details = options?.details;
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }

  readonly retryAfterSeconds?: number;
  readonly details?: string[];
}
