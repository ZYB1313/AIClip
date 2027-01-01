import { FormData as UndiciFormData, ProxyAgent, fetch as undiciFetch, type Dispatcher } from 'undici';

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
/**
 * fetch that honours a proxy dispatcher. Node's built-in fetch ships its own undici and rejects dispatchers
 * from the undici package ("invalid onRequestStart method"), so proxied requests go through undici's fetch,
 * with multipart bodies rebuilt as undici FormData (a global FormData would be sent as plain text).
 */
export async function proxiedFetch(url: string, init: RequestInit & { dispatcher?: Dispatcher }): Promise<Response> {
  if (!init.dispatcher) return fetch(url, init as RequestInit);
  let body = init.body as unknown;
  if (body instanceof FormData) {
    const fd = new UndiciFormData();
    for (const [k, v] of body.entries()) {
      if (typeof v === 'string') fd.append(k, v);
      else fd.append(k, v, (v as File).name);
    }
    body = fd;
  }
  return (await undiciFetch(url, { ...(init as object), body } as never)) as unknown as Response;
}

export async function fetchRetry(url: string, init: RequestInit & { dispatcher?: Dispatcher }, attempts = 3): Promise<Response> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await proxiedFetch(url, init);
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
