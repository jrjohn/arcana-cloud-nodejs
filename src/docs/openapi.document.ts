/**
 * OpenAPI 3.0 document for the public REST API.
 *
 * Request bodies are generated from the same zod schemas the routes validate with
 * (`z.toJSONSchema`, zod 4 built-in), so a schema change shows up here without a second
 * hand-written copy. Paths/methods mirror the router registrations in `src/controllers`
 * and `src/app.ts`; tests/unit/docs/openapi.document.test.ts fails if a route is missing.
 *
 * Served unauthenticated at GET /api-docs/openapi.json (no interactive UI) so DAST tools
 * (OWASP ZAP `zap-api-scan.py -f openapi`) can import every route instead of crawling blind.
 */
import { z } from 'zod';
import { LoginSchema, RegisterSchema, RefreshTokenSchema } from '../schemas/auth.schema.js';
import {
  CreateUserSchema,
  UpdateUserSchema,
  ChangePasswordSchema,
  UpdateStatusSchema
} from '../schemas/user.schema.js';
import { UserRole, UserStatus } from '../models/user.model.js';

export const OPENAPI_PATH = '/api-docs/openapi.json';

type JsonObject = Record<string, unknown>;

/** JSON Schema of a route's `body` object, in OpenAPI 3.0 dialect. */
function bodySchema(schema: z.ZodObject): JsonObject {
  const body = (schema.shape as { body: z.ZodType }).body;
  const json = z.toJSONSchema(body, { target: 'openapi-3.0', io: 'input', unrepresentable: 'any' }) as JsonObject;
  delete json.$schema;
  return json;
}

function jsonBody(schema: z.ZodObject): JsonObject {
  return { required: true, content: { 'application/json': { schema: bodySchema(schema) } } };
}

const userIdParam = {
  name: 'userId',
  in: 'path',
  required: true,
  schema: { type: 'integer', minimum: 1 }
};

const bearer = [{ bearerAuth: [] }];

function op(summary: string, tag: string, extra: JsonObject = {}): JsonObject {
  return {
    summary,
    tags: [tag],
    responses: {
      '200': { description: 'Success' },
      '400': { description: 'Validation failed' },
      '401': { description: 'Missing or invalid token' },
      '403': { description: 'Not authorized' },
      '404': { description: 'Not found' }
    },
    ...extra
  };
}

export function buildOpenApiDocument(version = '1.0.0'): JsonObject {
  return {
    openapi: '3.0.3',
    info: {
      title: 'Arcana Cloud Node.js API',
      version,
      description: 'Public REST API. Bearer JWT from /api/v1/auth/login or /api/v1/auth/register.'
    },
    servers: [{ url: '/' }],
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }
      }
    },
    paths: {
      '/health': { get: op('Health status', 'health') },
      '/health/live': { get: op('Liveness probe', 'health') },
      '/health/ready': { get: op('Readiness probe', 'health') },
      '/public/info': { get: op('Service info', 'public') },
      '/public/version': { get: op('Runtime version', 'public') },

      '/api/v1/auth/register': {
        post: op('Register a new user', 'auth', { requestBody: jsonBody(RegisterSchema) })
      },
      '/api/v1/auth/login': {
        post: op('Log in', 'auth', { requestBody: jsonBody(LoginSchema) })
      },
      '/api/v1/auth/logout': { post: op('Log out (revoke current token)', 'auth', { security: bearer }) },
      '/api/v1/auth/refresh': {
        post: op('Refresh the access token', 'auth', { requestBody: jsonBody(RefreshTokenSchema) })
      },
      '/api/v1/auth/me': { get: op('Current user from the token', 'auth', { security: bearer }) },
      '/api/v1/auth/tokens': { get: op("List the current user's tokens", 'auth', { security: bearer }) },
      '/api/v1/auth/tokens/revoke-all': {
        post: op("Revoke all of the current user's tokens", 'auth', { security: bearer })
      },

      '/api/v1/users': {
        get: op('List users (admin)', 'users', {
          security: bearer,
          parameters: [
            { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1 } },
            { name: 'perPage', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } },
            { name: 'role', in: 'query', schema: { type: 'string', enum: Object.values(UserRole) } },
            { name: 'status', in: 'query', schema: { type: 'string', enum: Object.values(UserStatus) } }
          ]
        }),
        post: op('Create a user (admin)', 'users', { security: bearer, requestBody: jsonBody(CreateUserSchema) })
      },
      '/api/v1/users/{userId}': {
        parameters: [userIdParam],
        get: op('Get a user (self or admin)', 'users', { security: bearer }),
        put: op('Update a user (self or admin)', 'users', { security: bearer, requestBody: jsonBody(UpdateUserSchema) }),
        delete: op('Delete a user (admin)', 'users', { security: bearer })
      },
      '/api/v1/users/{userId}/password': {
        parameters: [userIdParam],
        put: op('Change own password', 'users', { security: bearer, requestBody: jsonBody(ChangePasswordSchema) })
      },
      '/api/v1/users/{userId}/verify': {
        parameters: [userIdParam],
        post: op('Mark a user verified (admin)', 'users', { security: bearer })
      },
      '/api/v1/users/{userId}/status': {
        parameters: [userIdParam],
        put: op('Set user status (admin)', 'users', { security: bearer, requestBody: jsonBody(UpdateStatusSchema) })
      },

      '/api/v1/admin/events': { get: op('Event queue status (admin)', 'admin', { security: bearer }) },
      '/api/v1/admin/events/replay': {
        post: op('Replay dead letter events and failed audit entries (admin)', 'admin', {
          security: bearer,
          parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 500 } }]
        })
      }
    }
  };
}
