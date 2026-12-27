/**
 * src/app.ts createApp() — the Express app the server actually runs.
 * Verifies the security middleware README promises is mounted on it.
 */
import 'reflect-metadata';
import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';

// src/config.ts validates the environment at import time
vi.hoisted(() => {
  process.env.NODE_ENV = 'testing';
  process.env.DATABASE_URL ??= 'mysql://test:test@localhost:3306/test';
  process.env.JWT_SECRET ??= 'unit-test-signing-value-0123456789';
  process.env.RATE_LIMIT_MAX = '5';
});

vi.mock('../../src/di/index.js', () => ({
  resolve: vi.fn(() => ({ check: async () => ({ ready: true, checks: { mysql: 'up', redis: 'up' } }) })),
  TOKENS: {
    ServiceCommunication: Symbol('ServiceCommunication'),
    AuthService: Symbol('AuthService'),
    UserService: Symbol('UserService'),
    UserRepository: Symbol('UserRepository'),
    OAuthTokenRepository: Symbol('OAuthTokenRepository'),
    PrismaClient: Symbol('PrismaClient'),
    RepositoryCommunication: Symbol('RepositoryCommunication')
  },
  container: { get: vi.fn(() => ({})), isBound: vi.fn(() => false) },
  closeContainer: vi.fn(),
  resetContainer: vi.fn()
}));

import { createApp } from '../../src/app.js';

describe('createApp security middleware', () => {
  const app = createApp();

  it('sends Helmet security headers', async () => {
    const res = await request(app).get('/no-such-route');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBeDefined();
  });

  it('allows only configured CORS origins', async () => {
    const allowed = await request(app).get('/no-such-route').set('Origin', 'http://localhost:3000');
    const denied = await request(app).get('/no-such-route').set('Origin', 'https://evil.example');
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('createApp health endpoints', () => {
  it('answers every probe of one address, although other requests are rate limited', async () => {
    const app = createApp();
    for (const path of ['/health', '/health/live', '/health/ready', '/ready']) {
      for (let i = 0; i < 7; i++) expect((await request(app).get(path)).status).toBe(200);
    }
    const others = [];
    for (let i = 0; i < 7; i++) others.push((await request(app).get('/public/version')).status);
    expect(others).toContain(429);
  });
});
