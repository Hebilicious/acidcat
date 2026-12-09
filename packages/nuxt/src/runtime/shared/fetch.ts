import { useRequestFetch, useRequestURL } from "#app";

export interface ForwardedFetchContext {
  readonly baseUrl: string;
  readonly fetch: typeof globalThis.fetch;
}

type FetchFn = typeof globalThis.fetch;

function isFetchFn(value: unknown): value is FetchFn {
  return typeof value === "function";
}

function nativeFetchOf(requestFetch: unknown): FetchFn {
  if (typeof requestFetch === "function" && "native" in requestFetch && isFetchFn(requestFetch.native)) {
    return requestFetch.native;
  }
  return globalThis.fetch;
}

function toUrlString(input: Parameters<FetchFn>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function withSameOriginHeader(headersInit: RequestInit["headers"], origin: string): Headers {
  const headers = new Headers(headersInit);
  // Setting same-origin explicitly prevents Nuxt's forwardRequestHeaders from copying an incoming cross-origin Origin.
  headers.set("origin", origin);
  return headers;
}

export function createForwardedFetch(httpBase: string): ForwardedFetchContext {
  const url = useRequestURL();
  const baseUrl = `${url.origin}${httpBase}`;

  if (import.meta.server) {
    const native = nativeFetchOf(useRequestFetch());
    const origin = url.origin;

    // Nitro's localFetch runs in-process only for path-relative URLs starting with "/".
    const ssrFetch: FetchFn = (input, init) => {
      const target = toUrlString(input);
      let nextTarget: Parameters<FetchFn>[0] = input;
      if (target.startsWith(`${origin}/`)) {
        nextTarget = target.slice(origin.length);
      } else if (target === origin) {
        nextTarget = "/";
      }
      if (input instanceof Request) {
        const headers = withSameOriginHeader(init?.headers ?? input.headers, origin);
        return native(nextTarget, {
          method: init?.method ?? input.method,
          headers,
          body: init?.body ?? input.body,
          signal: init?.signal ?? input.signal,
        });
      }
      return native(nextTarget, {
        ...init,
        headers: withSameOriginHeader(init?.headers, origin),
      });
    };

    return { baseUrl, fetch: ssrFetch };
  }

  return {
    baseUrl,
    fetch: (input, init) => globalThis.fetch(input, init),
  };
}

export function stableSerialize(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableSerialize(item)).join(",")}]`;
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableSerialize(item)}`).join(",")}}`;
}
