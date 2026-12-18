import { AdoError, errorKindForStatus } from './errors';

/**
 * Transport for Azure DevOps REST calls: auth header, api-version, retries on
 * throttling and transient errors, paging and error mapping.
 *
 * It never logs request or response headers or bodies, and it has no
 * dependency on the vscode API so it can be unit tested with a fake fetch.
 */

export const DEFAULT_API_VERSION = '7.1';

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface Credentials {
  /** The value of the Authorization header. */
  authorization: string;
  /** Raw secret, so the logger can make sure it never appears in output. */
  secret: string;
}

export interface CredentialProvider {
  /** Returns credentials for the organization; throws AdoError('auth') if not signed in. */
  getCredentials(): Promise<Credentials>;
  /** Called after a 401 so the provider can drop a cached token. */
  onUnauthorized?(): void;
}

export interface HttpLogger {
  debug(message: string): void;
  warn(message: string): void;
}

export interface HttpOptions {
  fetch?: FetchLike;
  logger?: HttpLogger;
  /** Max retry attempts on 429/5xx/network errors (not counting the first try). */
  maxRetries?: number;
  /** Base backoff in ms when the server does not say how long to wait. */
  baseDelayMs?: number;
  /** Upper bound for any single wait, in ms. */
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export type QueryValue = string | number | boolean | undefined | null | ReadonlyArray<string | number>;

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  query?: Record<string, QueryValue>;
  body?: unknown;
  /** Overrides the default api-version. Pass null to omit it. */
  apiVersion?: string | null;
  contentType?: string;
  /** Extra request headers, such as If-Match. They cannot replace Authorization or Accept. */
  headers?: Record<string, string>;
  /** 'json' (default) or 'text'. */
  responseType?: 'json' | 'text';
  signal?: AbortSignal;
  /**
   * Whether repeating the request is harmless. Defaults to true for GET, PUT
   * and DELETE. Requests that are not idempotent are retried only on 429
   * (the server did not process them), never after a network error or 5xx,
   * so a lost response cannot create a comment or a run twice.
   */
  idempotent?: boolean;
}

export interface RawResponse<T> {
  data: T;
  headers: Headers;
  status: number;
}

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

export class HttpClient {
  private readonly fetchImpl: FetchLike;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  /** When the server asked us to slow down, no request starts before this time. */
  private notBefore = 0;

  constructor(
    readonly baseUrl: string,
    private readonly credentials: CredentialProvider,
    private readonly options: HttpOptions = {},
  ) {
    this.fetchImpl = options.fetch ?? ((url, init) => fetch(url, init));
    this.maxRetries = options.maxRetries ?? 3;
    this.baseDelayMs = options.baseDelayMs ?? 1000;
    this.maxDelayMs = options.maxDelayMs ?? 60_000;
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = options.now ?? (() => Date.now());
  }

  /** Builds an absolute URL from a path relative to the org base URL, or passes an absolute URL through. */
  buildUrl(pathOrUrl: string, query: Record<string, QueryValue> | undefined, apiVersion: string | null): string {
    const url = /^https?:\/\//i.test(pathOrUrl)
      ? new URL(pathOrUrl)
      : new URL(`${this.baseUrl.replace(/\/+$/, '')}/${pathOrUrl.replace(/^\/+/, '')}`);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null) {
          continue;
        }
        url.searchParams.set(key, Array.isArray(value) ? value.join(',') : String(value));
      }
    }
    if (apiVersion && !url.searchParams.has('api-version')) {
      url.searchParams.set('api-version', apiVersion);
    }
    return url.toString();
  }

  async request<T>(pathOrUrl: string, opts: RequestOptions = {}): Promise<T> {
    return (await this.requestRaw<T>(pathOrUrl, opts)).data;
  }

  async requestRaw<T>(pathOrUrl: string, opts: RequestOptions = {}): Promise<RawResponse<T>> {
    const method = opts.method ?? 'GET';
    const apiVersion = opts.apiVersion === undefined ? DEFAULT_API_VERSION : opts.apiVersion;
    const url = this.buildUrl(pathOrUrl, opts.query, apiVersion);
    const logUrl = describeUrl(url);
    const idempotent = opts.idempotent ?? (method === 'GET' || method === 'PUT' || method === 'DELETE');
    let authRetried = false;

    for (let attempt = 0; ; attempt++) {
      await this.waitForThrottle(opts.signal);
      const creds = await this.credentials.getCredentials();
      const headers: Record<string, string> = {
        ...opts.headers,
        Authorization: creds.authorization,
        Accept: opts.responseType === 'text' ? 'text/plain' : 'application/json',
        'X-TFS-FedAuthRedirect': 'Suppress',
      };
      let body: string | undefined;
      if (opts.body !== undefined) {
        headers['Content-Type'] = opts.contentType ?? 'application/json';
        body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
      }

      const started = this.now();
      let response: Response;
      try {
        response = await this.fetchImpl(url, { method, headers, body, signal: opts.signal });
      } catch (e) {
        if (opts.signal?.aborted || (e instanceof Error && e.name === 'AbortError')) {
          throw new AdoError('cancelled', 'Request cancelled');
        }
        const message = e instanceof Error ? e.message : String(e);
        if (idempotent && attempt < this.maxRetries) {
          const delay = this.backoff(attempt);
          this.options.logger?.warn(`${method} ${logUrl} failed (${message}); retrying in ${delay} ms`);
          await this.sleep(delay);
          continue;
        }
        throw new AdoError('network', message);
      }

      const elapsed = this.now() - started;
      this.options.logger?.debug(`${method} ${logUrl} -> ${response.status} (${elapsed} ms)`);
      this.noteRateLimitHeaders(response.headers);

      // Azure DevOps answers bad credentials with a 203 and an HTML sign-in page
      // unless X-TFS-FedAuthRedirect suppresses it; treat both as auth failures.
      if (response.status === 401 || response.status === 203) {
        this.credentials.onUnauthorized?.();
        if (!authRetried) {
          authRetried = true;
          attempt--;
          continue;
        }
        throw await this.toError(response);
      }

      const retryable = response.status === 429 || (idempotent && RETRYABLE_STATUS.has(response.status));
      if (retryable && attempt < this.maxRetries) {
        const delay = this.retryDelay(response.headers, attempt);
        this.options.logger?.warn(`${method} ${logUrl} returned ${response.status}; retrying in ${delay} ms`);
        await this.sleep(delay);
        continue;
      }

      if (!response.ok) {
        throw await this.toError(response);
      }

      let data: unknown;
      if (response.status === 204) {
        data = undefined;
      } else if (opts.responseType === 'text') {
        data = await response.text();
      } else {
        const text = await response.text();
        try {
          data = text ? JSON.parse(text) : undefined;
        } catch {
          throw new AdoError('unknown', `Azure DevOps returned an unexpected response for ${logUrl}`, response.status);
        }
      }
      return { data: data as T, headers: response.headers, status: response.status };
    }
  }

  /**
   * Starts downloading a file (an artifact, for example) and returns the
   * response so the body can be streamed to disk. Credentials are sent only
   * to hosts `trusted` accepts; redirects, typically to blob storage with a
   * signed URL, are followed by hand so the token never goes anywhere else.
   */
  async fetchFile(url: string, trusted: (u: URL) => boolean, signal?: AbortSignal): Promise<Response> {
    let current = new URL(url);
    for (let hop = 0; hop < 6; hop++) {
      if (current.protocol !== 'https:') {
        throw new AdoError('unknown', 'Refusing to download over a connection that is not https');
      }
      const headers: Record<string, string> = { Accept: '*/*' };
      const withAuth = trusted(current);
      if (withAuth) {
        headers.Authorization = (await this.credentials.getCredentials()).authorization;
        headers['X-TFS-FedAuthRedirect'] = 'Suppress';
      }
      let response: Response;
      try {
        response = await this.fetchImpl(current.toString(), { method: 'GET', headers, redirect: 'manual', signal });
      } catch (e) {
        if (signal?.aborted || (e instanceof Error && e.name === 'AbortError')) {
          throw new AdoError('cancelled', 'Download cancelled');
        }
        throw new AdoError('network', e instanceof Error ? e.message : String(e));
      }
      this.options.logger?.debug(`GET ${describeUrl(current.toString())} -> ${response.status} (download)`);
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        if (!location) {
          throw new AdoError('unknown', 'The download was redirected without a location', response.status);
        }
        current = new URL(location, current);
        continue;
      }
      if (withAuth && (response.status === 401 || response.status === 203)) {
        this.credentials.onUnauthorized?.();
        throw await this.toError(response);
      }
      if (!response.ok) {
        throw await this.toError(response);
      }
      return response;
    }
    throw new AdoError('unknown', 'The download was redirected too many times');
  }

  /**
   * Fetches every page of a list API that pages with the x-ms-continuationtoken
   * header (builds, definitions, ...). Stops after maxItems.
   */
  async getAllByContinuationToken<T>(
    path: string,
    opts: RequestOptions & { maxItems?: number } = {},
  ): Promise<T[]> {
    const maxItems = opts.maxItems ?? 1000;
    const items: T[] = [];
    let token: string | undefined;
    do {
      const res = await this.requestRaw<{ value: T[] }>(path, {
        ...opts,
        query: { ...opts.query, continuationToken: token },
      });
      items.push(...(res.data?.value ?? []));
      token = res.headers.get('x-ms-continuationtoken') ?? undefined;
    } while (token && items.length < maxItems);
    return items.slice(0, maxItems);
  }

  /**
   * Fetches every page of a list API that pages with $top/$skip (pull requests, ...).
   * A page shorter than pageSize ends the loop.
   */
  async getAllBySkip<T>(
    path: string,
    opts: RequestOptions & { pageSize?: number; maxItems?: number } = {},
  ): Promise<T[]> {
    const pageSize = opts.pageSize ?? 100;
    const maxItems = opts.maxItems ?? 1000;
    const items: T[] = [];
    for (let skip = 0; items.length < maxItems; skip += pageSize) {
      const page = await this.request<{ value: T[] }>(path, {
        ...opts,
        query: { ...opts.query, $top: pageSize, $skip: skip },
      });
      const values = page?.value ?? [];
      items.push(...values);
      if (values.length < pageSize) {
        break;
      }
    }
    return items.slice(0, maxItems);
  }

  private async waitForThrottle(signal: AbortSignal | undefined): Promise<void> {
    const wait = this.notBefore - this.now();
    if (wait > 0) {
      if (signal?.aborted) {
        throw new AdoError('cancelled', 'Request cancelled');
      }
      await this.sleep(Math.min(wait, this.maxDelayMs));
    }
  }

  /**
   * Azure DevOps may send Retry-After / X-RateLimit-Delay on successful
   * responses when a caller is close to its limit. Honour them for the next request.
   */
  private noteRateLimitHeaders(headers: Headers): void {
    const retryAfter = parseRetryAfter(headers.get('retry-after'), this.now());
    if (retryAfter !== undefined && retryAfter > 0) {
      this.notBefore = Math.max(this.notBefore, this.now() + Math.min(retryAfter, this.maxDelayMs));
      this.options.logger?.warn(`Azure DevOps asked to slow down for ${retryAfter} ms (Retry-After)`);
    }
  }

  private retryDelay(headers: Headers, attempt: number): number {
    const retryAfter = parseRetryAfter(headers.get('retry-after'), this.now());
    if (retryAfter !== undefined) {
      return Math.min(Math.max(retryAfter, 0), this.maxDelayMs);
    }
    return this.backoff(attempt);
  }

  private backoff(attempt: number): number {
    return Math.min(this.baseDelayMs * 2 ** attempt, this.maxDelayMs);
  }

  private async toError(response: Response): Promise<AdoError> {
    const kind = errorKindForStatus(response.status);
    let message = `${response.status} ${response.statusText}`.trim();
    let typeKey: string | undefined;
    try {
      const text = await response.text();
      if (text && (response.headers.get('content-type') ?? '').includes('json')) {
        const body = JSON.parse(text) as { message?: string; typeKey?: string };
        if (body.message) {
          message = body.message;
        }
        typeKey = body.typeKey;
      }
    } catch {
      // body unreadable; keep the status line
    }
    return new AdoError(kind, message, response.status, typeKey);
  }
}

/** Parses Retry-After (seconds or HTTP date) into milliseconds. */
export function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (!value) {
    return undefined;
  }
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return Math.round(parseFloat(trimmed) * 1000);
  }
  const date = Date.parse(trimmed);
  if (!Number.isNaN(date)) {
    return Math.max(0, date - now);
  }
  return undefined;
}

/** Path plus query keys (not values) for logs, so nothing sensitive leaks into output. */
export function describeUrl(url: string): string {
  try {
    const u = new URL(url);
    const keys = [...new Set([...u.searchParams.keys()])].filter((k) => k !== 'api-version');
    return keys.length ? `${u.pathname}?${keys.join('&')}` : u.pathname;
  } catch {
    return '[invalid url]';
  }
}
