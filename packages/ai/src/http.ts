import { ProxyAgent, type Dispatcher } from 'undici';

const agents = new Map<string, Dispatcher>();
export function dispatcherFor(proxy?: string): Dispatcher | undefined {
  if (!proxy) return undefined;
  if (!agents.has(proxy)) agents.set(proxy, new ProxyAgent(proxy));
  return agents.get(proxy);
}

export class HttpError extends Error {
  constructor(readonly status: number, readonly body: string) {
    super(`HTTP ${status}: ${body.slice(0, 400)}`);
  }
}

/** fetch with retries on 429/5xx/network errors (exponential backoff, honours retry-after). */
export async function fetchRetry(url: string, init: RequestInit & { dispatcher?: Dispatcher }, attempts = 3): Promise<Response> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, init as RequestInit);
      if (res.ok) return res;
      const body = await res.text();
      if (res.status === 429 || res.status >= 500) {
        last = new HttpError(res.status, body);
        const ra = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 1000 * 2 ** i);
        continue;
      }
      throw new HttpError(res.status, body);
    } catch (e) {
      if (e instanceof HttpError && e.status < 500 && e.status !== 429) throw e;
      last = e;
      if (i < attempts - 1) await sleep(1000 * 2 ** i);
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
