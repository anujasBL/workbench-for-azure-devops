export type AdoErrorKind =
  | 'auth' // 401, or 203 sign-in page: credentials missing/expired/invalid
  | 'forbidden' // 403: signed in but missing permission or token scope
  | 'notFound' // 404
  | 'conflict' // 409 / 412: stale data, policy, etc.
  | 'validation' // 400
  | 'rateLimited' // 429 after retries
  | 'server' // 5xx after retries
  | 'network' // fetch failed
  | 'cancelled'
  | 'unknown';

export class AdoError extends Error {
  constructor(
    readonly kind: AdoErrorKind,
    message: string,
    readonly status?: number,
    /** Azure DevOps typeKey from the error body, e.g. GitPullRequestNotFoundException. */
    readonly typeKey?: string,
  ) {
    super(message);
    this.name = 'AdoError';
  }

  /** A message suitable for showing to the user. */
  get userMessage(): string {
    switch (this.kind) {
      case 'auth':
        return 'Azure DevOps rejected the credentials. Sign in again or update your personal access token.';
      case 'forbidden':
        return `You do not have permission for this action, or the token is missing a required scope. ${this.message}`;
      case 'rateLimited':
        return 'Azure DevOps is rate limiting requests. Try again in a minute.';
      case 'network':
        return `Could not reach Azure DevOps: ${this.message}`;
      default:
        return this.message;
    }
  }
}

export function isAdoError(e: unknown): e is AdoError {
  return e instanceof AdoError;
}

export function errorKindForStatus(status: number): AdoErrorKind {
  if (status === 401 || status === 203) {
    return 'auth';
  }
  if (status === 403) {
    return 'forbidden';
  }
  if (status === 404) {
    return 'notFound';
  }
  if (status === 409 || status === 412) {
    return 'conflict';
  }
  if (status === 400) {
    return 'validation';
  }
  if (status === 429) {
    return 'rateLimited';
  }
  if (status >= 500) {
    return 'server';
  }
  return 'unknown';
}
