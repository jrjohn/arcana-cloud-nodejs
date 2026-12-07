import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Per-request caller context carried across async boundaries.
 *
 * In layered deployments the controller layer calls the service layer over the network.
 * The service layer re-authenticates (tokenRequired) and re-authorizes the request, so it
 * must see the *real caller's* credentials — not a blanket service identity. The controller
 * stores the inbound Authorization header here and the remote communication impls forward it.
 */
export interface RequestContext {
  authorization?: string;
  requestId?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export const runWithRequestContext = <T>(ctx: RequestContext, fn: () => T): T => storage.run(ctx, fn);

export const getRequestContext = (): RequestContext | undefined => storage.getStore();

/** Headers that identify the current caller to a downstream layer (empty when there is no caller). */
export const callerHeaders = (): Record<string, string> => {
  const ctx = storage.getStore();
  const headers: Record<string, string> = {};
  if (ctx?.authorization) headers.Authorization = ctx.authorization;
  if (ctx?.requestId) headers['X-Request-ID'] = ctx.requestId;
  return headers;
};
