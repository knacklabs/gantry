/** The request never reached Gantry. It extends TypeError, as a failed fetch does. */
export class OfflineError extends TypeError {
  readonly reported: boolean;

  constructor(reported: boolean) {
    super('Could not reach Gantry.');
    this.name = 'OfflineError';
    this.reported = reported;
  }
}

/** The session ended. The sidebar note or a toast already says so. */
export class SignedOutError extends Error {
  constructor() {
    super('Your session has ended.');
    this.name = 'SignedOutError';
  }
}

/** True when a toast or the sidebar note already told the user about this failure. */
export function isReportedRequestError(error: unknown) {
  return (
    error instanceof SignedOutError ||
    (error instanceof OfflineError && error.reported)
  );
}
