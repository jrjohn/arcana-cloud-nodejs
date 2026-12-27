import * as grpc from '@grpc/grpc-js';
import { APIException } from '../utils/exceptions.js';

/** Trailing metadata with the HTTP status and error code of a request that a lower layer refused. */
const STATUS_KEY = 'x-error-status';
const CODE_KEY = 'x-error-code';

const GRPC_CODES: Record<number, grpc.status> = {
  400: grpc.status.INVALID_ARGUMENT,
  401: grpc.status.UNAUTHENTICATED,
  403: grpc.status.PERMISSION_DENIED,
  404: grpc.status.NOT_FOUND,
  409: grpc.status.ALREADY_EXISTS,
  429: grpc.status.RESOURCE_EXHAUSTED
};

/** Server side: keeps the status of a refused request; any other error gets the `fallback` code. */
export function toGrpcError(error: Error, fallback: grpc.status = grpc.status.INTERNAL): Partial<grpc.ServiceError> {
  if (!(error instanceof APIException) || !(error.statusCode in GRPC_CODES)) {
    return { code: fallback, message: error.message };
  }
  const metadata = new grpc.Metadata();
  metadata.set(STATUS_KEY, String(error.statusCode));
  metadata.set(CODE_KEY, error.errorCode);
  return { code: GRPC_CODES[error.statusCode], details: error.message, message: error.message, metadata };
}

/**
 * Client side: a refused request becomes the same APIException as in the layer below. Errors without the
 * metadata (no connection, wrong shared secret, internal errors) are not the caller's fault and stay as they are.
 */
export function fromGrpcError(error: Error): Error {
  const { metadata, details } = error as Partial<grpc.ServiceError>;
  const status = Number(metadata?.get?.(STATUS_KEY)[0]);
  if (!(status in GRPC_CODES)) return error;
  return new APIException(details || error.message, status, String(metadata?.get(CODE_KEY)[0] ?? 'UPSTREAM_ERROR'));
}
