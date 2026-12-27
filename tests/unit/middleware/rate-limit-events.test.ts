import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

const publish = vi.fn();
vi.mock('../../../src/config.js', () => ({ config: { env: 'test', logLevel: 'silent', rateLimit: { windowMs: 60000, max: 100 } } }));
vi.mock('../../../src/events/index.js', async () => ({
  ...(await vi.importActual<object>('../../../src/events/domain-events.js')),
  getEventBus: () => ({ publish })
}));

import { createRateLimiter } from '../../../src/middleware/rate-limit.middleware.js';
import { errorHandler } from '../../../src/middleware/error.middleware.js';

const makeApp = () => express()
  .use('/login', createRateLimiter({ windowMs: 60000, max: 1 }), (_req, res) => { res.json({}); })
  .use(errorHandler);

describe('Rate limit events', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    publish.mockResolvedValue(undefined);
  });

  it('publishes a rejected request with a plain IPv4 address and without the query string', async () => {
    const app = makeApp();
    expect((await request(app).post('/login')).status).toBe(200);
    expect(publish).not.toHaveBeenCalled();
    expect((await request(app).post('/login?token=abc')).status).toBe(429);
    expect(publish).toHaveBeenCalledTimes(1);
    const { type, payload } = publish.mock.calls[0][0];
    expect(type).toBe('security.rate_limit_exceeded');
    expect(payload).toEqual({ ipAddress: '127.0.0.1', endpoint: 'POST /login/', limit: 1, resetAt: expect.any(Date) });
  });

  it('publishes at most 50 rejections per window', async () => {
    const server = makeApp().listen(0);
    try {
      for (let i = 0; i < 53; i++) await request(server).post('/login');
      expect(publish).toHaveBeenCalledTimes(50);
    } finally {
      server.close();
    }
  });

  it('still answers 429 when the event cannot be published', async () => {
    publish.mockRejectedValue(new Error('no bus'));
    const app = makeApp();
    await request(app).post('/login');
    expect((await request(app).post('/login')).status).toBe(429);
  });
});
