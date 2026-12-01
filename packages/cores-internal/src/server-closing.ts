const closings = new WeakMap<Request, AbortSignal>();

export function servedUntil(request: Request, closing: AbortSignal): Request {
  closings.set(request, closing);
  return request;
}

export function servedLike(copy: Request, request: Request): Request {
  const closing = closings.get(request);
  return closing === undefined ? copy : servedUntil(copy, closing);
}

export const serverClosing = (request: Request): AbortSignal | undefined => closings.get(request);
