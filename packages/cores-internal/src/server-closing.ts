const closings = new WeakMap<Request, AbortSignal>();

export function servedUntil(request: Request, closing: AbortSignal): Request {
  closings.set(request, closing);
  return request;
}

export const serverClosing = (request: Request): AbortSignal | undefined => closings.get(request);
