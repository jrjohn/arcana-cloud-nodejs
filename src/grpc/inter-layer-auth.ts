/**
 * Inter-layer gRPC authentication.
 *
 * Every call between layers (controller → service → repository) carries a shared
 * secret in the `x-internal-auth` metadata header. Servers reject calls without a
 * matching value with UNAUTHENTICATED. The secret comes only from the
 * GRPC_SHARED_SECRET environment variable; there is deliberately no default, so a
 * layered gRPC process refuses to start when it is not configured.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import * as grpc from '@grpc/grpc-js';

export const INTER_LAYER_AUTH_HEADER = 'x-internal-auth';
export const MIN_SECRET_LENGTH = 32;

export function loadInterLayerSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = env.GRPC_SHARED_SECRET;
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `GRPC_SHARED_SECRET must be set to at least ${MIN_SECRET_LENGTH} characters for layered gRPC deployments`
    );
  }
  return secret;
}

/** Constant-time comparison (hashing first equalises lengths). */
export function isValidInterLayerCredential(presented: unknown, secret: string): boolean {
  if (typeof presented !== 'string' || presented.length === 0) return false;
  const a = createHash('sha256').update(presented).digest();
  const b = createHash('sha256').update(secret).digest();
  return timingSafeEqual(a, b);
}

type Handler = (call: any, callback: any) => unknown;

/** Wraps every unary handler so it only runs after the shared secret is verified. */
export function requireInterLayerAuth<T extends Record<string, Handler>>(handlers: T, secret: string): T {
  const wrapped: Record<string, Handler> = {};
  for (const [name, handler] of Object.entries(handlers)) {
    wrapped[name] = (call: any, callback: any) => {
      const presented = call?.metadata?.get?.(INTER_LAYER_AUTH_HEADER)?.[0];
      if (!isValidInterLayerCredential(presented, secret)) {
        callback({ code: grpc.status.UNAUTHENTICATED, message: 'Unauthenticated' });
        return;
      }
      return handler(call, callback);
    };
  }
  return wrapped as T;
}

/** Client interceptor that attaches the shared secret to every outgoing call. */
export function interLayerAuthInterceptor(secret: string): grpc.Interceptor {
  return (options, nextCall) =>
    new grpc.InterceptingCall(nextCall(options), {
      start(metadata, listener, next) {
        metadata.set(INTER_LAYER_AUTH_HEADER, secret);
        next(metadata, listener);
      },
    });
}
