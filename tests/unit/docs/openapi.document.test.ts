import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import openApiController from '../../../src/controllers/openapi.controller.js';
import { buildOpenApiDocument, OPENAPI_PATH } from '../../../src/docs/openapi.document.js';

// Every public route registered in src/app.ts + src/controllers. Adding a route without
// documenting it should fail here, so ZAP keeps scanning the whole API surface.
const EXPECTED: Array<[string, string]> = [
  ['/health', 'get'], ['/health/live', 'get'], ['/health/ready', 'get'],
  ['/public/info', 'get'], ['/public/version', 'get'],
  ['/api/v1/auth/register', 'post'], ['/api/v1/auth/login', 'post'], ['/api/v1/auth/logout', 'post'],
  ['/api/v1/auth/refresh', 'post'], ['/api/v1/auth/me', 'get'], ['/api/v1/auth/tokens', 'get'],
  ['/api/v1/auth/tokens/revoke-all', 'post'],
  ['/api/v1/users', 'get'], ['/api/v1/users', 'post'],
  ['/api/v1/users/{userId}', 'get'], ['/api/v1/users/{userId}', 'put'], ['/api/v1/users/{userId}', 'delete'],
  ['/api/v1/users/{userId}/password', 'put'], ['/api/v1/users/{userId}/verify', 'post'],
  ['/api/v1/users/{userId}/status', 'put'],
  ['/api/v1/admin/events', 'get'], ['/api/v1/admin/events/replay', 'post']
];

describe('OpenAPI document', () => {
  const app = express();
  app.use('/api-docs', openApiController);

  it('is served unauthenticated at /api-docs/openapi.json', async () => {
    const res = await request(app).get(OPENAPI_PATH);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body.openapi).toBe('3.0.3');
  });

  it('lists every public route with its method', () => {
    const paths = buildOpenApiDocument().paths as Record<string, Record<string, unknown>>;
    for (const [path, method] of EXPECTED) {
      expect(paths[path]?.[method], `${method.toUpperCase()} ${path}`).toBeDefined();
    }
    const count = Object.values(paths)
      .flatMap(p => Object.keys(p).filter(k => k !== 'parameters')).length;
    expect(count).toBe(EXPECTED.length);
  });

  it('derives request bodies from the zod schemas', () => {
    const paths = buildOpenApiDocument().paths as Record<string, Record<string, any>>;
    const register = paths['/api/v1/auth/register'].post.requestBody.content['application/json'].schema;
    expect(register.type).toBe('object');
    expect(register.required).toEqual(expect.arrayContaining(['username', 'email', 'password']));
    expect(register.$schema).toBeUndefined();
    const update = paths['/api/v1/users/{userId}'].put.requestBody.content['application/json'].schema;
    expect(Object.keys(update.properties)).toEqual(expect.arrayContaining(['email', 'firstName', 'lastName']));
  });
});
