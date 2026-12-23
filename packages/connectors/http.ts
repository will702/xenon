/**
 * The one way connectors talk to a service. Errors name the service and the status,
 * never the address, the token or anything from the answer.
 */
// No parameter properties: Node runs these files by stripping types only.
export class ConnectorError extends Error {
  readonly service: string;
  readonly status?: number;
  constructor(service: string, message: string, status?: number) {
    super(service + " " + message);
    this.name = "ConnectorError";
    this.service = service;
    this.status = status;
  }
}
/** The service asked to wait. `retryAfter` is in seconds, at most an hour. */
export class RateLimited extends ConnectorError {
  readonly retryAfter: number;
  constructor(service: string, retryAfter: number) {
    super(service, "asked to wait " + retryAfter + " seconds before trying again.", 429);
    this.name = "RateLimited";
    this.retryAfter = retryAfter;
  }
}
export type Request = {
  service: string;
  url: string;
  method?: "GET" | "POST" | "PUT" | "PATCH";
  headers?: Record<string, string>;
  body?: object | string;
  send?: typeof fetch;
  /** Milliseconds. */
  timeout?: number;
  /** Bytes of the answer that are read at most. */
  max?: number;
  /** Only the status matters: the answer's body is dropped unread. */
  statusOnly?: boolean;
  signal?: AbortSignal;
};
const wait = (header: string | null, now = Date.now()) => {
  if (!header) return 60;
  const seconds = /^\d+$/.test(header.trim()) ? Number(header) : (Date.parse(header) - now) / 1000;
  return Number.isFinite(seconds) ? Math.min(3600, Math.max(1, Math.ceil(seconds))) : 60;
};
/** Read at most `max` bytes, then stop reading. */
async function capped(res: Response, max: number, service: string) {
  if (!res.body) return "";
  const reader = res.body.getReader(),
    parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new ConnectorError(service, "answered with more than " + max + " bytes.");
    }
    parts.push(value);
  }
  // No Buffer: this also runs in Workers.
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) all.set(p, (at += p.byteLength) - p.byteLength);
  return new TextDecoder().decode(all);
}
export async function http(r: Request): Promise<{ status: number; headers: Headers; text: string; json: () => unknown }> {
  const url = new URL(r.url);
  if (url.protocol !== "https:") throw new ConnectorError(r.service, "can only be reached over HTTPS.");
  const signal = AbortSignal.any([AbortSignal.timeout(r.timeout ?? 30000), ...(r.signal ? [r.signal] : [])]);
  let res: Response;
  try {
    res = await (r.send ?? fetch)(url, {
      method: r.method ?? (r.body === undefined ? "GET" : "POST"),
      // Workers has no "error". "manual" hands back the 3xx, refused below.
      redirect: "manual",
      signal,
      headers: {
        "user-agent": "xenon",
        ...(r.body !== undefined && typeof r.body !== "string" ? { "content-type": "application/json" } : {}),
        ...r.headers,
      },
      body: r.body === undefined ? undefined : typeof r.body === "string" ? r.body : JSON.stringify(r.body),
    });
  } catch {
    // The cause can hold the address, and an address can be a secret (a webhook URL).
    throw new ConnectorError(r.service, signal.aborted ? "did not answer in time." : "could not be reached.");
  }
  if (res.status === 429) {
    await res.body?.cancel().catch(() => {});
    throw new RateLimited(r.service, wait(res.headers.get("retry-after")));
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => {});
    throw new ConnectorError(r.service, "answered with a redirect, which is not followed.", res.status);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new ConnectorError(r.service, "answered " + res.status + ".", res.status);
  }
  if (r.statusOnly) await res.body?.cancel().catch(() => {});
  const text = r.statusOnly ? "" : await capped(res, r.max ?? 1 << 20, r.service);
  return {
    status: res.status,
    headers: res.headers,
    text,
    json: () => {
      try {
        return JSON.parse(text);
      } catch {
        throw new ConnectorError(r.service, "answered with something that is not JSON.");
      }
    },
  };
}
