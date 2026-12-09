import { CredentialProvider, FetchLike, HttpOptions } from '../../../src/api/http';

export interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

export type Responder = (req: RecordedRequest) => Response | Promise<Response> | Error;

/** A scripted fetch: each call takes the next responder (the last one repeats). */
export class FakeFetch {
  readonly requests: RecordedRequest[] = [];
  private readonly responders: Responder[];

  constructor(...responders: Responder[]) {
    this.responders = responders;
  }

  readonly fetch: FetchLike = async (url, init) => {
    const req: RecordedRequest = {
      url,
      method: init.method ?? 'GET',
      headers: { ...(init.headers as Record<string, string>) },
      body: init.body as string | undefined,
    };
    this.requests.push(req);
    const responder = this.responders[Math.min(this.requests.length - 1, this.responders.length - 1)];
    const result = await responder(req);
    if (result instanceof Error) {
      throw result;
    }
    return result;
  };
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

export function text(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/plain', ...headers } });
}

export function empty(status: number, headers: Record<string, string> = {}): Response {
  return new Response(null, { status, headers });
}

export class FakeCredentials implements CredentialProvider {
  unauthorizedCalls = 0;
  private n = 0;
  constructor(private readonly secrets: string[] = ['secret-token-value-1', 'secret-token-value-2']) {}

  async getCredentials() {
    const secret = this.secrets[Math.min(this.n, this.secrets.length - 1)];
    return { authorization: `Bearer ${secret}`, secret };
  }

  onUnauthorized(): void {
    this.unauthorizedCalls++;
    this.n++;
  }
}

export interface TestHarness {
  options: HttpOptions;
  sleeps: number[];
  logs: string[];
  clock: { now: number };
}

/** HttpOptions with a fake clock and sleep that records waits instead of waiting. */
export function harness(fake: FakeFetch): TestHarness {
  const sleeps: number[] = [];
  const logs: string[] = [];
  const clock = { now: 1_000_000 };
  return {
    sleeps,
    logs,
    clock,
    options: {
      fetch: fake.fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock.now += ms;
      },
      now: () => clock.now,
      logger: {
        debug: (m) => logs.push(`debug: ${m}`),
        warn: (m) => logs.push(`warn: ${m}`),
      },
    },
  };
}
