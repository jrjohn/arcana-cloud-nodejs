import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

const eventAdmin = { getStatus: vi.fn(), replayFailed: vi.fn() };
const auth = { validateToken: vi.fn() };
vi.mock('../../../src/di/index.js', () => ({
  TOKENS: { AuthService: 'auth', EventAdminService: 'eventAdmin' },
  resolve: (token: string) => (token === 'auth' ? auth : eventAdmin)
}));

import eventController from '../../../src/controllers/event.controller.js';
import { errorHandler } from '../../../src/middleware/error.middleware.js';

const app = express().use('/events', eventController).use(errorHandler);
const as = (role: string) => auth.validateToken.mockResolvedValue({ id: 1, username: 'u', email: 'u@test.com', role });
const replay = (query = '') => request(app).post(`/events/replay${query}`).set('Authorization', 'Bearer t');

describe('Event controller', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    eventAdmin.replayFailed.mockResolvedValue({ events: 1, auditEntries: 0 });
  });

  it('rejects callers without a token and users who are not ADMIN', async () => {
    expect((await request(app).post('/events/replay')).status).toBe(401);
    as('USER');
    expect((await replay()).status).toBe(403);
    expect((await request(app).get('/events').set('Authorization', 'Bearer t')).status).toBe(403);
    expect(eventAdmin.replayFailed).not.toHaveBeenCalled();
    expect(eventAdmin.getStatus).not.toHaveBeenCalled();
  });

  it('gives an ADMIN the queue status', async () => {
    as('ADMIN');
    eventAdmin.getStatus.mockResolvedValue({ deadLetterEvents: 2 });
    const res = await request(app).get('/events').set('Authorization', 'Bearer t');
    expect(res.body.data).toEqual({ deadLetterEvents: 2 });
    eventAdmin.getStatus.mockRejectedValue(new Error('x'));
    expect((await request(app).get('/events').set('Authorization', 'Bearer t')).status).toBe(500);
  });

  it.each([['', 100], ['?limit=5', 5], ['?limit=9999', 500], ['?limit=-3', 1], ['?limit=abc', 100]])(
    'replays for an ADMIN with limit "%s"', async (query, limit) => {
      as('ADMIN');
      const res = await replay(query);
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ events: 1, auditEntries: 0 });
      expect(eventAdmin.replayFailed).toHaveBeenCalledWith(limit);
    });

  it('passes errors on', async () => {
    as('ADMIN');
    eventAdmin.replayFailed.mockRejectedValue(new Error('x'));
    expect((await replay()).status).toBe(500);
  });
});
