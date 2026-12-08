const closings = new WeakMap<Request, AbortSignal>();

export function servedUntil(request: Request, closing: AbortSignal): Request {
  closings.set(request, closing);
  return request;
}

export const serverClosing = (request: Request): AbortSignal | undefined => closings.get(request);

export function closingSignal(request: Request, closing?: AbortSignal): AbortSignal | undefined {
  const fromServer = serverClosing(request);
  if (fromServer === undefined) return closing;
  if (closing === undefined || closing === fromServer) return fromServer;
  return AbortSignal.any([fromServer, closing]);
}
