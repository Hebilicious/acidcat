const closings = new WeakMap<Request, AbortSignal>();

export function servedUntil(request: Request, closing: AbortSignal): Request {
  closings.set(request, closing);
  return request;
}

/**
 * Close the session of a subscription request when its server starts to close, so that its subscriptions end as
 * complete (spec/surfaces/README.md#remote-surfaces).
 */
export function closeWithServer(request: Request, session: { readonly signal: AbortSignal; readonly dispose: () => Promise<void> }): void {
  const closing = closings.get(request);
  if (closing === undefined) return;
  const close = () => void session.dispose();
  if (closing.aborted) close();
  else closing.addEventListener("abort", close, { once: true, signal: session.signal });
}
